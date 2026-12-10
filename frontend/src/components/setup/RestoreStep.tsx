/* The "I use Chorus on another device" path (design guide section 32): the sync sign-in, the sync password, then the restore runs by itself. */
import { useEffect, useRef, useState } from "react";
import { en } from "../../i18n/en";
import { api, ApiError } from "../../services/api";
import { useSync } from "../../hooks/useSync";
import { CodeCard } from "../SyncSection";
import { PasswordField } from "../PasswordField";
import { Icon } from "../Icon";
import { notify } from "../../lib/notice";
import { paths } from "../../router";
import { Head } from "../../pages/SetupPage";

const t = en.setup.restore;

export function RestoreStep({ onReady, onRestoring }: { onReady: (v: boolean) => void; onRestoring: () => void }) {
  const s = useSync((kind, text) => notify({ kind, text }));
  const { status } = s;
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const connected = !!status?.connected;
  const restoring = connected && status!.key_step === null;
  const nothing = connected && status!.key_step === "set";
  const impossible = !!status && !connected && (status.guest || !status.available);
  useEffect(() => { onReady(restoring || nothing || impossible); }, [restoring, nothing, impossible, onReady]);
  useEffect(() => {
    if (!restoring || started.current) return;
    started.current = true;
    onRestoring();
    api.syncNow().then(s.setStatus, () => undefined); // (a round also starts by itself)
  }, [restoring, onRestoring, s.setStatus]);

  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setError(null);
    try { s.setStatus(await api.syncKeyEnter(pw)); } catch (e) { setError(e instanceof ApiError && e.code === "wrong_sync_password" ? t.wrong : e instanceof ApiError ? e.message : en.errors.generic); } finally { setBusy(false); }
  };

  let body = <div className="su-card su-gap sk-card" aria-busy="true">{s.failed && <p className="notice error" role="alert">{s.failed}</p>}</div>;
  if (status) {
    if (!connected && status.guest) {
      body = <><p className="su-help">{t.guest}</p><a className="btn secondary su-gap" href={paths.login()}>{t.guestLink}</a></>;
    } else if (!connected && !status.available) {
      body = <p className="su-help">{t.unavailable}</p>;
    } else if (status.flow && !s.flowEnd) {
      body = <div className="su-card su-gap"><CodeCard status={status} secondsLeft={s.secondsLeft} onCancel={() => void s.cancel()} say={(kind, text) => notify({ kind, text })} /></div>;
    } else if (!connected && (s.popup === "waiting" || status.oauth_pending)) {
      body = <div className="su-card su-gap su-progress"><p>{t.waiting}</p><button type="button" className="btn quiet bordered small" onClick={() => void s.cancel()}>{t.cancel}</button></div>;
    } else if (!connected) {
      body = (
        <div className="su-gap">
          <button type="button" className="btn secondary large" onClick={() => void s.connect()}><Icon name="lock" />{t.signIn}</button>
          <p className="su-help">{t.ownFolder}</p>
        </div>
      );
    } else if (status.key_step === "enter") {
      body = (
        <form className="su-card su-gap su-progress" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <p className="su-signed"><Icon name="check" />{t.signedIn}</p>
          <PasswordField label={t.password} value={pw} onChange={(v) => { setPw(v); setError(null); }} autoComplete="current-password" error={error} />
          <p className="su-help">{t.forgot}</p>
          <button type="submit" className="btn" disabled={!pw || busy}>{t.restore}</button>
        </form>
      );
    } else if (nothing) {
      body = <p className="su-help">{t.empty}</p>;
    } else {
      body = (
        <div className="su-card su-gap su-progress" role="status">
          <b>{t.restoring}</b>
          <div className="su-bar" data-busy="true"><i /></div>
          <p className="su-help">{t.background}</p>
        </div>
      );
    }
  }
  return (
    <>
      <Head title={t.title} lead={t.lead} />
      {body}
    </>
  );
}
