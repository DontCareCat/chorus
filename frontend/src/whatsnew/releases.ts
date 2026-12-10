/* What changed in each full release (design guide section 31). Newest first; only the newest release carries media (the files in
   public/whatsnew/<version>/, copied to the phone app with the rest). At a release: bump APP_VERSION (the phone app's versionName
   says the same), add the entry on top and take the media out of the one before. */

/** The version this build is. A full release is x.y.z; What's new opens by itself once per entry below (not per build): add or
    change an entry only when Ye asks for it, at a major release or on request. */
export const APP_VERSION = "0.5.0-beta.2";

export type Platform = "web" | "android";
export interface Media { kind: "video" | "image"; src: string; poster?: string }
export interface Option { value: boolean; label: string; help: string; media?: { phone?: Media; wide?: Media } }
export interface Item {
  id: string;
  title: string;
  body: string;
  media?: { phone?: Media; wide?: Media };
  platforms?: Platform[];
  action?: { label: string; route: string };
  /** a setting to switch right there; the key names an entry of the registry in components/WhatsNew.tsx */
  setting?: { key: "waitRight"; note: string; options: Option[] };
}
export interface Release { version: string; date: string; items: Item[] }

const clip = (name: string): Media => ({ kind: "video", src: `whatsnew/0.5.0/${name}.mp4`, poster: `whatsnew/0.5.0/${name}.webp` });
const still = (name: string): Media => ({ kind: "image", src: `whatsnew/0.5.0/${name}.webp` });

export const RELEASES: readonly Release[] = [
  {
    version: "0.5.0", date: "December 2026", items: [
      {
        id: "wait-right", title: "Wait for the right answer", body: "Try a word again until you find it. Only your first pick scores.",
        setting: {
          key: "waitRight", note: "Also in Settings › Playing.",
          options: [
            { value: false, label: "Off", help: "Off: a wrong pick shows the right word and the song goes on.", media: { phone: clip("wait-off") } },
            { value: true, label: "On", help: "On: a wrong pick shakes and stays out. The song waits at the end of the line until you find the word.", media: { phone: clip("wait-on") } },
          ],
        },
      },
      { id: "back-gesture", platforms: ["android"], title: "Back goes one step back", body: "The back gesture returns to the screen you came from. It no longer jumps to Home.", media: { phone: clip("back") } },
      { id: "hold-card", title: "Hold a card, get its menu", body: "Pressing and holding a theme card opens its menu, and its name no longer gets selected.", media: { phone: clip("hold") } },
      { id: "name-field", title: "The name field stays in view", body: "When the keyboard opens, the field you type in stays just above it.", media: { phone: still("name-field") } },
      { id: "whats-new", title: "What's new, right here", body: "After an update, swipe through what changed. Open it again any time from the top of Settings.", media: { phone: still("whats-new") } },
    ],
  },
  {
    version: "0.4.0", date: "November 2026", items: [
      { id: "themes", title: "Colour themes of your own", body: "Pick a preset or make your own, with moving borders and backgrounds." },
      { id: "player-floats", title: "The player bar floats", body: "In a game the player bar floats above the bottom edge. You can dock it on the Themes page." },
      { id: "share-theme", title: "Share a theme", body: "Send a theme as a code in a chat, or as a file." },
    ],
  },
  {
    version: "0.3.2", date: "November 2026", items: [
      { id: "typing-keyboard", title: "Typing keeps the keyboard", body: "The right word is taken as soon as you type it, and the keyboard stays open." },
      { id: "queue-tint", title: "A queue in the cover's colour", body: "The queue bar takes the colour of the next song's cover." },
    ],
  },
];
