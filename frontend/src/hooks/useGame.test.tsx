// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GameDto, QuestionDto } from "../types/game";

const answerApi = vi.fn();
vi.mock("../services/api", () => ({ api: { answer: (...a: unknown[]) => answerApi(...a) } }));
const { useGame } = await import("./useGame");

const q = (id: number, answer: QuestionDto["answer"] = null): QuestionDto => ({
  id, line_id: id, blank_index: 0, sequence: id, audio_start: id * 10, audio_end: id * 10 + 5, recovery_start: id * 10, question_text: "", text: null,
  options: [1, 2, 3, 4].map((k) => ({ id: id * 10 + k, text: `w${id}${k}` })), answer,
});
const game = (questions: QuestionDto[], mode: "choice" | "typing" = "choice") => ({
  public_id: "g", song_id: 1, song_title: "", song_artist: "", song_duration: 100, sample_rate: null, language: "de", difficulty: "medium", mode, synced: true,
  lyrics_offset: 0, started_at: "", finished_at: null, progress: { answered: 0, total: questions.length, score: 0, correct: 0, streak: 0, multiplier: 1, best_multiplier: 1 },
  questions, lines: [],
}) as unknown as GameDto;
const result = (correct: boolean, right: number) => ({ correct, correct_option_id: right, text: "", score: 0, points: correct ? 10 : 0, ahead: false, multiplier: 1, streak: correct ? 1 : 0, next_multiplier: 1, already_answered: false, finished: false });
const ctx = { position: 1, waited: 0 };

describe("useGame: wait for the right answer", () => {
  beforeEach(() => answerApi.mockReset());

  it("a wrong first pick is scored, keeps the question open and only the right word settles it; later picks are never sent", async () => {
    answerApi.mockResolvedValue(result(false, 12));
    const g = renderHook(({ wait }) => useGame(game([q(1), q(2)]), { waitRight: wait }), { initialProps: { wait: true } });
    const onLocal = vi.fn(), onMissed = vi.fn();
    await act(async () => { g.result.current.answer(1, { optionId: 11 }, ctx, onLocal, onMissed); });
    expect(answerApi).toHaveBeenCalledTimes(1);
    expect(onLocal).not.toHaveBeenCalled();
    expect(onMissed).toHaveBeenCalledTimes(1);
    expect(g.result.current.answeredSet.has(1)).toBe(false); // the song still waits for it
    expect(g.result.current.results.has(1)).toBe(false); // the blank stays open, the right word is not shown
    expect(g.result.current.tries.get(1)).toEqual([11]);
    await act(async () => { g.result.current.answer(1, { optionId: 13 }, ctx, onLocal, onMissed); });
    expect(g.result.current.tries.get(1)).toEqual([11, 13]);
    expect(onMissed).toHaveBeenCalledTimes(2);
    await act(async () => { g.result.current.answer(1, { optionId: 12 }, ctx, onLocal, onMissed); });
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(answerApi).toHaveBeenCalledTimes(1); // retries never reach the server: they score nothing and cost nothing
    expect(g.result.current.answeredSet.has(1)).toBe(true);
    expect(g.result.current.results.get(1)?.correct).toBe(false); // it counts as missed
    expect(g.result.current.correct).toBe(0);
  });

  it("a right first pick settles once the server agrees", async () => {
    answerApi.mockResolvedValue(result(true, 11));
    const g = renderHook(() => useGame(game([q(1)]), { waitRight: true }));
    const onLocal = vi.fn();
    await act(async () => { g.result.current.answer(1, { optionId: 11 }, ctx, onLocal); });
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(g.result.current.answeredSet.has(1)).toBe(true);
    expect(g.result.current.finished).toBe(true);
  });

  it("answers from before this visit are settled, and the switch off keeps the old flow", async () => {
    const before = renderHook(() => useGame(game([q(1, { selected_option_id: 11, correct: false, correct_option_id: 12 } as QuestionDto["answer"])]), { waitRight: true }));
    expect(before.result.current.answeredSet.has(1)).toBe(true);
    answerApi.mockResolvedValue(result(false, 22));
    const off = renderHook(() => useGame(game([q(2)]), { waitRight: false }));
    const onLocal = vi.fn();
    await act(async () => { off.result.current.answer(2, { optionId: 21 }, ctx, onLocal); });
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(off.result.current.answeredSet.has(2)).toBe(true);
  });

  it("typing: a wrong first answer keeps the question; a retry at least almost right settles it on the device, never sent", async () => {
    answerApi.mockResolvedValue({ ...result(false, 0), correct_option_id: null, match: "none", word: "Wohnung" });
    const g = renderHook(() => useGame(game([q(1)], "typing"), { waitRight: true }));
    const onLocal = vi.fn(), onMissed = vi.fn();
    await act(async () => { g.result.current.answer(1, { text: "Haus" }, ctx, onLocal, onMissed); });
    expect(onLocal).not.toHaveBeenCalled();
    expect(onMissed).toHaveBeenCalledTimes(1);
    expect(g.result.current.answeredSet.has(1)).toBe(false);
    expect(g.result.current.results.has(1)).toBe(false); // the field unlocks, the word is not shown
    await act(async () => { g.result.current.answer(1, { text: "Woh" }, ctx, onLocal, onMissed); }); // too little of the word
    expect(onMissed).toHaveBeenCalledTimes(2);
    await act(async () => { g.result.current.answer(1, { text: "Wonung" }, ctx, onLocal, onMissed); }); // a typo: almost right is enough
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(answerApi).toHaveBeenCalledTimes(1);
    expect(g.result.current.answeredSet.has(1)).toBe(true);
    expect(g.result.current.results.get(1)?.correct).toBe(false); // still the first answer's verdict: missed
    expect(g.result.current.results.get(1)?.typed).toBe("Haus");
  });

  it("typing: a partial first answer moves on at once (almost right is found)", async () => {
    answerApi.mockResolvedValue({ ...result(false, 0), correct_option_id: null, points: 5, match: "partial", word: "Wohnung" });
    const g = renderHook(() => useGame(game([q(1)], "typing"), { waitRight: true }));
    const onLocal = vi.fn(), onMissed = vi.fn();
    await act(async () => { g.result.current.answer(1, { text: "Wonung" }, ctx, onLocal, onMissed); });
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(onMissed).not.toHaveBeenCalled();
    expect(g.result.current.answeredSet.has(1)).toBe(true);
    expect(g.result.current.results.get(1)?.match).toBe("partial");
  });

  it("typing with the switch off: the old flow", async () => {
    answerApi.mockResolvedValue({ ...result(false, 0), match: "none", word: "x" });
    const g = renderHook(() => useGame(game([q(1)], "typing"), { waitRight: false }));
    const onLocal = vi.fn();
    await act(async () => { g.result.current.answer(1, { text: "y" }, ctx, onLocal); });
    expect(onLocal).toHaveBeenCalledTimes(1);
    expect(g.result.current.answeredSet.has(1)).toBe(true);
  });
});
