import { useCallback, useEffect, useRef, useState } from "react";
import { en } from "../i18n/en";
import { api, ApiError } from "../services/api";
import type { SyncStatusDto } from "../services/api";

export type FlowEnd = "expired" | "denied" | null;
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
  const busy = status?.state === "syncing" || watching;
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

  const connect = useCallback(async () => {
    setFlowEnd(null);
    try {
      const flow = await api.syncConnect();
      setDeadline(Date.now() + flow.expires_in * 1000);
      setStatus((s) => (s ? { ...s, flow } : s));
      await reload();
    } catch (e) {
      sayRef.current("error", e instanceof ApiError ? e.message : en.errors.generic);
    }
  }, [reload]);
  const cancel = useCallback(async () => {
    setFlowEnd(null);
    setDeadline(null);
    await api.syncCancel().catch(() => undefined);
    await reload();
  }, [reload]);

  const secondsLeft = deadline === null ? 0 : Math.max(0, (deadline - now.getTime()) / 1000);
  // a code that has run out is as good as an expired one, even before the server says so
  const ended: FlowEnd = flowEnd ?? (flowing && deadline !== null && secondsLeft <= 0 ? "expired" : null);
  return { status, failed, now, reload, setStatus, watch, connect, cancel, flowEnd: ended, secondsLeft };
}
