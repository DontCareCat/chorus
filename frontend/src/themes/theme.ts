/* The theme model (design guide section 29): 8 colours (+ optional Lines) and a few effects; every other token is worked out from them. */
import { contrast, hexFromOklch, mix, oklchOf } from "./color";

export const COLOR_KEYS = ["bg", "surface", "text", "fill", "accent", "correct", "almost", "wrong"] as const;
export type ColorKey = (typeof COLOR_KEYS)[number] | "line";
export type Colors = Record<(typeof COLOR_KEYS)[number], string> & { line?: string | null };

export type BorderFx = "none" | "rgb" | "glow" | "shine";
export type BackgroundFx = "none" | "stars" | "drift";
/** How fast the effects move, 0 (slowest) to 100. Themes from before the slider say "calm" or "lively" (see speedOf). */
export type Speed = number;
export type PlayerStyle = "floating" | "docked";
export type FxPlace = "cards" | "bars" | "focus";
export const BORDERS: readonly BorderFx[] = ["none", "rgb", "glow", "shine"];
export const BACKGROUNDS: readonly BackgroundFx[] = ["none", "stars", "drift"];
export const PLACES: readonly FxPlace[] = ["cards", "bars", "focus"];
export interface Effects { border: BorderFx; background: BackgroundFx; speed: Speed; on: FxPlace[]; player: PlayerStyle }
export type Base = "light" | "dark";

/** What a person's theme stores (the database, the file and the code carry exactly this). */
export interface ThemeData { name: string; base: Base; colors: Colors; effects: Effects }
export interface Theme extends ThemeData {
  /** `dark` | `light` | `hc` | `preset:<id>` | `custom:<uuid>` */
  id: string;
  group: "builtin" | "preset" | "custom";
  blurb?: string;
  /** hand-set token values of a built-in theme, used while its Lines colour is Auto */
  tokens?: Record<string, string>;
}

export const MAX_NAME = 40;
export const MAX_THEMES = 50;

export const noEffects = (): Effects => ({ border: "none", background: "none", speed: CALM, on: [...PLACES], player: "floating" });

export const CALM = 25;
export const LIVELY = 75;
export const speedOf = (v: unknown): number => (v === "lively" ? LIVELY : typeof v === "number" && Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(v))) : CALM);
const DURATIONS = { rgb: 6, glow: 2.4, shine: 4.5, twinkle: 3.6, drift: 22 }; // seconds at CALM
/** The effect durations at a speed, as the custom properties themes.css reads: LIVELY is 2.3 times as fast as CALM. */
export function speedVars(speed: Speed): Record<string, string> {
  const f = 2.3 ** ((CALM - speed) / (LIVELY - CALM));
  return Object.fromEntries(Object.entries(DURATIONS).map(([k, s]) => [`--fxd-${k}`, `${Math.round(s * f * 100) / 100}s`]));
}

/** Every guide token of a theme (plan §4). A built-in theme carries its exact guide values. */
export function tokens(t: Pick<Theme, "base" | "colors" | "tokens">): Record<string, string> {
  const c = t.colors, dark = t.base === "dark";
  const line = c.line || mix(c.bg, c.text, dark ? 0.15 : 0.11);
  const onFill = contrast(c.fill, "#1c1b18") >= contrast(c.fill, "#faf9f5") ? "#1c1b18" : "#faf9f5";
  const fo = oklchOf(c.fill);
  const out: Record<string, string> = {
    bg: c.bg, surface: c.surface, "surface-2": mix(c.surface, c.text, dark ? 0.045 : 0.065), raised: mix(c.surface, c.text, dark ? 0.055 : 0.085),
    line, "line-strong": c.line ? mix(c.line, c.text, 0.25) : mix(c.bg, c.text, dark ? 0.3 : 0.26),
    text: c.text, "text-2": mix(c.text, c.bg, 0.25), "text-3": mix(c.text, c.bg, 0.4), "text-4": mix(c.text, c.bg, 0.63),
    fill: c.fill, "fill-hover": hexFromOklch([Math.min(0.98, Math.max(0.05, fo[0] + (fo[0] > 0.6 ? -0.04 : 0.05))), fo[1], fo[2]]), "on-fill": onFill,
    accent: c.accent, correct: c.correct, almost: c.almost, wrong: c.wrong,
    "fill-soft": mix(c.surface, c.fill, dark ? 0.24 : 0.38), "disabled-bg": mix(c.surface, c.text, 0.06), "disabled-fg": mix(c.text, c.bg, 0.55),
    warn: dark ? hexFromOklch([0.85, 0.16, 90]) : hexFromOklch([0.76, 0.16, 80]), sung: mix(c.accent, line, 0.5), bw: "1px",
  };
  if (t.tokens && !c.line) Object.assign(out, t.tokens);
  if (t.tokens?.bw) out.bw = t.tokens.bw;
  return out;
}

/** The tokens as inline custom properties (`--bg: …`). */
export const varsOf = (tk: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(tk).map(([k, v]) => [`--${k}`, v]));
export const cssBlock = (selector: string, tk: Record<string, string>): string => `${selector}{${Object.entries(tk).map(([k, v]) => `--${k}:${v}`).join(";")}}`;

/* ---------- readability ---------- */
export type Grade = "ok" | "warn" | "bad";
export type GradeWord = "veryClear" | "clear" | "soft" | "visible" | "faint" | "low" | "hardRead" | "hardSee";
/** The word and tone of a contrast ratio. `need`: 4.5 for text, 3 for marks, under 3 for lines (plan §8). */
export function grade(r: number, need: number): { tone: Grade; word: GradeWord; ratio: string } {
  const ratio = r.toFixed(1);
  const g = (tone: Grade, word: GradeWord) => ({ tone, word, ratio });
  if (need < 3) return r >= 3 ? g("ok", "clear") : r >= 1.8 ? g("ok", "soft") : g("warn", "hardSee");
  if (need >= 4.5) return r >= 7 ? g("ok", "veryClear") : r >= 4.5 ? g("ok", "clear") : r >= 3 ? g("warn", "low") : g("bad", "hardRead");
  return r >= 4.5 ? g("ok", "clear") : r >= 3 ? g("ok", "visible") : r >= 2 ? g("warn", "faint") : g("bad", "hardSee");
}

/** The colour rows of the editor and what each is read against. */
export interface Element { key: ColorKey; against: "text" | "bg" | "on-fill"; need: number; auto?: boolean }
export const ELEMENTS: readonly Element[] = [
  { key: "bg", against: "text", need: 4.5 },
  { key: "surface", against: "text", need: 4.5 },
  { key: "text", against: "bg", need: 4.5 },
  { key: "fill", against: "on-fill", need: 4.5 },
  { key: "accent", against: "bg", need: 3 },
  { key: "correct", against: "bg", need: 3 },
  { key: "almost", against: "bg", need: 3 },
  { key: "wrong", against: "bg", need: 3 },
  { key: "line", against: "bg", need: 1.8, auto: true },
];
export function readability(t: Pick<Theme, "base" | "colors" | "tokens">, el: Element): ReturnType<typeof grade> {
  const tk = tokens(t);
  const own = el.key === "line" ? tk["line-strong"]! : t.colors[el.key]!;
  return grade(contrast(own, tk[el.against]!), el.need);
}

/* ---------- the file and the code ---------- */
export const CODE_PREFIX = "CHORUS-THEME-1:";
export const FILE_EXT = ".chorus-theme";
export const MAX_FILE = 8 * 1024;
export type ThemeError = "notCode" | "damaged" | "newer";

const HEX = /^#[0-9a-f]{6}$/;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

/** A clean copy with only the known fields, every value checked (nothing from outside ever reaches CSS as text). Null: not a theme. */
export function parseTheme(raw: unknown): { theme: ThemeData } | { error: ThemeError } {
  const o = raw as { format?: unknown; version?: unknown; name?: unknown; base?: unknown; colors?: Record<string, unknown>; effects?: Record<string, unknown> } | null;
  if (!o || typeof o !== "object" || o.format !== "chorus-theme") return { error: "notCode" };
  if (typeof o.version !== "number") return { error: "damaged" };
  if (o.version > 1) return { error: "newer" };
  const colors = {} as Colors;
  for (const k of COLOR_KEYS) {
    const v = typeof o.colors?.[k] === "string" ? (o.colors[k] as string).toLowerCase() : "";
    if (!HEX.test(v)) return { error: "damaged" };
    colors[k] = v;
  }
  const line = typeof o.colors?.line === "string" ? (o.colors.line as string).toLowerCase() : "";
  if (HEX.test(line)) colors.line = line;
  const e = o.effects ?? {};
  const pick = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
  return {
    theme: {
      name: (typeof o.name === "string" ? o.name.trim() : "").slice(0, MAX_NAME) || "Imported theme",
      base: o.base === "light" ? "light" : "dark",
      colors,
      effects: {
        border: pick(e.border, BORDERS, "none"), background: pick(e.background, BACKGROUNDS, "none"), speed: speedOf(e.speed), player: e.player === "docked" ? "docked" : "floating",
        on: Array.isArray(e.on) ? PLACES.filter((p) => (e.on as unknown[]).includes(p)) : [...PLACES],
      },
    },
  };
}

/** The document of a theme, as written to a file. */
export function themeDocument(t: ThemeData): object {
  const colors: Record<string, string | null> = Object.fromEntries(COLOR_KEYS.map((k) => [k, t.colors[k]]));
  colors.line = t.colors.line || null;
  return { format: "chorus-theme", version: 1, name: t.name, base: t.base, colors, effects: { border: t.effects.border, background: t.effects.background, speed: t.effects.speed, on: t.effects.on, player: t.effects.player } };
}
export const themeFile = (t: ThemeData): string => JSON.stringify(themeDocument(t), null, 1);
export const fileName = (name: string): string => `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "theme"}${FILE_EXT}`;

export function encodeTheme(t: ThemeData): string {
  const bytes = new TextEncoder().encode(JSON.stringify(themeDocument(t)));
  const bin = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  return CODE_PREFIX + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A theme code, or the contents of a .chorus-theme file. */
export function readThemeText(text: string): { theme: ThemeData } | { error: ThemeError } {
  const s = text.trim();
  if (s.length > MAX_FILE * 2) return { error: "damaged" };
  let json = s;
  if (!s.startsWith("{")) {
    const compact = s.replace(/\s+/g, "");
    if (!compact.startsWith(CODE_PREFIX)) return { error: "notCode" };
    const body = compact.slice(CODE_PREFIX.length);
    if (!/^[A-Za-z0-9_-]+$/.test(body)) return { error: "damaged" };
    try {
      let b = body.replace(/-/g, "+").replace(/_/g, "/");
      while (b.length % 4) b += "=";
      json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
    } catch {
      return { error: "damaged" };
    }
  }
  let doc: unknown;
  try {
    doc = JSON.parse(json);
  } catch {
    return { error: "damaged" };
  }
  return parseTheme(doc);
}

/** "Name", "Name (2)", … : the first not taken. */
export function freeName(name: string, taken: readonly string[]): string {
  const has = new Set(taken.map((n) => n.toLowerCase()));
  if (!has.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const tail = ` (${i})`;
    const next = name.slice(0, MAX_NAME - tail.length).trimEnd() + tail;
    if (!has.has(next.toLowerCase())) return next;
  }
}
