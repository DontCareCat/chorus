/* A choice kept on this device (localStorage) and shared by everything that shows it: a switch in What's new, in the setup guide
   and in Settings must agree at once. */
import { useSyncExternalStore } from "react";

export function deviceChoice<T>(key: string, parse: (raw: string | null) => T, format: (v: T) => string) {
  const listeners = new Set<() => void>();
  let memory: string | null = null; // used while storage is blocked: the choice lasts for this visit
  const raw = (): string | null => {
    try { return localStorage.getItem(key); } catch { return memory; }
  };
  const get = (): T => parse(raw());
  const set = (v: T): void => {
    memory = format(v);
    try { localStorage.setItem(key, memory); } catch { /* lasts for this visit only */ }
    listeners.forEach((l) => l());
  };
  const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
  return { get, set, use: (): T => useSyncExternalStore(subscribe, get, get) };
}
