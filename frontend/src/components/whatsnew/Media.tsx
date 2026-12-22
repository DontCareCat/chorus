import { useEffect, useRef, useState } from "react";
import { en } from "../../i18n/en";
import { Icon } from "../Icon";
import type { Media } from "../../whatsnew/releases";

/** A clip or a still in a phone frame (or a wide frame for a PC screenshot). A clip plays only while its page is current; reduced
    motion and battery saver keep it on its first frame until it is asked to play. */
export function MediaFrame({ media, current, still, wide }: { media: Media; current: boolean; still: boolean; wide?: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(still);
  const [done, setDone] = useState(0);
  const play = media.kind === "video" && current && !paused;
  useEffect(() => {
    if (!current) { setPaused(still); setDone(0); const v = video.current; if (v) { v.pause(); v.currentTime = 0; } }
  }, [current, still]);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const apply = () => { if (play && !document.hidden) void v.play()?.catch(() => setPaused(true)); else v.pause(); };
    apply();
    document.addEventListener("visibilitychange", apply);
    return () => document.removeEventListener("visibilitychange", apply);
  }, [play, media.src]);
  const toggle = () => setPaused((p) => !p);
  return (
    <div className={`wn-frame${wide ? " wide" : ""}`} style={media.ratio && !wide ? { ["--r" as string]: media.ratio } : undefined}>
      {media.kind === "image"
        ? <img src={media.src} alt="" draggable={false} />
        : <video ref={video} src={media.src} poster={media.poster} muted loop playsInline preload="auto" onTimeUpdate={(e) => { const v = e.currentTarget; setDone(v.duration ? v.currentTime / v.duration : 0); }} />}
      {media.kind === "video" && (still && paused
        ? <button type="button" className="wn-bigplay" aria-label={en.whatsNew.play} onClick={toggle}><Icon name="playArrow" /></button>
        : <>
            <span className="wn-line" aria-hidden="true" style={{ transform: `scaleX(${done})` }} />
            <button type="button" className="wn-pause" aria-label={paused ? en.whatsNew.play : en.whatsNew.pause} onClick={toggle}><Icon name={paused ? "playArrow" : "pauseBars"} /></button>
          </>)}
    </div>
  );
}
