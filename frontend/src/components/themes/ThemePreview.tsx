import type { CSSProperties, ReactNode } from "react";
import { useThemes } from "../../hooks/useTheme";
import { speedVars, tokens, varsOf } from "../../themes/theme";
import type { ColorKey, Theme, ThemeData } from "../../themes/theme";
import { Icon } from "../Icon";

const BARS = Array.from({ length: 30 }, (_, i) => (
  <i key={i} style={{ left: 2 + i * 5, height: [6, 10, 14, 9, 17, 12, 7, 15, 18, 11, 8, 13, 16, 10, 6][i % 15], opacity: i < 15 ? 0.32 : 0.2 }} />
));

/**
 * A small made-up screen with every element a theme colours (design guide section 29). `spot` dims all but one of them.
 * The words are decoration (German lyrics, English labels) and are hidden from screen readers.
 */
export function ThemePreview({ theme, fx, spot, label }: { theme: ThemeData & { tokens?: Theme["tokens"] }; fx: boolean; spot?: ColorKey | null; label: string }) {
  const vars = { ...varsOf(tokens(theme)), ...speedVars(theme.effects.speed) };
  const { player } = useThemes();
  const on = theme.effects.on.map((p) => `th-on-${p}`).join(" ");
  return (
    <div className="th-pvbox" role="img" aria-label={label}>
      <div
        className={`th-pv ${on}`} aria-hidden="true" data-spot={spot ?? ""} style={vars as CSSProperties}
        data-pfxb={fx ? theme.effects.border : "none"} data-pfxg={fx ? theme.effects.background : "none"} data-player={player}
      >
        <span className="th-bg" />
      <div className="th-p-top"><span className="th-pvi" data-el="text" style={{ display: "grid" }}><Icon name="arrowBack" /></span><div className="tt"><b className="th-pvi" data-el="text">Papierbrücke</b><small className="th-pvi" data-el="text">Mara Vell · Medium · DE</small></div><span className="th-p-pill th-pvi" data-el="surface">1,240<i>x3</i></span></div>
      <div className="th-p-lyr">
      <p className="th-p-l d2"><span className="th-pvi" data-el="text">Die Nacht ist kalt und leise</span></p>
      <p className="th-p-l d0"><span className="th-p-bar th-pvi" data-el="accent"></span><span className="th-pvi" data-el="text">wir sind im Herbst</span> <span className="th-p-blank th-pvi" data-el="accent"></span></p>
      <p className="th-p-l d1"><span className="th-pvi" data-el="text">die Briefe will ich</span> <b className="th-pvi th-c-ok" data-el="correct">verbrennen</b></p>
      <p className="th-p-l d1"><span className="th-pvi" data-el="text">und keiner war hier</span> <b className="th-pvi th-c-wr" data-el="wrong">anwesend</b></p>
      <p className="th-p-l d2"><span className="th-pvi" data-el="text">Nur war der</span> <b className="th-pvi th-c-al" data-el="almost">Wegg</b> <span className="th-pvi" data-el="text">am Ende</span></p>
      </div>
      <div className="th-p-ans"><span className="th-p-opt th-pvi" data-el="line text">eingezogen</span><span className="th-p-opt ok th-pvi" data-el="correct">eingreifen</span><span className="th-p-opt tried th-pvi" data-el="wrong">verbrennen</span><span className="th-p-opt th-pvi" data-el="line text">anwesenden</span></div>
      <div className="th-p-card th-fxc th-pvi" data-el="surface line"><span className="th-p-cover th-pvi" data-el="text">P</span><span className="tt"><b className="th-pvi" data-el="text">Papierbrücke</b><small><span className="th-pvi" data-el="text">Mara Vell</span><span className="th-p-tag th-pvi" data-el="line">DE</span></small></span><span className="th-p-disc th-pvi" data-el="fill"><Icon name="playArrow" /></span></div>
      <div className="th-p-row"><span className="th-p-field th-fxf th-pvi" data-el="surface accent">Find a song<u /></span><span className="th-p-btn th-pvi" data-el="fill">Start</span><span className="th-p-sw th-pvi" data-el="fill"></span></div>
      <div className="th-p-player th-fxbar th-pvi" data-el="surface"><span className="th-p-disc th-pvi" data-el="fill"><Icon name="pauseBars" /></span><span className="th-p-strip">{BARS}<span className="th-p-qm" style={{ left: 30, background: "var(--correct)" }}></span><span className="th-p-qm" style={{ left: 52, background: "var(--wrong)" }}></span><span className="th-p-qm" style={{ left: 104, background: "var(--text)" }}></span><span className="th-p-head th-pvi" data-el="accent"></span></span><span className="th-p-time th-pvi" data-el="text">-2:41</span></div>
      <div className="th-p-tabs th-pvi" data-el="line"><span className="on"><b className="th-pvi" data-el="fill"></b>Home</span><span><b></b>Playlists</span><span><b></b>Words</span><span><b></b>Scores</span><span><b></b>Settings</span></div>
      </div>
    </div>
  );
}

/** The preview in its frame, with a title line (and a button) under it. */
export function PreviewFrame({ title, sub, side, children, foot }: { title?: string; sub?: string; side?: ReactNode; foot?: ReactNode; children: ReactNode }) {
  return (
    <div className="th-frame">
      {children}
      {title && (
        <div className="th-pvlab">
          <div className="srow-text"><strong>{title}</strong><small>{sub}</small></div>
          {side}
        </div>
      )}
      {foot}
    </div>
  );
}
