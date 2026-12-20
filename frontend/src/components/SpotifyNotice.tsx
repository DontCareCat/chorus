import { en } from "../i18n/en";
import { Icon } from "./Icon";

/** Where Google explains moving a playlist from another service into YouTube Music (the app's Transfer playlists tool). */
export const YT_MUSIC_TRANSFER_HELP = "https://support.google.com/youtubemusic/answer/14729358";

/** Shown when a Spotify link is given anywhere a link is taken: Chorus cannot read Spotify, so it points to YouTube Music's own transfer tool. */
export function SpotifyNotice() {
  return (
    <div className="notice" role="alert">
      <strong>{en.library.spotifyTitle}</strong>
      <p style={{ margin: "4px 0 0" }}>{en.library.spotifyBody}</p>
      <p style={{ margin: "8px 0 0" }}>
        <a className="lnk" href={YT_MUSIC_TRANSFER_HELP} target="_blank" rel="noreferrer">{en.library.spotifyHow}</a> <span className="ext"><Icon name="external" /></span>
      </p>
    </div>
  );
}
