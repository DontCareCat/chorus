/* When What's new shows, and for how long its pill stays (design guide section 31). Pure rules; storage is lib/seen.ts. */
import { APP_VERSION, RELEASES } from "../whatsnew/releases";
import type { Platform, Release } from "../whatsnew/releases";

export const PILL_DAYS = 14;

/** The version running. A test (or the builder previewing a full release) can set another one in localStorage. */
export const appVersion = (): string => {
  try { return localStorage.getItem("chorus-app-version") ?? APP_VERSION; } catch { return APP_VERSION; }
};

export const baseVersion = (v: string): string => v.split("-")[0]!;

const forPlatform = (r: Release, platform: Platform): Release => ({ ...r, items: r.items.filter((i) => !i.platforms || i.platforms.includes(platform)) });

/** What's new for the version running: only its own release (a skipped one is under Earlier updates), null when it has nothing for this platform. */
export function releaseFor(version: string, platform: Platform, releases: readonly Release[] = RELEASES): Release | null {
  const own = releases.find((r) => r.version === baseVersion(version));
  const r = own && forPlatform(own, platform);
  return r && r.items.length > 0 ? r : null;
}

/** The releases before the running one, newest first, with their text only. */
export function earlierReleases(version: string, platform: Platform, releases: readonly Release[] = RELEASES): Release[] {
  const at = releases.findIndex((r) => r.version === baseVersion(version));
  return releases.slice(at + 1).map((r) => forPlatform(r, platform)).filter((r) => r.items.length > 0);
}

/** Whether the pop-up opens by itself: the first start with a What's new that has not been opened. `seen` names the release
    (x.y.z), so later builds of it stay quiet; it opens again when the releases file gets a new one. */
export function shouldAutoOpen(version: string, platform: Platform, seen: string | null, releases: readonly Release[] = RELEASES): boolean {
  const r = releaseFor(version, platform, releases);
  return r !== null && seen !== r.version;
}

/** The new "<version>@<time>" when this is the first start on the version, otherwise null. */
export function nextSince(version: string, since: string | null, now: Date): string | null {
  return since?.startsWith(`${version}@`) ? null : `${version}@${now.toISOString()}`;
}

/** A start that does not count (a fresh install, which gets the setup guide instead): the pill's days are already over. */
export const neverSince = (version: string): string => `${version}@${new Date(0).toISOString()}`;

export function pillShown(version: string, platform: Platform, since: string | null, now: Date, releases: readonly Release[] = RELEASES): boolean {
  if (!releaseFor(version, platform, releases) || !since?.startsWith(`${version}@`)) return false;
  const start = Date.parse(since.slice(version.length + 1));
  return Number.isFinite(start) && now.getTime() - start < PILL_DAYS * 86_400_000;
}
