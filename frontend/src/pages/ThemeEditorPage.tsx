import type { CSSProperties } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { ColorPicker } from "../components/themes/ColorPicker";
import { PreviewFrame, ThemePreview } from "../components/themes/ThemePreview";
import { ShareSheet } from "../components/themes/ThemeSheets";
import { Toast, useToast } from "../components/Toast";
import { useLayout } from "../hooks/useLayout";
import { useMedia } from "../hooks/useMedia";
import { useThumb } from "../hooks/useThumb";
import { createTheme, loadThemes, pickTheme, saveTheme, useThemes } from "../hooks/useTheme";
import { en } from "../i18n/en";
import { noAutofill } from "../lib/noAutofill";
import { blockNavigation, paths } from "../router";
import { ApiError } from "../services/api";
import { BUILTIN, PRESETS } from "../themes/presets";
import { BACKGROUNDS, BORDERS, ELEMENTS, freeName, MAX_NAME, MAX_THEMES, PLACES, readability, tokens, speedVars } from "../themes/theme";
import type { ColorKey, Effects, Theme, ThemeData } from "../themes/theme";

const t = en.themes;
const e = t.editor;
const msg = (err: unknown) => (err instanceof ApiError ? err.message : en.errors.generic);
/** The name the "New theme" button chose for the theme it is about to open. */
export const NEW_NAME_KEY = "chorus-theme-name";

type Draft = ThemeData & { tokens?: Theme["tokens"] };

/** What the editor opens with: a theme of one's own as it is, anything else as a copy. */
function draftOf(source: Theme, copy: boolean, taken: string[]): Draft {
  const base: Draft = { name: source.name, base: source.base, colors: { ...source.colors }, effects: { ...source.effects, on: [...source.effects.on] }, tokens: source.tokens };
  if (!copy && source.group === "custom") return base;
  const given = sessionStorage.getItem(NEW_NAME_KEY);
  return { ...base, name: given ?? freeName(t.copyName(source.name).slice(0, MAX_NAME), taken) };
}
/** What is stored: a built-in's hand-set tokens stay behind (its Lines colour is kept, so the copy looks the same). */
function dataOf(d: Draft): ThemeData {
  const colors = { ...d.colors };
  if (d.tokens?.line && !colors.line) colors.line = d.tokens.line;
  return { name: d.name.trim() || t.myName(1), base: d.base, colors, effects: d.effects };
}

/** The theme editor (design guide section 29): a full-screen tool page. `id` is the theme being edited, or the one copied from when `copy`. */
export function ThemeEditorPage({ id, copy }: { id: string; copy: boolean }) {
  const { custom } = useThemes();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { loadThemes().catch(() => undefined).finally(() => setLoaded(true)); }, []);
  const source = [...BUILTIN, ...PRESETS, ...custom].find((x) => x.id === id);
  if (!source) {
    if (!loaded) return <div className="tm-missing"><p className="muted">…</p></div>;
    return <div className="tm-missing"><p className="notice error">{e.missing}</p><a className="btn secondary" href={paths.themes()}>{t.title}</a></div>;
  }
  return <Editor source={source} copy={copy} />;
}

function Editor({ source, copy }: { source: Theme; copy: boolean }) {
  const { fx, paused, custom } = useThemes();
  const phone = useLayout() === "phone";
  const landscape = useMedia("(orientation: landscape)");
  const kind = !phone ? "wide" : landscape ? "land" : "phone";
  const [first] = useState(() => draftOf(source, copy, [...BUILTIN, ...PRESETS, ...custom].map((x) => x.name)));
  const [draft, setDraft] = useState<Draft>(first);
  const [savedId, setSavedId] = useState<string | null>(!copy && source.group === "custom" ? source.id : null);
  const [saved, setSaved] = useState(() => JSON.stringify(first));
  const [tab, setTab] = useState<"colours" | "effects">("colours");
  const [sel, setSel] = useState<ColorKey | null>(null);
  const [share, setShare] = useState(false);
  const tabThumb = useThumb();
  const toneThumb = useThumb();
  const [leaving, setLeaving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useToast(2500);
  const say = useCallback((k: "ok" | "error", text: string) => setToast({ kind: k, text }), [setToast]);
  const changed = JSON.stringify(draft) !== saved;
  const dirty = savedId === null || changed;
  const changedRef = useRef(changed);
  const released = useRef(false); // the person has answered "save or discard": let them leave
  changedRef.current = changed && !released.current;

  useEffect(() => { window.scrollTo?.(0, 0); sessionStorage.removeItem(NEW_NAME_KEY); }, []);
  useEffect(() => {
    const unblock = blockNavigation((to) => { if (!changedRef.current) return false; setLeaving(to); return true; });
    const unload = (ev: BeforeUnloadEvent) => { if (changedRef.current) ev.preventDefault(); };
    window.addEventListener("beforeunload", unload);
    return () => { unblock(); window.removeEventListener("beforeunload", unload); };
  }, []);

  useEffect(() => { // Esc (and the phone's back) closes the colour picker before anything else
    if (sel === null) return;
    const key = (ev: KeyboardEvent) => { if (ev.key === "Escape") setSel(null); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [sel]);

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  // a built-in's hand-set tokens only fit its own colours: any change works the rest out afresh, but keeps its Lines colour
  const color = (k: ColorKey, hex: string | null) => setDraft((d) => ({ ...d, tokens: undefined, colors: { ...d.colors, line: d.colors.line || d.tokens?.line || null, [k]: hex } }));
  const effect = (p: Partial<Effects>) => setDraft((d) => ({ ...d, effects: { ...d.effects, ...p } }));

  const save = async (): Promise<boolean> => {
    if (savedId === null && custom.length >= MAX_THEMES) { say("error", t.limit); return false; }
    setBusy(true);
    try {
      const made = savedId === null ? await createTheme(dataOf(draft)) : await saveTheme(savedId, dataOf(draft));
      const next: Draft = { name: made.name, base: made.base, colors: made.colors, effects: made.effects };
      setSavedId(made.id);
      setDraft(next);
      setSaved(JSON.stringify(next));
      changedRef.current = false; // (the leave guard must not wait for the next render)
      pickTheme(made.id);
      say("ok", e.savedToast(made.name));
      if (savedId === null) history.replaceState(null, "", paths.themeEdit(made.id));
      return true;
    } catch (err) {
      say("error", msg(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const go = (to: string) => { released.current = true; changedRef.current = false; setLeaving(null); location.hash = to; };
  const back = () => { if (history.length > 1) history.back(); else location.hash = paths.themes(); };

  const tk = tokens(draft);
  const spot = sel ? ELEMENTS.find((x) => x.key === sel)! : null;
  const hexOf = (k: ColorKey) => (k === "line" ? draft.colors.line || tk.line! : draft.colors[k]!);
  const gradeTag = (k: ColorKey) => {
    const g = readability(draft, ELEMENTS.find((x) => x.key === k)!);
    return <span className="th-gtag" data-g={g.tone}>{t.grades[g.word]} {g.ratio}</span>;
  };
  const picker = (k: ColorKey, close?: { label: string; run: () => void }, head = true) => {
    const el = ELEMENTS.find((x) => x.key === k)!;
    const [name, where] = t.elements[k];
    return (
      <ColorPicker
        key={k} name={name!} where={where!} value={hexOf(k)} bg={draft.colors.bg} close={close} head={head}
        own={[draft.colors.bg, draft.colors.surface, draft.colors.text, draft.colors.fill, draft.colors.accent]}
        onChange={(hex) => color(k, hex)}
        grade={<>{gradeTag(k)}<span className="th-vs">{e.vs[el.against]}</span></>}
        auto={el.auto ? { on: !draft.colors.line, set: () => color("line", null) } : undefined}
      />
    );
  };
  const options = <V extends string>(list: readonly V[], current: V, names: Record<V, string[]>, demo: "pfxb" | "pfxg", set: (v: V) => void) => (
    <div className="th-fxopts" data-n={list.length}>
      {list.map((k) => (
        <button key={k} type="button" className="th-fxopt" aria-pressed={current === k} onClick={() => set(k)} data-option={k}>
          <span className="th-demo" style={speedVars(draft.effects.speed) as CSSProperties} {...(demo === "pfxb" ? { "data-pfxb": k } : { "data-pfxg": k })}><span className={demo === "pfxb" ? "th-ring" : "th-bg"} /></span>
          <b>{names[k][0]}</b>
          <small>{names[k][1]}</small>
        </button>
      ))}
    </div>
  );

  const preview = (
    <PreviewFrame
      title={spot?.key && t.elements[spot.key][0]} sub={spot?.key && t.elements[spot.key][1]}
      side={spot && <button type="button" className="chip" onClick={() => setSel(null)}>{e.showAll}</button>}
    >
      <ThemePreview theme={draft} fx={fx} spot={sel} label={t.preview} />
    </PreviewFrame>
  );
  const pickerInPane = sel !== null && kind === "land";

  return (
    <div className="th-ed" data-kind={kind} data-picking={sel !== null || undefined}>
      <header className="th-ed-head">
        <button type="button" className="th-ib" aria-label={t.back} onClick={back}><Icon name="arrowBack" /></button>
        <div className="th-ed-title"><h1>{e.title}</h1><span className="th-status" data-dirty={dirty} role="status">{dirty ? e.unsaved : e.saved}</span></div>
        {kind === "wide"
          ? <button type="button" className="btn secondary" onClick={() => setShare(true)}><Icon name="share" />{e.share}</button>
          : <button type="button" className="th-ib" aria-label={e.share} onClick={() => setShare(true)}><Icon name="share" /></button>}
        <button type="button" className="btn" disabled={!dirty || busy} onClick={() => void save()}>{e.save}</button>
      </header>
      <div className="th-ed-body">
        <div className="th-ed-preview">{preview}</div>
        <div className="th-ed-pane">
          <label className="th-label">{e.name}
            <input type="text" {...noAutofill("theme-name")} className="th-field" value={draft.name} maxLength={MAX_NAME} onChange={(ev) => patch({ name: ev.target.value })} />
          </label>
          <div className="th-tabrow">
            <div className="segmented thumbs" role="group" aria-label={e.title} ref={tabThumb}>
              <button type="button" aria-pressed={tab === "colours"} onClick={() => setTab("colours")}>{e.colours}</button>
              <button type="button" aria-pressed={tab === "effects"} onClick={() => { setTab("effects"); setSel(null); }}>{e.effects}</button>
            </div>
            {tab === "colours" && (
              <div className="th-tones">
                <span>{e.tones}</span>
                <div className="segmented thumbs" role="group" aria-label={e.tones} ref={toneThumb}>
                  <button type="button" aria-pressed={draft.base === "light"} onClick={() => patch({ base: "light", tokens: undefined })}>{e.light}</button>
                  <button type="button" aria-pressed={draft.base === "dark"} onClick={() => patch({ base: "dark", tokens: undefined })}>{e.dark}</button>
                </div>
              </div>
            )}
          </div>
          {tab === "colours" && !pickerInPane && (
            <>
              <ul className="th-elist">
                {ELEMENTS.map((el) => (
                  <li key={el.key}>
                    <button type="button" className="th-erow" aria-expanded={sel === el.key} data-open={sel === el.key} data-color={el.key} onClick={() => setSel(sel === el.key ? null : el.key)}>
                      <span className="th-swb" style={{ background: hexOf(el.key) }} />
                      <span className="srow-text">
                        <strong>{t.elements[el.key][0]}{el.key === "line" && !draft.colors.line && <span className="th-auto"> {e.auto}</span>}</strong>
                        <small>{t.elements[el.key][1]}</small>
                      </span>
                      {gradeTag(el.key)}
                      <span className="th-chv"><Icon name="chevronRight" /></span>
                    </button>
                    {kind === "wide" && sel === el.key && <div className="th-pkinline">{picker(el.key, { label: en.dialog.close, run: () => setSel(null) }, false)}</div>}
                  </li>
                ))}
              </ul>
              <button type="button" className="th-erow th-every" disabled>
                <span className="th-swb" />
                <span className="srow-text"><strong>{e.every}</strong><small>{e.everyHelp}</small></span>
                <span className="th-chv"><Icon name="chevronRight" /></span>
              </button>
            </>
          )}
          {tab === "colours" && pickerInPane && picker(sel, { label: e.backToList, run: () => setSel(null) })}
          {tab === "effects" && (
            <>
              <p className="th-label">{e.movingBorder}</p>
              {options(BORDERS, draft.effects.border, t.borders, "pfxb", (border) => effect({ border }))}
              <p className="th-label">{e.where}</p>
              <div className="th-checks">
                {PLACES.map((p) => {
                  const on = draft.effects.on.includes(p);
                  return (
                    <button key={p} type="button" role="checkbox" className="th-ck" aria-checked={on} disabled={draft.effects.border === "none"} onClick={() => effect({ on: PLACES.filter((x) => (x === p ? !on : draft.effects.on.includes(x))) })}>
                      <i><Icon name="check" /></i>{e.places[p]}
                    </button>
                  );
                })}
              </div>
              <p className="th-note">{e.never}</p>
              <p className="th-label">{e.background}</p>
              {options(BACKGROUNDS, draft.effects.background, t.backgrounds, "pfxg", (background) => effect({ background }))}
              <p className="th-label">{e.speed}</p>
              <div className="th-speed">
                <span>{e.slower}</span>
                <input type="range" className="volume-slider" min={0} max={100} step={5} value={draft.effects.speed} aria-label={e.speed} style={{ "--p": `${draft.effects.speed}%` } as CSSProperties} onChange={(ev) => effect({ speed: Number(ev.target.value) })} />
                <span>{e.faster}</span>
              </div>
              {paused && <p className="th-warn">{t.paused[paused]}</p>}
              <p className="th-note">{e.reduced}</p>
            </>
          )}
        </div>
      </div>
      {sel !== null && kind === "phone" && (
        <div className="th-pksheet" role="dialog" aria-label={t.elements[sel][0]}>{picker(sel, { label: e.done, run: () => setSel(null) })}</div>
      )}
      {share && <ShareSheet theme={dataOf(draft)} fx={fx} say={say} onClose={() => setShare(false)} />}
      {leaving !== null && (
        <Dialog title={e.leaveTitle} onClose={() => setLeaving(null)} className="th-dialog th-leave">
          <p>{e.leaveBody(draft.name)}</p>
          <div className="th-stack">
            <button type="button" className="btn" disabled={busy} onClick={() => { const to = leaving; void save().then((ok) => { if (ok) go(to); else setLeaving(null); }); }}>{e.save}</button>
            <button type="button" className="btn secondary danger" onClick={() => go(leaving)}>{e.discard}</button>
            <button type="button" className="btn quiet" onClick={() => setLeaving(null)}>{e.keep}</button>
          </div>
        </Dialog>
      )}
      <div className="toast-lane"><Toast toast={toast} pill={toast?.kind === "ok"} onDismiss={() => setToast(null)} /></div>
    </div>
  );
}
