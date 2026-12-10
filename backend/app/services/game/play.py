from datetime import datetime
from pathlib import Path

from sqlalchemy.orm import Session

from app.core.errors import AppError
from app.db.models import Game, GameAnswer, LyricLine, Lyrics, Question, Song, SongSource, User
from app.db.models.types import utcnow
from app.schemas.game import (
    AnswerOut, AnswerResult, GameOut, GameSummary, LineOut, OptionOut, ProgressOut, QuestionOut,
)
from app.services.game import scoring
from app.services.game.generator import GENERATOR_VERSION, ensure_questions, question_difficulty
from app.services.game.matching import judge, word_check
from app.services.library.tags import read_sample_rate
from app.services.lyrics import timing
from app.services.settings import load_settings


def active_lyrics(session: Session, song: Song) -> Lyrics:
    lyrics = session.query(Lyrics).filter_by(song_id=song.id, is_active=True).order_by(Lyrics.id.desc()).first()
    if lyrics is None:
        raise AppError("no_lyrics", "This song has no lyrics yet; find or upload lyrics first", 409)
    return lyrics


def create_game(session: Session, song: Song, difficulty: str, user: User, mode: str = "choice") -> Game:
    lyrics = active_lyrics(session, song)
    ensure_questions(session, song, lyrics, difficulty, mode=mode)
    game = Game(user_id=user.id, song_id=song.id, lyrics_id=lyrics.id, language=song.language, difficulty=difficulty,
                mode=mode, question_version=GENERATOR_VERSION)
    session.add(game)
    session.commit()
    return game


def get_game(session: Session, public_id: str, user: User) -> Game:
    """A user only ever sees their own games; anybody else's id is simply 'not found'."""
    game = session.query(Game).filter_by(public_id=public_id, user_id=user.id).one_or_none()
    if game is None:
        raise AppError("game_not_found", "Game not found", 404)
    return game


def _questions(session: Session, game: Game) -> list[Question]:
    return (
        session.query(Question).filter_by(lyrics_id=game.lyrics_id, difficulty=question_difficulty(game.mode, game.difficulty), version=game.question_version)
        .order_by(Question.lyric_line_id, Question.blank_index).all()
    )


def game_out(session: Session, game: Game) -> GameOut:
    song = session.get(Song, game.song_id)
    if song.source == SongSource.youtube and game.finished_at is None and not load_settings(session).youtube_enabled:  # finished games stay readable
        raise AppError("youtube_disabled", "YouTube songs are switched off in Settings", 403)
    lyrics = session.get(Lyrics, game.lyrics_id)
    if song.sample_rate is None and song.available and song.file_path:  # songs added before the rate was stored: look it up once
        song.sample_rate = read_sample_rate(Path(song.file_path))
        session.commit()
    ordered = session.query(LyricLine).filter_by(lyrics_id=game.lyrics_id).order_by(LyricLine.sequence).all()
    lines = {l.id: l for l in ordered}
    # recovery position = start of the previous lyric line (not necessarily a question line)
    spans = timing.effective_spans(song, lyrics)  # the line times the owner edited, when there are any
    recovery = {l.id: spans[(ordered[i - 1] if i > 0 else l).id][0] for i, l in enumerate(ordered)}
    answers = {a.question_id: a for a in game.answers}
    questions = []
    for i, q in enumerate(_questions(session, game)):
        a = answers.get(q.id)
        correct = next((o.id for o in q.options if o.is_correct), None)
        questions.append(QuestionOut(
            id=q.id, line_id=q.lyric_line_id, blank_index=q.blank_index, sequence=i, audio_start=spans[q.lyric_line_id][0], audio_end=spans[q.lyric_line_id][1],
            recovery_start=recovery[q.lyric_line_id],
            question_text=q.sentence, text=lines[q.lyric_line_id].text if a else None, word=q.missing_word if a else None,
            check=word_check(q.missing_word) if game.mode == "typing" else None,
            options=[OptionOut(id=o.id, text=o.text) for o in q.options],
            answer=AnswerOut(selected_option_id=a.selected_option_id, correct=a.is_correct, correct_option_id=correct,
                             answered_at=a.answered_at, typed_text=a.typed_text, match=a.match,
                             word=q.missing_word if game.mode == "typing" else None) if a else None,
        ))
    question_lines = {q.line_id for q in questions}
    line_out = [
        LineOut(line_id=l.id, sequence=l.sequence, audio_start=spans[l.id][0], audio_end=spans[l.id][1],
                text=None if l.id in question_lines else l.text)
        for l in ordered
    ]
    return GameOut(
        public_id=game.public_id, song_id=game.song_id, song_title=song.title, song_artist=song.artist, song_duration=song.duration, sample_rate=song.sample_rate, youtube_id=song.youtube_id,
        language=game.language, difficulty=game.difficulty, mode=game.mode,
        synced=timing.effective_synced(song, lyrics), lyrics_offset=song.lyrics_offset, started_at=game.started_at,
        finished_at=game.finished_at,
        progress=ProgressOut(answered=len(answers), total=len(questions), score=game.score, correct=game.correct_count,
                             streak=game.streak, multiplier=game.multiplier, best_multiplier=game.best_multiplier),
        questions=questions, lines=line_out,
    )


def summary(session: Session, game: Game) -> GameSummary:
    total = session.query(Question).filter_by(lyrics_id=game.lyrics_id, difficulty=question_difficulty(game.mode, game.difficulty), version=game.question_version).count()
    return GameSummary(public_id=game.public_id, song_id=game.song_id, difficulty=game.difficulty, mode=game.mode,
                       started_at=game.started_at, finished_at=game.finished_at, score=game.score,
                       correct_count=game.correct_count, best_multiplier=game.best_multiplier,
                       answered=len(game.answers), total=total)


def submit_answer(
    session: Session, game: Game, question_id: int, option_id: int | None = None, position: float | None = None,
    waited: float = 0.0, text: str | None = None,
) -> AnswerResult:
    q = session.get(Question, question_id)
    if (q is None or q.lyrics_id != game.lyrics_id or q.version != game.question_version
            or q.difficulty != question_difficulty(game.mode, game.difficulty)):
        raise AppError("question_not_in_game", "This question does not belong to the game", 404)
    typing = game.mode == "typing"
    if typing and (text is None or not text.strip()):
        raise AppError("answer_required", "Type your answer first", 422)
    if not typing and option_id is None:
        raise AppError("wrong_answer_type", "This is a multiple-choice game: choose one of the options", 422)
    option = None
    if not typing:
        option = next((o for o in q.options if o.id == option_id), None)
        if option is None:
            raise AppError("invalid_option", "This option does not belong to the question", 422)
    correct_id = None if typing else next(o.id for o in q.options if o.is_correct)
    line_text = session.get(LyricLine, q.lyric_line_id).text
    word = q.missing_word if typing else None

    # Answers of one game are applied one at a time, in arrival order: the streak depends on that order.
    session.query(Game).filter_by(id=game.id).with_for_update().one()
    session.refresh(game)

    existing = next((a for a in game.answers if a.question_id == q.id), None)
    if existing is not None:  # idempotent: the first answer stands
        return AnswerResult(
            correct=existing.is_correct, correct_option_id=correct_id, match=existing.match, word=word, text=line_text,
            score=game.score, points=existing.points, ahead=existing.ahead, multiplier=existing.multiplier,
            streak=game.streak, next_multiplier=game.multiplier, already_answered=True, finished=game.finished_at is not None)
    song = session.get(Song, game.song_id)
    start = timing.effective_spans(song, session.get(Lyrics, game.lyrics_id))[q.lyric_line_id][0]
    is_ahead = position is not None and start is not None and position < start + song.lyrics_offset
    if typing:
        match = judge(text, q.missing_word)
        correct = match == "full"
        ahead = bool(is_ahead and match != "none")
        outcome = scoring.score_typed(game.streak, match, ahead, waited)
        record = GameAnswer(game_id=game.id, question_id=q.id, selected_option_id=None, is_correct=correct, typed_text=text.strip()[:100],
                            match=match, points=outcome.points, ahead=ahead, multiplier=outcome.multiplier)
    else:
        match = None
        correct = option.is_correct
        ahead = bool(correct and is_ahead)
        outcome = scoring.score_answer(game.streak, correct, ahead, waited)
        record = GameAnswer(game_id=game.id, question_id=q.id, selected_option_id=option.id, is_correct=correct,
                            points=outcome.points, ahead=ahead, multiplier=outcome.multiplier)
    session.add(record)
    game.score += outcome.points
    game.streak = outcome.streak
    game.multiplier = outcome.next_multiplier
    game.best_multiplier = max(game.best_multiplier, outcome.next_multiplier)
    if correct:
        game.correct_count += 1
    session.flush()
    total = len(_questions(session, game))
    answered = session.query(GameAnswer).filter_by(game_id=game.id).count()
    if answered >= total and game.finished_at is None:
        game.finished_at = utcnow()
    session.commit()
    return AnswerResult(
        correct=correct, correct_option_id=correct_id, match=match, word=word, text=line_text, score=game.score,
        points=outcome.points, ahead=ahead, multiplier=outcome.multiplier, streak=outcome.streak,
        next_multiplier=outcome.next_multiplier, finished=game.finished_at is not None)
