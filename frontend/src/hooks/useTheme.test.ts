// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../services/api";
import { KEYS, createTheme, deleteTheme, resetThemes, setFx, setMatch, startThemes, pickTheme } from "./useTheme";
import { PRESETS } from "../themes/presets";

const html = () => document.documentElement.dataset;
const css = () => document.getElementById("theme-vars")?.textContent ?? "";
let dark = false;

describe("the theme store", () => {
  beforeEach(() => {
    localStorage.clear();
    dark = false;
    window.matchMedia = ((q: string) => ({ matches: q.includes("color-scheme") && dark, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    resetThemes();
  });

  it("follows the system until a theme is picked, and remembers the pick", () => {
    dark = true;
    startThemes();
    expect(html().theme).toBe("dark");
    expect(localStorage.getItem(KEYS.theme)).toBeNull();
    setMatch(false);
    pickTheme("light");
    expect(html().theme).toBe("light");
    expect(css()).toBe("");
    resetThemes();
    startThemes();
    expect(html().theme).toBe("light");
  });

  it("keeps the Light or Dark chosen before themes existed", () => {
    localStorage.setItem(KEYS.theme, "light");
    dark = true;
    startThemes();
    expect(html().theme).toBe("light");
  });

  it("applies a preset with its tokens and effects, and Undo goes back", () => {
    localStorage.setItem(KEYS.theme, "dark");
    startThemes();
    const undo = pickTheme("preset:gamenight");
    expect(html()).toMatchObject({ themeId: "preset:gamenight", fxb: "rgb", player: "floating" });
    expect(document.documentElement.style.getPropertyValue("--fxd-rgb")).toBe("2.61s");
    expect(css()).toContain("--fill:#ff5dd9");
    setFx(false);
    expect(html().fxb).toBeUndefined();
    setFx(true);
    undo();
    expect(html().themeId).toBe("dark");
    expect(css()).toBe("");
  });

  it("with Match the system on, a pick sets the side that is showing", () => {
    dark = true;
    startThemes();
    pickTheme("preset:starry");
    expect(localStorage.getItem(KEYS.night)).toBe("preset:starry");
    expect(localStorage.getItem(KEYS.theme)).toBe("light");
  });

  it("falls back when the theme in use is deleted", async () => {
    const data = { name: "Mine", base: "dark" as const, colors: PRESETS[0]!.colors, effects: PRESETS[0]!.effects };
    vi.spyOn(api, "createTheme").mockResolvedValue({ id: "u1", ...data });
    vi.spyOn(api, "deleteTheme").mockResolvedValue(null);
    localStorage.setItem(KEYS.theme, "light");
    startThemes();
    const t = await createTheme(data);
    pickTheme(t.id);
    expect(html().themeId).toBe("custom:u1");
    await deleteTheme(t.id);
    expect(html().themeId).toBe("dark");
  });
});
