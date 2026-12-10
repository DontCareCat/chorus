import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { loadTint } from "../lib/cover-tint";
import type { Tint } from "../lib/cover-tint";
import { api } from "../services/api";
import type { SongDto } from "../services/api";

/** Style and class that tint a surface with the song's cover colour (styles.css `.tinted`); empty until there is a song. */
export function useCoverTint(song: SongDto | undefined): { className: string; style: CSSProperties | undefined } {
  const id = song?.id;
  const thumb = !!song?.youtube_id && song.has_cover !== true;
  const url = !song ? null : thumb ? `https://i.ytimg.com/vi/${song.youtube_id}/mqdefault.jpg` : song.has_cover !== false ? api.coverUrl(song.id) : null;
  const [found, setFound] = useState<{ url: string; tint: Tint | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    void loadTint(url).then((tint) => live && setFound({ url, tint }));
    return () => { live = false; };
  }, [url]);
  if (id === undefined) return { className: "", style: undefined };
  // without a readable cover: the hue of the song's letter tile, quietly
  const tint = (found && found.url === url ? found.tint : null) ?? { h: (id * 47) % 360, c: 0.045 };
  return { className: " tinted", style: { "--cover-h": tint.h, "--cover-c": tint.c } as CSSProperties };
}
