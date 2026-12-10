/* Google Drive sync from inside the setup guide (design guide section 32): the sign-in, then the sync password (chosen on the first
   device, typed on the others), all without leaving the step. `restore` is the "I use Chorus on another device" path. */
import { useEffect, useRef, useState } from "react";
import { en } from "../../i18n/en";
import { api, ApiError } from "../../services/api";
import { useSync } from "../../hooks/useSync";
import { CodeCard, SetPassword } from "../SyncSection";
import { PasswordField } from "../PasswordField";
import { Icon } from "../Icon";
import { notify } from "../../lib/notice";
import { paths } from "../../router";

const t = en.setup.restore;
const say = (kind: "ok" | "error", text: string) => notify({ kind, text });
const msg = (e: unknown) => (e instanceof ApiError ? e.message : en.errors.generic);

export function DriveConnect({ restore, onReady, onOn }: { restore?: boolean; onReady?: (v: boolean) => void; onOn: () => void }) {
  const s = useSync(say);
  const { status } = s;
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const connected = !!status?.connected;
  const on = connected && status!.key_step === null;
  const nothing = !!restore && connected && status!.key_step === "set";
  const impossible = !!status && !connected && (status.guest || !status.available);
  useEffect(() => { onReady?.(on || nothing || impossible); }, [on, nothing, impossible, onReady]);
  useEffect(() => {
    if (!on || started.current) return;
    started.current = true;
    onOn();
    api.syncNow().then(s.setStatus, () => undefined); // (a round also starts by itself)
  }, [on, onOn, s.setStatus]);

  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setError(null);
    try { s.setStatus(await api.syncKeyEnter(pw)); } catch (e) { setError(e instanceof ApiError && e.code === "wrong_sync_password" ? t.wrong : msg(e)); } finally { setBusy(false); }
  };
  const cancelSetup = async () => {
    try { s.setStatus(await api.syncDisconnect()); } catch (e) { say("error", msg(e)); }
  };

  if (!status) return <div className="su-card su-gap sk-card" aria-busy="true">{s.failed && <p className="notice error" role="alert">{s.failed}</p>}</div>;
  if (!connected && status.guest) return <><p className="su-help">{t.guest}</p><a className="btn secondary su-gap" href={paths.login()}>{t.guestLink}</a></>;
  if (!connected && !status.available) return <p className="su-help">{t.unavailable}</p>;
  if (status.flow && !s.flowEnd) return <div className="su-card su-gap"><CodeCard status={status} secondsLeft={s.secondsLeft} onCancel={() => void s.cancel()} say={say} /></div>;
  if (!connected && (s.popup === "waiting" || status.oauth_pending)) {
    return <div className="su-card su-gap su-progress"><p>{t.waiting}</p><button type="button" className="btn quiet bordered small" onClick={() => void s.cancel()}>{t.cancel}</button></div>;
  }
  if (!connected) {
    return (
      <div className="su-gap">
        <button type="button" className="btn secondary large" onClick={() => void s.connect()}><Icon name="lock" />{t.signIn}</button>
        {s.popup === "blocked" && <p className="su-help" role="alert">{en.sync.blockedHelp}</p>}
        <p className="su-help">{t.ownFolder}</p>
      </div>
    );
  }
  if (status.key_step === "enter") {
    return (
      <form className="su-card su-gap su-progress" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="su-signed"><Icon name="check" />{t.signedIn}</p>
        <PasswordField label={t.password} value={pw} onChange={(v) => { setPw(v); setError(null); }} autoComplete="current-password" error={error} />
        <p className="su-help">{t.forgot}</p>
        <button type="submit" className="btn" disabled={!pw || busy}>{restore ? t.restore : t.turnOn}</button>
      </form>
    );
  }
  if (nothing) return <p className="su-help">{t.empty}</p>;
  if (status.key_step === "set") return <div className="su-card su-gap"><SetPassword onDone={s.setStatus} onCancel={() => void cancelSetup()} say={say} /></div>;
  return restore ? (
    <div className="su-card su-gap su-progress" role="status">
      <b>{t.restoring}</b>
      <div className="su-bar" data-busy="true"><i /></div>
      <p className="su-help">{t.background}</p>
    </div>
  ) : (
    <div className="su-card su-gap su-progress" role="status">
      <p className="su-signed"><Icon name="check" />{t.on(status.google_email)}</p>
      <p className="su-help">{t.onHelp}</p>
    </div>
  );
}
