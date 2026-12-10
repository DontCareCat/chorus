/* The two things shown to a person unasked: the setup guide on a first visit, and What's new after an update (design guide sections 30-31). */
import { useEffect, useState } from "react";
import { api } from "../services/api";
import type { UserDto } from "../services/api";
import { ANDROID, PLATFORM } from "../lib/platform";
import { onServer, PENDING_KEY, switchedOff, useSeen, USED_BEFORE } from "../lib/seen";
import { appVersion, baseVersion, nextSince, releaseFor, shouldAutoOpen } from "../lib/whats-new";
import { closeWhatsNew, openWhatsNew, useWhatsNewOpen } from "../lib/whats-new-open";
import type { Route } from "../router";

/** The release the accounts and phones that existed before the guide are taken to have had. */
export const BEFORE_GUIDE = "0.4.0";
const SETTLE_MS = 600;
/** The screens a pop-up may open over: never a game, the timing editor or the guide. */
const CALM = new Set(["library", "playlists", "dictionary", "scores", "settings"]);
const BUSY = '.dialog, .dialog-scrim, .sheet, .song-menu, .ls-scrim, [role="dialog"], [role="alertdialog"], .select-bar';

let offered = false; // one pop-up per launch at most
/** For tests. */
export const resetOnboarding = (): void => { offered = false; };

export function useOnboarding(route: Route, user: UserDto | null, ready: boolean, askSource: boolean) {
  const { seen, write } = useSeen();
  const open = useWhatsNewOpen();
  const version = appVersion();
  const [needsGuide, setNeedsGuide] = useState(false);
  const pending = ready && seen.setup === null && !switchedOff();

  useEffect(() => { // is this a first visit? people who used Chorus before the guide existed never get it
    if (!pending) { setNeedsGuide(false); return; }
    if (onServer(user)) { setNeedsGuide(true); return; }
    if (USED_BEFORE) { write({ setup: BEFORE_GUIDE }); return; }
    const guide = () => { try { localStorage.setItem(PENDING_KEY, "1"); } catch { /* this visit only */ } setNeedsGuide(true); };
    if (!ANDROID) { guide(); return; }
    let live = true;
    Promise.all([api.songs(), api.myGames()]).then(
      ([songs, games]) => { if (!live) return; if (songs.length > 0 || games.length > 0) write({ setup: BEFORE_GUIDE }); else guide(); },
      () => { if (live) write({ setup: BEFORE_GUIDE }); },
    );
    return () => { live = false; };
  }, [pending, user, write]);

  useEffect(() => { // (replaced, so that back does not lead to the page it covered)
    if (needsGuide && route.name !== "setup" && route.name !== "login" && route.name !== "game") location.replace("#/setup");
  }, [needsGuide, route.name]);

  useEffect(() => { // the first start on a release: the Settings pill's 14 days begin
    if (!ready || seen.setup === null || !releaseFor(version, PLATFORM)) return;
    const since = nextSince(baseVersion(version), seen.since, new Date());
    if (since) write({ since });
  }, [ready, seen.setup, seen.since, version, write]);

  useEffect(() => { // after an update: once, on the first calm screen, a moment after it has settled
    if (!ready || open || offered || askSource || seen.setup === null || switchedOff() || !CALM.has(route.name)) return;
    if (!shouldAutoOpen(version, PLATFORM, seen.seen)) return;
    const timer = setInterval(() => {
      if (document.querySelector(BUSY)) return; // something is open: it waits
      clearInterval(timer);
      offered = true;
      openWhatsNew();
    }, SETTLE_MS);
    return () => clearInterval(timer);
  }, [ready, open, askSource, seen.setup, seen.seen, route.name, version]);

  useEffect(() => { // opened (however it was): seen
    if (open && ready && seen.seen !== baseVersion(version)) write({ seen: baseVersion(version) });
  }, [open, ready, seen.seen, version, write]);
  useEffect(() => { if (open && (route.name === "game" || route.name === "setup" || route.name === "login")) closeWhatsNew(); }, [open, route.name]);

  return { open, pending };
}
