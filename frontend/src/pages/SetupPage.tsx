/* The setup guide (design guide section 32, boards SetupPhone / Landscape / Wide): once per account, or on a fresh install of the
   phone app. Every choice applies at once, and the choices shown first are today's settings, so Next through every step changes nothing
   but what the step says. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { en } from "../i18n/en";
import { api, ApiError } from "../services/api";
import type { SettingsDto } from "../services/api";
import { useAuth } from "../hooks/useAuth";
import { useShape } from "../hooks/useShape";
import { useThemes, pickTheme, setMatch } from "../hooks/useTheme";
import { useAnswerBy } from "../hooks/useAnswerBy";
import { useWaitRight } from "../hooks/useWaitRight";
import { forgetQueueLevel } from "../hooks/useQueueActions";
import { useThumb } from "../hooks/useThumb";
import { Icon } from "../components/Icon";
import { LEVELS, ProgressiveStars } from "../components/LevelIcon";
import { LANGUAGES, languageName } from "../components/LanguageSelect";
import { Select } from "../components/Select";
import { MusicStep } from "../components/setup/MusicStep";
import type { Music } from "../components/setup/MusicStep";
import { RestoreStep } from "../components/setup/RestoreStep";
import { BUILTIN } from "../themes/presets";
import { tokens } from "../themes/theme";
import type { Theme } from "../themes/theme";
import { checkService, configuredService, saveService } from "../lib/lyrics-source";
import { SKIP_KEY, DEFAULT_SERVICE } from "../components/LyricsSourceWindow";
import { ANDROID } from "../lib/platform";
import { onServer, useSeen } from "../lib/seen";
import { noAutofill } from "../lib/noAutofill";
import { appVersion, neverSince } from "../lib/whats-new";
import { notify } from "../lib/notice";
import { paths } from "../router";
import { JUMP_KEY } from "./SettingsPage";
import type { QueueLevel } from "../lib/queue";

const t = en.setup;
type Step = "welcome" | "lang" | "look" | "play" | "online" | "music" | "done" | "restore";
const COMMON = ["en", "de", "es", "fr", "it", "pt", "pl", "uk"];
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** The steps of each path. Server settings (Online) are asked of administrators only; the look is per device, so a restore asks it too. */
export function setupOrder(path: "new" | "restore", admin: boolean): Step[] {
  if (path === "restore") return ["welcome", "restore", "look", "done"];
  return ["welcome", "lang", "look", "play", ...(admin ? ["online" as const] : []), "music", "done"];
}

/** The language the device is set to, when it is one Chorus knows and not English. */
const deviceLanguage = (): string | null => {
  const code = (navigator.language ?? "").slice(0, 2).toLowerCase();
  return code && code !== "en" && LANGUAGES.some((l) => l.code === code) ? code : null;
};

/** The server settings, changed one after the other (each save sends the whole set). */
function useServerSettings() {
  const [form, setForm] = useState<SettingsDto | null>(null);
  const latest = useRef<SettingsDto | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const reload = useCallback(async () => { const s = await api.settings(); latest.current = s; setForm(s); }, []);
  useEffect(() => { reload().catch(() => undefined); }, [reload]);
  const apply = useCallback((patch: Partial<SettingsDto>): Promise<void> => {
    if (!latest.current) return Promise.resolve();
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setForm(next);
    chain.current = chain.current.then(async () => {
      try { await api.saveSettings(latest.current!); } catch (e) { notify({ kind: "error", text: msg(e) }); await reload().catch(() => undefined); }
    });
    return chain.current;
  }, [reload]);
  return { form, apply, reload };
}

export function SetupPage() {
  const { user, refresh } = useAuth();
  const shape = useShape();
  const { seen, write } = useSeen();
  const first = useRef(seen.setup === null); // the first run, not Settings > About > Run again
  const admin = ANDROID || !!user?.is_admin;
  const { form, apply, reload } = useServerSettings();
  const [path, setPath] = useState<"new" | "restore">("new");
  const [at, setAt] = useState(0);
  const [max, setMax] = useState(0);
  const [music, setMusic] = useState<Music>({ kind: "idle" });
  const [syncNext, setSyncNext] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [canContinue, setCanContinue] = useState(false);
  const [into, setInto] = useState<string | null>(null);
  const order = setupOrder(path, admin);
  const step = order[Math.min(at, order.length - 1)]!;
  const mid = path === "restore" ? [] : order.slice(1, -1);
  const midAt = mid.indexOf(step);
  const scroller = useRef<HTMLDivElement>(null);
  const device = deviceLanguage();
  const intoNow = into ?? (first.current && (user?.translation_language ?? "en") === "en" && device ? device : user?.translation_language ?? "en");

  const goto = useCallback((i: number) => {
    const to = Math.max(0, Math.min(order.length - 1, i));
    setAt(to);
    setMax((m) => Math.max(m, to));
  }, [order.length]);
  useEffect(() => { scroller.current?.scrollTo?.(0, 0); }, [step]);

  const state = useRef({ at });
  state.current = { at };
  useEffect(() => { // Esc (and the phone's back gesture, which sends it) goes one step back; a list or window on top is closed first
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.documentElement.classList.contains("dialog-open") || document.querySelector(".add-popover, .song-menu, .select-list")) return;
      if (state.current.at > 0) goto(state.current.at - 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [goto]);

  const saveInto = async (code: string) => {
    setInto(code);
    if (code === user?.translation_language) return;
    try { await api.updateAccount({ translation_language: code }); await refresh(); } catch (e) { notify({ kind: "error", text: msg(e) }); }
  };

  const finish = (skipped: boolean) => {
    const version = appVersion();
    if (first.current) write({ setup: version, seen: version, since: neverSince(version) });
    else write({ setup: version });
    // the Online step stood in for the lyrics window; skipped, the window comes back at the next start
    try { sessionStorage.setItem(SKIP_KEY, "1"); } catch { /* it then asks right away: harmless */ }
    if (skipped) notify({ kind: "ok", text: t.skipped });
    else notify({ kind: "ok", text: path === "new" ? t.saved : t.welcomeBack });
    if (!skipped && syncNext) {
      try { sessionStorage.setItem(JUMP_KEY, "sync"); } catch { /* Settings opens at its top */ }
      location.hash = paths.settings();
    } else location.hash = paths.library();
  };

  const next = () => {
    if (step === "done") { finish(false); return; }
    if (step === "lang" && intoNow !== user?.translation_language) void saveInto(intoNow);
    // what the Online step says: lyrics come from lrclib.net, unless the person chose another service
    if (step === "online" && form && !configuredService(form)) void saveService(DEFAULT_SERVICE).then(reload, (e) => notify({ kind: "error", text: msg(e) }));
    goto(at + 1);
  };
  const nextDisabled = step === "restore" && !canContinue;
  const nextLabel = step === "welcome" ? (path === "new" ? t.start : t.continue) : step === "done" ? t.finish : step === "restore" ? t.continue : t.next;

  const skip = step !== "done" && <button type="button" className="btn quiet small su-skip" onClick={() => finish(true)}>{t.skip}</button>;
  const stepper = (
    <ol className="su-stepper">
      {order.map((n, k) => (
        <li key={n}>
          <button type="button" className="su-stp" data-s={k === at ? "now" : k <= max ? "done" : "todo"} aria-current={k === at ? "step" : undefined} disabled={k > max} onClick={() => goto(k)}>
            <span className="su-n" aria-hidden="true">{k === 0 ? "·" : n === "done" ? "✓" : k}</span>{t.names[n]}
          </button>
        </li>
      ))}
    </ol>
  );
  const eyebrow = midAt >= 0 ? t.step(midAt + 1, mid.length) : "";

  let body: ReactNode;
  switch (step) {
    case "welcome": body = <Welcome path={path} onPath={(p) => { setPath(p); setMax(0); }} shape={shape} />; break;
    case "lang": body = <Languages eyebrow={eyebrow} form={form} apply={apply} admin={admin} into={intoNow} device={device} onInto={(c) => void saveInto(c)} />; break;
    case "look": body = <Look eyebrow={eyebrow} />; break;
    case "play": body = <Playing eyebrow={eyebrow} form={form} apply={apply} admin={admin} />; break;
    case "online": body = <Online eyebrow={eyebrow} form={form} apply={apply} reload={reload} />; break;
    case "music": body = <MusicStep eyebrow={eyebrow} admin={admin} youtube={!!form?.youtube_enabled} music={music} setMusic={setMusic} sync={syncNext} setSync={setSyncNext} />; break;
    case "restore": body = <RestoreStep onReady={setCanContinue} onRestoring={() => setRestoring(true)} />; break;
    case "done": body = <Done path={path} order={order} form={form} admin={admin} into={intoNow} music={music} syncNext={syncNext} restored={restoring} onSignedInSync={user ? onServer(user) || ANDROID : false} goto={goto} />; break;
  }

  const foot = (
    <div className="su-foot">
      {shape !== "phone" && at > 0 && <button type="button" className="btn secondary" onClick={() => goto(at - 1)}>{t.back}</button>}
      <button type="button" className="btn su-next" disabled={nextDisabled} onClick={next}>{nextLabel}</button>
    </div>
  );

  if (shape === "phone") {
    return (
      <div className="su" data-shape="phone" data-back={at > 0 || undefined}>
        <header className="su-head">
          {at > 0 ? <button type="button" className="su-ib" aria-label={t.back} onClick={() => goto(at - 1)}><Icon name="arrowBack" /></button> : <span className="su-pad" />}
          {midAt >= 0 ? <div className="su-segs" role="img" aria-label={eyebrow}>{mid.map((n, k) => <i key={n} data-on={k <= midAt} />)}</div> : <span className="su-flex" />}
          {skip}
        </header>
        <div className="su-scroll" ref={scroller}>{body}</div>
        {foot}
      </div>
    );
  }
  return (
    <div className="su" data-shape={shape} data-back={at > 0 || undefined}>
      <div className="su-card-frame">
        <aside className="su-side">
          <div className="su-brand"><span className="bars" aria-hidden="true"><i /><i /><i /></span><b>{t.title}</b></div>
          {stepper}
          <div className="su-side-foot">{skip}</div>
        </aside>
        <div className="su-main">
          <div className="su-scroll" ref={scroller}><div className="su-narrow">{body}</div></div>
          {foot}
        </div>
      </div>
    </div>
  );
}

export function Head({ eyebrow, title, lead, big }: { eyebrow?: string; title: string; lead: string; big?: boolean }) {
  return (
    <div className="su-headline">
      {eyebrow && <div className="su-eb">{eyebrow}</div>}
      <h1 className={big ? "su-h big" : "su-h"}>{title}</h1>
      <p className="su-p">{lead}</p>
    </div>
  );
}

function Welcome({ path, onPath, shape }: { path: "new" | "restore"; onPath: (p: "new" | "restore") => void; shape: string }) {
  const w = t.welcome;
  const card = (key: "new" | "restore", icon: ReactNode, title: string, help: string) => (
    <button type="button" className="su-choice" role="radio" aria-checked={path === key} onClick={() => onPath(key)}>
      <span className="su-ic" aria-hidden="true">{icon}</span>
      <span><b>{title}</b><small>{help}</small></span>
      <span className="su-rd" aria-hidden="true" />
    </button>
  );
  return (
    <div className="su-welcome" data-shape={shape}>
      <span className="bars su-logo" data-wave="true" aria-hidden="true"><i /><i /><i /></span>
      <h1 className="su-h big">{w.title}</h1>
      <p className="su-p">{w.lead}</p>
      <div className="su-choices" role="radiogroup" aria-label={w.title}>
        {card("new", <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>, w.fresh, w.freshHelp)}
        {card("restore", <Icon name="cloud" />, w.restore, w.restoreHelp)}
      </div>
    </div>
  );
}

function Switch({ title, help, checked, onChange }: { title: string; help: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="su-row">
      <span className="su-st"><b>{title}</b><small>{help}</small></span>
      <button type="button" role="switch" className="sw" aria-checked={checked} aria-label={title} onClick={() => onChange(!checked)}><i /></button>
    </div>
  );
}

function Languages({ eyebrow, form, apply, admin, into, device, onInto }: {
  eyebrow: string; form: SettingsDto | null; apply: (p: Partial<SettingsDto>) => Promise<void>; admin: boolean; into: string; device: string | null; onInto: (c: string) => void;
}) {
  const l = t.lang;
  const learn = form?.default_language ?? "";
  const name = languageName(learn);
  const codes = learn && !COMMON.includes(learn) ? [...COMMON, learn] : COMMON;
  const options = LANGUAGES.map((x) => ({ value: x.code, label: `${x.name} (${x.code.toUpperCase()})` }));
  return (
    <>
      <Head eyebrow={eyebrow} title={admin ? l.title : l.titleOwn} lead={admin ? l.lead : l.leadOwn} />
      {admin && form && (
        <>
          <div className="su-lab">{l.learning}</div>
          <div className="su-chips" role="radiogroup" aria-label={l.learning}>
            {codes.map((c) => <button key={c} type="button" className="chip" role="radio" aria-checked={learn === c} aria-pressed={learn === c} onClick={() => void apply({ default_language: c })}>{languageName(c)}</button>)}
            <Select chip ariaLabel={l.other} placeholder={l.other} value="" options={options} onChange={(c: string) => void apply({ default_language: c })} />
          </div>
          <div className="su-card su-gap"><Switch title={l.detect} help={form.auto_detect_language ? l.detectOn(name) : l.detectOff(name)} checked={form.auto_detect_language} onChange={(v) => void apply({ auto_detect_language: v })} /></div>
        </>
      )}
      <div className="su-lab">{l.into}</div>
      <div className="su-picker"><Select ariaLabel={l.into} value={into} options={options.map((o) => ({ ...o }))} onChange={onInto} /></div>
      <p className="su-help">{l.intoHelp}{device === into ? ` ${l.intoDevice(languageName(into))}` : ""}</p>
    </>
  );
}

const tileStyle = (th: Theme) => {
  const k = tokens(th);
  return { ["--tp-bg" as string]: k.bg, ["--tp-surface" as string]: k.surface, ["--tp-line" as string]: k.line, ["--tp-text" as string]: k.text, ["--tp-fill" as string]: k.fill, ["--tp-accent" as string]: k.accent, ["--tp-ok" as string]: k.correct, ["--tp-no" as string]: k.wrong };
};
const byId = (id: string) => BUILTIN.find((x) => x.id === id)!;

function Preview({ id, split }: { id: string; split?: boolean }) {
  const face = (theme: string, half?: boolean) => (
    <span className={half ? "su-half" : "su-face"} style={tileStyle(byId(theme))}>
      <span className="su-cd"><span className="su-dt" />Aa</span><span className="su-ln" /><span className="su-no" /><span className="su-ok" />
    </span>
  );
  return <span className="su-prev">{face(id)}{split && face("dark", true)}</span>;
}

function Look({ eyebrow }: { eyebrow: string }) {
  const themes = useThemes();
  const l = t.look;
  const used = themes.match ? "system" : themes.day;
  const use = (id: string) => {
    if (id === "system") { setMatch(true); return; }
    setMatch(false);
    pickTheme(id);
  };
  const tile = (id: string, name: string, sub: string, preview: string, split?: boolean) => (
    <button type="button" className="su-tile" role="radio" aria-checked={used === id} onClick={() => use(id)}>
      <Preview id={preview} split={split} />
      <span className="su-chk" aria-hidden="true">✓</span>
      <b>{name}</b><small>{sub}</small>
    </button>
  );
  return (
    <>
      <Head eyebrow={eyebrow} title={l.title} lead={l.lead} />
      <div className="su-tiles" role="radiogroup" aria-label={l.title}>
        {tile("system", l.system, l.systemSub, "light", true)}
        {tile("light", l.light, l.lightSub, "light")}
        {tile("dark", l.dark, l.darkSub, "dark")}
        {tile("hc", l.hc, l.hcSub, "hc")}
      </div>
    </>
  );
}

function Playing({ eyebrow, form, apply, admin }: { eyebrow: string; form: SettingsDto | null; apply: (p: Partial<SettingsDto>) => Promise<void>; admin: boolean }) {
  const p = t.play;
  const answer = useAnswerBy();
  const wait = useWaitRight();
  const thumb = useThumb();
  const level = form?.default_queue_difficulty;
  return (
    <>
      <Head eyebrow={eyebrow} title={p.title} lead={p.lead} />
      <div className="su-lab">{p.answerBy}</div>
      <div className="su-modes" role="radiogroup" aria-label={p.answerBy}>
        <button type="button" className="su-mcard" role="radio" aria-checked={answer.mode === "choice"} onClick={() => answer.setMode("choice")}>
          <span className="su-ill" aria-hidden="true"><span className="su-mini4"><i>night</i><i>light</i><i>sight</i><i>right</i></span></span>
          <b>{p.choosing}</b><small>{p.choosingHelp}</small>
        </button>
        <button type="button" className="su-mcard" role="radio" aria-checked={answer.mode === "typing"} onClick={() => answer.setMode("typing")}>
          <span className="su-ill" aria-hidden="true"><span className="su-minif"><i>nig</i><u>{p.check}</u></span></span>
          <b>{p.typing}</b><small>{p.typingHelp}</small>
        </button>
      </div>
      {admin && form && level && (
        <>
          <div className="su-lab">{p.difficulty}</div>
          <div className="su-chips thumbs" role="radiogroup" aria-label={p.difficulty} ref={thumb}>
            {(["progressive", ...LEVELS] as QueueLevel[]).map((l) => (
              <button key={l} type="button" className="chip" role="radio" aria-checked={level === l} aria-pressed={level === l} onClick={() => { void apply({ default_queue_difficulty: l }); forgetQueueLevel(); }}>
                {l === "progressive" ? <>{en.queue.progressive} <ProgressiveStars /></> : en.library.difficulty[l]}
              </button>
            ))}
          </div>
          <p className="su-help">{p.levels[level]}{level !== "progressive" ? ` ${p.fixed}` : ""}</p>
        </>
      )}
      <div className="su-card su-gap"><Switch title={p.wait} help={wait.on ? p.waitOn : p.waitOff} checked={wait.on} onChange={wait.setOn} /></div>
    </>
  );
}

function Online({ eyebrow, form, apply, reload }: { eyebrow: string; form: SettingsDto | null; apply: (p: Partial<SettingsDto>) => Promise<void>; reload: () => Promise<void> }) {
  const o = t.online;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const url = form ? configuredService(form) : "";
  const use = async (check: boolean) => {
    const value = draft.trim() || DEFAULT_SERVICE;
    setBusy(true);
    setProblem(null);
    try {
      if (check) {
        const r = await checkService(value);
        if (!r.ok) { setProblem(r.message); return; }
      }
      await saveService(value);
      await reload();
      setEditing(false);
      notify({ kind: "ok", text: o.connected(hostOf(value)) });
    } catch (e) {
      setProblem(msg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Head eyebrow={eyebrow} title={o.title} lead={o.lead} />
      {form && (
        <div className="su-card su-gap">
          <div className="su-row block">
            <div className="su-rowline">
              <span className="su-st"><b>{o.lyrics}</b><small>{o.lyricsHelp(hostOf(url || DEFAULT_SERVICE))}</small></span>
              {!editing && <button type="button" className="btn secondary small" onClick={() => setEditing(true)}>{o.change}</button>}
            </div>
            {editing && (
              <form className="su-field" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void use(true); }}>
                <input type="url" inputMode="url" {...noAutofill("setup-lyrics-source")} value={draft} placeholder={DEFAULT_SERVICE} aria-label={o.lyrics} onChange={(e) => { setDraft(e.target.value); setProblem(null); }} />
                <button type="submit" className="btn small" disabled={busy}>{draft.trim() ? o.useThis : o.useDefault}</button>
                {problem && <button type="button" className="btn quiet small" onClick={() => void use(false)}>{o.useAnyway}</button>}
                <p className="su-help" role="status">{problem ?? o.lyricsNote}</p>
              </form>
            )}
          </div>
          {!ANDROID && <Switch title={o.covers} help={o.coversHelp} checked={form.auto_fetch_covers} onChange={(v) => void apply({ auto_fetch_covers: v })} />}
          <Switch title={o.translations} help={o.translationsHelp} checked={form.translation_enabled} onChange={(v) => void apply({ translation_enabled: v })} />
          <Switch title={o.youtube} help={o.youtubeHelp} checked={form.youtube_enabled} onChange={(v) => void apply({ youtube_enabled: v })} />
        </div>
      )}
      <p className="su-help su-shield"><Icon name="checkCircle" />{ANDROID ? o.stayPhone : o.stayServer}</p>
    </>
  );
}

function Done({ path, order, form, admin, into, music, syncNext, restored, onSignedInSync, goto }: {
  path: "new" | "restore"; order: Step[]; form: SettingsDto | null; admin: boolean; into: string; music: Music; syncNext: boolean; restored: boolean; onSignedInSync: boolean; goto: (i: number) => void;
}) {
  const d = t.done;
  const themes = useThemes();
  const answer = useAnswerBy();
  const wait = useWaitRight();
  const look = themes.match ? t.look.system : { light: t.look.light, dark: t.look.dark, hc: t.look.hc }[themes.day] ?? d.custom;
  const change = (name: Step) => () => goto(order.indexOf(name));
  const level = form?.default_queue_difficulty;
  const songs = music.kind === "done" ? d.songsAdded(music.count) : music.kind === "adding" ? d.adding : d.nothing;
  const rows: { k: string; v: string; tap?: () => void }[] = path === "restore" ? [
    { k: d.restored, v: restored ? d.restoredValue : d.nothing },
    { k: d.look, v: look, tap: change("look") },
    { k: d.sync, v: restored && onSignedInSync ? d.syncOn : d.syncOff },
  ] : [
    { k: d.learning, v: [admin && form && !form.auto_detect_language ? languageName(form.default_language) : d.fromLyrics, d.into(languageName(into))].join(" · "), tap: change("lang") },
    { k: d.look, v: look, tap: change("look") },
    { k: d.playing, v: [t.play[answer.mode === "typing" ? "typing" : "choosing"], admin && level ? (level === "progressive" ? en.queue.progressive : en.library.difficulty[level]!) : null, d.wait(wait.on)].filter(Boolean).join(" · "), tap: change("play") },
    ...(order.includes("online") && form ? [{ k: d.online, v: [d.lyrics, !ANDROID && form.auto_fetch_covers ? d.covers : null, form.translation_enabled ? d.translations : null, form.youtube_enabled ? d.youtube : null].filter(Boolean).join(", "), tap: change("online") }] : []),
    { k: d.music, v: syncNext ? `${songs} · ${d.syncNext}` : songs, tap: change("music") },
  ];
  return (
    <>
      <span className="su-tick" aria-hidden="true">✓</span>
      <Head title={path === "new" ? d.title : d.backTitle} lead={path === "new" ? d.lead : d.backLead} />
      <div className="su-card su-gap">
        {rows.map((r) => (
          <div className="su-sum" key={r.k}>
            <small>{r.k}</small><b>{r.v}</b>
            {r.tap && <button type="button" className="btn quiet small" aria-label={`${d.change}: ${r.k}`} onClick={r.tap}>{d.change}</button>}
          </div>
        ))}
      </div>
      <p className="su-help">{d.again}</p>
    </>
  );
}
