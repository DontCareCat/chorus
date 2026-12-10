/* Whether the What's new pop-up is up: opened by the pill, Settings > About, #/whats-new or by itself after an update. */
import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();
const set = (v: boolean) => { if (v !== open) { open = v; listeners.forEach((l) => l()); } };
export const openWhatsNew = (): void => set(true);
export const closeWhatsNew = (): void => set(false);
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useWhatsNewOpen = (): boolean => useSyncExternalStore(subscribe, () => open, () => open);
