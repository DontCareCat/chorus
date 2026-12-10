import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useConfirm } from "./Confirm";
import { Dialog } from "./Dialog";
import { PasswordField } from "./PasswordField";
import { Icon } from "./Icon";
import { ActionRow, Chevron, SettingsSection, SettingsSub, SwitchRow } from "./SettingsKit";
import { useAsync } from "../hooks/useAsync";
import { useSync } from "../hooks/useSync";
import { en } from "../i18n/en";
import { backupWhen, bytes, countdown, deviceIcon, deviceMeta, statusLine, storageShares } from "../lib/sync";
import type { StatusTone } from "../lib/sync";
import { paths } from "../router";
import { api, ApiError } from "../services/api";
import type { SyncStatusDto, SyncStorageDto } from "../services/api";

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

export function CodeCard({ status, secondsLeft, onCancel, say }: { status: SyncStatusDto; secondsLeft: number; onCancel: () => void; say: Say }) {
  const flow = status.flow!;
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(id); }, [copied]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(flow.user_code); setCopied(true); say("ok", t.codeCopied); } catch { /* the code stays on screen to be typed */ }
  };
  return (
    <>
      <div className="srow" data-kind="code">
        <div className="srow-text"><strong>{t.connectingTitle}</strong><small><b className="reason">{t.codeReason}</b> {t.connectingHelp}</small></div>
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

function AudioCard({ status, say, reload }: { status: SyncStatusDto; say: Say; reload: () => void }) {
  const storage = useAsync<SyncStorageDto | null>(() => api.syncStorage().catch(() => null), [status.audio_enabled, status.last_sync_at, status.audio === null]);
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
      <div className="srow" data-kind="note"><span className="sico" data-s="off"><Icon name="folder" /></span><div className="srow-text"><strong>{t.whereFiles}</strong><small>{t.whereFilesWeb}</small></div></div>
      {status.audio_enabled && status.audio && (
        <ProgressRow
          title={status.audio.direction === "up" ? t.uploadingAudio : t.downloadingAudio} now={status.audio.current || undefined} done={status.audio.done} total={status.audio.total}
          amount={t.amountOf(bytes(status.audio.bytes_done), bytes(status.audio.bytes_total))} fraction={status.audio.bytes_total > 0 ? Math.min(1, status.audio.bytes_done / status.audio.bytes_total) : 0}
        />
      )}
      {status.audio_enabled && status.audio_error === "quota" && <StatusRow tone="error" title={t.driveFullTitle} help={t.driveFullHelp} />}
      {status.audio_enabled && s && <StorageRow s={s} />}
      {s && s.audio_files > 0 && (
        <ActionRow title={t.removeAudio} help={t.removeAudioHelp(bytes(s.audio_bytes))}>
          <button type="button" className="btn quiet bordered danger small" onClick={() => void remove()}>{t.removeAudioButton}</button>
        </ActionRow>
      )}
    </SettingsSub>
  );
}

function PasswordRow({ icon, title, help, children }: { icon: boolean; title: string; help: string; children: React.ReactNode }) {
  return (
    <div className="srow" data-kind="password">
      {icon && <span className="drive-tile" aria-hidden="true"><Icon name="lock" /></span>}
      <div className="srow-text"><strong>{title}</strong><small>{help}</small></div>
      <div className="pw-body">{children}</div>
    </div>
  );
}

/** First device on this Google account: choose the password that protects the key of everything kept in Drive. (The setup guide shows it too.) */
export function SetPassword({ onDone, onCancel, say }: { onDone: (s: SyncStatusDto) => void; onCancel: () => void; say: Say }) {
  const p = en.sync.password;
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = again.length > 0 && pw !== again;
  const valid = pw.length >= 8 && pw === again;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try { onDone(await api.syncKeySet(pw)); say("ok", p.syncOn); } catch (e) { say("error", msg(e)); } finally { setBusy(false); }
  };
  return (
    <PasswordRow icon title={p.setTitle} help={p.setHelp}>
      <PasswordField label={p.field} help={p.fieldHelp} value={pw} onChange={setPw} autoComplete="new-password" autoFocus />
      <PasswordField label={p.repeat} value={again} onChange={setAgain} autoComplete="new-password" error={mismatch ? p.mismatch : null} onEnter={() => void submit()} />
      <p className="pw-note"><span className="pw-note-icon"><Icon name="warning" /></span><span><b>{p.note}</b>{p.noteRest}</span></p>
      <div className="srow-actions pw-actions">
        <button type="button" className="btn small" disabled={!valid || busy} onClick={() => void submit()}>{p.set}</button>
        <button type="button" className="btn quiet bordered small" onClick={onCancel}>{p.cancel}</button>
      </div>
    </PasswordRow>
  );
}

/** Another device: type the password once. */
function EnterPassword({ status, onDone, onStartOver }: { status: SyncStatusDto; onDone: (s: SyncStatusDto) => void; onStartOver: (s: SyncStatusDto) => void }) {
  const p = en.sync.password;
  const confirm = useConfirm();
  const [pw, setPw] = useState("");
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const by = status.key_created_by;
  const help = by?.device && by.at ? p.enterHelpFrom(by.device, new Date(by.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })) : p.enterHelp;
  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setFailed(null);
    try { onDone(await api.syncKeyEnter(pw)); } catch (e) { if (e instanceof ApiError && e.code === "wrong_sync_password") setWrong(true); else setFailed(msg(e)); } finally { setBusy(false); }
  };
  const startOver = async () => {
    if (!(await confirm({ title: p.startConfirm, body: p.startBody, action: p.startAction }))) return;
    try { onStartOver(await api.syncKeyReset()); } catch (e) { setFailed(msg(e)); }
  };
  return (
    <PasswordRow icon title={p.enterTitle} help={help}>
      <PasswordField label={p.field} value={pw} onChange={(v) => { setPw(v); setWrong(false); }} autoComplete="current-password" autoFocus error={wrong ? p.wrong : failed} onEnter={() => void submit()} />
      <div className="srow-actions pw-actions">
        <button type="button" className="btn small" disabled={!pw || busy} onClick={() => void submit()}>{p.unlock}</button>
        <button type="button" className="btn quiet bordered small" onClick={() => void startOver()}>{p.forgot}</button>
      </div>
    </PasswordRow>
  );
}

function ChangePasswordDialog({ onClose, say, reload }: { onClose: () => void; say: Say; reload: () => void }) {
  const p = en.sync.password;
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = again.length > 0 && next !== again;
  const valid = current.length > 0 && next.length >= 8 && next === again;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try { await api.syncKeyChange(current, next); say("ok", p.changed); reload(); onClose(); } catch (e) { setError(e instanceof ApiError && e.code === "wrong_sync_password" ? p.wrong : msg(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog title={p.changeTitle} onClose={onClose}>
      <form className="pw-dialog" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p>{p.changeText}</p>
        <PasswordField label={p.current} value={current} onChange={(v) => { setCurrent(v); setError(null); }} autoComplete="current-password" autoFocus error={error} />
        <PasswordField label={p.next} help={p.fieldHelp} value={next} onChange={setNext} autoComplete="new-password" />
        <PasswordField label={p.repeatNext} value={again} onChange={setAgain} autoComplete="new-password" error={mismatch ? p.mismatch : null} />
        <div className="srow-actions pw-actions">
          <button type="button" className="btn secondary" onClick={onClose}>{p.cancel}</button>
          <button type="submit" className="btn" disabled={!valid || busy}>{p.changeAction}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** The Backups card is one row that opens the sub-page (#/settings/backups). */
function BackupsRow({ status }: { status: SyncStatusDto }) {
  const backups = useAsync(() => (status.connected && status.key_step === null ? api.syncBackups().catch(() => []) : Promise.resolve([])), [status.connected, status.last_backup_at]);
  const list = backups.data ?? [];
  const help = status.connected && list.length > 0 ? t.backupsRowHelp(list.length, backupWhen(list[0]!.created)) : status.connected && backups.loading ? "" : t.backupsRowNone;
  return (
    <a className="srow" data-kind="nav" href={paths.settingsBackups()}>
      <div className="srow-text"><strong>{t.backupsRow}</strong>{help && <small>{help}</small>}</div>
      <span className="chev"><Chevron /></span>
    </a>
  );
}

/** The Sync section of Settings (design guide section 27): the Google Drive card, the Audio files card and the Backups row. Every Drive call runs on the server in the background; this only shows how it is going. */
export function SyncSection({ admin, say }: { admin: boolean; say: Say }) {
  const s = useSync(say);
  const confirm = useConfirm();
  const [changing, setChanging] = useState(false);
  const { status } = s;
  if (!status) {
    return (
      <SettingsSection id="sync" title={en.settings.sections.sync}>
        <SettingsSub><div className="sk-card" aria-busy="true">{s.failed && <p className="notice error" role="alert">{s.failed}</p>}</div></SettingsSub>
      </SettingsSection>
    );
  }
  const line = status.connected && status.state !== "password" ? statusLine(status, s.now) : null;
  const doSync = async () => {
    try { s.setStatus(await api.syncNow()); s.watch(); } catch (e) { say("error", msg(e)); }
  };
  const disconnect = async () => {
    if (!(await confirm({ title: t.disconnectConfirm, body: t.disconnectBody, action: t.disconnect }))) return;
    try { s.setStatus(await api.syncDisconnect()); say("ok", t.disconnected); } catch (e) { say("error", msg(e)); }
  };
  const cancelSetup = async () => {
    try { s.setStatus(await api.syncDisconnect()); } catch (e) { say("error", msg(e)); }
  };
  const toggleSync = async (v: boolean) => {
    try { s.setStatus(await api.syncSettings({ enabled: v })); say("ok", en.settings.saved); } catch (e) { say("error", msg(e)); }
  };

  let drive: ReactNode;
  if (status.flow && !s.flowEnd) {
    drive = <CodeCard status={status} secondsLeft={s.secondsLeft} onCancel={() => void s.cancel()} say={say} />;
  } else if (s.flowEnd || s.popup === "blocked") {
    const blocked = s.popup === "blocked";
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        {blocked
          ? <StatusRow tone="warn" title={t.blockedTitle} help={t.blockedHelp}><button type="button" className="btn small" onClick={() => void s.connect()}>{t.tryAgain}</button></StatusRow>
          : s.flowEnd === "expired"
            ? <StatusRow tone="warn" title={t.expiredTitle} help={t.expiredHelp}><button type="button" className="btn small" onClick={() => void s.connect()}>{t.newCode}</button></StatusRow>
            : <StatusRow tone="warn" title={t.deniedTitle} help={t.deniedHelp}><button type="button" className="btn small" onClick={() => void s.connect()}>{t.tryAgain}</button></StatusRow>}
      </>
    );
  } else if (s.popup === "waiting" || (!status.connected && status.oauth_pending)) {
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        <StatusRow tone="busy" title={t.waiting} help={t.waitingPopup}><button type="button" className="btn quiet bordered small" onClick={() => void s.cancel()}>{t.cancel}</button></StatusRow>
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
  } else if (status.state === "password") {
    drive = (
      <>
        <AccountRow status={status} admin={admin} />
        {status.key_step === "set" && <SetPassword onDone={s.setStatus} onCancel={() => void cancelSetup()} say={say} />}
        {status.key_step === "enter" && <EnterPassword status={status} onDone={s.setStatus} onStartOver={s.setStatus} />}
        {status.key_step === null && <StatusRow tone="busy" title={t.checking} help={t.checkingHelp} />}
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
        <ActionRow title={en.sync.password.rowTitle} help={en.sync.password.rowHelp}>
          <button type="button" className="btn secondary small" onClick={() => setChanging(true)}>{en.sync.password.change}</button>
        </ActionRow>
        <ActionRow title={t.disconnect} help={t.disconnectHelp}>
          <button type="button" className="btn quiet bordered danger small" onClick={() => void disconnect()}>{t.disconnect}</button>
        </ActionRow>
      </>
    );
  }
  const reload = () => void s.reload();
  const ready = status.connected && status.state !== "password" && !status.flow;
  return (
    <SettingsSection id="sync" title={en.settings.sections.sync}>
      <SettingsSub>{drive}</SettingsSub>
      {ready && <AudioCard status={status} say={say} reload={reload} />}
      <SettingsSub><BackupsRow status={status} /></SettingsSub>
      {changing && <ChangePasswordDialog onClose={() => setChanging(false)} say={say} reload={reload} />}
    </SettingsSection>
  );
}
