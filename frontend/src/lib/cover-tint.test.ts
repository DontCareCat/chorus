import { describe, expect, it } from "vitest";
import { dominantTint } from "./cover-tint";

const px = (...runs: [number, [number, number, number]][]) => runs.flatMap(([n, [r, g, b]]) => Array.from({ length: n }, () => [r, g, b, 255]).flat());

describe("dominantTint", () => {
  it("takes the widespread colour, not the black around it", () => {
    const t = dominantTint(px([600, [5, 5, 5]], [300, [20, 60, 200]], [60, [200, 30, 30]]));
    expect(t.h).toBeGreaterThan(250);
    expect(t.h).toBeLessThan(280);
    expect(t.c).toBeGreaterThan(0.1);
  });
  it("calls a black and white cover grey", () => {
    expect(dominantTint(px([500, [0, 0, 0]], [500, [250, 250, 250]], [10, [200, 30, 30]]))).toEqual({ h: 0, c: 0 });
  });
});
