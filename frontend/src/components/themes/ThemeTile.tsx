import { useRef } from "react";
import type { CSSProperties } from "react";
import { useLongPress } from "../../hooks/useLongPress";
import { en } from "../../i18n/en";
import { tokens, speedVars, varsOf } from "../../themes/theme";
import type { Theme, ThemeData } from "../../themes/theme";
import { Icon } from "../Icon";

const t = en.themes;

/** The moving effect a theme is named after ("RGB border", "Stars"), or "". */
export function animLabel(theme: ThemeData): string {
  const { border, background } = theme.effects;
  if (border !== "none") return t.imp.border(t.borders[border][0]!);
  return background !== "none" ? t.backgrounds[background][0]! : "";
}

/** The small picture of a theme: background, a card, the accent line and the two answer colours, with its own effects. */
export function Swatch({ theme, fx }: { theme: ThemeData & { tokens?: Theme["tokens"] }; fx: boolean }) {
  return (
    <span
      className="th-sw" aria-hidden="true" style={{ ...varsOf(tokens(theme)), ...speedVars(theme.effects.speed) } as CSSProperties}
      data-pfxb={fx ? theme.effects.border : "none"} data-pfxg={fx ? theme.effects.background : "none"}
    >
      <span className="th-bg" />
      <span className="th-sw-card"><i className="th-sw-aa">Aa</i><i className="th-sw-dot" /></span>
      <span className="th-sw-line" /><span className="th-sw-ok" /><span className="th-sw-wr" />
      <span className="th-ring" />
    </span>
  );
}

export function ThemeTile({ theme, on, fx, onTap, onMore }: { theme: Theme; on: boolean; fx: boolean; onTap: () => void; onMore: (anchor: HTMLElement) => void }) {
  const anim = animLabel(theme);
  const tile = useRef<HTMLButtonElement>(null);
  const press = useLongPress({ onLongPress: () => onMore(tile.current!), touchOnly: false }); // the menu of the ⋮ button, which a phone does not have
  return (
    <li className="th-tl">
      <button type="button" className="th-tile" aria-pressed={on} aria-label={on ? `${theme.name}, ${t.inUse}` : theme.name} data-theme-tile={theme.id} ref={tile}
        {...press.handlers}
        onPointerDown={(e) => { if (e.button === 0) press.handlers.onPointerDown(e); }}
        onClick={() => { if (!press.consumeClick()) onTap(); }}
        onContextMenu={(e) => { e.preventDefault(); onMore(e.currentTarget); }} // a right click, the menu key, a screen reader's hold
      >
        <Swatch theme={theme} fx={fx} />
        <span className="th-name">{theme.name}</span>
        {anim && <span className="th-anim"><Icon name="radar" /><span>{anim}</span></span>}
        <span className="th-check"><Icon name="check" /></span>
      </button>
      <button type="button" className="th-more" aria-label={t.more(theme.name)} aria-haspopup="menu" onClick={(e) => onMore(e.currentTarget)}><Icon name="more" /></button>
    </li>
  );
}
