import { useCallback, useEffect, useRef, useState } from "react";
import { en } from "../i18n/en";
import { api, ApiError } from "../services/api";
import type { SyncStatusDto } from "../services/api";

export type FlowEnd = "expired" | "denied" | null;
export type PopupState = "waiting" | "blocked" | null;
type Say = (kind: "ok" | "error", text: string) => void;

const FAST = 2000; // while a round runs
const SLOW = 20_000; // otherwise: the background thread may have finished a round
const WATCH_MS = 20_000;
const POLL = 3000; // the person's approval at google.com/device

/** The Sync section's state: the status from the server (kept fresh while something is going on), the device sign-in under way and its countdown. Nothing here waits on Google: the server does that in the background. */
export function useSync(say: Say) {
  const [status, setStatus] = useState<SyncStatusDto | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [flowEnd, setFlowEnd] = useState<FlowEnd>(null);
  const [deadline, setDeadline] = useState<number | null>(null); // when the code stops working (Date.now())
  const [popup, setPopup] = useState<PopupState>(null);
  const win = useRef<Window | null>(null);
  const sayRef = useRef(say);
  sayRef.current = say;

  const reload = useCallback(async (): Promise<SyncStatusDto | null> => {
    try {
      const s = await api.syncStatus();
      setStatus(s);
      setFailed(null);
      if (s.flow) setDeadline((d) => d ?? Date.now() + s.flow!.expires_in * 1000);
      return s;
    } catch (e) {
      setFailed(e instanceof ApiError ? e.message : en.errors.generic);
      return null;
    }
  }, []);
  useEffect(() => { void reload(); }, [reload]);

  const flowing = !!status?.flow;
  const [watching, setWatching] = useState(false);
  const watch = useCallback(() => setWatching(true), []); // something was just asked of the server: look closely for a while
  useEffect(() => {
    if (!watching) return;
    const id = setTimeout(() => setWatching(false), WATCH_MS);
    return () => clearTimeout(id);
  }, [watching]);
  const busy = status?.state === "syncing" || !!status?.audio || watching; // (files moving: the progress row is kept fresh)
  useEffect(() => {
    const id = setInterval(() => void reload(), busy ? FAST : SLOW);
    return () => clearInterval(id);
  }, [busy, reload]);
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), flowing ? 1000 : 30_000);
    return () => clearInterval(id);
  }, [flowing]);

  useEffect(() => { // ask Google (through the server) whether the code was approved
    if (!flowing) return;
    const id = setInterval(async () => {
      try {
        const r = await api.syncPoll();
        if (r.status === "connected") { setDeadline(null); sayRef.current("ok", en.sync.connectedToast); await reload(); }
        else if (r.status === "expired" || r.status === "denied") { setFlowEnd(r.status); setDeadline(null); await reload(); }
        else if (r.status === "none") await reload();
      } catch (e) {
        sayRef.current("error", e instanceof ApiError ? e.message : en.errors.generic);
      }
    }, POLL);
    return () => clearInterval(id);
  }, [flowing, reload]);

  const connectPopup = useCallback(async () => {
    setFlowEnd(null);
    try {
      const { url } = await api.syncOauthStart();
      const w = window.open(url, "chorus-google", "popup=yes,width=520,height=720");
      if (!w) { await api.syncCancel().catch(() => undefined); setPopup("blocked"); return; } // the browser stopped it: the person allows pop-ups and tries again
      win.current = w;
      setPopup("waiting");
      await reload();
    } catch (e) {
      sayRef.current("error", e instanceof ApiError ? e.message : en.errors.generic);
    }
  }, [reload]);

  const connected = status?.connected ?? false;
  useEffect(() => { // while the Google window is open: look at the server, and at the window (closing it is Cancel)
    if (popup !== "waiting") return;
    let closedAt: number | null = null;
    const onMessage = (e: MessageEvent) => { if (e.origin === location.origin && (e.data as { chorusSync?: string } | null)?.chorusSync) void reload(); };
    window.addEventListener("message", onMessage);
    const id = setInterval(async () => {
      const s = await reload();
      if (s?.connected) { setPopup(null); sayRef.current("ok", en.sync.connectedToast); return; }
      if (s && !s.oauth_pending && closedAt === null) { setPopup(null); return; } // the server no longer waits (cancelled elsewhere, expired)
      if (win.current?.closed) {
        closedAt ??= Date.now();
        if (Date.now() - closedAt > 2500) { // closed without finishing: the same as Cancel
          setPopup(null);
          await api.syncCancel().catch(() => undefined);
          sayRef.current("error", en.sync.popupClosed);
          await reload();
        }
      }
    }, 1000);
    return () => { window.removeEventListener("message", onMessage); clearInterval(id); };
  }, [popup, reload]);
  useEffect(() => { if (connected && popup) setPopup(null); }, [connected, popup]);

  const connect = useCallback(async () => {
    setPopup(null);
    if (status?.connect_mode === "popup") return connectPopup();
    setFlowEnd(null);
    try {
      const flow = await api.syncConnect();
      setDeadline(Date.now() + flow.expires_in * 1000);
      setStatus((s) => (s ? { ...s, flow } : s));
      await reload();
    } catch (e) {
      sayRef.current("error", e instanceof ApiError ? e.message : en.errors.generic);
    }
  }, [reload, status?.connect_mode, connectPopup]);
  const cancel = useCallback(async () => {
    setFlowEnd(null);
    setPopup(null);
    try { win.current?.close(); } catch { /* already gone */ }
    setDeadline(null);
    await api.syncCancel().catch(() => undefined);
    await reload();
  }, [reload]);

  const secondsLeft = deadline === null ? 0 : Math.max(0, (deadline - now.getTime()) / 1000);
  // a code that has run out is as good as an expired one, even before the server says so
  const ended: FlowEnd = flowEnd ?? (flowing && deadline !== null && secondsLeft <= 0 ? "expired" : null);
  return { status, failed, now, reload, setStatus, watch, connect, cancel, popup, flowEnd: ended, secondsLeft };
}
