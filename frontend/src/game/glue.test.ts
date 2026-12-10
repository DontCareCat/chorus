import { describe, expect, it } from "vitest";
import { glueGroups, tieMarks } from "./glue";
import type { AtomKind } from "./glue";

const atoms = (...a: [AtomKind, string?][]) => a.map(([kind, text]) => ({ kind, text }));

describe("glueGroups", () => {
  it("holds the marks around a gap", () => {
    expect(glueGroups(atoms(["word", "say"], ["space", " "], ["mark", "«"], ["box"], ["mark", "»,"], ["space", " "], ["word", "he"])))
      .toEqual([[0], [1], [2, 3, 4], [5], [6]]);
  });
  it("leaves an opening mark to the word after it", () => {
    expect(glueGroups(atoms(["box"], ["mark", "("], ["word", "yes"]))).toEqual([[0], [1], [2]]);
  });
});

describe("tieMarks", () => {
  it("ties a spaced mark to the word before it", () => {
    expect(tieMarks("où ça ?")).toBe("où ça ?");
    expect(tieMarks("a — b")).toBe("a — b");
  });
  it("leaves opening marks and words alone", () => {
    expect(tieMarks("he said (")).toBe("he said (");
    expect(tieMarks("one two")).toBe("one two");
  });
});
