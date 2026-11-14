import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useConfirm } from "./Confirm";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { ActionRow, SettingsSection, SettingsSub, StepperRow, SwitchRow } from "./SettingsKit";
import { useAsync } from "../hooks/useAsync";
import { useSync } from "../hooks/useSync";
import { en } from "../i18n/en";
import { saveFile } from "../lib/save-file";
import { backupTitle, backupWhen, bytes, countdown, deviceIcon, deviceMeta, statusLine, storageShares } from "../lib/sync";
import type { StatusTone } from "../lib/sync";
import { paths } from "../router";
import { api, ApiError } from "../services/api";
import type { SyncBackupDto, SyncStatusDto, SyncStorageDto } from "../services/api";

const t = en.sync;
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);
type Say = (kind: "ok" | "error", text: string) => void;

const TONE_ICON = { ok: "checkCircle", busy: "spinner", off: "cloudOff", warn: "warning", error: "warning" } as const;

/** A settings row that says how something is doing: the icon carries the colour, the words always say it (design guide section 5, Status line). */
export function StatusRow({ tone, title, help, children }: { tone: StatusTone; title: string; help?: string; children?: ReactNode }) {
  return (
    <div className="srow" data-kind="status" data-s={tone} role="status">
      <span className="sico" data-s={tone}><span className={tone === "busy" ? "spinning" : undefined}><Icon name={TONE_ICON[tone]} /></span></span>
      <div className="srow-text"><strong>{title}</strong>{help && <small>{help}</small>}</div>
      {children && <div className="srow-actions">{children}</div>}
    </div>
  );
}

/** Title and the current item, the count on the right, a 6 px bar, the amount under it (guide section 5, Progress row). */
export function ProgressRow({ title, now, done, total, amount, fraction }: { title: string; now?: string; done: number; total: number; amount: string; fraction: number }) {
  return (
    <div className="srow" data-kind="progress">
      <div className="srow-text"><strong>{title}</strong>{now && <small>{t.progressNow(now)}</small>}</div>
      <span className="count" aria-hidden="true">{t.progressCount(done, total)}</span>
      <div className="pbar" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)} aria-valuetext={t.progressValue(done, total, amount)}><i style={{ width: `${Math.round(fraction * 100)}%` }} /></div>
      <small className="pmeta">{amount}</small>
    </div>
  );
}

/** Drive's storage: Chorus, other files, free (guide section 5, Storage meter). */
export function StorageRow({ s }: { s: SyncStorageDto }) {
  const share = storageShares(s);
  const limit = s.limit;
  const free = limit === null ? null : Math.max(0, limit - s.usage);
  return (
    <div className="srow" data-kind="quota">
      <div className="srow-text"><strong>{t.storage}</strong><small>{limit === null ? t.storageUsedOnly(bytes(s.usage)) : t.storageUsed(bytes(s.usage), bytes(limit))}</small></div>
      <div className="qbar" aria-hidden="true"><i className="q1" style={{ width: `${share.chorus * 100}%` }} /><i className="q2" style={{ width: `${share.other * 100}%` }} /></div>
      <ul className="legend">
        <li><i className="q1" />{t.legendChorus(bytes(s.chorus))}</li>
        <li><i className="q2" />{t.legendOther(bytes(Math.max(0, s.usage - s.chorus)))}</li>
        {free !== null && <li><i className="q3" />{t.legendFree(bytes(free))}</li>}
      </ul>
    </div>
  );
}

function AccountRow({ status, admin }: { status: SyncStatusDto; admin: boolean }) {
  if (status.connected) {
    const email = status.google_email ?? "";
    return (
      <div className="srow" data-kind="account">
        <span className="g-avatar" aria-hidden="true">{(email || "G").charAt(0).toUpperCase()}</span>
        <div className="srow-text"><strong><span className="email" title={email}>{email || t.drive}</span></strong><small>{t.driveRow}</small></div>
      </div>
    );
  }
  const help = !status.available ? `${t.unavailableHelp}${admin ? ` ${t.unavailableAdmin}` : ""}` : status.guest ? t.guestHelp : t.driveHelp;
  return (
    <div className="srow" data-kind="account">
      <span className="drive-tile" aria-hidden="true"><Icon name="cloud" /></span>
      <div className="srow-text"><strong>{status.available ? t.drive : t.unavailableTitle}</strong><small>{help}</small></div>
    </div>
  );
}

function CodeCard({ status, secondsLeft, onCancel, say }: { status: SyncStatusDto; secondsLeft: number; onCancel: () => void; say: Say }) {
  const flow = status.flow!;
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(id); }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(flow.user_code); setCopied(true); say("ok", t.codeCopied); } catch { /* the code stays on screen to be typed */ }
  };
  return (
    <>
      <div className="srow" data-kind="code">
        <div className="srow-text"><strong>{t.connectingTitle}</strong><small>{t.connectingHelp}</small></div>
        <ol className="steps">
          <li><span className="stepn">1</span><div>{t.stepGo} <a className="lnk" href={flow.verification_url} target="_blank" rel="noreferrer">{t.stepGoLink}</a> <span className="ext"><Icon name="external" /></span></div></li>
          <li><span className="stepn">2</span><div>{t.stepEnter}</div></li>
        </ol>
        <div className="devcode">
          <span className="code" aria-label={t.codeLabel(flow.user_code)}>{flow.user_code}</span>
          <button type="button" className="btn secondary small" onClick={() => void copy()}><Icon name={copied ? "check" : "copy"} />{copied ? t.copied : t.copy}</button>
        </div>
      </div>
      <StatusRow tone="busy" title={t.waiting} help={t.allowOn(countdown(secondsLeft))}>
        <button type="button" className="btn quiet bordered small" onClick={onCancel}>{t.cancel}</button>
      </StatusRow>
    </>
  );
}

function DevicesRow({ status }: { status: SyncStatusDto }) {
  const devices = useAsync(() => api.syncDevices(), [status.last_sync_at, status.state === "syncing"]);
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const forget = async (id: string, name: string) => {
    if (!(await confirm({ title: t.forgetConfirm(name), body: t.forgetBody, action: t.forget }))) return;
    try { devices.setData(await api.syncForget(id)); } catch (e) { setError(msg(e)); }
  };
  const list = devices.data ?? [];
  return (
    <div className="srow" data-kind="devices">
      <div className="srow-text"><strong>{t.devices}</strong><small>{t.devicesHelp}</small></div>
      {(devices.error || error) && <p className="srow-status bad" role="alert">{error ?? devices.error!.message}</p>}
      {devices.data === null && !devices.error && <p className="muted srow-help">{t.devicesLoading}</p>}
      {list.length > 0 && (
        <ul className="devs">
          {list.map((d) => {
            const name = d.name || t.kinds[d.kind] || t.kinds.other!;
            return (
              <li key={d.device_id} data-this={d.this_device || undefined}>
                <span className="dev-ico"><Icon name={deviceIcon(d.kind)} /></span>
                <div className="srow-text"><strong>{name}</strong><small>{deviceMeta(d)}</small></div>
                {!d.this_device && <button type="button" className="btn quiet bordered small" aria-label={`${t.forget} ${name}`} onClick={() => void forget(d.device_id, name)}>{t.forget}</button>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function BackupsList({ rows, keep, onPick, onClose, phone }: { rows: SyncBackupDto[]; keep: number; onPick: (b: SyncBackupDto) => void; onClose: () => void; phone: boolean }) {
  const icon = { auto: "restore", manual: "person", restore: "shield" } as const;
  return (
    <Dialog title={t.restoreTitle} subtitle={t.restoreSub} onClose={onClose}>
      {rows.length === 0 ? <p className="muted">{t.noBackups}</p> : (
        <ul className="bks">
          {rows.map((b) => (
            <li key={b.id}>
              <button type="button" className="bk" onClick={() => onPick(b)} data-kind={b.kind}>
                <span className="bk-ico"><Icon name={icon[b.kind] ?? "restore"} /></span>
                <span className="srow-text"><strong>{backupTitle(b.created)}</strong><small>{[b.device, bytes(b.size), t.backupKinds[b.kind]].filter(Boolean).join(" · ")}</small></span>
                <span className="chev"><Icon name="chevronRight" /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!phone && (
        <div className="dfoot">
          <small>{t.backupFooter(rows.length, keep)}</small>
          <button type="button" className="btn secondary" onClick={onClose}>{t.close}</button>
        </div>
      )}
    </Dialog>
  );
}

function BackupsCard({ status, say, reload }: { status: SyncStatusDto; say: Say; reload: () => void }) {
  const connected = status.connected;
  const backups = useAsync<SyncBackupDto[]>(() => (connected ? api.syncBackups() : Promise.resolve([])), [connected, status.last_backup_at]);
  const confirm = useConfirm();
  const [working, setWorking] = useState(false);
  const [list, setList] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const phone = document.documentElement.dataset.layout === "phone";
  const rows = backups.data ?? [];
  const latest = rows[0];

  const change = async (patch: Parameters<typeof api.syncSettings>[0]) => {
    try { await api.syncSettings(patch); say("ok", en.settings.saved); reload(); } catch (e) { say("error", msg(e)); }
  };
  const backUp = async () => {
    setWorking(true);
    try { await api.syncBackUp(); say("ok", t.backedUp); backups.reload(); reload(); } catch (e) { say("error", msg(e)); } finally { setWorking(false); }
  };
  const pick = async (b: SyncBackupDto) => {
    setList(false);
    if (!(await confirm({ title: t.restoreConfirm(backupTitle(b.created)), body: t.restoreConfirmBody, action: t.restoreAction }))) { setList(true); return; }
    try { await api.syncRestore(b.id); say("ok", t.restored); backups.reload(); reload(); } catch (e) { say("error", msg(e)); }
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
    try { await api.restoreFile(f); say("ok", t.restored); backups.reload(); } catch (e) { say("error", msg(e)); }
  };

  return (
    <SettingsSub title={t.backupsCard}>
      {connected && (
        <>
          <SwitchRow title={t.autoBackups} help={t.autoBackupsHelp} checked={status.backups_enabled} onChange={(v) => void change({ backups_enabled: v })} />
          <StepperRow title={t.keep} help={t.keepHelp} value={status.backups_keep} label={t.keepValue(status.backups_keep)} canDown={status.backups_keep > 1} canUp={status.backups_keep < 30} onStep={(d) => void change({ backups_keep: status.backups_keep + d })} />
          <ActionRow title={t.backUpNow} help={latest ? t.lastBackup(backupWhen(latest.created), bytes(latest.size)) : backups.loading ? undefined : t.noBackupYet}>
            <button type="button" className="btn secondary small" disabled={working} onClick={() => void backUp()}>{working ? t.backingUp : t.backUpNow}</button>
          </ActionRow>
          <ActionRow title={t.restoreDrive} help={backups.data ? t.backupCount(rows.length) : t.backupCountLoading}>
            <button type="button" className="btn secondary small" disabled={!backups.data} onClick={() => setList(true)}>{t.restoreDots}</button>
          </ActionRow>
        </>
      )}
      <ActionRow title={t.file} help={t.fileHelp}>
        <button type="button" className="btn secondary small" onClick={() => void save()}><Icon name="download" />{t.saveFile}</button>
        <button type="button" className="btn secondary small" onClick={() => file.current?.click()}><Icon name="upload" />{t.restoreFile}</button>
        <input ref={file} type="file" accept=".json,.gz,application/json,application/gzip" hidden onChange={(e) => void restoreFile(e.target.files?.[0])} aria-label={t.restoreFile} />
      </ActionRow>
      {list && <BackupsList rows={rows} keep={status.backups_keep} onPick={(b) => void pick(b)} onClose={() => setList(false)} phone={phone} />}
    </SettingsSub>
  );
}

function AudioCard({ status, say, reload }: { status: SyncStatusDto; say: Say; reload: () => void }) {
  const storage = useAsync<SyncStorageDto | null>(() => api.syncStorage().catch(() => null), [status.audio_enabled, status.last_sync_at]);
  const confirm = useConfirm();
  const s = storage.data;
  const toggle = async (v: boolean) => {
    try { await api.syncSettings({ audio_enabled: v }); say("ok", en.settings.saved); reload(); } catch (e) { say("error", msg(e)); }
  };
  const remove = async () => {
    if (!s || !(await confirm({ title: t.removeAudioConfirm, body: t.removeAudioBody(s.audio_files, bytes(s.audio_bytes)), action: t.removeAudioButton }))) return;
    try { await api.syncRemoveAudio(); say("ok", t.audioRemoved); storage.reload(); reload(); } catch (e) { say("error", msg(e)); }
  };
  return (
    <SettingsSub title={t.audioCard}>
      <SwitchRow title={t.audio} help={status.audio_enabled ? t.audioOn : t.audioOff} checked={status.audio_enabled} onChange={(v) => void toggle(v)} />
      {status.audio_enabled && s && <StorageRow s={s} />}
      {s && s.audio_files > 0 && (
        <ActionRow title={t.removeAudio} help={t.removeAudioHelp(bytes(s.audio_bytes))}>
          <button type="button" className="btn quiet bordered danger small" onClick={() => void remove()}>{t.removeAudioButton}</button>
        </ActionRow>
      )}
    </SettingsSub>
  );
}

/** The Sync section of Settings (design guide section 27): the Google Drive card, the Audio files card and the Backups card. Every Drive call runs on the server in the background; this only shows how it is going. */
export function SyncSection({ admin, say }: { admin: boolean; say: Say }) {
  const s = useSync(say);
  const confirm = useConfirm();
  const { status } = s;
  if (!status) {
    return (
      <SettingsSection id="sync" title={en.settings.sections.sync}>
        <SettingsSub><div className="sk-card" aria-busy="true">{s.failed && <p className="notice error" role="alert">{s.failed}</p>}</div></SettingsSub>
      </SettingsSection>
    );
  }
  const line = status.connected ? statusLine(status, s.now) : null;
  const doSync = async () => {
    try { s.setStatus(await api.syncNow()); s.watch(); } catch (e) { say("error", msg(e)); }
  };
  const disconnect = async () => {
    if (!(await confirm({ title: t.disconnectConfirm, body: t.disconnectBody, action: t.disconnect }))) return;
    try { s.setStatus(await api.syncDisconnect()); say("ok", t.disconnected); } catch (e) { say("error", msg(e)); }
  };
  const toggleSync = async (v: boolean) => {
    try { s.setStatus(await api.syncSettings({ enabled: v })); say("ok", en.settings.saved); } catch (e) { say("error", msg(e)); }
  };

  let drive: ReactNode;
  if (status.flow && !s.flowEnd) {
    drive = <CodeCard status={status} secondsLeft={s.secondsLeft} onCancel={() => void s.cancel()} say={say} />;
  } else if (s.flowEnd) {
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        {s.flowEnd === "expired"
          ? <StatusRow tone="warn" title={t.expiredTitle} help={t.expiredHelp}><button type="button" className="btn small" onClick={() => void s.connect()}>{t.newCode}</button></StatusRow>
          : <StatusRow tone="warn" title={t.deniedTitle} help={t.deniedHelp}><button type="button" className="btn small" onClick={() => void s.connect()}>{t.tryAgain}</button></StatusRow>}
      </>
    );
  } else if (!status.connected) {
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        {status.available && status.guest && <ActionRow title={t.signIn}><a className="btn secondary small" href={paths.login()}>{t.signIn}</a></ActionRow>}
        {status.available && !status.guest && (
          <div className="srow" data-kind="connect">
            <div className="srow-actions"><button type="button" className="btn" onClick={() => void s.connect()}>{t.connect}</button></div>
            <small className="srow-help">{t.connectNote}</small>
          </div>
        )}
      </>
    );
  } else {
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        {line && (
          <StatusRow tone={line.tone} title={line.title} help={line.help}>
            {line.button === "reconnect" && <button type="button" className="btn small" onClick={() => void s.connect()}>{t.reconnect}</button>}
            {(line.button === "sync" || line.button === "sync-disabled") && <button type="button" className="btn secondary small" disabled={line.button === "sync-disabled"} onClick={() => void doSync()}>{t.syncNow}</button>}
          </StatusRow>
        )}
        <SwitchRow title={t.syncDevice} help={t.syncDeviceHelp} checked={status.enabled} onChange={(v) => void toggleSync(v)} />
        <DevicesRow status={status} />
        <ActionRow title={t.disconnect} help={t.disconnectHelp}>
          <button type="button" className="btn quiet bordered danger small" onClick={() => void disconnect()}>{t.disconnect}</button>
        </ActionRow>
      </>
    );
  }
  const reload = () => void s.reload();
  return (
    <SettingsSection id="sync" title={en.settings.sections.sync}>
      <SettingsSub>{drive}</SettingsSub>
      {status.connected && !status.flow && <AudioCard status={status} say={say} reload={reload} />}
      <BackupsCard status={status} say={say} reload={reload} />
    </SettingsSection>
  );
}
