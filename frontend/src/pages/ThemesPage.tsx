import { useCallback, useEffect, useState } from "react";
import { ActionMenu } from "../components/ActionMenu";
import type { ActionItem } from "../components/ActionMenu";
import { useConfirm } from "../components/Confirm";
import { Icon } from "../components/Icon";
import { Select } from "../components/Select";
import { PickerRow, SectionNav, SwitchRow, ChoiceRow } from "../components/SettingsKit";
import { PreviewFrame, ThemePreview } from "../components/themes/ThemePreview";
import { ImportSheet, readThemeFile, ShareSheet } from "../components/themes/ThemeSheets";
import { ThemeTile } from "../components/themes/ThemeTile";
import { Toast, useToast } from "../components/Toast";
import { useAsync } from "../hooks/useAsync";
import { useAuth } from "../hooks/useAuth";
import { useLayout } from "../hooks/useLayout";
import { useMedia } from "../hooks/useMedia";
import { createTheme, deleteTheme, findTheme, loadThemes, pickTheme, setFx, setMatch, setPlayer, setSide, useThemes } from "../hooks/useTheme";
import { useThumb } from "../hooks/useThumb";
import { en } from "../i18n/en";
import { paths } from "../router";
import { api, ApiError } from "../services/api";
import { BUILTIN, PRESETS } from "../themes/presets";
import { freeName, MAX_THEMES } from "../themes/theme";
import type { Theme, ThemeData } from "../themes/theme";
import { JUMP_KEY, settingsSections } from "./SettingsPage";
import { NEW_NAME_KEY } from "./ThemeEditorPage";

const t = en.themes;
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);
const dataOf = (x: Theme, name: string): ThemeData => ({ name, base: x.base, colors: x.colors, effects: x.effects });

/** Settings > Appearance > Themes (design guide section 29): the gallery with a preview, the switches, the person's own themes. */
export function ThemesPage() {
  const { user } = useAuth();
  const phone = useLayout() === "phone";
  const confirm = useConfirm();
  const state = useThemes();
  const { theme, custom, fx, match } = state;
  const playerThumb = useThumb();
  const sync = useAsync(() => api.syncStatus(), []);
  const [toast, setToast] = useToast(2500);
  const say = useCallback((kind: "ok" | "error", text: string) => setToast({ kind, text }), [setToast]);
  const [menu, setMenu] = useState<{ theme: Theme; anchor: HTMLElement } | null>(null);
  const [share, setShare] = useState<Theme | null>(null);
  const [importing, setImporting] = useState<string | null>(null);
  const sections = settingsSections(user !== null, !!user?.is_admin);
  const jump = (id: string) => { sessionStorage.setItem(JUMP_KEY, id); location.hash = paths.settings(); };
  useEffect(() => { window.scrollTo?.(0, 0); loadThemes().catch((e) => say("error", msg(e))); }, [say]);
  useEffect(() => { // a .chorus-theme file opened with the phone app: its text waits here for the import dialog
    const take = () => {
      let text: string | null = null;
      try { text = sessionStorage.getItem("chorus-shared-theme"); sessionStorage.removeItem("chorus-shared-theme"); } catch { /* storage blocked */ }
      if (text !== null) setImporting(text);
    };
    take();
    window.addEventListener("chorus-shared-theme", take);
    return () => window.removeEventListener("chorus-shared-theme", take);
  }, []);

  const use = (x: Theme) => {
    if (x.id === theme.id) return;
    const undo = pickTheme(x.id);
    setToast({ kind: "ok", text: t.applied(x.name), action: { label: t.undo, run: undo } });
  };
  const edit = (x: Theme) => { location.hash = x.group === "custom" ? paths.themeEdit(x.id) : paths.themeNew(x.id); };
  const newTheme = () => {
    sessionStorage.setItem(NEW_NAME_KEY, freeName(t.myName(custom.length + 1), custom.map((x) => x.name)));
    location.hash = paths.themeNew(theme.id);
  };
  const names = () => [...BUILTIN, ...PRESETS, ...custom].map((x) => x.name);

  const add = async (data: ThemeData, andUse: boolean) => {
    if (custom.length >= MAX_THEMES) { say("error", t.limit); return; }
    try {
      const made = await createTheme({ ...data, name: freeName(data.name, names()) });
      setImporting(null);
      if (andUse) pickTheme(made.id);
      say("ok", andUse ? t.imp.addedUse(made.name) : t.imp.added(made.name));
    } catch (e) { say("error", msg(e)); }
  };
  const duplicate = async (x: Theme) => {
    if (custom.length >= MAX_THEMES) { say("error", t.limit); return; }
    try {
      const made = await createTheme(dataOf(x, freeName(t.copyName(x.name).slice(0, 40), names())));
      say("ok", t.duplicated(made.name));
    } catch (e) { say("error", msg(e)); }
  };
  const remove = async (x: Theme) => {
    if (!(await confirm({ title: t.deleteConfirm(x.name), body: t.deleteBody, action: t.deleteAction }))) return;
    try { await deleteTheme(x.id); say("ok", t.deleted(x.name)); } catch (e) { say("error", msg(e)); }
  };

  const items = (x: Theme): ActionItem[] => x.group === "custom"
    ? [{ id: "edit", icon: "edit", label: t.menu.edit }, { id: "duplicate", icon: "copy", label: t.menu.duplicate }, { id: "share", icon: "share", label: t.menu.share }, { id: "delete", icon: "trash", label: t.menu.remove, danger: true, divider: true }]
    : [{ id: "edit", icon: "edit", label: t.menu.editCopy }, { id: "share", icon: "share", label: t.menu.share }];
  const pick = (id: string) => {
    const x = menu!.theme;
    setMenu(null);
    if (id === "edit") edit(x);
    else if (id === "duplicate") void duplicate(x);
    else if (id === "share") setShare(x);
    else void remove(x);
  };

  const options = [...BUILTIN, ...PRESETS, ...custom].map((x) => ({ value: x.id, label: x.name }));
  const showingNight = useMedia("(prefers-color-scheme: dark)");
  const grid = (list: readonly Theme[], extra?: boolean) => (
    <ul className="th-grid">
      {list.map((x) => <ThemeTile key={x.id} theme={x} on={x.id === theme.id} fx={fx} onTap={() => use(x)} onMore={(anchor) => setMenu({ theme: x, anchor })} />)}
      {extra && <li className="th-tl"><button type="button" className="th-new" onClick={newTheme}><Icon name="add" />{t.newTheme}</button></li>}
    </ul>
  );
  const s = sync.data;

  return (
    <>
      <div className="page-head"><h1>{en.settings.title}</h1></div>
      <div className="settings-layout" data-phone={phone || undefined}>
        {!phone && <SectionNav sections={sections} current="appearance" onJump={jump} phone={false} />}
        <div
          className="settings-body subpage"
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
          onDrop={(e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); void readThemeFile(f).then(setImporting); } }}
        >
          <header className="sub-head">
            {!phone && <a className="crumb" href={paths.settings()} onClick={() => sessionStorage.setItem(JUMP_KEY, "appearance")}><Icon name="arrowBack" />{t.crumb}</a>}
            <h2>{t.title}</h2>
            <p>{t.help}</p>
          </header>
          <div className="th-cols">
            <aside className="th-side">
              <PreviewFrame
                title={theme.name} sub={theme.group === "builtin" ? t.kinds.builtin : theme.group === "preset" ? (theme.blurb ?? t.kinds.preset) : t.kinds.custom}
                foot={
                  <div className="th-acts">
                    <button type="button" className="btn secondary small" onClick={() => edit(theme)}><Icon name="edit" />{theme.group === "custom" ? t.editThis : t.editCopy}</button>
                    <button type="button" className="btn small" onClick={newTheme}><Icon name="add" />{t.newTheme}</button>
                  </div>
                }
              >
                <ThemePreview theme={theme} fx={fx} label={t.preview} />
              </PreviewFrame>
            </aside>
            <div className="th-main">
              <section className="scard">
                <div className="scard-body">
                  <SwitchRow title={t.match} help={t.matchHelp} checked={match} onChange={setMatch} />
                  {match && (
                    <>
                      <PickerRow title={t.day} help={showingNight ? t.dayHelp : t.sideNow(t.dayHelp)}>
                        <Select row ariaLabel={t.day} value={findTheme(state.day, custom).id} options={options} onChange={(id: string) => setSide("day", id)} />
                      </PickerRow>
                      <PickerRow title={t.night} help={showingNight ? t.sideNow(t.nightHelp) : t.nightHelp}>
                        <Select row ariaLabel={t.night} value={findTheme(state.night, custom).id} options={options} onChange={(id: string) => setSide("night", id)} />
                      </PickerRow>
                    </>
                  )}
                  <ChoiceRow title={t.player}>
                    <div className="segmented thumbs" role="group" aria-label={t.player} ref={playerThumb}>
                      <button type="button" aria-pressed={state.player === "floating"} onClick={() => setPlayer("floating")}>{t.floating}</button>
                      <button type="button" aria-pressed={state.player === "docked"} onClick={() => setPlayer("docked")}>{t.docked}</button>
                    </div>
                  </ChoiceRow>
                  <SwitchRow title={t.moving} help={t.movingHelp} checked={fx} onChange={setFx} />
                  {state.paused && <p className="th-warn">{t.paused[state.paused]}</p>}
                </div>
              </section>
              <h3 className="scard-label">{t.builtin}</h3>
              {grid(BUILTIN)}
              <h3 className="scard-label">{t.presets}</h3>
              {grid(PRESETS)}
              <div className="th-ghead">
                <h3 className="scard-label">{t.yours}</h3>
                {s?.connected && !s.guest && <span className="th-cloud"><Icon name="cloudDone" />{t.saved}</span>}
                {s && s.available && !s.connected && !s.guest && <span className="th-cloud"><Icon name="cloudOff" />{t.onlyHere} <a href={paths.settings()} onClick={() => sessionStorage.setItem(JUMP_KEY, "sync")}>{t.setUpSync}</a></span>}
              </div>
              {grid(custom, true)}
              <div className="th-acts th-import">
                <button type="button" className="btn secondary" onClick={() => setImporting("")}><Icon name="download" />{t.importTheme}</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      {menu && <ActionMenu label={menu.theme.name} phone={phone} anchor={menu.anchor} items={items(menu.theme)} onPick={pick} onClose={() => setMenu(null)} />}
      {share && <ShareSheet theme={share} fx={fx} say={say} onClose={() => setShare(null)} />}
      {importing !== null && <ImportSheet fx={fx} initial={importing} onAdd={add} onClose={() => setImporting(null)} />}
      <div className="toast-lane"><Toast toast={toast} pill={toast?.kind === "ok" && !toast.action} onDismiss={() => setToast(null)} /></div>
    </>
  );
}
