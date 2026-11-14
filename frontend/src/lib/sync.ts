import { en } from "../i18n/en";
import type { IconName } from "../components/Icon";
import type { SyncStatusDto } from "../services/api";

const t = en.sync;
const clock = (d: Date): string => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
const day = (d: Date): string => `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`;
const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
const dayBefore = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);

/** "2 min ago" under an hour, then "9:41" (today), then "12 Nov" (design guide section 27). */
export function ago(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (min < 1) return t.justNow;
  if (min < 60) return t.minAgo(min);
  return sameDay(d, now) ? clock(d) : day(d);
}

/** The time of a backup: "Today, 9:41", "Yesterday, 21:05", "12 Nov, 18:30". */
export function backupTitle(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const when = sameDay(d, now) ? t.today : sameDay(d, dayBefore(now)) ? t.yesterday : day(d);
  return `${when}, ${clock(d)}`;
}

/** "today at 9:41" / "yesterday at 21:05" / "12 Nov": the help line of Back up now. */
export function backupWhen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  return sameDay(d, now) ? t.todayAt(clock(d)) : sameDay(d, dayBefore(now)) ? t.yesterdayAt(clock(d)) : day(d);
}

/** What a device was last seen: "2 min ago" under an hour, then "Last seen 9:41", "Last seen 3 days ago". */
export function deviceSeen(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const min = Math.floor((now.getTime() - d.getTime()) / 60_000);
  if (min < 60) return min < 1 ? t.justNow : t.minAgo(min);
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  return t.lastSeen(days < 1 ? clock(d) : t.daysAgo(days));
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 874 s -> "14:32" */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export type StatusTone = "ok" | "busy" | "off" | "warn" | "error";
export interface StatusLine {
  tone: StatusTone;
  title: string;
  help: string;
  /** which button the row has */
  button: "sync" | "reconnect" | "sync-disabled" | null;
}

/** The one status row of a connected account: colour + word, never colour alone. */
export function statusLine(s: Pick<SyncStatusDto, "state" | "error_message" | "last_sync_at">, now: Date = new Date()): StatusLine {
  const st = t.status;
  const lastClock = s.last_sync_at ? clock(new Date(s.last_sync_at)) : null;
  switch (s.state) {
    case "synced": return { tone: "ok", title: st.upToDate, help: s.last_sync_at ? st.lastSynced(ago(s.last_sync_at, now)) : "", button: "sync" };
    case "syncing": return { tone: "busy", title: st.syncing, help: st.syncingHelp, button: "sync-disabled" };
    case "never": return { tone: "busy", title: st.never, help: st.neverHelp, button: "sync" };
    case "paused": return { tone: "off", title: st.paused, help: st.pausedHelp, button: null };
    case "offline": return { tone: "off", title: st.offline, help: st.offlineHelp(lastClock), button: null };
    case "auth": return { tone: "warn", title: st.auth, help: st.authHelp, button: "reconnect" };
    case "newer_schema": return { tone: "warn", title: st.newerSchema, help: s.error_message ?? "", button: null };
    case "quota": return { tone: "error", title: st.quota, help: st.quotaHelp, button: "sync" };
    case "unreachable": return { tone: "warn", title: st.unreachable, help: st.unreachableHelp, button: "sync" };
    default: return { tone: "off", title: "", help: "", button: null };
  }
}

export function deviceIcon(kind: string): IconName {
  return kind === "server" ? "server" : kind === "phone" ? "phone" : kind === "tablet" ? "tablet" : "computer";
}

export function deviceMeta(d: { kind: string; last_seen: string; this_device: boolean }, now: Date = new Date()): string {
  if (d.this_device) return d.kind === "server" ? t.thisServer : t.thisDevice;
  const kind = t.kinds[d.kind] ?? t.kinds.other!;
  const seen = deviceSeen(d.last_seen, now);
  return seen.startsWith("Last seen") ? seen : `${kind} · ${seen}`;
}

/** The segments of the storage bar, as shares of the limit (they add up to at most 1). */
export function storageShares(s: { limit: number | null; usage: number; chorus: number }): { chorus: number; other: number; free: number } {
  const limit = s.limit && s.limit > 0 ? s.limit : Math.max(s.usage, 1);
  const chorus = Math.min(s.chorus, s.usage);
  return { chorus: chorus / limit, other: Math.max(0, s.usage - chorus) / limit, free: Math.max(0, limit - s.usage) / limit };
}

/** A backup's time inside a sentence: "the backup from today, 09:12", "the backup from 12 Nov, 18:30". */
export function backupInSentence(iso: string, now: Date = new Date()): string {
  const title = backupTitle(iso, now);
  return /^(Today|Yesterday)/.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title;
}
