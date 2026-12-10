import { useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { en } from "../../i18n/en";
import { noAutofill } from "../../lib/noAutofill";
import { hexFromOklch, hexToHsv, hsvToHex, mix, oklchOf } from "../../themes/color";

const t = en.themes.editor;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Six colours that go with `hex`: softer, the neighbours, the opposite, lighter and darker. */
export function nearby(hex: string, bg: string): string[] {
  const [l, c, h] = oklchOf(hex);
  return [mix(hex, bg, 0.25), hexFromOklch([l, c, (h + 30) % 360]), hexFromOklch([l, c, (h + 330) % 360]), hexFromOklch([l, c, (h + 180) % 360]), hexFromOklch([Math.min(0.97, l + 0.12), c, h]), hexFromOklch([Math.max(0.08, l - 0.12), c, h])];
}

interface Props {
  name: string;
  where: string;
  value: string;
  /** the background of the theme, the softer of the nearby colours leans to it */
  bg: string;
  own: string[];
  onChange: (hex: string) => void;
  /** the readability tag and what it is measured against */
  grade: ReactNode;
  /** the Lines colour can be worked out from the others */
  auto?: { on: boolean; set: () => void };
  /** the button that closes the picker ("Done", "Back to list") */
  close?: { label: string; run: () => void };
  /** false: opened under its row, which already names the colour (the close button then follows the hex field) */
  head?: boolean;
}

/** A square for brightness and colour strength, a hue strip, a hex field and swatches. Remount it (a key) for another colour. */
export function ColorPicker({ name, where, value, bg, own, onChange, grade, auto, close, head = true }: Props) {
  const [hue, setHue] = useState(() => hexToHsv(value)[0]);
  const [typed, setTyped] = useState<string | null>(null);
  const [, s, v] = hexToHsv(value);

  const choose = (hex: string) => { setTyped(null); setHue(hexToHsv(hex)[0]); onChange(hex); };
  const at = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [clamp01((e.clientX - r.left) / (r.width || 1)), clamp01((e.clientY - r.top) / (r.height || 1))] as const;
  };
  const field = (e: ReactPointerEvent<HTMLDivElement>) => { const [x, y] = at(e); setTyped(null); onChange(hsvToHex(hue, x, 1 - y)); };
  const strip = (e: ReactPointerEvent<HTMLDivElement>) => { const h = Math.min(359.9, at(e)[0] * 360); setHue(h); setTyped(null); onChange(hsvToHex(h, s, v)); };
  const drag = (run: (e: ReactPointerEvent<HTMLDivElement>) => void) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => { e.currentTarget.setPointerCapture?.(e.pointerId); run(e); },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => { if (e.buttons) run(e); },
  });
  const step = (key: string): [number, number] | null =>
    key === "ArrowLeft" ? [-1, 0] : key === "ArrowRight" ? [1, 0] : key === "ArrowUp" ? [0, 1] : key === "ArrowDown" ? [0, -1] : null;
  const swatches = (label: string, list: string[]) => (
    <div className="th-pk-sws">
      <small>{label}</small>
      <div className="th-swr">
        {list.map((h, i) => <button key={i} type="button" aria-label={h} aria-pressed={h.toLowerCase() === value.toLowerCase()} style={{ background: h }} onClick={() => choose(h)} />)}
      </div>
    </div>
  );

  return (
    <div className="th-pk">
      {head && <div className="th-pk-head">
        <span className="th-pk-sw" style={{ background: value }} />
        <div className="srow-text"><strong>{name}</strong><small>{where}</small></div>
        {close && <button type="button" className="btn secondary small" onClick={close.run}>{close.label}</button>}
      </div>}
      <div
        className="th-pk-field" role="slider" tabIndex={0} aria-label={t.sv} aria-valuenow={Math.round(v * 100)} aria-valuetext={value}
        style={{ background: `linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,${hsvToHex(hue, 1, 1)})` }} {...drag(field)}
        onKeyDown={(e) => { const d = step(e.key); if (d) { e.preventDefault(); setTyped(null); onChange(hsvToHex(hue, clamp01(s + d[0] * 0.02), clamp01(v + d[1] * 0.02))); } }}
      >
        <span className="th-pk-dot" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: value }} />
      </div>
      <div
        className="th-pk-hue" role="slider" tabIndex={0} aria-label={t.hue} aria-valuemin={0} aria-valuemax={359} aria-valuenow={Math.round(hue)} {...drag(strip)}
        onKeyDown={(e) => { const d = step(e.key); if (d) { e.preventDefault(); const h = (hue + (d[0] + d[1]) * 4 + 360) % 360; setHue(h); setTyped(null); onChange(hsvToHex(h, s, v)); } }}
      >
        <span className="th-pk-hdot" style={{ left: `${hue / 3.6}%`, background: hsvToHex(hue, 1, 1) }} />
      </div>
      <div className="th-pk-row">
        <input
          type="text" className="th-field th-pk-hex" {...noAutofill("theme-hex")} aria-label={t.hex} spellCheck={false} value={typed ?? value.toUpperCase()}
          onBlur={() => setTyped(null)}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (/^#?[0-9a-fA-F]{6}$/.test(raw)) choose((raw.startsWith("#") ? raw : `#${raw}`).toLowerCase());
            setTyped(e.target.value);
          }}
        />
        {!head && close && <button type="button" className="btn secondary small" onClick={close.run}>{close.label}</button>}
        {grade}
        {auto && <button type="button" className="chip" aria-pressed={auto.on} onClick={() => { setTyped(null); auto.set(); }}>{t.auto}</button>}
      </div>
      {swatches(t.fromTheme, own)}
      {swatches(t.close, nearby(value, bg))}
    </div>
  );
}
