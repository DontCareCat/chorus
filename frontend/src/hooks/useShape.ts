/* The three drawings of What's new and the setup guide: a phone upright, a phone on its side (also a touch tablet either way, guide section 20), a PC. */
import { useEffect, useState } from "react";
import { useLayout } from "./useLayout";

export type Shape = "phone" | "land" | "wide";
export function useShape(): Shape {
  const layout = useLayout();
  const read = () => window.matchMedia?.("(orientation: landscape)").matches ?? false;
  const [landscape, setLandscape] = useState(read);
  useEffect(() => {
    const q = window.matchMedia?.("(orientation: landscape)");
    const on = () => setLandscape(q?.matches ?? false);
    q?.addEventListener("change", on);
    return () => q?.removeEventListener("change", on);
  }, []);
  return layout === "phone" ? (landscape ? "land" : "phone") : "wide";
}

