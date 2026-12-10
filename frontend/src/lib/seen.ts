/* What this person has seen: the setup guide and What's new (design guide sections 30-31). A web account keeps it with the server;
   the guest (per browser) and the phone app (per device) keep it here. */
import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "../hooks/useAuth";
import { api } from "../services/api";
import type { UserDto } from "../services/api";
import { ANDROID } from "./platform";

export interface Seen { seen: string | null; since: string | null; setup: string | null }
export type SeenPatch = Partial<Seen>;

const KEYS = { seen: "chorus-whats-new-seen", since: "chorus-whats-new-since", setup: "chorus-setup-done" } as const;
const FIELDS = { seen: "whats_new_seen", since: "whats_new_since", setup: "setup_done" } as const;
/** Written by the app itself at every start: they do not show that anybody used it before. */
const OWN = new Set(["chorus-theme-paint", "chorus-themes-cache", "chorus-app-version", "chorus-setup-off"]);
/** Set while a first visit's guide is not finished: what the guide itself saves must not make the next start look like a later one. */
export const PENDING_KEY = "chorus-setup-pending";

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};

/** Whether this browser or phone held anything of Chorus's before this start (read when the app loads, before it writes). */
export const USED_BEFORE: boolean = (() => {
  try {
    if (localStorage.getItem(PENDING_KEY)) return false;
    return Object.keys(localStorage).some((k) => /^chorus[-_]/.test(k) && !OWN.has(k)) || /(^|; )chorus_(?!session)/.test(document.cookie);
  } catch { return false; }
})();

/** Test scripts that are not about the guide or the pop-up switch both off. */
export const switchedOff = (): boolean => read("chorus-setup-off") === "1";

export const onServer = (user: UserDto | null): boolean => !ANDROID && !!user && !user.is_guest;

const written = new Map<number | "device", SeenPatch>(); // what this run has set, over what was read
const listeners = new Set<() => void>();
const cache = new Map<number | "device", Seen>();

function current(user: UserDto | null): Seen {
  const key = onServer(user) ? user!.id : "device";
  const base: Seen = onServer(user)
    ? { seen: user!.whats_new_seen ?? null, since: user!.whats_new_since ?? null, setup: user!.setup_done ?? null }
    : { seen: read(KEYS.seen), since: read(KEYS.since), setup: read(KEYS.setup) };
  const next = { ...base, ...written.get(key) };
  const old = cache.get(key);
  if (old && old.seen === next.seen && old.since === next.since && old.setup === next.setup) return old;
  cache.set(key, next);
  return next;
}

export function writeSeen(user: UserDto | null, patch: SeenPatch): void {
  const key = onServer(user) ? user!.id : "device";
  written.set(key, { ...written.get(key), ...patch });
  const entries = Object.entries(patch) as [keyof Seen, string][];
  if (onServer(user)) {
    const changes = Object.fromEntries(entries.map(([k, v]) => [FIELDS[k], v]));
    api.updateAccount(changes).catch(() => undefined); // offline: asked again at the next start
  } else {
    for (const [k, v] of entries) { try { localStorage.setItem(KEYS[k], v); } catch { /* blocked storage: this visit only */ } }
  }
  listeners.forEach((l) => l());
}

/** For tests. */
export function resetSeen(): void { written.clear(); cache.clear(); }

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export function useSeen(): { seen: Seen; write: (patch: SeenPatch) => void } {
  const { user } = useAuth();
  const get = () => current(user);
  const seen = useSyncExternalStore(subscribe, get, get);
  const write = useCallback((patch: SeenPatch) => writeSeen(user, patch), [user]);
  return { seen, write };
}
