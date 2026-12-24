# Changelog

## 0.6.0-beta.5: definitions in the translation language
- A word's definition is now in the language chosen for translations. When there is nothing to translate (the song is in that language) or the service only returns the same word, Wiktionary's definition (written in English) is translated into the translation language, one sense at a time ("house; home" as one text came back as "House & Home"); senses that come back unchanged are left out, and when none is translated the English definition is kept. A word with no definition at all still gets its English translation.
- Ukrainian and Polish are read from Wiktionary too (base word and definition); like English they keep the page's order of readings. Stress marks are taken off a lemma (пі́сня is the page пісня), a form page with no definition line takes its base word from the head template (`{{pl-head|noun form|dom}}`), and senses one level deeper are read when the upper ones are only labels (kochać). Their lookups use the `wk5` cache key.
- Existing words with an English meaning: select them in the dictionary and use **Look up again**.

## 0.6.0-beta.4: a meaning for words already in the translation language
- Fix: a word of an English song had no meaning ("No meaning found") when the translation language was English too. English was not one of the languages read from Wiktionary, and with nothing to translate there was no other source. English is now read from Wiktionary like German, French, Spanish, Italian, Portuguese and Dutch: the base word (pieces -> piece, knew -> know, better -> good) and its English definition, which is the meaning when the song is English. English takes the page's own order of readings (capitals do not mark nouns), a noun's base word from its lowercase page, and a usage note as the meaning when a word has no other definition (the, gonna). English lookups have a new cache key (`wk5`), since the earlier ones were all "not found".
- Same language in other languages: Wiktionary's English definition, else the translation service's English translation (unchanged; now tested).
- Existing English words with no meaning: select them in the dictionary and use **Look up again**.

## 0.6.0-beta.3: the queue's song menu, What's new without empty frames
- Fix (phone): the ⋮ menu of a song in the queue opened too high, half dimmed, or not at all when the list was scrolled, and a menu that had not shown up then took the place of the row when the row was dragged. The menu sheet was built inside its row, so the queue sheet (whose `will-change: transform` makes it the box of anything fixed inside it) placed and dimmed it, it scrolled away with the list, and a lifted row carried it. It now opens on the page itself (`createPortal` to the body), so the row's hold-to-move and swipe no longer catch its taps either.
- Fix: Esc over a sheet on a sheet (a song's menu over the queue, a picker in a sheet) closed both; now only the top one.
- What's new: pages with no clip (lyrics restore, the Android-only quicker answers) show no empty clip frame; their text starts at the top. In the PC window the page count gives way when ten dots, Back and Next do not fit beside each other.

## 0.6.0-beta.2: What's new has clips on every page, and swipes
- What's new: a cropped clip for 10 of the 11 pages (Drive sync, typing, steadier lyrics, themes, the queue, look up again, the setup guide, smaller fixes, plus both Wait clips now cropped); the frame follows each clip's shape (`ratio` in `releases.ts`). Clips are in `whatsnew/0.6.0/`, recorded by `frontend/e2e/record-whatsnew.cjs`. Lyrics restore and the Android-only page have none yet.
- Fix: swiping between What's new pages did nothing or stalled on touch screens (the browser took the sideways drag over from the page: `touch-action: pan-y` on the pages and their scrollers).

## 0.6.0-beta.1: Look up again for many words, new What's new
- Dictionary select mode: **Look up again** in the ⋮ menu (`POST /api/dictionary/bulk` action `refresh`) puts the ticked words (or every word the filters show) back in the lookup queue; one worker goes through them. Words with a meaning the user wrote are kept (`kept` in the answer, mentioned in the toast); the single-word action still asks before replacing one.
- What's new is rewritten as one release, 0.6.0, covering everything since 0.3.0-beta.1 (sync, Wait for the right answer, typing, steadier lyrics, themes, the queue, lookup again, lyrics restore, the setup guide) with a closing "Smaller fixes" list (`Item.list`). The old 0.5.0/0.4.0/0.3.2 notes are folded in, so people who saw them see the new ones once. Version 0.6.0-beta.1.
- Tests: `test_dictionary_bulk.py`, e2e `whats-new.cjs` follows the new pages.

## Unreleased: Spotify removed
- The Spotify import is gone (song links, playlists, the `/api/spotify/*` routes and the page reader). A Spotify link pasted in Add music, or in a song list, shows a notice that importing from Spotify is not possible, and points to YouTube Music's own *Transfer playlists* tool (with Google's help page); the transferred playlist can then be imported here as a YouTube Music playlist.
- The song-list import (pasted lines or a CSV) stays.

## Beta 0.5.0-beta.3: lyrics come back on a new device
- A new or reinstalled device takes the lines of synced LRCLIB lyrics from the backups in Drive, and only then asks the lyrics service (by id).
- Nothing is looked up in the background for songs whose lyrics are on their way from sync (on a phone, also files not yet read); "Look up missing lyrics" still does.
- A restore fills lyrics that were waiting without their lines.
- Settings > About: the What's new chevron stays on the title's line on phones and tablets.

## Beta 0.5.0-beta.2: What's new opens after an update, Google Drive connects inside the guide
- What's new opens by itself on the first start after an update that brings notes not seen yet, betas included; later builds with the same notes stay quiet.
- Setup guide, Music step: Google Drive sync is set up right there (sign-in, sync password), no trip to Settings.
- Tests: e2e `setup-sync.cjs`.

## Beta 0.5.0: What's new and a setup guide
- **What's new**: after a full release a pop-up shows what changed, once per account (a guest: per browser; the phone app: per device). Swipe or use the arrows; Wait for the right answer can be switched right there, with an example clip per choice; Earlier updates lists older releases. For 14 days a pill at the top of Settings opens it again (also Settings > About). 
- **Setup guide** on a first visit: languages, look, how to play, online lookups (administrators), music, and a path that restores from Google Drive. Skip keeps the usual settings; run it again from Settings > About.
- Settings > Playing: **Answer by** (Choosing or Typing), the default for new games on this device.
- Database: migration 0020 (`users.whats_new_seen`, `whats_new_since`, `setup_done`); installs already in use never see the guide.
- Releases: `frontend/src/whatsnew/releases.ts` holds the version and the entries, clips live in `frontend/public/whatsnew/<version>/` (`e2e/record-whatsnew.cjs`).
- Tests: `lib/whats-new.test.ts`, `tests/test_whats_new.py`, e2e `whats-new.cjs`, `setup-guide.cjs`; older suites require `skip-setup.cjs`.

## Beta 0.3.2: typing flows, no stray punctuation, a queue in the cover's colour
- Typing games: the right word is accepted as soon as it is typed (no Check); the field stays through the game, so the phone's keyboard no longer leaves on Enter; a tap on the missing word brings the keyboard back. With Wait for the right answer, the fourth miss reveals the word and the game goes on.
- Punctuation never starts a line: it stays with its word or gap, and a lyric line of punctuation alone joins the line before it (new lyrics).
- The selection bar sits above the list, so the first row can be picked.
- The queue bar and queue list take the colour of the next song's cover; the bar's yellow outline is gone.
- API: typing questions carry `check`, a fingerprint of the asked word.
- Tests: `game/glue.test.ts`, `lib/cover-tint.test.ts`, `tests/test_lrc_normalizer_marks.py`, e2e `fixes-032.cjs`.

## Beta 0.3.1 follow-up (0.3.1-beta.2): the question line is big again, the sung line has the yellow bar, typing waits too
- Lyric window: the question's line is drawn at full size (phone 17, tablet 20, else 18 px) and every other line is the same layout scaled to 82% (a transform on `.lw-text`, origin on the first baseline), so the question line never rewraps or moves anything when it becomes or stops being the question, and smaller lines leave room on the right. One 320 ms compositor-only transition.
- The line being sung has a pale yellow bar on its left and a brighter timecode (no grey band); the question line has no bar.
- Wait for the right answer works in typing games: a wrong word keeps the question (the field unlocks with the text selected, shakes and flashes red); a retry at least almost right (full or partial, judged on the device by the server's rules, `game/matching.ts`) moves on. Only the first answer is sent and scored. Settings help updated.
- Progress strip: the canvas is redrawn only when its picture changes, and the playhead and its waiting pulse are elements over it (CSS animation). A canvas repainted every frame held an Android WebView at ~15 fps on the game screen and made every database call over the bridge take ~250 ms, so a first pick took 2-3 s to be judged on the emulator.
- No message after a wrong answer in wait mode (the "Not this one" toast and the toast kind `miss` are gone).
- Tests: `game/matching.test.ts`, typing cases in `useGame.test.tsx`, CSS guards; e2e `line-stable.cjs` (layout offsets of rows, words and slots unchanged while the question moves, drawn positions = layout x scale; phone, on its side, tablet portrait, PC; Latin, Cyrillic, Ye's tablet lines), `wait-right.cjs` (no message, typing wait).

## Beta 0.3.1: answers that fit, wait for the right answer, a steady question line, a yellow playhead
- Answer buttons: no number circle at phone size (keys 1-4 still work; tablets and PC keep the circles). The word stays on one line and shrinks to fit, down to 72% of its size (useFitLine); it never hyphenates, and only below the minimum wraps at spaces or between letters. The letter-count rule (`data-long`) is gone.
- Settings > Game > **Wait for the right answer** (off by default, on this device): in multiple-choice games a wrong pick shakes, then turns red and dim and drops out; the question stays (the right word is not shown, the blank stays open) and the song waits at the end of the line until the right word is picked. Only the first pick is sent and scored (a wrong one: 0 points, multiplier back to x1); later picks score nothing and cost nothing. Typing games ignore it.
- Lyric window: every line keeps one size, weight, letter-spacing and padding in every state, so the question line never rewraps or pushes the lines below. The question line is marked by an accent bar and timecode, the sung line by its band, the distance by colour only (320 ms colour transition).
- Progress strip: the playhead is always yellow (`--accent`, with a soft halo) and pulses while the game waits for an answer; the yellow cap that jumped between questions is gone.
- Tests: `lib/fit-line.test.ts`, `hooks/useGame.test.tsx`, CSS guards; e2e `wait-right.cjs` (fit at 390 / 360 with text x1.45 and x1.6, tablet, PC; the wait flow), `line-stable.cjs` now checks that no line or slot box moves when the question moves.

## Cloud sync: review fixes (beta 0.3.0)
- A refresh token is refreshed (and revoked) with the Google client that issued it (pop-up tokens with the Web client); the fake Drive now refuses the wrong client.
- State files and backups are validated field by field before anything is written (types, enums, lengths, song keys, settings against their fields); invalid records are dropped, a damaged backup is refused, and a restore is one transaction that rolls back whole. Game ids are unique across accounts and handled as such.
- Apply writes a record only when it beats what the database holds at that moment (same order as the merge: stamp, then content), so edits and deletions made during a download stand and equal-stamp conflicts converge. Songs hidden before sync existed count as deleted (stamp 1970-01-01T00:00:00.001Z). Lyrics, language and offset changes the app makes by itself carry no stamp; pre-sync words, playlists, uploaded lyrics and timing edits are stamped with the time they were made on the first round. Examples now change their word's stamp. The clock is seeded from the database after a restart.
- Only a song's current lyrics choice is fetched. No write lock is held across network calls. Audio is a step of its own that gives way to rounds. A Drive `Range` reply is honoured on resume. The pop-up callback only works for the account that started it. scrypt costs 2^17 (older files still open; key files cannot ask for unreasonable work). MySQL: binary collation on the dictionary word and the tombstone key. The pop-up flow no longer trusts `window.closed`.

## Audio sync, web side (beta 0.3.0, step 6)
- "Sync audio files" (off by default): song files go to a visible **Chorus** folder in Google Drive (`<artist> - <title>.<ext>`, `appProperties.sha256`), uploaded in 8 MB resumable pieces that go on after an interruption; files over 200 MB and YouTube songs stay home. A song that only another device knew arrives into the media folder as an imported copy once its SHA-256 matches, and becomes playable. The Audio card shows the progress row (N of M, MB) and the storage meter; a full Drive stops uploads with a written reason; switching audio off stops the transfer; "Remove audio from Drive" (confirmed) deletes the uploaded files.
- Library: songs that are only in the cloud no longer count under "Needs lyrics". Packaging: the PyInstaller spec lists `cryptography`'s modules (the packaged app builds and passes the smoke run).

## Cloud sync, web side (beta 0.3.0, steps 3-4)
- Settings > Sync: connect Google Drive (a Google pop-up at localhost / an https name, the code at google.com/device on a LAN address), a sync password (set on the first device, entered on the others, changed, "Start over" when forgotten), status line, devices (Forget), Audio files card, and a **Backups** sub-page (`#/settings/backups`: automatic switch, how many to keep, Back up now, the list with Restore / Download / Delete, Save to / Restore from a file).
- Everything Chorus keeps in the hidden Drive folder (device states, backups) is encrypted with AES-256-GCM under a data key that the sync password wraps (scrypt); format in `app/services/sync/crypto.py`, vectors in `shared/sync-crypto-vectors.json`. Scopes: `drive.appdata drive.file openid email` (the visible "Chorus" folder for audio comes with audio sync).
- Background sync runner (`app/services/sync/runner.py`): at start, 30 s after a change, every 15 min, Sync now; backoff and a status for offline, sign-in needed, Drive full, newer app on another device. API under `/api/sync/*`. Google client from `GOOGLE_CLIENT_ID/SECRET` (device code), `GOOGLE_WEB_CLIENT_ID/SECRET` (pop-up), env, `config.toml` or `~/.chorus-google.toml`.
- Songs known only from another device show "In the cloud" in the library (`source: "cloud"`).
- Tests: `backend/tests/fake_drive.py` (fake Google sign-in and Drive), `frontend/e2e/sync.cjs` (two servers through one fake Drive).

## Cloud sync groundwork (web, beta 0.3.0, steps 1-2: no Google code yet)
- `shared/sync-vectors.json`: merge cases (last-writer-wins by hybrid logical clock, ties by device id, tombstones against earlier and later edits, dictionary review state, playlists, per-key settings, insert-only games, newer schema skipped), read by the Python tests (the Android TS tests will read the same file).
- `app/services/sync/`: `hlc.py` (clock), `model.py` (the `chorus-sync` state document, schema 1), `merge.py` (pure), `export.py` / `apply.py` (database to state and back; a song only another device has becomes a `cloud` song, unavailable until its audio arrives), `track.py` (a `before_flush` hook stamps `sync_updated_at` and writes tombstones, so no service needed changing), `backup.py`.
- Migration 0018: `sync_updated_at` on songs, lyrics, dictionary entries, playlists, app settings and users, `songs.sync_timing_at`, tables `sync_tombstones` and `sync_state`.
- Backup to a file per account: `GET /api/backup`, `POST /api/backup/restore` (plain or gzipped JSON in the shape of the phone's `chorus-backup`, tables keyed by sync keys; the replaced data is saved in the data folder's `backups/` first).

## Dictionary: select mode and infinite scroll (web, with Android beta.26)
- Select mode (item 17, without subsets): a long press on a word (phones) or the Select button (PC) ticks words; the bar has select-all for every word the filters show, "N selected", ⋮ with Pause reviews / Resume reviews / Reset progress, a red Remove and the X. Remove and Reset ask first; Back, Esc or X leave select mode. `POST /api/dictionary/bulk {action, ids | filter + exclude}`, so "Select all" never sends thousands of ids.
- Long press (dictionary and library rows): a finger flick never counts as a long press. Any scroll cancels the press, and the hold is decided one frame after its timer, so the finger's queued moves get their turn on a busy page (found on the emulator: a flick while a page of words rendered ticked a word).
- The word list loads 100 words at a time and fetches the next page as the end of the list comes near (no more "Show more"); a change reloads only the loaded rows, in chunks of 500.

## Redesign: song item, bottom fade, Add music, Settings (web, with Android beta.26)
- Song item: one `.tag` style for language, YouTube, Album timing, copy hint, removed and the lyrics status; the status is a tag in the tag row with a bubble (above the tag on phones, under it on a PC); the length has its own column.
- The bottom fade is its own element under the queue bar (it used to paint over it).
- "+ Add music" is a sheet (phone) / popover (PC) menu with second steps instead of the inline tabbed panel; dropped files are taken anywhere on the page.
- Settings: one page of section cards with a section index; switches, choices, pickers and steppers save at once, text fields have their own Save; no page-wide save bar.
- The lyrics service address (an LRCLIB-compatible server) is a server setting (`lyrics_service_url`, default from `LRCLIB_BASE_URL`), editable by the administrator only; `POST /api/settings/lyrics-service/check`.

## Dictionary: add modes and the word card (web, with Android beta.24)
- Word card: tap a lyric word in a game to pause and open a card (headword, type, meaning, the sung line translated, an add button). `GET /api/dictionary/lookup`, `POST /api/dictionary/entries`.
- Settings switch "Add words to dictionary": Automatically / Only words I pick (`users.dictionary_mode`; manual mode skips adding answered words).
- Dictionary page: "Add word" and Edit (meaning, lemma, article, type); `PATCH /api/dictionary/{id}`; "Look up again" asks before it replaces a written meaning (`refresh?overwrite=true`).
- Migration 0016: entries keep pos, zipf, source and whether the meaning was written by hand; examples may have no song. Backfilled from the lookup cache and wordfreq; a second run changes nothing.

## Game player (web 0.7.0-beta, Android 0.2.0-beta.23)
- Layout B: the track and the song's length on top, play, rewind 5 s and the queue button below; no Stop button. A wide screen has a Next button and the volume control in one row; on a touch screen a left swipe on the bar starts the next song (hint for the first few games) and the queue sheet's menu has "Skip to next".
- Answers always sit directly above the player.
- The lyric window moves once, eased, with no font-size animation; Settings > Game > "Lyrics follow": Next question (default) or Current line.

## Beta stage (Android 0.2.0-beta.1 to beta.13, web 0.7.0-beta)

The beta adds songs played from YouTube, a single field for adding music from links, sharing into the app, Anki exchange of the dictionary, real song lengths, a sturdier dictionary and a lyrics lookup that keeps going in the background. The beta installs as its own app (`io.github.dontcarecat.chorus.beta`, shown as "Chorus") next to the alpha. The web app is the source of truth: every change was made there first.

### Beta 1: songs from YouTube
- Add a song from a YouTube link. It is played by YouTube's own embedded player (official player only, nothing downloaded, nothing cached, no background playback, the player's controls stay visible).
- Title and artist are guessed from the video title and channel and can be edited; thumbnail and a YouTube badge in the library; a settings switch with the terms and privacy text.
- The game plays a YouTube song with its own clock (buffering and ads are a hold, stepped fades), and the song page has the player and "Sync start" to line the lyrics up.
- The video's length comes from the player and is kept; lyrics matching works while the length is still unknown. Facts about a video are checked again after 30 days; a video that is gone shows as unavailable.
- New game layouts for phones, tablets and desktop (one or two columns, keyboard modes, dialogs clear of the player).
- Share from the YouTube app to Chorus opens Add music with the link filled in.

### Beta 2
- Fixed: the page drew under the Android status bar on newer WebViews.

### Beta 3
- Removals and "Restore backup" ask in the app's own dialog (a sheet on phones) instead of the browser's confirm.

### Beta 4
- Import a public YouTube playlist (the first 200 videos, in batches), optionally as a Chorus playlist.

### Beta 5
- Song-list import: paste a list ("Artist - Title" per line) or load a CSV; songs you already have are matched into a Chorus playlist, the rest get a "Find on YouTube" link. (Spotify no longer lets other apps read a playlist through its API, so the API route was dropped.)
- The deletion dialog follows the design guide.

### Beta 6
- One link field in Add music: a YouTube video, a YouTube or YouTube Music playlist, a Spotify song, or words to search for. No API key is needed: searching opens YouTube ("Find on YouTube") and you paste the video's link back.
- Share to Chorus: YouTube and Spotify links, and audio files from a file manager. Files are added where they are and never copied.

### Beta 7
- Lyrics candidates show their length and how far it is from the song's, closest first; a setting picks the closest one automatically.
- The paste icon really pastes from the clipboard; clear (x) buttons in the link and playlist name fields; an imported playlist suggests the original playlist's name.
- Spotify playlists are put aside for now (Spotify song links still work).
- The import panels stay inside the screen.

### Beta 8: Anki
- Dictionary > Export and Import. Export as an Anki deck (`.apkg`, Anki's older format) or as plain text; review progress can travel with the deck. Import an `.apkg` or a text/CSV list. Re-importing updates instead of duplicating.
- The song's length is shown in the lyrics dialog header and is read from the video's page, without playing it.
- "Import a song list" is a short underlined link; the explanation shows after tapping it.

### Beta 9
- Every song has its real length: YouTube songs get it when added (or later, quietly, for songs already in the library), local files are measured from the file. The "length not known" text is gone.
- A word already in your translation language, or one the translation service returns unchanged, still gets a meaning (Wiktionary's English definition, or a translation into English).
- The Anki import picker accepts any file (Android has no file type for `.apkg`).

### Beta 10
- The Add music help no longer claims Spotify playlists work.

### Beta 11: dictionary lifecycle and background lookup
- The dictionary parser no longer turns "clipping of" or "synonym of" lines into false inflections (this made "Zeit" come out as "Uhrzeit" with the meaning ")"). Meanings are cleaned of stray brackets and "(see usage notes)". Wiktionary errors such as rate limiting are no longer taken for "no such page".
- "Look up again" asks Wiktionary again (it used to reuse the cached answer) and is available on every entry. Failed lookups are retried on their own, at most once an hour, and a busy database no longer marks an entry as failed.
- The lyrics lookup keeps going while the app is out of sight, with a progress notification ("120 of 935" and a bar), and it goes on during a game in the quiet moments between its actions.

### Beta 12: one card per base word and type
- A dictionary card is one base word and type: "macht" and "leiht" join "machen" and "leihen", "Macht" (noun) is its own card. Merged cards keep the most advanced review progress. Asking a form you already have finds its card.
- A capitalised first word of a line weighs both Wiktionary pages (a verb form first, then numerals and pronouns, then a noun).
- A one-time repair runs on the first start (and after restoring an older backup): duplicates merged, bad meanings cleared, suspicious entries looked up again in the background.
- Anki: re-importing a Chorus deck recognises the cards; a word's Anki note id no longer changes when its card is re-keyed.

### Beta 13
- The app is called "Chorus" (the beta no longer says "Beta" in its name).
- German nouns whose gender Wiktionary writes in the inline form (`<m,,en.weak_n>`, as for "Herr") get their article.

### Also in the web app (0.7.0-beta)
- A lookup status bar for lyrics lookups, a selection bar with an actions menu, retry of lyrics lookups for songs that have none, and long libraries drawn row by row (a few thousand songs stay fast).
- Fixed: answers given while a game waits were scored as "ahead"; the score gain is placed under the score pill on phones.
- Fixed: a word without a translation says why when it is already in your translation language; HTML entities in translations are decoded.
- Review sessions ask Again/Hard cards again; a "System" theme option; no tap highlight or text selection on controls.

### Known limits
- Spotify playlists are not supported (Spotify closed the API). Song links work, and a list of songs can be pasted or loaded from CSV. Reading a Spotify song uses Spotify's public embed page, which is unofficial and can stop working.
- The lyrics lookup runs in the app's page, so it can still slow a game slightly and stops when the phone freezes the app. A native background worker is planned.
- The web database's text column for words is not accent-sensitive on MySQL, so two words differing only in an accent could be merged into one card there.
- Some Wiktionary pages have no gender or an unusual layout; those words show without an article.
