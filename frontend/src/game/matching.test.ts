// Ported from backend tests/test_matching.py: the device must judge retries exactly as the server judges the first answer.
import { describe, expect, it } from "vitest";
import { editDistance, judge, normalize } from "./matching";

describe("matching (same rules as matching.py)", () => {
  it.each([
    ["Arbeit", "Arbeit", "full"], ["arbeit", "Arbeit", "full"], ["  ARBEIT ", "arbeit", "full"], ["ubung", "Übung", "full"], ["Übung", "ubung", "full"],
    ["cafe", "café", "full"], ["don't", "dont", "full"], ["ich-bin", "ichbin", "full"], ["straße", "STRASSE", "full"],
    ["Arbiet", "Arbeit", "partial"], ["Arbet", "Arbeit", "partial"], ["Arbeitt", "Arbeit", "partial"], ["Arbeot", "Arbeit", "partial"], ["Hous", "Haus", "partial"],
    ["Wohnnug", "Wohnung", "partial"], ["Wonung", "Wohnung", "partial"], ["Wohnng", "Wohnung", "partial"],
    ["Wohnu", "Wohnung", "partial"], ["Bahnh", "Bahnhof", "partial"], ["gehst", "geh", "partial"], ["Arbeiten", "Arbeit", "partial"],
    ["Schule", "Arbeit", "none"], ["Wo", "Wohnung", "none"], ["Woh", "Wohnung", "none"], ["Haus", "Maus", "partial"], ["Haus", "Baum", "none"],
    ["", "Arbeit", "none"], ["   ", "Arbeit", "none"], ["!!!", "Arbeit", "none"], ["ab", "ob", "none"],
    ["Wohnungsbau", "Wohnung", "partial"], ["Wohnungsbaugesellschaft", "Wohnung", "partial"],
    ["ich", "ihr", "none"], ["ic", "ich", "partial"], ["i", "ich", "none"], ["", "", "none"],
    ["прекрасне", "прекрасне", "full"], ["прекрасно", "прекрасне", "partial"], ["серце", "вогонь", "none"],
  ])("judge(%s, %s) = %s", (typed, word, expected) => expect(judge(typed, word)).toBe(expected));

  it("normalises and measures distance", () => {
    expect(normalize("Ärger-Mäßig!")).toBe("argermassig");
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("abc", "acb")).toBe(1);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("kitten", "sitting")).toBe(3);
  });
});
