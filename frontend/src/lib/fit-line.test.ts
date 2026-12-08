import { describe, expect, it } from "vitest";
import { FIT_MIN, fitLine } from "./fit-line";

// a monospace word: 0.5em per letter
const word = (letters: number) => (size: number) => letters * size * 0.5;

describe("fitLine", () => {
  it("keeps the CSS size when the word fits", () => {
    expect(fitLine(18, 150, word(10))).toEqual({ size: 18, wrap: false });
  });
  it("shrinks a word that is a little too wide until it fits on one line", () => {
    const r = fitLine(26, 120, word(10)); // 130 px at 26
    expect(r.wrap).toBe(false);
    expect(word(10)(r.size)).toBeLessThanOrEqual(120.5);
    expect(r.size).toBeGreaterThanOrEqual(23.5);
  });
  it("never goes below the minimum, and then says it must wrap", () => {
    const r = fitLine(18, 60, word(20));
    expect(r.size).toBeCloseTo(18 * FIT_MIN);
    expect(r.wrap).toBe(true);
  });
  it("steps in half pixels", () => {
    const r = fitLine(20, 97, word(10));
    expect((r.size * 2) % 1).toBe(0);
  });
});
