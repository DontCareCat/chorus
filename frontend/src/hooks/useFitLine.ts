import { useLayoutEffect, useRef } from "react";
import { fitLine } from "../lib/fit-line";

/**
 * Keeps an answer word on one line: when it is wider than its box it shrinks until it fits (down to 72% of its CSS size); only when even
 * that is too wide does it get `data-wrap` (wrap at spaces, or between letters, never with a hyphen). Fitted when the text changes, when the
 * box is resized and once the fonts have loaded; never animated.
 */
export function useFitLine<T extends HTMLElement>(content: string) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      el.removeAttribute("data-wrap");
      const base = parseFloat(getComputedStyle(el).fontSize);
      if (!base || !el.clientWidth) return;
      const { size, wrap } = fitLine(base, el.clientWidth, (s) => { el.style.fontSize = `${s}px`; return el.scrollWidth; });
      el.style.fontSize = size === base ? "" : `${size}px`;
      if (wrap) el.setAttribute("data-wrap", "true");
    };
    fit();
    let gone = false;
    document.fonts?.ready.then(() => { if (!gone) fit(); }, () => undefined);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => fit());
    ro?.observe(el.parentElement ?? el);
    return () => { gone = true; ro?.disconnect(); };
  }, [content]);
  return ref;
}
