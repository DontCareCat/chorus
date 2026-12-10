/* "What's new in x.y.z" at the top of Settings for 14 days (design guide section 31). Its ring shimmers until the pop-up was opened. */
import { en } from "../../i18n/en";
import { useSeen } from "../../lib/seen";
import { appVersion, baseVersion, pillShown, releaseFor } from "../../lib/whats-new";
import { openWhatsNew } from "../../lib/whats-new-open";
import { PLATFORM } from "../../lib/platform";
import { useThemes } from "../../hooks/useTheme";

const SPARK = <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>;

export function WhatsNewPill() {
  const { seen } = useSeen();
  const { fx, paused } = useThemes();
  const version = appVersion();
  const release = releaseFor(version, PLATFORM);
  if (!release || !pillShown(baseVersion(version), PLATFORM, seen.since, new Date())) return null;
  const opened = seen.seen === baseVersion(version);
  return (
    <div className="wn-pill-row">
      <button type="button" className="wn-pill" data-new={!opened} data-still={!fx || paused !== null || undefined} onClick={openWhatsNew}>
        <span className="wn-spark">{SPARK}</span>
        <span className="wn-tx">{en.whatsNew.pill(baseVersion(version))}<small>{en.whatsNew.pillSub(release.items.length, release.items.some((i) => i.setting))}</small></span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
      </button>
    </div>
  );
}
