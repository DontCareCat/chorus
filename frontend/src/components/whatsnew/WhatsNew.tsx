/* What's new (design guide section 31, boards WhatsNewPhone / Landscape / Wide): pages that follow the finger, a setting to switch
   right there, Earlier updates as text. A sheet on a phone, a window on a phone on its side and on a PC. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as RPointerEvent, WheelEvent as RWheelEvent } from "react";
import { en } from "../../i18n/en";
import { holdDialogOpen } from "../../lib/dialog-open";
import { reducedMotion } from "../../hooks/useExitTransition";
import { useShape } from "../../hooks/useShape";
import type { Shape } from "../../hooks/useShape";
import { useThemes } from "../../hooks/useTheme";
import { useWaitRight } from "../../hooks/useWaitRight";
import { DISMISS_SPEED, dragOutcome } from "../Sheet";
import { Icon } from "../Icon";
import { Toast, useToast } from "../Toast";
import { MediaFrame } from "./Media";
import type { Item, Release } from "../../whatsnew/releases";

const t = en.whatsNew;
const LOCK_PX = 8;
const TURN_SHARE = 0.25;
const RESIST = 0.35;

/** A released sideways drag: -1 back a page, 1 on a page, 0 stay (guide section 16, Pages that follow the finger). */
export function turnOf(dx: number, width: number, speed: number): -1 | 0 | 1 {
  if (dx < -width * TURN_SHARE || speed < -DISMISS_SPEED) return 1;
  if (dx > width * TURN_SHARE || speed > DISMISS_SPEED) return -1;
  return 0;
}

/** The settings a page can switch, by the key the release file names. */
function useSettingRegistry() {
  const wait = useWaitRight();
  return { waitRight: { value: wait.on, set: wait.setOn, saved: (on: boolean) => t.savedWait(on) } };
}

function SettingBlock({ item, say }: { item: Item; say: (text: string) => void }) {
  const registry = useSettingRegistry();
  const s = item.setting!;
  const entry = registry[s.key];
  const at = Math.max(0, s.options.findIndex((o) => o.value === entry.value));
  return (
    <div className="wn-set">
      <div className="wn-seg" role="radiogroup" aria-label={item.title} style={{ ["--n" as string]: s.options.length, ["--at" as string]: at }}>
        {s.options.map((o) => (
          <button key={o.label} type="button" role="radio" aria-checked={o.value === entry.value} onClick={() => { if (o.value !== entry.value) { entry.set(o.value); say(entry.saved(o.value)); } }}>{o.label}</button>
        ))}
      </div>
      <p className="wn-sethelp">{s.options[at]!.help}</p>
      <p className="wn-setnote">{s.note}</p>
    </div>
  );
}

function PageMedia({ item, current, still, shape }: { item: Item; current: boolean; still: boolean; shape: Shape }) {
  const registry = useSettingRegistry();
  if (item.setting) {
    const value = registry[item.setting.key].value;
    return (
      <div className="wn-fade">
        {item.setting.options.map((o) => o.media?.phone && (
          <div key={o.label} className="wn-fade-item" data-on={o.value === value} aria-hidden={o.value !== value} inert={o.value !== value}>
            <MediaFrame media={o.media.phone} current={current && o.value === value} still={still} />
          </div>
        ))}
      </div>
    );
  }
  const wide = shape === "wide" ? item.media?.wide : undefined;
  const media = wide ?? item.media?.phone;
  return media ? <MediaFrame media={media} current={current} still={still} wide={!!wide} /> : null;
}

/** Whether a page has a clip or a still to show in this shape (a setting page: one for any of its options). */
export function hasMedia(item: Item, shape: Shape): boolean {
  if (item.setting) return item.setting.options.some((o) => o.media?.phone);
  return !!((shape === "wide" && item.media?.wide) || item.media?.phone);
}

interface Props {
  release: Release;
  earlier: Release[];
  onClose: () => void;
}

export function WhatsNew({ release, earlier, onClose }: Props) {
  const shape = useShape();
  const phone = shape === "phone";
  const { paused } = useThemes();
  const still = paused !== null; // reduced motion or battery saver
  const [view, setView] = useState<"pages" | "list" | "old">("pages");
  const [old, setOld] = useState<Release | null>(null);
  const [i, setI] = useState(0);
  const [dx, setDx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [closing, setClosing] = useState(false);
  const [toast, setToast] = useToast(2600);
  const box = useRef<HTMLDivElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const n = release.items.length;
  const last = i === n - 1;

  const done = useRef(onClose);
  done.current = onClose;
  const close = useCallback(() => setClosing(true), []);
  useEffect(() => {
    if (!closing) return;
    const id = setTimeout(() => done.current(), reducedMotion() ? 0 : 220);
    return () => clearTimeout(id);
  }, [closing]);

  const go = useCallback((to: number) => { if (to >= 0 && to < n) { setI(to); } setDx(0); setDragging(false); }, [n]);
  const say = (text: string) => setToast({ kind: "ok", text });

  useEffect(() => {
    const release2 = holdDialogOpen();
    const before = document.activeElement as HTMLElement | null;
    // with a mouse or keyboard the next step is ready; on a touch screen a ring round Next would only be noise
    if (window.matchMedia?.("(pointer: coarse)").matches) box.current?.focus();
    else nextButton.current?.focus();
    return () => { release2(); before?.focus?.(); };
  }, []);
  const state = useRef({ i, view });
  state.current = { i, view };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close(); return; }
      if (state.current.view === "pages" && (e.key === "ArrowRight" || e.key === "ArrowLeft")) { e.preventDefault(); go(state.current.i + (e.key === "ArrowRight" ? 1 : -1)); return; }
      if (e.key !== "Tab" || !box.current) return;
      const list = [...box.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]")].filter((el) => !el.closest("[inert]") && el.offsetParent !== null);
      if (list.length === 0) return;
      const first = list[0]!, end = list[list.length - 1]!;
      const inside = box.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); end.focus(); }
      else if (!e.shiftKey && (document.activeElement === end || !inside)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [close, go]);

  // ----- the pages follow the finger: the direction locks after 8 px; a mostly vertical move scrolls the page instead
  const drag = useRef<{ x: number; y: number; lock: "x" | "y" | null; w: number; id: number; hist: [number, number][] } | null>(null);
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, lock: null, w: e.currentTarget.offsetWidth || 340, id: e.pointerId, hist: [[e.timeStamp, 0]] };
  };
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const g = drag.current;
    if (!g) return;
    const x = e.clientX - g.x, y = e.clientY - g.y;
    if (!g.lock && (Math.abs(x) > LOCK_PX || Math.abs(y) > LOCK_PX)) {
      g.lock = Math.abs(x) > Math.abs(y) ? "x" : "y";
      if (g.lock === "x") e.currentTarget.setPointerCapture?.(g.id);
    }
    if (g.lock !== "x") return;
    g.hist.push([e.timeStamp, x]);
    if (g.hist.length > 6) g.hist.shift();
    setDx((i === 0 && x > 0) || (i === n - 1 && x < 0) ? x * RESIST : x);
    setDragging(true);
  };
  const up = () => {
    const g = drag.current;
    drag.current = null;
    if (!g || g.lock !== "x") return;
    const a = g.hist[0]!, b = g.hist[g.hist.length - 1]!;
    const speed = (b[1] - a[1]) / Math.max(1, b[0] - a[0]);
    const turn = turnOf(b[1], g.w, speed);
    go(Math.min(n - 1, Math.max(0, i + turn)));
    // the click that ends a drag must not press whatever is under the pointer
    const swallow = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 50);
  };
  // trackpad sideways scroll: one page per gesture
  const wheel = useRef({ sum: 0, used: false, timer: 0 });
  const onWheel = (e: RWheelEvent) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    const w = wheel.current;
    clearTimeout(w.timer);
    w.timer = window.setTimeout(() => { w.sum = 0; w.used = false; }, 200);
    w.sum += e.deltaX;
    if (!w.used && Math.abs(w.sum) > 40) { w.used = true; go(i + Math.sign(w.sum)); }
  };

  // ----- the phone sheet closes by dragging the handle or the head down
  const pull = useRef<{ y: number; t: number; dy: number } | null>(null);
  const pullDown = (e: RPointerEvent<HTMLElement>) => {
    if (!phone || (e.target as HTMLElement).closest("button")) return;
    pull.current = { y: e.clientY, t: e.timeStamp, dy: 0 };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const pullMove = (e: RPointerEvent) => {
    const p = pull.current;
    if (!p || !box.current) return;
    p.dy = Math.max(0, e.clientY - p.y);
    box.current.style.transform = `translateY(${p.dy}px)`;
    box.current.style.transition = "none";
  };
  const pullUp = (e: RPointerEvent) => {
    const p = pull.current;
    pull.current = null;
    const el = box.current;
    if (!p || !el) return;
    const speed = p.dy / Math.max(1, e.timeStamp - p.t);
    el.style.transition = "";
    if (p.dy > 24 && dragOutcome(p.dy, el.offsetHeight, speed) === "close") close();
    else { el.style.transition = "transform 0.2s cubic-bezier(0.2, 0.7, 0.2, 1)"; el.style.transform = ""; }
  };
  const pullProps = { onPointerDown: pullDown, onPointerMove: pullMove, onPointerUp: pullUp, onPointerCancel: pullUp };

  const eyebrow = view === "list" ? t.earlier : view === "old" && old ? `${t.earlier} · ${old.version}` : `${t.title} · ${release.version}`;
  const goBack = () => { if (view === "old") { setView("list"); } else { setView("pages"); setI(n - 1); } };

  const closeButton = <button type="button" className="wn-ib" aria-label={t.close} onClick={close}><Icon name="close" /></button>;
  const backArrow = view !== "pages" && <button type="button" className="wn-ib wn-hback" aria-label={t.back} onClick={goBack}><Icon name="arrowBack" /></button>;
  const head = <div className="wn-head" {...(phone ? pullProps : {})}>{backArrow}<span className="wn-eb">{eyebrow}</span>{closeButton}</div>;

  const dots = (
    <div className="wn-dots" role="group" aria-label={t.pages}>
      {release.items.map((item, k) => <button key={item.id} type="button" className="wn-dot" aria-current={k === i || undefined} aria-label={t.of(k + 1, n)} onClick={() => go(k)} />)}
      {!phone && <span className="wn-count">{t.of(i + 1, n)}</span>}
    </div>
  );
  const back = i > 0 && <button type="button" className="btn secondary" onClick={() => go(i - 1)}>{t.back}</button>;
  const next = <button type="button" className="btn wn-next" ref={nextButton} onClick={() => (last ? close() : go(i + 1))}>{last ? t.done : t.next}</button>;
  const foot = phone
    ? <div className="wn-foot">{dots}<div className="wn-btns">{back}{next}</div></div>
    : <div className="wn-foot">{dots}{back}{next}</div>;

  const pages = (
    <div className="wn-pager" aria-roledescription="carousel" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={onWheel}>
      <div className="wn-track" style={{ transform: `translateX(calc(${-i * 100}% + ${dx}px))`, transition: dragging ? "none" : undefined }}>
        {release.items.map((item, k) => (
          <div className="wn-pg" key={item.id} role="group" aria-roledescription="slide" aria-label={t.of(k + 1, n)} aria-hidden={k !== i} inert={k !== i} data-media={hasMedia(item, shape) ? undefined : "none"}>
            {/* a page with no clip has no empty stage either: its text starts at the top (on its side and on a PC, where the media column would be, nothing) */}
            {hasMedia(item, shape) && <div className="wn-stage"><PageMedia item={item} current={k === i && view === "pages" && !closing} still={still} shape={shape} /></div>}
            <div className="wn-txt">
              <h2>{item.title}</h2>
              <p>{item.body}</p>
              {item.list && <ul className="wn-list">{item.list.map((l) => <li key={l}>{l}</li>)}</ul>}
              {item.setting && <SettingBlock item={item} say={say} />}
              {item.action && <div className="wn-act"><button type="button" className="btn secondary small" onClick={() => { location.hash = item.action!.route; close(); }}>{item.action.label}</button></div>}
              {k === n - 1 && earlier.length > 0 && <button type="button" className="wn-earlier" onClick={() => setView("list")}>{t.earlier}<Icon name="chevronRight" /></button>}
            </div>
          </div>
        ))}
      </div>
      <span className="sr-only" aria-live="polite">{release.items[i]!.title}</span>
    </div>
  );

  const listBody = (
    <div className="wn-scroll"><div className="wn-narrow">
      <h2>{t.earlier}</h2>
      {earlier.map((r) => (
        <button key={r.version} type="button" className="wn-rel" onClick={() => { setOld(r); setView("old"); }}>
          <b>{r.version} <span>· {r.date}</span></b>
          <small>{r.items.map((it) => it.title).join(" · ")}</small>
          <Icon name="chevronRight" />
        </button>
      ))}
    </div></div>
  );
  const oldBody = old && (
    <div className="wn-scroll"><div className="wn-narrow">
      <h2>{old.version}</h2>
      <p className="wn-oldnote">{old.date} · {t.clipsKept}</p>
      {old.items.map((it) => <div className="wn-olditem" key={it.id}><b>{it.title}</b><p>{it.body}</p>{it.list && <ul className="wn-list">{it.list.map((l) => <li key={l}>{l}</li>)}</ul>}</div>)}
    </div></div>
  );

  return (
    <div className="wn-scrim" data-shape={shape} data-state={closing ? "closing" : "open"} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="wn" data-shape={shape} data-view={view} role="dialog" aria-modal="true" aria-label={t.name} ref={box} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        {phone && <button type="button" className="wn-handle" aria-label={t.close} {...pullProps} onClick={close}><i aria-hidden="true" /></button>}
        {head}
        {view === "pages" ? <div className="wn-body">{pages}{foot}</div> : view === "list" ? listBody : oldBody}
        <div className="wn-toast"><Toast toast={toast} pill /></div>
      </div>
    </div>
  );
}
