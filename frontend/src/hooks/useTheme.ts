/* The theme in use (design guide section 29). One store for the whole app: it puts the theme on <html>, keeps the person's own themes
   (a copy in localStorage so the first frame and an offline phone have them) and follows the system's light/dark and reduced motion.
   Which theme is in use stays on this device; the themes themselves sync (services/api themes). */
import { useSyncExternalStore } from "react";
import { api } from "../services/api";
import type { ThemeDto } from "../services/api";
import { BUILTIN, PRESETS } from "../themes/presets";
import { cssBlock, isHex, speedOf, speedVars, tokens } from "../themes/theme";
import type { PlayerStyle, Theme, ThemeData } from "../themes/theme";

export const KEYS = { theme: "chorus-theme", night: "chorus-theme-night", fx: "chorus-fx", player: "chorus-player", cache: "chorus-themes-cache", paint: "chorus-theme-paint" } as const;

export interface ThemeState {
  /** the person's choice; with Match the system, `day` and `night` are the two */
  match: boolean;
  day: string;
  night: string;
  fx: boolean;
  /** the game's player bar: this device's choice, whatever the theme */
  player: PlayerStyle;
  /** why this device keeps the moving effects still, if it does */
  paused: "motion" | "power" | null;
  custom: Theme[];
  /** the theme shown now */
  theme: Theme;
}

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const write = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* blocked storage: the choice lasts for this visit */ }
};

const media = (q: string): boolean => (typeof window !== "undefined" && window.matchMedia?.(q).matches) || false;
const systemDark = () => media("(prefers-color-scheme: dark)");
const reducedMotion = () => media("(prefers-reduced-motion: reduce)");
let powerSave = false;

export const customId = (uuid: string) => `custom:${uuid}`;
export const uuidOf = (id: string) => id.replace(/^custom:/, "");
const fromDto = (d: ThemeDto): Theme => ({
  id: customId(d.id), group: "custom", name: d.name, base: d.base, colors: d.colors,
  effects: { ...d.effects, speed: speedOf(d.effects.speed), player: d.effects.player ?? "floating" }, // (a theme saved before the slider and the player choice)
});
const toDto = (t: Theme): ThemeDto => ({ id: uuidOf(t.id), name: t.name, base: t.base, colors: t.colors, effects: t.effects });

function cached(): Theme[] {
  try {
    const list = JSON.parse(read(KEYS.cache) ?? "[]") as ThemeDto[];
    return list.filter((d) => d && typeof d.id === "string" && Object.values(d.colors ?? {}).every((c) => c === null || isHex(c))).map(fromDto);
  } catch {
    return [];
  }
}

export function findTheme(id: string, custom: readonly Theme[]): Theme {
  return [...BUILTIN, ...PRESETS, ...custom].find((t) => t.id === id) ?? BUILTIN.find((t) => t.id === "dark")!;
}

function choice(): { match: boolean; day: string; night: string } {
  const day = read(KEYS.theme), night = read(KEYS.night);
  if (day === null) return { match: true, day: "light", night: night ?? "dark" }; // a fresh install follows the system
  return { match: night !== null, day, night: night ?? "dark" };
}

function build(custom: Theme[]): ThemeState {
  const c = choice();
  const id = c.match ? (systemDark() ? c.night : c.day) : c.day;
  const known = [...BUILTIN, ...PRESETS, ...custom].some((t) => t.id === id);
  // a theme of your own that this device has not heard of yet (the list is on its way): keep the colours it was last painted with
  return { ...c, fx: read(KEYS.fx) !== "0", player: read(KEYS.player) === "docked" ? "docked" : "floating", paused: powerSave ? "power" : reducedMotion() ? "motion" : null, custom, theme: known ? findTheme(id, custom) : findTheme(c.match && !systemDark() ? "light" : "dark", custom) };
}

interface Paint { id: string; base: string; css: string; fxb: string; fxg: string; vars: Record<string, string>; on: string; player: string }
function paintOf(t: Theme, fx: boolean, player: PlayerStyle): Paint {
  const own = t.id !== "dark" && t.id !== "light";
  return {
    id: t.id, base: t.base, css: own ? cssBlock(":root[data-theme-id]", tokens(t)) : "",
    fxb: fx ? t.effects.border : "none", fxg: fx ? t.effects.background : "none", vars: speedVars(t.effects.speed), on: t.effects.on.join(" "), player,
  };
}

function setData(name: string, value: string): void {
  const d = document.documentElement.dataset;
  if (value === "" || value === "none") delete d[name];
  else d[name] = value;
}

let styleEl: HTMLStyleElement | null = null;
function put(p: Paint): void {
  setData("theme", p.base);
  setData("themeId", p.id);
  const moving = !reducedMotion() && !powerSave;
  setData("fxb", moving ? p.fxb : "none");
  setData("fxg", moving ? p.fxg : "none");
  for (const [k, v] of Object.entries(p.vars)) document.documentElement.style.setProperty(k, v);
  setData("player", p.player);
  setData("fxOn", p.on);
  styleEl ??= (document.getElementById("theme-vars") as HTMLStyleElement | null) ?? Object.assign(document.createElement("style"), { id: "theme-vars" });
  if (styleEl.textContent !== p.css) styleEl.textContent = p.css;
  if (!styleEl.isConnected) document.head.append(styleEl);
}

let fadeTimer: ReturnType<typeof setTimeout> | undefined;
function apply(s: ThemeState, fade = false): void {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  if (fade) {
    html.classList.add("theme-fade");
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => html.classList.remove("theme-fade"), 300);
  }
  put(paintOf(s.theme, s.fx, s.player));
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", tokens(s.theme).bg!);
  const day = findTheme(s.day, s.custom), night = findTheme(s.night, s.custom);
  const known = (id: string) => [...BUILTIN, ...PRESETS, ...s.custom].some((t) => t.id === id);
  // what index.html paints before the app has loaded (one entry for each side of the system's setting)
  if (known(s.day) && (!s.match || known(s.night))) write(KEYS.paint, JSON.stringify({ light: paintOf(day, s.fx, s.player), dark: paintOf(s.match ? night : day, s.fx, s.player) }));
}

let state: ThemeState | null = null;
const listeners = new Set<() => void>();
function get(): ThemeState {
  if (!state) {
    state = build(cached());
    apply(state);
  }
  return state;
}
function set(next: ThemeState, fade = true): void {
  const changed = !state || state.theme.id !== next.theme.id;
  state = next;
  apply(next, fade && changed);
  for (const l of listeners) l();
}
const refresh = () => set(build(state?.custom ?? cached()));

let watching = false;
/** Called once at start: paints the theme and follows the system. */
export function startThemes(): void {
  get();
  if (watching) return;
  watching = true;
  for (const q of ["(prefers-color-scheme: dark)", "(prefers-reduced-motion: reduce)"]) window.matchMedia?.(q).addEventListener?.("change", refresh);
  document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("fx-paused", document.hidden));
  window.addEventListener("storage", (e) => { if (e.key === KEYS.theme || e.key === KEYS.night || e.key === KEYS.fx || e.key === KEYS.player || e.key === KEYS.cache) set(build(cached())); });
}
/** For tests: forget what has been read from storage. */
export function resetThemes(): void {
  state = null;
}
/** The phone's battery saver stops the moving effects. */
export function setPowerSave(on: boolean): void {
  powerSave = on;
  if (state) refresh();
}

const persist = (c: { match: boolean; day: string; night: string }) => {
  write(KEYS.theme, c.day);
  write(KEYS.night, c.match ? c.night : null);
};

/** Use a theme now. With Match the system on, it becomes the theme of the side that is showing. Returns what undoes it. */
export function pickTheme(id: string): () => void {
  const s = get();
  const before = { match: s.match, day: s.day, night: s.night };
  const next = s.match ? (systemDark() ? { ...before, night: id } : { ...before, day: id }) : { ...before, day: id };
  persist(next);
  refresh();
  return () => { persist(before); refresh(); };
}
export function setSide(side: "day" | "night", id: string): void {
  const s = get();
  persist({ match: s.match, day: s.day, night: s.night, [side]: id });
  refresh();
}
export function setMatch(on: boolean): void {
  const s = get();
  if (on === s.match) return;
  const now = s.theme;
  persist(on
    ? { match: true, day: now.base === "light" ? now.id : "light", night: now.base === "dark" ? now.id : "dark" }
    : { match: false, day: now.id, night: s.night });
  refresh();
}
export function setFx(on: boolean): void {
  write(KEYS.fx, on ? null : "0");
  refresh();
}

export function setPlayer(style: PlayerStyle): void {
  write(KEYS.player, style === "docked" ? style : null);
  refresh();
}

function setCustom(custom: Theme[]): void {
  write(KEYS.cache, JSON.stringify(custom.map(toDto)));
  set(build(custom));
}
/** The person's themes as the server (or the phone's own database) has them. */
export async function loadThemes(): Promise<void> {
  setCustom((await api.themes()).map(fromDto));
}
export async function createTheme(data: ThemeData): Promise<Theme> {
  const t = fromDto(await api.createTheme(data));
  setCustom([...get().custom, t]);
  return t;
}
export async function saveTheme(id: string, data: ThemeData): Promise<Theme> {
  const t = fromDto(await api.updateTheme(uuidOf(id), data));
  setCustom(get().custom.map((x) => (x.id === id ? t : x)));
  return t;
}
export async function deleteTheme(id: string): Promise<void> {
  await api.deleteTheme(uuidOf(id));
  const s = get();
  const custom = s.custom.filter((t) => t.id !== id);
  const base = s.custom.find((t) => t.id === id)?.base ?? "dark"; // what used it falls back to the built-in of its tones
  persist({ match: s.match, day: s.day === id ? (s.match ? "light" : base) : s.day, night: s.night === id ? "dark" : s.night });
  setCustom(custom);
}

export function useThemes(): ThemeState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, get, get);
}
