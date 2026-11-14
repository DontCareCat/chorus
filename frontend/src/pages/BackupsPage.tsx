import { useEffect, useRef, useState } from "react";
import { ActionMenu } from "../components/ActionMenu";
import { useConfirm } from "../components/Confirm";
import { Icon } from "../components/Icon";
import { ActionRow, SectionNav, StepperRow, SwitchRow } from "../components/SettingsKit";
import { Toast, useToast } from "../components/Toast";
import { useAsync } from "../hooks/useAsync";
import { useAuth } from "../hooks/useAuth";
import { useLayout } from "../hooks/useLayout";
import { en } from "../i18n/en";
import { saveFile } from "../lib/save-file";
import { backupInSentence, backupTitle, backupWhen, bytes } from "../lib/sync";
import { paths } from "../router";
import { api, ApiError } from "../services/api";
import type { SyncBackupDto } from "../services/api";
import { JUMP_KEY, settingsSections } from "./SettingsPage";

const t = en.sync;
const p = t.backupsPage;
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);
const KIND_ICON = { auto: "restore", manual: "person", restore: "shield" } as const;

/** Settings > Sync > Backups (design guide section 27): the Drive backups with their ⋮ menus, and the backup file. */
export function BackupsPage() {
  const { user } = useAuth();
  const phone = useLayout() === "phone";
  const confirm = useConfirm();
  const status = useAsync(() => api.syncStatus(), []);
  const s = status.data;
  const drive = !!s && s.connected && s.key_step === null && s.state !== "password";
  const backups = useAsync<SyncBackupDto[]>(() => (drive ? api.syncBackups() : Promise.resolve([])), [drive, s?.last_backup_at]);
  const [notice, setNotice] = useToast(2500);
  const say = (kind: "ok" | "error", text: string) => setNotice({ kind, text });
  const [working, setWorking] = useState(false);
  const [menu, setMenu] = useState<{ b: SyncBackupDto; anchor: HTMLElement } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const rows = backups.data ?? [];
  const sections = settingsSections(user !== null, !!user?.is_admin);
  const jump = (id: string) => { sessionStorage.setItem(JUMP_KEY, id); location.hash = paths.settings(); };
  useEffect(() => { window.scrollTo?.(0, 0); }, []);

  const change = async (patch: Parameters<typeof api.syncSettings>[0]) => {
    try { await api.syncSettings(patch); say("ok", en.settings.saved); status.reload(); } catch (e) { say("error", msg(e)); }
  };
  const backUp = async () => {
    setWorking(true);
    try { await api.syncBackUp(); say("ok", t.backedUp); backups.reload(); status.reload(); } catch (e) { say("error", msg(e)); } finally { setWorking(false); }
  };
  const restore = async (b: SyncBackupDto) => {
    if (!(await confirm({ title: t.restoreConfirm(backupInSentence(b.created)), body: t.restoreConfirmBody, action: t.restoreAction }))) return;
    try { await api.syncRestore(b.id); say("ok", t.restored); backups.reload(); status.reload(); } catch (e) { say("error", msg(e)); }
  };
  const download = async (b: SyncBackupDto) => {
    try {
      const blob = await api.syncBackupFile(b.id);
      await saveFile(`chorus-backup-${b.created.slice(0, 10)}.json`, "application/json", new Uint8Array(await blob.arrayBuffer()));
      say("ok", p.downloaded);
    } catch (e) { say("error", msg(e)); }
  };
  const remove = async (b: SyncBackupDto) => {
    if (!(await confirm({ title: p.deleteConfirm(backupInSentence(b.created)), body: p.deleteBody, action: p.deleteAction }))) return;
    try { backups.setData(await api.syncBackupDelete(b.id)); say("ok", p.deleted); status.reload(); } catch (e) { say("error", msg(e)); }
  };
  const save = async () => {
    try {
      const blob = await api.backupFile();
      await saveFile(`chorus-backup-${new Date().toISOString().slice(0, 10)}.json`, "application/json", new Uint8Array(await blob.arrayBuffer()));
      say("ok", t.fileSaved);
    } catch (e) { say("error", msg(e)); }
  };
  const restoreFile = async (f: File | undefined) => {
    if (file.current) file.current.value = "";
    if (!f) return;
    if (!(await confirm({ title: t.restoreFileConfirm, body: t.restoreFileBody, action: t.restoreAction }))) return;
    try { await api.restoreFile(f); say("ok", t.restored); } catch (e) { say("error", msg(e)); }
  };

  const latest = rows[0];
  return (
    <>
      <div className="page-head"><h1>{en.settings.title}</h1></div>
      <div className="settings-layout" data-phone={phone || undefined}>
        {!phone && <SectionNav sections={sections} current="sync" onJump={jump} phone={false} />}
        <div className="settings-body subpage">
          <header className="sub-head">
            {!phone && <a className="crumb" href={paths.settings()} onClick={() => sessionStorage.setItem(JUMP_KEY, "sync")}><Icon name="arrowBack" />{p.crumb}</a>}
            <h2>{p.title}</h2>
            <p>{p.help}</p>
          </header>
          {s && drive && (
            <>
              <section className="scard" data-section="backups-drive">
                <h3 className="scard-label">{p.driveLabel}</h3>
                <div className="scard-body">
                  <SwitchRow title={t.autoBackups} help={t.autoBackupsHelp} checked={s.backups_enabled} onChange={(v) => void change({ backups_enabled: v })} />
                  <StepperRow title={t.keep} help={t.keepHelp} value={s.backups_keep} label={t.keepValue(s.backups_keep)} canDown={s.backups_keep > 1} canUp={s.backups_keep < 30} onStep={(d) => void change({ backups_keep: s.backups_keep + d })} />
                  <ActionRow title={t.backUpNow} help={latest ? t.lastBackup(backupWhen(latest.created), bytes(latest.size)) : backups.loading ? undefined : t.noBackupYet}>
                    <button type="button" className="btn secondary small" disabled={working} onClick={() => void backUp()}>{working ? t.backingUp : t.backUpNow}</button>
                  </ActionRow>
                </div>
              </section>
              <section className="scard" data-section="backups-list">
                <h3 className="scard-sub">{p.onDrive(rows.length)}</h3>
                <div className="scard-body">
                  {rows.length === 0 ? <p className="muted bk-empty">{backups.loading ? "…" : p.none}</p> : (
                    <ul className="bklist">
                      {rows.map((b) => (
                        <li key={b.id} data-kind={b.kind}>
                          <span className="bk-ico"><Icon name={KIND_ICON[b.kind] ?? "restore"} /></span>
                          <div className="srow-text"><strong>{backupTitle(b.created)}</strong><small>{[b.device, bytes(b.size), t.backupKinds[b.kind]].filter(Boolean).join(" · ")}</small></div>
                          <button
                            type="button" className="ib bk-more" aria-label={p.more(backupTitle(b.created))} aria-haspopup="menu" aria-expanded={menu?.b.id === b.id} data-open={menu?.b.id === b.id || undefined}
                            onClick={(e) => setMenu(menu?.b.id === b.id ? null : { b, anchor: e.currentTarget })}
                          ><Icon name="more" /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            </>
          )}
          {s && !drive && <p className="muted sub-note">{p.noDrive}</p>}
          <section className="scard" data-section="backups-file">
            <h3 className="scard-label">{p.fileLabel}</h3>
            <div className="scard-body">
              <ActionRow title={t.file} help={p.fileHelp}>
                <button type="button" className="btn secondary small" onClick={() => void save()}><Icon name="download" />{t.saveFile}</button>
                <button type="button" className="btn secondary small" onClick={() => file.current?.click()}><Icon name="upload" />{t.restoreFile}</button>
                <input ref={file} type="file" accept=".json,.gz,application/json,application/gzip" hidden onChange={(e) => void restoreFile(e.target.files?.[0])} aria-label={t.restoreFile} />
              </ActionRow>
            </div>
          </section>
        </div>
      </div>
      {menu && (
        <ActionMenu
          label={backupTitle(menu.b.created)} phone={phone} anchor={menu.anchor} onClose={() => setMenu(null)}
          items={[{ id: "restore", icon: "restore", label: p.restore }, { id: "download", icon: "download", label: p.download }, { id: "delete", icon: "trash", label: p.delete, danger: true, divider: true }]}
          onPick={(id) => { const b = menu.b; setMenu(null); if (id === "restore") void restore(b); else if (id === "download") void download(b); else void remove(b); }}
        />
      )}
      <div className="toast-lane"><Toast toast={notice} pill={notice?.kind === "ok"} onDismiss={() => setNotice(null)} /></div>
    </>
  );
}
