// Copy of chorus-android packages/core/src/matching.ts (a port of backend app/services/game/matching.py). The game judges typed retries
// with it on the device (Wait for the right answer, guide section 27); the first answer is always judged by the server.
export const PREFIX_SHARE = 0.6;
export const MIN_PARTIAL_LEN = 3;

/** Python's str.casefold(), for the cases that differ from lower-casing in the supported languages. */
export const casefold = (s: string): string => s.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ").replaceAll("ſ", "s");

export function normalize(text: string): string {
  const decomposed = text.normalize("NFKD");
  let out = "";
  for (const c of decomposed) {
    if (/\p{M}/u.test(c)) continue;
    if (/[\p{L}\p{N}]/u.test(c)) out += c;
  }
  return casefold(out);
}

/** Fingerprint of a word as typing compares it (FNV-1a over the normalised letters), matching the backend's word_check. */
export function wordCheck(word: string): string {
  let h = 0x811c9dc5;
  for (const c of normalize(word)) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

/** Optimal string alignment distance: insertions, deletions, substitutions and swapped neighbours cost 1. */
export function editDistance(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev2: number[] = [];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i, ...new Array<number>(y.length).fill(0)];
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) cur[j] = Math.min(cur[j]!, prev2[j - 2]! + 1);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[y.length]!;
}

export const typoLimit = (length: number): number => (length < MIN_PARTIAL_LEN ? 0 : length <= 5 ? 1 : 2);

export type Match = "full" | "partial" | "none";

export function judge(typed: string, word: string): Match {
  const t = normalize(typed);
  const w = normalize(word);
  const tl = Array.from(t).length;
  const wl = Array.from(w).length;
  if (!tl || !wl) return "none";
  if (t === w) return "full";
  const limit = typoLimit(wl);
  if (limit && editDistance(t, w) <= limit) return "partial";
  if (wl >= MIN_PARTIAL_LEN) {
    if (tl >= MIN_PARTIAL_LEN && tl < wl && w.startsWith(t) && tl >= PREFIX_SHARE * wl) return "partial"; // cut short
    if (tl > wl && t.startsWith(w)) return "partial"; // an ending added
  }
  return "none";
}
