import { useCallback, useState } from "react";

const KEY = "chorus-wait-right";

const stored = (): boolean => {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
};

/** Settings > Game > Wait for the right answer (guide section 27): off by default, remembered on this device. */
export function useWaitRight(): { on: boolean; setOn: (v: boolean) => void } {
  const [on, set] = useState<boolean>(stored);
  const setOn = useCallback((v: boolean) => {
    try { localStorage.setItem(KEY, v ? "1" : "0"); } catch { /* lasts for this visit only */ }
    set(v);
  }, []);
  return { on, setOn };
}
