/** The colour of an album cover, for the surfaces tinted with it (the queue bar and list, guide section 19): the most widespread colour,
 *  leaning to the vivid ones as Spotify does. Only hue and chroma are taken; the lightness is the theme's, so text always reads. */
export interface Tint {
  /** OKLCH hue, degrees */
  h: number;
  /** OKLCH chroma; 0 = a cover without a colour of its own (black, white, grey) */
  c: number;
}

const BINS = 24;
/** Under this share of coloured pixels the cover counts as grey. */
const MIN_COLOURED = 0.06;

const linear = (v: number): number => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

export function oklab(r: number, g: number, b: number): [number, number, number] {
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** `rgba`: the pixels of a small copy of the cover. */
export function dominantTint(rgba: ArrayLike<number>): Tint {
  const bins = Array.from({ length: BINS }, () => ({ w: 0, a: 0, b: 0, c: 0 }));
  let total = 0, coloured = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < 128) continue;
    total++;
    const [L, a, b] = oklab(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
    const c = Math.hypot(a, b);
    if (c < 0.035 || L < 0.12 || L > 0.97) continue;
    coloured++;
    const bin = bins[Math.floor(((Math.atan2(b, a) / (2 * Math.PI) + 1) % 1) * BINS) % BINS]!;
    const w = 0.04 + c; // widespread first, vivid ahead of dull
    bin.w += w; bin.a += a * w; bin.b += b * w; bin.c += c * w;
  }
  if (!total || coloured / total < MIN_COLOURED) return { h: 0, c: 0 };
  // a colour that straddles two bins must not lose to a rarer one that fits in one
  const around = (i: number) => [bins[(i + BINS - 1) % BINS]!, bins[i]!, bins[(i + 1) % BINS]!];
  let best = 0, bestW = -1;
  for (let i = 0; i < BINS; i++) {
    const w = around(i).reduce((s, x) => s + x.w, 0) + bins[i]!.w * 0.01;
    if (w > bestW) { best = i; bestW = w; }
  }
  const [w, a, b, c] = around(best).reduce((s, x) => [s[0] + x.w, s[1] + x.a, s[2] + x.b, s[3] + x.c], [0, 0, 0, 0] as [number, number, number, number]);
  return { h: Math.round((Math.atan2(b / w, a / w) * 180 / Math.PI + 360) % 360), c: Math.round((c / w) * 1000) / 1000 };
}

const cache = new Map<string, Promise<Tint | null>>();

/** The tint of the image at `url`; null when it cannot be read (no cover, or a host that does not let its pixels be read). */
export function loadTint(url: string): Promise<Tint | null> {
  let p = cache.get(url);
  if (!p) {
    p = new Promise<Tint | null>((done) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 32;
          const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
          ctx.drawImage(img, 0, 0, 32, 32);
          done(dominantTint(ctx.getImageData(0, 0, 32, 32).data));
        } catch { done(null); }
      };
      img.onerror = () => done(null);
      // a URL of its own: the copy an <img> already fetched without CORS may be cached, and the pixels of that one cannot be read
      img.src = `${url}${url.includes("?") ? "&" : "?"}tint=1`;
    });
    cache.set(url, p);
  }
  return p;
}
