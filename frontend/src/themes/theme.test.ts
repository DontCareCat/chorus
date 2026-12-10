import { describe, expect, it } from "vitest";
import { contrast, oklchOf } from "./color";
import { BUILTIN, PRESETS } from "./presets";
import { CALM, CODE_PREFIX, LIVELY, speedVars, encodeTheme, fileName, freeName, grade, readThemeText, themeFile, tokens } from "./theme";
import type { ThemeData } from "./theme";

const dark = BUILTIN[0]!;
const mine: ThemeData = { name: "Evening ü", base: "dark", colors: { ...dark.colors, line: "#333333" }, effects: { border: "rgb", background: "stars", speed: 60, on: ["cards"], player: "docked" } };

describe("speed and player of an older theme", () => {
  it("reads calm and lively as places on the slider, and floats the player", () => {
    const old = { format: "chorus-theme", version: 1, name: "Old", base: "dark", colors: { ...dark.colors, line: null }, effects: { border: "rgb", background: "none", speed: "lively", on: ["bars"] } };
    expect(readThemeText(JSON.stringify(old))).toMatchObject({ theme: { effects: { speed: 75, player: "floating" } } });
  });
  it("a faster speed means shorter durations", () => {
    expect(speedVars(CALM)["--fxd-rgb"]).toBe("6s");
    expect(speedVars(LIVELY)["--fxd-rgb"]).toBe("2.61s");
    expect(parseFloat(speedVars(100)["--fxd-rgb"]!)).toBeLessThan(2);
  });
});

describe("tokens", () => {
  it("keeps a built-in theme's hand-set values", () => {
    expect(tokens(dark)["on-fill"]).toBe(dark.tokens!["on-fill"]);
    expect(tokens(BUILTIN[2]!).bw).toBe("2px");
  });
  it("works the rest out close to the hand-set ones", () => {
    for (const t of BUILTIN.slice(0, 2)) {
      const made = tokens({ base: t.base, colors: t.colors });
      for (const k of ["surface-2", "line", "line-strong", "text-2", "text-3"]) {
        expect(Math.abs(oklchOf(made[k]!)[0] - oklchOf(t.tokens![k]!)[0])).toBeLessThan(0.06);
      }
    }
  });
  it("keeps text readable in every theme that comes with the app", () => {
    for (const t of [...BUILTIN, ...PRESETS]) {
      const tk = tokens(t);
      expect(contrast(tk.text!, tk.bg!), t.id).toBeGreaterThanOrEqual(7);
      expect(contrast(tk["on-fill"]!, tk.fill!), t.id).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("grades by what the colour is for", () => {
    expect(grade(3.2, 4.5)).toMatchObject({ tone: "warn", word: "low" });
    expect(grade(3.2, 3)).toMatchObject({ tone: "ok", word: "visible" });
    expect(grade(2, 1.8)).toMatchObject({ tone: "ok", word: "soft" });
  });
});

describe("file and code", () => {
  it("round-trips through the code and the file", () => {
    const code = encodeTheme(mine);
    expect(code.startsWith(CODE_PREFIX)).toBe(true);
    expect(readThemeText(`  ${code}\n`)).toEqual({ theme: mine });
    expect(readThemeText(themeFile(mine))).toEqual({ theme: mine });
  });
  it("says what is wrong", () => {
    expect(readThemeText("hello")).toEqual({ error: "notCode" });
    expect(readThemeText(`${CODE_PREFIX}@@@`)).toEqual({ error: "damaged" });
    expect(readThemeText(encodeTheme(mine).slice(0, -12))).toEqual({ error: "damaged" });
    expect(readThemeText(themeFile(mine).replace('"version": 1', '"version": 2'))).toEqual({ error: "newer" });
    expect(readThemeText(themeFile(mine).replace(dark.colors.bg, "red;}x{"))).toEqual({ error: "damaged" });
  });
  it("names files and copies safely", () => {
    expect(fileName("a/b:c")).toBe("a_b_c.chorus-theme");
    expect(freeName("Dark", ["dark", "Dark (2)"])).toBe("Dark (3)");
    expect(freeName("x".repeat(40), ["x".repeat(40)])).toHaveLength(40);
  });
});
