import { useCallback, useMemo, useRef, useState } from "react";
import { judge } from "../game/matching";
import type { QuestionResult } from "../game/results";
import { answeredIds, buildQuiz, syncQuestions } from "../game/state";
import type { SyncQuestion } from "../game/synchronization";
import { api } from "../services/api";
import type { Answer } from "../services/api";
import type { AnswerResultDto } from "../services/api";
import type { GameDto } from "../types/game";
import type { QuizQuestion } from "../types/question";

export type { QuestionResult } from "../game/results";

/** Typing with Wait for the right answer: after this many misses the word is shown and the game moves on (guide section 27). */
export const TYPING_TRIES = 4;

export interface Standing {
  points: number;
  streak: number;
  /** The multiplier the next correct answer would get (before any waiting decay). */
  multiplier: number;
  best: number;
}

/** What the last answer earned, for the "+25" pop. `id` changes with every answer. */
export interface Gain {
  id: number;
  points: number;
  ahead: boolean;
  multiplier: number;
  correct: boolean;
}

export interface UseGame {
  quiz: QuizQuestion[];
  /** Persisted + optimistic answers, by question id (wait for the right answer: without the missed questions still waiting for their word). */
  results: ReadonlyMap<number, QuestionResult>;
  /** Wait for the right answer: the options picked wrong so far, by question (only this visit's answers; choice games). */
  tries: ReadonlyMap<number, readonly number[]>;
  answeredSet: ReadonlySet<number>;
  syncQs: SyncQuestion[];
  synced: boolean;
  standing: Standing;
  gain: Gain | null;
  /** Number of right answers (for the finish message). */
  correct: number;
  total: number;
  finished: boolean;
  error: string | null;
  /**
   * Records the answer immediately (never waits for the network) and then confirms with the server. `onLocal` = the question is settled and
   * the game moves on (at once; with Wait for the right answer only once the right word is picked or typed). `onMissed` = a wrong answer while waiting.
   */
  answer: (questionId: number, answer: Answer, ctx: { position: number | null; waited: number }, onLocal: () => void, onMissed?: () => void) => void;
}

/**
 * Wait for the right answer (guide section 27): only the first answer is sent and scored. After a wrong one the question stays open for the
 * player (playback, focus, the lyric blank) until the right word is picked, or typed at least almost right (typing games: full or partial
 * match, judged on the device by the server's rules against the word the server returned); later answers score nothing and cost nothing.
 * Answers from before this visit are settled.
 */
export function useGame(game: GameDto, opts: { waitRight?: boolean } = {}): UseGame {
  const waitRight = !!opts.waitRight;
  const quiz = useMemo(() => buildQuiz(game), [game]);
  const [optimistic, setOptimistic] = useState<Map<number, QuestionResult>>(new Map());
  const [confirmed, setConfirmed] = useState<Map<number, AnswerResultDto>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [standing, setStanding] = useState<Standing>({
    points: game.progress.score, streak: game.progress.streak, multiplier: game.progress.multiplier, best: game.progress.best_multiplier,
  });
  const [gain, setGain] = useState<Gain | null>(null);
  const [found, setFound] = useState<ReadonlySet<number>>(new Set());
  const [tries, setTries] = useState<ReadonlyMap<number, readonly number[]>>(new Map());
  const sent = useRef(0);
  const misses = useRef(new Map<number, number>()); // typing, waiting: wrong words given for a question, the first one included
  const applied = useRef(0);

  const results = useMemo(() => {
    const m = new Map<number, QuestionResult>();
    for (const q of quiz) {
      if (q.answer) {
        const a = q.answer;
        m.set(q.id, {
          selectedOptionId: a.selected_option_id ?? 0, correct: a.correct, correctOptionId: a.correct_option_id ?? undefined, text: q.text ?? undefined,
          ...(a.match ? { typed: a.typed_text ?? undefined, match: a.match, word: a.word ?? q.word ?? undefined } : {}),
        });
      }
    }
    for (const [id, r] of optimistic) m.set(id, r);
    for (const [id, r] of confirmed) {
      const prev = m.get(id);
      m.set(id, {
        selectedOptionId: prev?.selectedOptionId ?? 0, correct: r.correct, correctOptionId: r.correct_option_id ?? undefined, text: r.text,
        ...(r.match ? { typed: prev?.typed, match: r.match, word: r.word ?? undefined } : {}),
      });
    }
    return m;
  }, [quiz, optimistic, confirmed]);

  // wait mode: this visit's answers count only once the server called them right (typing: at least almost right), or the word was found after a miss
  const unsettled = useMemo(() => {
    const ids = new Set<number>();
    if (!waitRight) return ids;
    for (const id of optimistic.keys()) if (!found.has(id) && !isHit(confirmed.get(id))) ids.add(id);
    return ids;
  }, [waitRight, optimistic, confirmed, found]);
  const missed = useMemo(() => new Set([...unsettled].filter((id) => confirmed.has(id))), [unsettled, confirmed]);
  const shown = useMemo(() => {
    if (missed.size === 0) return results;
    const m = new Map(results);
    for (const id of missed) m.delete(id);
    return m;
  }, [results, missed]);
  const answeredSet = useMemo(() => new Set([...answeredIds(quiz), ...optimistic.keys()].filter((id) => !unsettled.has(id))), [quiz, optimistic, unsettled]);
  const syncQs = useMemo(() => (game.synced ? syncQuestions(quiz) : []), [game.synced, quiz]);

  const answer = useCallback(
    (questionId: number, given: Answer, ctx: { position: number | null; waited: number }, onLocal: () => void, onMissed?: () => void) => {
      if (answeredSet.has(questionId)) return;
      if (waitRight && optimistic.has(questionId)) {
        // an answer after a wrong one (never sent: it scores nothing); ignored while the first one is still being judged
        const r = confirmed.get(questionId);
        if (!r || isHit(r)) return;
        if ("text" in given) {
          const n = (misses.current.get(questionId) ?? 1) + 1;
          const hit = judge(given.text, r.word ?? "") !== "none";
          if (!hit) misses.current.set(questionId, n);
          if (hit || n >= TYPING_TRIES) { // out of tries: the word is revealed (it counts as the wrong first answer) and the game goes on
            setFound((f) => new Set(f).add(questionId));
            onLocal();
          } else onMissed?.();
          return;
        }
        if (tries.get(questionId)?.includes(given.optionId)) return;
        if (given.optionId === r.correct_option_id) {
          setFound((f) => new Set(f).add(questionId));
          onLocal();
        } else {
          setTries((m) => new Map(m).set(questionId, [...(m.get(questionId) ?? []), given.optionId]));
          onMissed?.();
        }
        return;
      }
      setOptimistic((m) => new Map(m).set(questionId, "optionId" in given ? { selectedOptionId: given.optionId } : { selectedOptionId: 0, typed: given.text }));
      if (waitRight) { if ("optionId" in given) setTries((m) => new Map(m).set(questionId, [given.optionId])); }
      else onLocal(); // tells the playback controller right away: the fade-in must not wait for the server
      const seq = ++sent.current;
      api.answer(game.public_id, questionId, given, ctx.position, ctx.waited).then(
        (r) => {
          setConfirmed((m) => new Map(m).set(questionId, r));
          if (waitRight) { if (isHit(r)) onLocal(); else if (!r.already_answered) onMissed?.(); }
          if (r.already_answered) return;
          setGain({ id: seq, points: r.points, ahead: r.ahead, multiplier: r.multiplier, correct: r.points > 0 });
          if (seq > applied.current) {
            applied.current = seq; // answers can be confirmed out of order: the newest one describes the game
            setStanding((s) => ({ points: r.score, streak: r.streak, multiplier: r.next_multiplier, best: Math.max(s.best, r.next_multiplier) }));
          }
        },
        (e: Error) => setError(e.message),
      );
    },
    [answeredSet, game.public_id, waitRight, optimistic, confirmed, tries],
  );

  const correct = [...results.values()].filter((r) => r.correct).length;
  return {
    quiz, results: shown, tries, answeredSet, syncQs, synced: game.synced, standing, gain, correct, total: quiz.length,
    finished: quiz.length > 0 && answeredSet.size >= quiz.length, error, answer,
  };
}

/** Wait for the right answer: does this verdict let the game move on? Multiple choice: the right word. Typing: a full or partial match. */
function isHit(r: AnswerResultDto | undefined): boolean {
  if (!r) return false;
  return r.match ? r.match !== "none" : r.correct;
}
