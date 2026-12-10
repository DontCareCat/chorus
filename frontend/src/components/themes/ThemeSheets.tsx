import { useRef, useState } from "react";
import { en } from "../../i18n/en";
import { writeClipboardText } from "../../lib/clipboard";
import { saveFile, shareFile } from "../../lib/save-file";
import { encodeTheme, fileName, grade, MAX_FILE, readThemeText, themeFile, tokens } from "../../themes/theme";
import type { ThemeData, ThemeError } from "../../themes/theme";
import { contrast } from "../../themes/color";
import { Dialog } from "../Dialog";
import { Icon } from "../Icon";
import { animLabel, Swatch } from "./ThemeTile";

const t = en.themes;
type Say = (kind: "ok" | "error", text: string) => void;

export function ShareSheet({ theme, fx, say, onClose }: { theme: ThemeData; fx: boolean; say: Say; onClose: () => void }) {
  const code = encodeTheme(theme);
  const file = fileName(theme.name);
  const copy = async () => {
    try {
      await writeClipboardText(code);
      say("ok", t.share.copied);
    } catch {
      say("error", t.share.copyFailed); // no clipboard on a plain-http address: the code below can be selected by hand
    }
  };
  const save = async () => {
    try {
      if (await shareFile(file, "application/json", themeFile(theme))) return; // the phone's share sheet says the rest
      await saveFile(file, "application/json", new TextEncoder().encode(themeFile(theme)));
      say("ok", t.share.saved(file));
    } catch (e) {
      say("error", e instanceof Error ? e.message : en.errors.generic);
    }
  };
  return (
    <Dialog title={t.share.title(theme.name)} subtitle={t.share.help} onClose={onClose} className="th-dialog">
      <div className="th-mini"><Swatch theme={theme} fx={fx} /><div className="srow-text"><strong>{file}</strong><small>{t.share.what}</small></div></div>
      <p className="th-label">{t.share.code}</p>
      <div className="th-code">{code}</div>
      <div className="th-stack">
        <button type="button" className="btn" onClick={() => void copy()}><Icon name="copy" />{t.share.copy}</button>
        <button type="button" className="btn secondary" onClick={() => void save()}><Icon name="file" />{t.share.file}</button>
      </div>
    </Dialog>
  );
}

/** Paste a code or open a file; nothing is added until one of the two buttons. */
export function ImportSheet({ fx, initial = "", onAdd, onClose }: { fx: boolean; initial?: string; onAdd: (theme: ThemeData, use: boolean) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const parsed = text.trim() ? readThemeText(text) : null;
  const theme = parsed && "theme" in parsed ? parsed.theme : null;
  const error: ThemeError | null = parsed && "error" in parsed ? parsed.error : null;
  const ratio = theme ? contrast(theme.colors.text, tokens(theme).bg!) : 21;
  const add = async (use: boolean) => {
    if (!theme || busy) return;
    setBusy(true);
    try { await onAdd(theme, use); } finally { setBusy(false); }
  };
  const open = async (f: File | undefined) => {
    if (file.current) file.current.value = "";
    if (f) setText(await readThemeFile(f));
  };
  return (
    <Dialog title={t.importTheme} subtitle={t.imp.help} onClose={onClose} className="th-dialog">
      <label className="th-label">{t.share.code}
        <textarea className="th-field" placeholder="CHORUS-THEME-1:…" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} />
      </label>
      {error && <p className="th-err" role="alert">{t.imp.errors[error]}</p>}
      <div className="th-acts">
        <button type="button" className="btn secondary small" onClick={() => file.current?.click()}><Icon name="file" />{t.imp.choose}</button>
        <input ref={file} type="file" accept=".chorus-theme,.json,application/json,text/plain" hidden aria-label={t.imp.choose} onChange={(e) => void open(e.target.files?.[0])} />
      </div>
      {theme && (
        <>
          <div className="th-mini">
            <Swatch theme={theme} fx={fx} />
            <div className="srow-text">
              <strong>{theme.name}</strong>
              <small>{(theme.effects.border !== "none" ? t.imp.border(t.borders[theme.effects.border][0]!) : t.imp.noBorder) + " · " + (theme.effects.background !== "none" ? t.imp.background(animLabel({ ...theme, effects: { ...theme.effects, border: "none" } })) : t.imp.noBackground)}</small>
            </div>
          </div>
          {grade(ratio, 4.5).tone !== "ok" && <p className="th-warn">{t.imp.lowText(ratio.toFixed(1))}</p>}
          <div className="th-stack">
            <button type="button" className="btn" disabled={busy} onClick={() => void add(true)}>{t.imp.addUse}</button>
            <button type="button" className="btn secondary" disabled={busy} onClick={() => void add(false)}>{t.imp.add}</button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** The text of a chosen or dropped file; one too large to be a theme reads as damaged. */
export async function readThemeFile(f: File): Promise<string> {
  return f.size > MAX_FILE ? "{" : f.text();
}
