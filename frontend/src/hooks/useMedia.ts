import { useEffect, useState } from "react";

const match = (query: string) => window.matchMedia?.(query).matches ?? false;

/** True while the media query matches. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => match(query));
  useEffect(() => {
    const list = window.matchMedia?.(query);
    if (!list) return;
    const change = () => setOn(list.matches);
    change();
    list.addEventListener?.("change", change);
    return () => list.removeEventListener?.("change", change);
  }, [query]);
  return on;
}
