import mimetypes
import os
import tempfile
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, Form, Query, UploadFile
from fastapi.responses import FileResponse, Response
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings as env
from app.api.deps import current_user, get_session_factory, get_translator, get_wiktionary
from app.core.errors import AppError
from app.db.database import get_session
from app.db.models import DictionaryEntry, Song, User
from app.db.models.types import utcnow
from app.schemas.dictionary import (
    BulkIn, BulkOut, DeckImportResult, EntryAdd, EntryList, EntryOut, EntryPatch, ExampleOut, ImportResult, Intervals, LanguageCount, RatedOut, RatingIn, ReviewFront,
    ReviewNext, ReviewSummary, ScheduleState, WordLookup,
)
from app.services.dictionary import anki, service, srs
from app.services.dictionary.service import sentence_key
from app.services.dictionary.lookup import Translator, Wiktionary

router = APIRouter(prefix="/api/dictionary", tags=["dictionary"], dependencies=[Depends(current_user)])


def entry_out(session: Session, entry: DictionaryEntry) -> EntryOut:
    songs = {s.id: s for s in session.query(Song).filter(Song.id.in_({e.song_id for e in entry.examples if e.song_id is not None})).all()} if entry.examples else {}
    examples = []
    seen: set[str] = set()
    for ex in entry.examples:
        if sentence_key(ex.sentence) in seen:
            continue  # entries saved before duplicates were refused
        seen.add(sentence_key(ex.sentence))
        song = songs.get(ex.song_id)
        ok = song is not None and not song.removed and song.available and song.file_path is not None and ex.audio_start is not None
        offset = song.lyrics_offset if song else 0.0
        examples.append(ExampleOut(
            id=ex.id, song_id=ex.song_id, song_title=song.title if song else "", sentence=ex.sentence, translation=ex.translation,
            audio_start=ex.audio_start + offset if ex.audio_start is not None else None,
            audio_end=ex.audio_end + offset if ex.audio_end is not None else None, playable=bool(ok),
        ))
    return EntryOut(
        id=entry.id, language=entry.language, surface=entry.surface, lemma=entry.lemma, article=entry.article,
        translation=entry.translation, translation_language=entry.translation_language, pos=entry.pos, zipf=entry.zipf, source=entry.source,
        meaning_edited=bool(entry.meaning_edited), enrich_status=entry.enrich_status,
        suspended=entry.suspended, has_audio=bool(entry.audio_file), added_at=entry.added_at, due_at=entry.due_at, interval_seconds=entry.interval_seconds,
        reps=entry.reps, lapses=entry.lapses, examples=examples,
    )


def _own(session: Session, entry_id: int, user: User) -> DictionaryEntry:
    entry = session.get(DictionaryEntry, entry_id)
    if entry is None or entry.user_id != user.id:
        raise AppError("word_not_found", "Word not found", 404)
    return entry


@router.get("", response_model=EntryList)
def list_entries(
    background: BackgroundTasks,
    status: str = Query("all", pattern="^(all|due|new|suspended)$"), language: str | None = None, q: str | None = None,
    limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
    session: Session = Depends(get_session), user: User = Depends(current_user),
    factory: sessionmaker = Depends(get_session_factory), translator: Translator = Depends(get_translator),
    wiktionary: Wiktionary = Depends(get_wiktionary),
):
    if offset == 0:
        service.requeue_failed(session, user.id)  # offline or busy earlier: tried again on its own, once an hour
    if offset == 0 and session.query(DictionaryEntry.id).filter_by(user_id=user.id, enrich_status="pending").first() is not None:
        background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id)  # e.g. after an update that redoes the lookups
    query = service.filtered(session, user, status, language, q)
    total = query.count()
    rows = query.order_by(DictionaryEntry.added_at.desc(), DictionaryEntry.id.desc()).offset(offset).limit(limit).all()
    f = service.facets(session, user, status, language, q)
    return EntryList(
        total=total, items=[entry_out(session, e) for e in rows],
        languages=[LanguageCount(code=c, count=n) for c, n in f["languages"]], status_counts=f["status"],
    )


class Scope:
    """The Dictionary page's filters, so a review can be limited to the words that page shows."""

    def __init__(self, status: str = Query("all", pattern="^(all|due|new|suspended)$"), language: str | None = Query(None, max_length=16),
                 q: str | None = Query(None, max_length=200)):
        self.status, self.language, self.q = status, language, q


@router.get("/export")
def export_deck(
    format: str = Query("apkg", pattern="^(apkg|txt)$"), schedule: bool = False, scope: Scope = Depends(),
    session: Session = Depends(get_session), user: User = Depends(current_user),
):
    """The words the page shows (its filters) as an Anki deck (.apkg) or a plain-text list that Anki's Import reads."""
    words = service.export_words(session, user, scope.status, scope.language, scope.q)
    if not words:
        raise AppError("nothing_to_export", "There are no words to export with these filters.", 422)
    stamp = utcnow().strftime("%Y-%m-%d")
    if format == "txt":
        return Response(anki.build_text(words), media_type="text/plain; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="chorus-dictionary-{stamp}.txt"'})
    data = anki.build_apkg(words, "Chorus dictionary", schedule, utcnow())
    return Response(data, media_type="application/octet-stream", headers={"Content-Disposition": f'attachment; filename="chorus-dictionary-{stamp}.apkg"'})


@router.post("/import-deck", response_model=DeckImportResult)
def import_deck(
    file: UploadFile, background: BackgroundTasks, language: str = Form(min_length=2, max_length=16), schedule: bool = Form(False),
    session: Session = Depends(get_session), user: User = Depends(current_user), factory: sessionmaker = Depends(get_session_factory),
    translator: Translator = Depends(get_translator), wiktionary: Wiktionary = Depends(get_wiktionary),
):
    """Words from an Anki deck (.apkg, the older format) or a plain-text / CSV list (front, back, tags), into the language chosen.
    The upload goes to a temporary file in chunks and the deck is unzipped from there, so a big deck never sits in memory."""
    name = (file.filename or "").lower()
    if not name.endswith(anki.IMPORT_EXTENSIONS):
        raise AppError("unsupported_file", "That file type is not supported. Choose an Anki deck (.apkg) or a text list (.txt, .csv, .tsv).", 422)
    fd, tmp = tempfile.mkstemp(suffix=".upload")
    try:
        size = 0
        with os.fdopen(fd, "wb") as out:
            while chunk := file.file.read(1 << 20):
                size += len(chunk)
                if size > anki.MAX_BYTES:
                    raise AppError("deck_too_big", "That file is too big to import (500 MB at most).", 413)
                out.write(chunk)
        with open(tmp, "rb") as f:
            is_zip = f.read(2) == b"PK"
        if is_zip or name.endswith(".apkg"):
            notes = anki.parse_apkg(tmp, Path(env.media_dir) / "dictionary-audio")
        else:
            with open(tmp, "rb") as f:
                raw = f.read()
            if b"\0" in raw[:8192]:
                raise AppError("unsupported_file", "That file is not a text list: it looks like a binary file.", 422)
            notes = anki.parse_text(raw.decode("utf-8-sig", errors="replace"))
    finally:
        os.unlink(tmp)
    if not notes:
        raise AppError("nothing_to_import", "No words found in that file.", 422)
    result = service.import_notes(session, user, notes, language, schedule, getattr(user, "translation_language", None))
    background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id)
    return DeckImportResult(**result)


@router.get("/lookup", response_model=WordLookup)
def lookup_word(
    language: str = Query(min_length=2, max_length=16), word: str = Query(min_length=1, max_length=100), song_id: int | None = None,
    line: str | None = Query(None, max_length=1000), session: Session = Depends(get_session), user: User = Depends(current_user),
    translator: Translator = Depends(get_translator), wiktionary: Wiktionary = Depends(get_wiktionary),
):
    """The word card of a word tapped in a game: headword, type, meaning, the sung line translated, and the card when the word is in already."""
    return WordLookup(**service.lookup_word(session, user, language, word, song_id, line, translator, wiktionary))


@router.post("/entries", response_model=EntryOut, status_code=201)
def add_entry(
    body: EntryAdd, background: BackgroundTasks, session: Session = Depends(get_session), user: User = Depends(current_user),
    factory: sessionmaker = Depends(get_session_factory), translator: Translator = Depends(get_translator),
    wiktionary: Wiktionary = Depends(get_wiktionary),
):
    """Add a word the user picked: tapped in a game (source tap, with the song and line as its example) or typed by hand (source manual). A word that
    is in already only gets the new example. Its article, type and meaning are filled in the background."""
    if body.song_id is not None and session.get(Song, body.song_id) is None:
        raise AppError("song_not_found", "Song not found", 404)
    try:
        entry, _ = service.add_word(session, user, body.language, body.word, body.source, body.song_id, body.line, body.translation, body.example)
    except ValueError:
        raise AppError("empty_word", "Type a word", 422)
    if entry.enrich_status == "pending":
        background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id)
    return entry_out(session, entry)


@router.get("/{entry_id}/audio")
def entry_audio(entry_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    entry = _own(session, entry_id, user)
    path = Path(env.media_dir) / "dictionary-audio" / (entry.audio_file or "")
    if not entry.audio_file or not path.is_file():
        raise AppError("no_audio", "This word has no recording", 404)
    return FileResponse(path, media_type=mimetypes.guess_type(path.name)[0] or "application/octet-stream")  # Range handled by Starlette


@router.post("/import-from-games", response_model=ImportResult)
def import_from_games(
    background: BackgroundTasks, session: Session = Depends(get_session), user: User = Depends(current_user),
    factory: sessionmaker = Depends(get_session_factory), translator: Translator = Depends(get_translator),
    wiktionary: Wiktionary = Depends(get_wiktionary),
):
    added, words = service.import_from_games(session, user)
    background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id)
    return ImportResult(added=added, words=words)


# review routes come before /{entry_id}
@router.get("/review/summary", response_model=ReviewSummary)
def review_summary(scope: Scope = Depends(), session: Session = Depends(get_session), user: User = Depends(current_user)):
    return ReviewSummary(**service.review_summary(session, user, None, scope.status, scope.language, scope.q))


@router.get("/review/next", response_model=ReviewNext)
def review_next(
    exclude: str = Query("", pattern=r"^(\d+(,\d+)*)?$", max_length=1000), scope: Scope = Depends(), session: Session = Depends(get_session), user: User = Depends(current_user),
):
    """The next card of a review session (`exclude`: ids of the cards it already showed; status / language / q: only the
    words the Dictionary page's filters show). It is the closest-to-due card even when its time has not come yet;
    no card means every word has been shown."""
    entry = service.next_card(session, user, [int(x) for x in exclude.split(",") if x], None, scope.status, scope.language, scope.q)
    card = ReviewFront(id=entry.id, word=entry.surface, language=entry.language, has_audio=bool(entry.audio_file),
                       intervals=Intervals(**srs.intervals(entry.interval_seconds))) if entry else None
    return ReviewNext(card=card, summary=ReviewSummary(**service.review_summary(session, user, None, scope.status, scope.language, scope.q)))


@router.post("/review/{entry_id}/answer", response_model=RatedOut)
def review_answer(entry_id: int, body: RatingIn, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Store how hard it was; the answer is the back of the card: article, translation and the sentences, plus the
    schedule the rating replaced (send it to `/undo` to take the rating back)."""
    entry = _own(session, entry_id, user)
    previous = service.rate(session, entry, body.rating)
    return RatedOut(**entry_out(session, entry).model_dump(), previous=ScheduleState(**previous))


@router.post("/review/{entry_id}/undo", response_model=EntryOut)
def review_undo(entry_id: int, body: ScheduleState, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Back: put the schedule from before the last rating back, so the card can be rated again."""
    entry = _own(session, entry_id, user)
    service.restore(session, entry, body.model_dump())
    return entry_out(session, entry)


@router.post("/bulk", response_model=BulkOut)
def bulk_action(
    body: BulkIn, background: BackgroundTasks, session: Session = Depends(get_session), user: User = Depends(current_user),
    factory: sessionmaker = Depends(get_session_factory), translator: Translator = Depends(get_translator),
    wiktionary: Wiktionary = Depends(get_wiktionary),
):
    """Select mode on the Dictionary page: one action on the ticked words, or on every word its filters show ("Select all")."""
    if body.ids is None and body.filter is None:
        raise AppError("nothing_selected", "Pick some words first.", 422)
    scope = body.filter.model_dump() if body.filter is not None else None
    changed, kept = service.bulk(session, user, body.action, body.ids, scope, body.exclude)
    if body.action == "refresh" and changed:
        background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id)  # one worker goes through every pending word
    return BulkOut(changed=changed, kept=kept)


@router.get("/{entry_id}", response_model=EntryOut)
def read_entry(entry_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    return entry_out(session, _own(session, entry_id, user))


@router.patch("/{entry_id}", response_model=EntryOut)
def patch_entry(entry_id: int, body: EntryPatch, session: Session = Depends(get_session), user: User = Depends(current_user)):
    entry = _own(session, entry_id, user)
    if body.suspended is not None:
        entry.suspended = body.suspended
    fields = {f: getattr(body, f) for f in service.EDITABLE if f in body.model_fields_set}
    service.edit_entry(session, entry, fields, user.translation_language)
    return entry_out(session, entry)


@router.delete("/{entry_id}")
def delete_entry(entry_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    session.delete(_own(session, entry_id, user))
    session.commit()
    return {"deleted": 1}


@router.post("/{entry_id}/refresh", response_model=EntryOut)
def refresh_entry(
    entry_id: int, background: BackgroundTasks, overwrite: bool = False, session: Session = Depends(get_session), user: User = Depends(current_user),
    factory: sessionmaker = Depends(get_session_factory), translator: Translator = Depends(get_translator),
    wiktionary: Wiktionary = Depends(get_wiktionary),
):
    """Look the word up again (after a failure, or to pick up a corrected Wiktionary entry). What the user wrote by hand is only replaced with
    `overwrite=true` (the page asks first)."""
    entry = _own(session, entry_id, user)
    if entry.meaning_edited:
        if not overwrite:
            raise AppError("meaning_edited", "This word has a meaning you wrote. Look up again and replace it?", 409)
        entry.meaning_edited = False
    entry.enrich_status = "pending"
    session.commit()
    background.add_task(service.enrich_pending, factory, translator, wiktionary, user.id, entry.id)
    return entry_out(session, entry)
