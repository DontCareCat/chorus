/* What changed in each full release (design guide section 31). Newest first; only the newest release carries media (the files in
   public/whatsnew/<version>/, copied to the phone app with the rest). At a release: bump APP_VERSION (the phone app's versionName
   says the same), add the entry on top and take the media out of the one before. */

/** The version this build is. A full release is x.y.z; What's new opens by itself once per entry below (not per build): add or
    change an entry only when Ye asks for it, at a major release or on request. */
export const APP_VERSION = "0.6.0-beta.3";

export type Platform = "web" | "android";
export interface Media { kind: "video" | "image"; src: string; poster?: string; /** width / height of the (cropped) clip */ ratio: number }
export interface Option { value: boolean; label: string; help: string; media?: { phone?: Media; wide?: Media } }
export interface Item {
  id: string;
  title: string;
  body: string;
  media?: { phone?: Media; wide?: Media };
  platforms?: Platform[];
  /** short lines under the body (the closing "smaller fixes" page) */
  list?: string[];
  action?: { label: string; route: string };
  /** a setting to switch right there; the key names an entry of the registry in components/WhatsNew.tsx */
  setting?: { key: "waitRight"; note: string; options: Option[] };
}
export interface Release { version: string; date: string; items: Item[] }

const clip = (name: string, w: number, h: number): Media => ({ kind: "video", src: `whatsnew/0.6.0/${name}.mp4`, poster: `whatsnew/0.6.0/${name}.webp`, ratio: w / h });

export const RELEASES: readonly Release[] = [
  {
    // Covers everything since 0.3.0-beta.1 (the notes of 0.3.2, 0.4.0 and 0.5.0 are folded in), so it shows once more after the update.
    version: "0.6.0", date: "December 2026", items: [
      { id: "cloud-sync", title: "Your library on every device", body: "Connect Google Drive in Settings › Sync. Songs, lyrics, games, your dictionary, playlists and settings follow you, encrypted with a sync password only you know. Backups and, if you like, the song files travel too.", media: { phone: clip("sync", 540, 984) } },
      {
        id: "wait-right", title: "Wait for the right answer", body: "Try a word again until you find it. Only your first pick scores. It works in typing games too.",
        setting: {
          key: "waitRight", note: "Also in Settings › Playing.",
          options: [
            { value: false, label: "Off", help: "Off: a wrong pick shows the right word and the song goes on.", media: { phone: clip("wait-off", 540, 910) } },
            { value: true, label: "On", help: "On: a wrong pick shakes and stays out. The song waits at the end of the line until you find the word.", media: { phone: clip("wait-on", 540, 910) } },
          ],
        },
      },
      { id: "typing", title: "Typing keeps the keyboard", body: "The right word is taken as soon as you type it, and the keyboard stays open. Pick Choosing or Typing as the default in Settings › Playing.", media: { phone: clip("typing", 540, 910) } },
      { id: "steady-lyrics", title: "Steadier lyrics and answers", body: "The line you are asked about keeps its size and never makes the lines move. The playhead is yellow and pulses while the song waits. Answers fit on one line, and punctuation never starts a line.", media: { phone: clip("steady", 540, 496) } },
      { id: "themes", title: "Colour themes of your own", body: "Pick a preset or make your own, with moving borders and backgrounds. Send a theme as a code or a file, and dock the player bar or let it float.", media: { phone: clip("themes", 540, 954) } },
      { id: "queue-tint", title: "A queue in the cover's colour", body: "The queue bar and list take the colour of the next song's cover. Dragging a song in the queue is steadier, and the seek bubble sits over the moving border.", media: { phone: clip("queue", 540, 960) } },
      { id: "lookup-again", title: "Look up several words again", body: "In the dictionary, tick words and choose Look up again from the ⋮ menu. Meanings you wrote yourself are left alone.", action: { label: "Open the dictionary", route: "#/dictionary" }, media: { phone: clip("lookup", 540, 990) } },
      { id: "restore-lyrics", title: "Lyrics come back on a new device", body: "A new or reinstalled device takes your synced lyrics from Drive first, instead of looking everything up again." },
      { id: "faster-answers", platforms: ["android"], title: "Quicker answers on the phone", body: "The game screen no longer slows the phone down: a first pick is judged in about 50 ms instead of 2 to 3 seconds." },
      { id: "setup-guide", title: "A setup guide for new installs", body: "A first visit walks through languages, look, how to play, music and restoring from Google Drive. Run it again from Settings › About.", media: { phone: clip("guide", 540, 1074) } },
      {
        id: "small-fixes", title: "Smaller fixes", body: "And a few more things:", media: { phone: clip("hold", 540, 840) },
        list: [
          "Back goes one step back, not to Home (phone app)",
          "Holding a theme card opens its menu; labels no longer get selected",
          "The name field stays above the keyboard",
          "The status and navigation bars no longer flash and follow a new theme",
          "The selection bar sits above the list, so the first row can be picked",
          "Songs only in the cloud no longer count under Needs lyrics",
          "Spotify import is gone: paste a YouTube Music playlist, using its Transfer playlists tool",
        ],
      },
    ],
  },
];
