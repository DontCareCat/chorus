/** Answer words stay on one line and shrink to fit, down to this share of their CSS size (design guide section 6, beta 0.3.1). */
export const FIT_MIN = 0.72;

/**
 * The largest size (in 0.5 px steps, at most `base`, at least base * FIT_MIN) at which the text fits `available` px, given `widthAt(size)` =
 * the text's one-line width at that size. `wrap` = it does not fit even at the minimum (then it may wrap, never with a hyphen).
 */
export function fitLine(base: number, available: number, widthAt: (size: number) => number): { size: number; wrap: boolean } {
  const min = base * FIT_MIN;
  const fits = (s: number) => widthAt(s) <= available + 0.5;
  if (fits(base)) return { size: base, wrap: false };
  // text width is close to proportional to the size: start there, then step down until it fits
  let size = Math.max(min, Math.min(base, Math.floor(((base * available) / Math.max(1, widthAt(base))) * 2) / 2));
  while (!fits(size) && size > min) size = Math.max(min, size - 0.5);
  return { size, wrap: !fits(size) };
}
