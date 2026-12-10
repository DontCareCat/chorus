import { useEffect, useState } from "react";
import { en } from "./i18n/en";
import { useAuth } from "./hooks/useAuth";
import { useGameLock, useKeyboardFit, useLayout } from "./hooks/useLayout";
import { NavFade } from "./components/NavFade";
import { TimingPage } from "./pages/TimingPage";
import { ThemeEditorPage } from "./pages/ThemeEditorPage";
import { ThemesPage } from "./pages/ThemesPage";
import { loadThemes } from "./hooks/useTheme";
import { MainNav } from "./components/MainNav";
import { QueueBar } from "./components/QueueBar";
import { GamePage } from "./pages/GamePage";
import { LibraryPage } from "./pages/LibraryPage";
import { PlaylistPage } from "./pages/PlaylistPage";
import { PlaylistsPage } from "./pages/PlaylistsPage";
import { DictionaryPage } from "./pages/DictionaryPage";
import { LoginPage } from "./pages/LoginPage";
import { ReviewPage } from "./pages/ReviewPage";
import { ScoresPage } from "./pages/ScoresPage";
import { BackupsPage } from "./pages/BackupsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { WhatsNew } from "./components/whatsnew/WhatsNew";
import { useOnboarding } from "./hooks/useOnboarding";
import { appVersion, earlierReleases, releaseFor } from "./lib/whats-new";
import { closeWhatsNew, openWhatsNew } from "./lib/whats-new-open";
import { PLATFORM } from "./lib/platform";
import { SongPage } from "./pages/SongPage";
import { api } from "./services/api";
import { paths, useRoute } from "./router";
import { Icon } from "./components/Icon";
import { LyricsSourceWindow } from "./components/LyricsSourceWindow";
import { Toast, useToast } from "./components/Toast";
import { onNotice } from "./lib/notice";
import { useLyricsSourcePrompt } from "./hooks/useLyricsSourcePrompt";
import type { Route } from "./router";

/** The section a page belongs to (the name next to the logo on a phone): sub-pages keep their section's name. */
export function sectionName(route: Route): string | null {
  switch (route.name) {
    case "library": case "song": return en.nav.library;
    case "playlists": case "playlist": return en.nav.playlists;
    case "dictionary": case "review": return en.nav.dictionary;
    case "scores": return en.nav.scores;
    case "settings": case "backups": case "themes": case "themeEditor": return en.nav.settings;
    default: return null;
  }
}

export function App() {
  const route = useRoute();
  const auth = useAuth();
  const needsSignIn = !auth.loading && auth.user === null && auth.unreachable === null;

  // Nobody may use the server without an account (guests are off): everything leads to the sign-in page.
  useEffect(() => {
    if (needsSignIn && route.name !== "login") location.hash = paths.login();
  }, [needsSignIn, route.name]);

  const layout = useLayout();
  const phone = layout === "phone";
  const isGame = route.name === "game";
  useGameLock(isGame);
  useKeyboardFit(isGame);
  const [cards, setCards] = useState(0);
  const [wave, setWave] = useState(0); // counts wordmark clicks; a new key restarts the bar animation
  const signedIn = auth.user !== null;
  // the person's own themes: read again for each account (the colours in use are already on screen from this device's copy)
  const userId = auth.user?.id;
  useEffect(() => { if (userId !== undefined) loadThemes().catch(() => undefined); }, [userId]);
  // how many cards are waiting (the badge on "Dictionary"); looked up again whenever the page changes
  useEffect(() => {
    if (!signedIn || route.name === "login") return;
    let live = true;
    api.reviewSummary().then((s) => live && setCards(s.due + s.new), () => undefined);
    return () => { live = false; };
  }, [signedIn, route.name]);

  const account = (
    <div className="account">
      {auth.user ? (
        <>
          <strong>{auth.user.display_name}</strong>
          {auth.user.is_guest ? (
            <>
              <a className="btn secondary small" href={paths.login()}>{en.account.signIn}</a>
              {auth.state?.allow_registration && <a className="btn small" href={paths.register()}>{en.account.createLink}</a>}
            </>
          ) : (
            <button type="button" className="btn secondary small" onClick={() => void auth.signOut().then(() => { location.hash = paths.library(); })}>{en.account.signOut}</button>
          )}
        </>
      ) : (
        !auth.loading && auth.unreachable === null && <a className="btn secondary small" href={paths.login()}>{en.account.signIn}</a>
      )}
    </div>
  );

  // the administrator is asked once per start to choose a lyrics service, while none is set
  const [toast, setToast] = useToast(3500);
  useEffect(() => onNotice(setToast), [setToast]);
  const admin = !!auth.user?.is_admin && !auth.user.is_guest;
  const ready = !auth.loading && auth.unreachable === null && !needsSignIn && auth.user !== null;
  const [setupPending, setSetupPending] = useState(false);
  const [askSource, setAskSource] = useLyricsSourcePrompt(admin, !setupPending);
  const onboarding = useOnboarding(route, auth.user, ready, askSource);
  useEffect(() => setSetupPending(onboarding.pending), [onboarding.pending]); // on a fresh install the guide asks for the lyrics service instead of the window
  useEffect(() => { if (route.name === "whatsNew" && ready) { location.replace(paths.settings()); openWhatsNew(); } }, [route.name, ready]);
  const release = releaseFor(appVersion(), PLATFORM);
  const showNav = !isGame && !needsSignIn && route.name !== "login";
  const section = sectionName(route);
  useEffect(() => { document.title = section ? `${section} \u00b7 ${en.appName}` : en.appName; }, [section]);
  const scoresPage = phone && route.name === "scores" && route.song !== null; // a board is a page of its own on a phone: the back arrow goes before the logo

  if (ready && route.name === "setup") { // the setup guide is a tool page: no header, tabs or queue bar
    return (
      <>
        <SetupPage />
        <div className="toast-lane"><Toast toast={toast} pill /></div>
      </>
    );
  }
  if (!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "timing") { // a full-screen tool page like the game: no header, tabs or queue bar
    return (
      <>
        <TimingPage songId={route.songId} key={route.songId} />
        <div className="toast-lane"><Toast toast={toast} pill /></div>
      </>
    );
  }
  if (!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "themeEditor") { // the theme editor is a tool page too
    return <ThemeEditorPage id={route.id} copy={route.copy} />;
  }
  return (
    <div className="shell" data-route={route.name} data-layout={layout} data-nav={showNav ? (phone ? "tabs" : "rail") : undefined}>
      <span className="th-bg th-app-bg" aria-hidden="true" />
      {!(isGame && phone) && (
        <header className="topbar">
          {scoresPage && <a className="top-back" href={paths.scores()} aria-label={en.scores.back} title={en.scores.back}><Icon name="arrowBack" /></a>}
          {phone && route.name === "backups" && <a className="top-back" href={paths.settings()} aria-label={en.sync.backupsPage.back} title={en.sync.backupsPage.back}><Icon name="arrowBack" /></a>}
          {phone && route.name === "themes" && <a className="top-back" href={paths.settings()} aria-label={en.themes.back} title={en.themes.back}><Icon name="arrowBack" /></a>}
          <a className="wordmark" href={paths.library()} onClick={() => setWave((n) => n + 1)} aria-label={phone && section ? en.appName : undefined}>
            <span className="bars" key={wave} data-wave={wave > 0 || undefined} aria-hidden="true"><i /><i /><i /></span>
            {phone && section ? <span className="wm-section" aria-hidden="true">{section}</span> : en.appName}
          </a>
          {!phone && <div className="top-right">{account}</div>} {/* on a phone the account lives in Settings > Account: Guest + Sign in + Create account pushed the page wider than the screen */}
        </header>
      )}
      {!isGame && !needsSignIn && route.name !== "login" && route.name !== "review" && <QueueBar phone={phone} />}
      <main className={isGame ? "game-route" : undefined}>
        {auth.loading && <p className="muted">…</p>}
        {!auth.loading && auth.unreachable !== null && (
          <p className="notice error" role="alert">
            {en.account.unreachable} <button type="button" className="btn secondary small" onClick={() => void auth.refresh()}>{en.account.retry}</button>
          </p>
        )}
        {!auth.loading && auth.unreachable === null && route.name === "login" && <LoginPage signUp={route.name === "login" && route.signUp} key={route.name === "login" && route.signUp ? "up" : "in"} />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "library" && <LibraryPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "playlists" && <PlaylistsPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "playlist" && <PlaylistPage playlistId={route.playlistId} key={route.playlistId} />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "song" && <SongPage songId={route.songId} key={route.songId} />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "game" && <GamePage publicId={route.publicId} key={route.publicId} />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "settings" && <SettingsPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "backups" && <BackupsPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "themes" && <ThemesPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "scores" && <ScoresPage song={route.song} />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "dictionary" && <DictionaryPage />}
        {!auth.loading && auth.unreachable === null && !needsSignIn && route.name === "review" && <ReviewPage />}
        {!auth.loading && route.name === "notfound" && <p className="empty">Page not found. <a href={paths.library()}>{en.nav.library}</a></p>}
      </main>
      {askSource && route.name !== "login" && <LyricsSourceWindow onDone={(text) => { setAskSource(false); setToast({ kind: "ok", text }); }} />}
      <div className="toast-lane"><Toast toast={toast} pill /></div>
      {onboarding.open && ready && release && <WhatsNew release={release} earlier={earlierReleases(appVersion(), PLATFORM)} onClose={closeWhatsNew} />}
      {showNav && phone && <NavFade />}
      {showNav && <MainNav variant={phone ? "tabs" : "rail"} route={route.name} cards={cards} />}
    </div>
  );
}
