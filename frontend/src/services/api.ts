import type { GameDto, GameMode, Match } from "../types/game";
import type { ThemeData } from "../themes/theme";

/** One of the person's own themes; `id` is its uuid. */
export type ThemeDto = ThemeData & { id: string };

/** Fired when the server says nobody may use it without signing in (guests switched off). */
export const AUTH_REQUIRED = "chorus:auth-required";

export interface YouTubePreviewDto {
  video_id: string;
  title: string;
  artist: string;
  channel: string;
  existing_id: number | null;
  existing_title: string | null;
}

export interface YouTubeImportDto {
  songs: SongDto[];
  added: number;
  existing: number;
  failed: { video_id: string; reason: string }[];
  not_tried: string[];
}

export interface TrackMatchDto {
  matches: { index: number; song_id: number; song_title: string }[];
}

export interface SpotifyTrackDto {
  spotify_id: string;
  title: string;
  artist: string;
  duration: number;
  song_id: number | null;
  song_title: string | null;
}

export interface SpotifyPlaylistDto {
  playlist_id: string;
  name: string;
  owner: string;
  tracks: SpotifyTrackDto[];
  matched: number;
}

export interface DeckImportDto {
  added: number;
  existing: number;
  skipped: number;
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError("network", "Cannot reach the server.", 0);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (body as { error?: { code: string; message: string } } | null)?.error;
    if (res.status === 401 && e?.code === "auth_required") window.dispatchEvent(new Event(AUTH_REQUIRED));
    // A server crash or a proxy error may not carry our structured body: still say something a person can act on.
    const fallback = res.status >= 500 ? `The server had a problem (HTTP ${res.status}). Check the server log and try again.` : res.statusText || "Request failed";
    throw new ApiError(e?.code ?? "http_error", e?.message ?? fallback, res.status);
  }
  return body as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const form = (file: File): RequestInit => {
  const fd = new FormData();
  fd.append("file", file);
  return { method: "POST", body: fd };
};

export interface SongDto {
  id: number;
  title: string;
  artist: string;
  album: string | null;
  duration: number;
  language: string;
  language_source: "default" | "detected" | "manual";
  lyrics_offset: number;
  timing_edited?: boolean; // the lyric times were edited in the timing editor (the tag on the song row)
  source: "library" | "import" | "upload" | "youtube" | "cloud"; // cloud: known from another device through sync, no audio file here yet
  file_name: string | null;
  youtube_id?: string | null;
  youtube_channel?: string | null;
  available: boolean;
  has_cover: boolean | null;
  cover_source: "embedded" | "online" | "custom" | "choose" | "none" | "youtube" | null;
  lyrics_status: "pending" | "found" | "needs_choice" | "not_found";
  lyrics_stalled?: boolean;
  created_at: string;
  best_score: number | null;
  plays: number;
  last_played_at: string | null;
}

export interface SongPatch {
  title?: string;
  artist?: string;
  album?: string | null;
  language?: string;
  lyrics_offset?: number;
  duration?: number;
}

export interface LineDto {
  sequence: number;
  start_time: number | null;
  end_time: number | null;
  text: string;
}

export interface LyricsDto {
  id: number;
  source: string;
  external_id: string | null;
  is_synced: boolean;
  lines: LineDto[];
  warnings: string[];
}

export interface TimingLineDto {
  text: string;
  /** the time the game uses now (the song's offset included), null = no time yet */
  time: number | null;
  /** the time the lyrics came with */
  original: number | null;
}

export interface TimingDto {
  lines: TimingLineDto[];
  duration: number;
  edited: boolean;
  edited_at: string | null;
  /** the lyrics came with timing (false: plain lyrics the editor can time) */
  synced: boolean;
}

export interface CandidateDto {
  id: number;
  artist: string;
  title: string;
  album: string | null;
  duration: number;
  synced: boolean;
  has_plain: boolean;
  instrumental: boolean;
  usable: boolean;
  in_use: boolean;
}

export interface DiscoveryDto {
  status: SongDto["lyrics_status"];
  lyrics: LyricsDto | null;
  candidates: CandidateDto[];
  unsynced_hidden: number;
  warnings: string[];
  error: string | null;
}

export interface SettingsDto {
  /** the LRCLIB-compatible lyrics server (the administrator changes it) */
  lyrics_service_url: string;
  allow_unsynchronized_lyrics: boolean;
  lyrics_cache_ttl_days: number;
  lyrics_timeout_minutes: number;
  default_queue_difficulty: "progressive" | "easy" | "medium" | "hard" | "expert";
  queue_autoplay: boolean;
  queue_fade: boolean;
  queue_fade_seconds: number;
  auto_fetch_lyrics: boolean;
  auto_fetch_covers: boolean;
  auto_detect_language: boolean;
  auto_pick_closest: boolean;
  default_language: string;
  library_dirs: string[];
  translation_enabled: boolean;
  youtube_enabled: boolean;
  allow_guest: boolean;
  allow_registration: boolean;
}

export interface CoverCandidateDto {
  id: string;
  title: string;
  artist: string;
  date: string | null;
  score: number;
}

export interface FsEntryDto {
  name: string;
  kind: "dir" | "audio";
  size: number | null;
  link: boolean;
}

export interface FsListingDto {
  path: string;
  parent: string | null;
  entries: FsEntryDto[];
  roots: { name: string; path: string }[];
}

export interface ScanDto {
  added: number;
  skipped: number;
  unavailable: number;
  filtered?: number;
  errors: string[];
}

export interface GameSummaryDto {
  public_id: string;
  song_id: number;
  difficulty: string;
  mode: GameMode;
  started_at: string;
  finished_at: string | null;
  score: number; // points
  correct_count: number;
  best_multiplier: number;
  answered: number;
  total: number;
}

export interface AnswerResultDto {
  correct: boolean;
  correct_option_id: number | null;
  match?: Match | null;
  word?: string | null;
  text: string;
  score: number; // the game's points so far
  points: number; // points this answer earned
  ahead: boolean;
  multiplier: number; // the multiplier this answer was scored with
  streak: number;
  next_multiplier: number;
  already_answered: boolean;
  finished: boolean;
}

export interface SongScoreDto {
  rank: number;
  display_name: string;
  points: number;
  correct: number;
  total: number;
  best_multiplier: number;
  difficulty: string;
  mode: GameMode;
  finished_at: string;
  me: boolean;
}

export interface SongBoardDto { rows: SongScoreDto[]; me: SongScoreDto | null; players: number }
export interface GlobalBoardDto { rows: GlobalScoreDto[]; me: GlobalScoreDto | null; players: number }
/** One song the player finished: their best points and place among that song's players. */
export interface MyScoreDto {
  song_id: number; title: string; artist: string; has_cover: boolean | null; youtube_id: string | null; removed: boolean;
  points: number; rank: number; players: number; last_finished_at: string;
}
export interface MyScoresDto { songs: MyScoreDto[]; overall: { points: number; rank: number; players: number; songs: number } | null }

export interface GlobalScoreDto {
  rank: number;
  display_name: string;
  points: number;
  songs: number;
  me: boolean;
}

export interface DictExampleDto {
  id: number;
  song_id: number;
  song_title: string;
  sentence: string;
  translation: string | null;
  audio_start: number | null;
  audio_end: number | null;
  playable: boolean;
}

export interface DictEntryDto {
  id: number;
  language: string;
  surface: string;
  lemma: string | null;
  article: string | null;
  translation: string | null;
  translation_language: string | null;
  pos: string | null;
  zipf: number | null;
  source: "game" | "tap" | "manual" | "import" | null;
  meaning_edited: boolean; // written by the user: a look-up asks before replacing it
  enrich_status: "pending" | "done" | "failed";
  suspended: boolean;
  has_audio: boolean;
  added_at: string;
  due_at: string | null;
  interval_seconds: number;
  reps: number;
  lapses: number;
  examples: DictExampleDto[];
}

/** The word card of a word tapped in a game. */
export interface WordLookupDto {
  word: string;
  headword: string;
  lemma: string | null;
  article: string | null;
  pos: string | null;
  translation: string | null;
  translation_language: string | null;
  sentence: string;
  sentence_translation: string | null;
  entry_id: number | null; // the card, when the word is in the dictionary already
  offline: boolean; // the services could not be reached
}

export interface AddWordBody {
  language: string;
  word: string;
  song_id?: number;
  line?: string;
  source?: "tap" | "manual";
  translation?: string;
  example?: string;
}

/** Only the fields sent change; an empty text clears the field. */
export interface EntryEdit {
  translation?: string;
  lemma?: string;
  article?: string;
  pos?: string;
}

export interface DictListDto {
  total: number;
  items: DictEntryDto[];
  languages: { code: string; count: number }[];
  status_counts: Record<string, number>;
}

/** A card's review schedule; "Back" sends the one from before the rating. */
export interface ScheduleDto {
  due_at: string | null;
  interval_seconds: number;
  reps: number;
  lapses: number;
  introduced_at: string | null;
  last_reviewed_at: string | null;
}

export interface RatedDto extends DictEntryDto {
  previous: ScheduleDto;
}

export type DictStatus = "all" | "due" | "new" | "suspended";
export type Rating = "again" | "hard" | "good" | "easy";

export type BulkAction = "pause" | "resume" | "reset" | "delete";
/** Select mode on the Dictionary page: the ticked ids, or every word the filters show minus the unticked ones ("Select all"). */
export type BulkTarget = { ids: number[] } | { filter: { status: DictStatus; language?: string; q?: string }; exclude: number[] };

/** The Dictionary page's filters: a review is limited to the words they show. */
export interface ReviewScope {
  status?: DictStatus;
  language?: string;
  q?: string;
}

const scopeQuery = (scope: ReviewScope = {}): string =>
  new URLSearchParams({ status: scope.status ?? "all", ...(scope.language && scope.language !== "all" ? { language: scope.language } : {}), ...(scope.q ? { q: scope.q } : {}) }).toString();

export interface ReviewSummaryDto {
  due: number;
  new: number;
  total: number;
  available: number;
  reviewed_today: number;
  left_today: number | null; // null = no daily limit
}

export interface ReviewNextDto {
  card: { id: number; word: string; language: string; has_audio: boolean; intervals: Record<Rating, number> } | null;
  summary: ReviewSummaryDto;
}

export interface UserDto {
  id: number;
  username: string;
  display_name: string;
  is_guest: boolean;
  is_admin: boolean;
  translation_language: string;
  daily_card_limit: number; // 0 = unlimited
  dictionary_mode: "auto" | "manual"; // auto: answered words are added; manual: only the words the user picks
  /** what this account has seen (web accounts; the guest and the phone app keep it on the device) */
  whats_new_seen?: string | null;
  whats_new_since?: string | null;
  setup_done?: string | null;
}

export interface AuthStateDto {
  user: UserDto | null;
  allow_registration: boolean;
  allow_guest: boolean;
  first_account: boolean;
}

export interface PlaylistDto {
  id: number;
  name: string;
  song_count: number;
  duration: number;
  covers: { id: number; title: string; has_cover: boolean | null }[];
  song_ids: number[];
  updated_at: string;
}

export interface PlaylistSongDto extends SongDto { removed: boolean }

export interface PlaylistDetailDto {
  id: number;
  name: string;
  song_count: number;
  duration: number;
  songs: PlaylistSongDto[];
}

export type SyncState = "disconnected" | "password" | "never" | "synced" | "syncing" | "paused" | "offline" | "auth" | "quota" | "newer_schema" | "unreachable";

export interface SyncStatusDto {
  available: boolean;
  guest: boolean;
  connected: boolean;
  state: SyncState;
  error_message: string | null;
  google_email: string | null;
  enabled: boolean;
  audio_enabled: boolean;
  audio_cellular: boolean;
  /** the audio transfer under way, if any */
  audio: { direction: "up" | "down"; done: number; total: number; bytes_done: number; bytes_total: number; current: string } | null;
  audio_error: "quota" | null;
  backups_enabled: boolean;
  backups_keep: number;
  /** the sync password step the account is at: set (first device), enter (another device), or none */
  key_step: "set" | "enter" | null;
  key_created_by: { device: string; at: string } | null;
  /** how this page signs in: a Google pop-up, the code at google.com/device, or not at all */
  connect_mode: "popup" | "code" | null;
  oauth_pending: boolean;
  device_id: string | null;
  device_name: string | null;
  last_sync_at: string | null;
  last_backup_at: string | null;
  flow: { user_code: string; verification_url: string; expires_in: number } | null;
}

export interface SyncDeviceDto { device_id: string; name: string; last_seen: string; kind: string; this_device: boolean }
export interface SyncBackupDto { id: string; name: string; created: string; device: string; size: number; auto: boolean; kind: "auto" | "manual" | "restore" }
export interface SyncStorageDto { limit: number | null; usage: number; chorus: number; audio_files: number; audio_bytes: number }
export interface RestoreResultDto { songs: number; games: number; words: number; playlists: number; saved_as: string }

/** What the player gave: a chosen option (multiple choice) or the typed word (typing mode). */
export type Answer = { optionId: number } | { text: string };

export const api = {
  songs: () => request<SongDto[]>("/api/songs"),
  audioUrl: (songId: number) => `/api/songs/${songId}/audio`,
  uploadSong: (file: File) => request<SongDto>("/api/songs", form(file)),
  addYouTubeSong: (url: string, title?: string, artist?: string) => request<SongDto>("/api/songs/youtube", json("POST", { url, title, artist })),
  youtubePlaylistTitle: (listId: string) => request<{ title: string }>(`/api/songs/youtube/playlist-title?list=${encodeURIComponent(listId)}`),
  spotifyPlaylist: (url: string) => request<SpotifyPlaylistDto>(`/api/spotify/playlist?url=${encodeURIComponent(url)}`),
  spotifyTrack: (url: string) => request<SpotifyTrackDto>(`/api/spotify/track?url=${encodeURIComponent(url)}`),
  matchTracks: (tracks: { title: string; artist: string; duration: number }[]) => request<TrackMatchDto>("/api/tracks/match", json("POST", { tracks })),
  importYouTubeVideos: (videoIds: string[], lookup = true, names: Record<string, { title: string; artist: string }> = {}) => request<YouTubeImportDto>("/api/songs/youtube/import", json("POST", { video_ids: videoIds, lookup, names })),
  previewYouTube: (url: string) => request<YouTubePreviewDto>(`/api/songs/youtube/preview?url=${encodeURIComponent(url)}`),
  importSong: (path: string) => request<SongDto>("/api/songs/import", json("POST", { path })),
  scan: () => request<ScanDto>("/api/library/scan", { method: "POST" }),
  listFolder: (path?: string, hidden = false) =>
    request<FsListingDto>(`/api/fs/list?${new URLSearchParams({ ...(path ? { path } : {}), hidden: String(hidden) })}`),
  importMany: (opts: { paths: string[]; recursive: boolean; copyFiles: boolean; include?: string; exclude?: string }) =>
    request<ScanDto>("/api/library/import-many", json("POST", { paths: opts.paths, recursive: opts.recursive, copy_files: opts.copyFiles, include: opts.include || null, exclude: opts.exclude || null })),
  importPath: (path: string, recursive: boolean, copyFiles: boolean) =>
    request<ScanDto>("/api/library/import", json("POST", { path, recursive, copy_files: copyFiles })),
  health: () => request<{ status: string; app: string; version: string }>("/api/health"),
  /** Looks for lyrics again, in the background: for these songs, or (no ids) for every song that has none yet. */
  retryLyrics: (ids?: number[]) => request<{ queued: number }>("/api/songs/lyrics/retry", json("POST", ids ? { ids } : {})),
  deleteSongs: (ids: number[]) =>
    request<{ hidden: number; deleted: number; missing: number }>("/api/songs/bulk-delete", json("POST", { ids })),
  themes: () => request<ThemeDto[]>("/api/themes"),
  createTheme: (theme: ThemeData) => request<ThemeDto>("/api/themes", json("POST", theme)),
  updateTheme: (id: string, theme: ThemeData) => request<ThemeDto>(`/api/themes/${encodeURIComponent(id)}`, json("PATCH", theme)),
  deleteTheme: (id: string) => request<null>(`/api/themes/${encodeURIComponent(id)}`, { method: "DELETE" }),
  playlists: () => request<PlaylistDto[]>("/api/playlists"),
  playlist: (id: number) => request<PlaylistDetailDto>(`/api/playlists/${id}`),
  createPlaylist: (name: string) => request<PlaylistDto>("/api/playlists", json("POST", { name })),
  renamePlaylist: (id: number, name: string) => request<PlaylistDto>(`/api/playlists/${id}`, json("PATCH", { name })),
  deletePlaylist: (id: number) => request<null>(`/api/playlists/${id}`, { method: "DELETE" }),
  addToPlaylist: (id: number, songIds: number[]) => request<PlaylistDto>(`/api/playlists/${id}/songs`, json("POST", { song_ids: songIds })),
  removeFromPlaylist: (id: number, songId: number) => request<PlaylistDto>(`/api/playlists/${id}/songs/${songId}`, { method: "DELETE" }),
  reorderPlaylist: (id: number, songIds: number[]) => request<PlaylistDto>(`/api/playlists/${id}/order`, json("PUT", { song_ids: songIds })),
  deleteSong: (id: number) => request<{ result: "hidden" | "deleted" }>(`/api/songs/${id}`, { method: "DELETE" }),
  coverUrl: (songId: number, version?: string | number) => `/api/songs/${songId}/cover${version === undefined ? "" : `?v=${version}`}`,
  coverAuto: (songId: number) => request<{ status: string }>(`/api/songs/${songId}/cover/auto`, { method: "POST" }),
  coverCandidates: (songId: number, q?: string) => request<CoverCandidateDto[]>(`/api/songs/${songId}/cover/candidates${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  coverCandidateImage: (songId: number, mbid: string) => `/api/songs/${songId}/cover/candidates/${mbid}/image`,
  coverChoose: (songId: number, id: string) => request<SongDto>(`/api/songs/${songId}/cover/choose`, json("POST", { id })),
  coverUpload: (songId: number, file: File) => request<SongDto>(`/api/songs/${songId}/cover/upload`, form(file)),
  coverRemove: (songId: number) => request<SongDto>(`/api/songs/${songId}/cover`, { method: "DELETE" }),
  detectLanguage: (id: number) => request<SongDto>(`/api/songs/${id}/language/detect`, { method: "POST" }),
  ensureLength: (id: number) => request<SongDto>(`/api/songs/${id}/length`, { method: "POST" }),
  patchSong: (id: number, patch: SongPatch) => request<SongDto>(`/api/songs/${id}`, json("PATCH", patch)),

  lyrics: (songId: number) => request<LyricsDto>(`/api/songs/${songId}/lyrics`),
  /** The timing editor: one start time per lyric line (never any text). */
  timing: (songId: number) => request<TimingDto>(`/api/songs/${songId}/lyrics/timing`),
  saveTiming: (songId: number, times: (number | null)[]) => request<TimingDto>(`/api/songs/${songId}/lyrics/timing`, json("PUT", { times })),
  resetTiming: (songId: number) => request<TimingDto>(`/api/songs/${songId}/lyrics/timing`, { method: "DELETE" }),
  /** The song's lyrics as an .lrc file: the bytes and the name to save them under. */
  exportLrc: async (songId: number): Promise<{ name: string; bytes: Uint8Array }> => {
    let res: Response;
    try { res = await fetch(`/api/songs/${songId}/lyrics.lrc`); } catch { throw new ApiError("network", "Cannot reach the server.", 0); }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
      throw new ApiError(body?.error?.code ?? "export_failed", body?.error?.message ?? "The file could not be made.", res.status);
    }
    const header = res.headers.get("content-disposition") ?? "";
    const m = /filename\*=UTF-8''([^;]+)/i.exec(header);
    return { name: m ? decodeURIComponent(m[1]!) : "lyrics.lrc", bytes: new Uint8Array(await res.arrayBuffer()) };
  },
  /** `replace` (the song already has lyrics): only list candidates, never attach one by itself. */
  discover: (songId: number, mode: "auto" | "replace" = "auto") =>
    request<DiscoveryDto>(`/api/songs/${songId}/lyrics/discover?mode=${mode}`, { method: "POST" }),
  searchLyrics: (songId: number, q: string) => request<CandidateDto[]>(`/api/songs/${songId}/lyrics/search?q=${encodeURIComponent(q)}`),
  attachLyrics: (songId: number, lrclibId: number) => request<LyricsDto>(`/api/songs/${songId}/lyrics`, json("POST", { lrclib_id: lrclibId })),
  uploadLyrics: (songId: number, file: File) => request<LyricsDto>(`/api/songs/${songId}/lyrics/upload`, form(file)),
  clearCache: () => request<{ deleted: number }>("/api/lyrics/cache", { method: "DELETE" }),

  settings: () => request<SettingsDto>("/api/settings"),
  checkLyricsService: (url: string) => request<{ ok: boolean; message: string }>("/api/settings/lyrics-service/check", json("POST", { url })),
  saveSettings: (s: SettingsDto) => request<SettingsDto>("/api/settings", json("PUT", s)),

  syncStatus: () => request<SyncStatusDto>("/api/sync/status"),
  syncConnect: () => request<NonNullable<SyncStatusDto["flow"]>>("/api/sync/connect", { method: "POST" }),
  syncPoll: () => request<{ status: "none" | "pending" | "connected" | "expired" | "denied"; google_email?: string }>("/api/sync/connect/poll"),
  syncOauthStart: () => request<{ url: string }>("/api/sync/oauth/start", { method: "POST" }),
  syncKeySet: (password: string) => request<SyncStatusDto>("/api/sync/key/set", json("POST", { password })),
  syncKeyEnter: (password: string) => request<SyncStatusDto>("/api/sync/key/enter", json("POST", { password })),
  syncKeyChange: (current: string, next: string) => request<SyncStatusDto>("/api/sync/key/change", json("POST", { current, new: next })),
  syncKeyReset: () => request<SyncStatusDto>("/api/sync/key/reset", { method: "POST" }),
  syncBackupDelete: (id: string) => request<SyncBackupDto[]>(`/api/sync/backups/${encodeURIComponent(id)}`, { method: "DELETE" }),
  syncBackupFile: async (id: string): Promise<Blob> => {
    const res = await fetch(`/api/sync/backups/${encodeURIComponent(id)}/download`).catch(() => null);
    if (!res?.ok) throw new ApiError("backup", "The backup could not be downloaded.", res?.status ?? 0);
    return res.blob();
  },
  syncCancel: () => request<{ ok: boolean }>("/api/sync/connect/cancel", { method: "POST" }),
  syncDisconnect: () => request<SyncStatusDto>("/api/sync/disconnect", { method: "POST" }),
  syncSettings: (s: Partial<Pick<SyncStatusDto, "enabled" | "audio_enabled" | "backups_enabled" | "backups_keep" | "device_name">>) => request<SyncStatusDto>("/api/sync/settings", json("PUT", s)),
  syncNow: () => request<SyncStatusDto>("/api/sync/sync-now", { method: "POST" }),
  syncDevices: () => request<SyncDeviceDto[]>("/api/sync/devices"),
  syncForget: (deviceId: string) => request<SyncDeviceDto[]>(`/api/sync/devices/${encodeURIComponent(deviceId)}`, { method: "DELETE" }),
  syncBackups: () => request<SyncBackupDto[]>("/api/sync/backups"),
  syncBackUp: () => request<SyncBackupDto>("/api/sync/backups", { method: "POST" }),
  syncRestore: (id: string) => request<RestoreResultDto>(`/api/sync/backups/${encodeURIComponent(id)}/restore`, { method: "POST" }),
  syncStorage: () => request<SyncStorageDto>("/api/sync/storage"),
  syncRemoveAudio: () => request<SyncStorageDto>("/api/sync/audio", { method: "DELETE" }),
  backupFile: async (): Promise<Blob> => {
    const res = await fetch("/api/backup").catch(() => null);
    if (!res?.ok) throw new ApiError("backup", "The backup file could not be made.", res?.status ?? 0);
    return res.blob();
  },
  restoreFile: (file: File) => request<RestoreResultDto>("/api/backup/restore", form(file)),

  songGames: (songId: number) => request<GameSummaryDto[]>(`/api/songs/${songId}/games`),
  createGame: (songId: number, difficulty: string, mode: GameMode = "choice") =>
    request<GameDto>("/api/games", json("POST", { song_id: songId, difficulty, mode })),
  getGame: (publicId: string) => request<GameDto>(`/api/games/${publicId}`),
  scores: (mode: GameMode = "choice") => request<GlobalScoreDto[]>(`/api/scores?mode=${mode}`),
  songScores: (songId: number, mode: GameMode = "choice") => request<SongScoreDto[]>(`/api/songs/${songId}/scores?mode=${mode}`),
  /** The top 10 of the overall board, the player's own row below it, and the number of players. */
  scoreBoard: (mode: GameMode = "choice", limit = 10) => request<GlobalBoardDto>(`/api/scores?mode=${mode}&limit=${limit}`),
  songBoard: (songId: number, mode: GameMode = "choice", limit = 10) => request<SongBoardDto>(`/api/songs/${songId}/scores?mode=${mode}&limit=${limit}`),
  /** The songs the player finished (newest first) with their best points and place, and their overall total and place. */
  myScores: (mode: GameMode = "choice") => request<MyScoresDto>(`/api/scores/mine?mode=${mode}`),
  myGames: () => request<GameSummaryDto[]>("/api/games"),
  answer: (publicId: string, questionId: number, answer: Answer, position: number | null, waited: number) =>
    request<AnswerResultDto>(`/api/games/${publicId}/answers`, json("POST", { question_id: questionId, ...("optionId" in answer ? { option_id: answer.optionId } : { text: answer.text }), position, waited })),

  me: () => request<AuthStateDto>("/api/auth/me"),
  register: (username: string, password: string, displayName: string) =>
    request<AuthStateDto>("/api/auth/register", json("POST", { username, password, display_name: displayName || null })),
  login: (username: string, password: string) => request<AuthStateDto>("/api/auth/login", json("POST", { username, password })),
  logout: () => request<AuthStateDto>("/api/auth/logout", { method: "POST" }),
  changePassword: (current: string, next: string) =>
    request<{ ok: boolean }>("/api/auth/password", json("POST", { current_password: current, new_password: next })),
  updateAccount: (changes: { translation_language?: string; daily_card_limit?: number; dictionary_mode?: "auto" | "manual"; whats_new_seen?: string; whats_new_since?: string; setup_done?: string }) => request<AuthStateDto>("/api/auth/me", json("PATCH", changes)),
  dictionary: (opts: { status?: DictStatus; language?: string; q?: string; limit?: number; offset?: number } = {}) =>
    request<DictListDto>(`/api/dictionary?${new URLSearchParams({ status: opts.status ?? "all", ...(opts.language ? { language: opts.language } : {}), ...(opts.q ? { q: opts.q } : {}), limit: String(opts.limit ?? 100), offset: String(opts.offset ?? 0) })}`),
  setSuspended: (id: number, suspended: boolean) => request<DictEntryDto>(`/api/dictionary/${id}`, json("PATCH", { suspended })),
  bulkWords: (action: BulkAction, target: BulkTarget) => request<{ changed: number }>("/api/dictionary/bulk", json("POST", { action, ...target })),
  deleteWord: (id: number) => request<{ deleted: number }>(`/api/dictionary/${id}`, { method: "DELETE" }),
  refreshWord: (id: number, overwrite = false) => request<DictEntryDto>(`/api/dictionary/${id}/refresh${overwrite ? "?overwrite=true" : ""}`, { method: "POST" }),
  editWord: (id: number, changes: EntryEdit) => request<DictEntryDto>(`/api/dictionary/${id}`, json("PATCH", changes)),
  lookupWord: (language: string, word: string, songId?: number, line?: string) =>
    request<WordLookupDto>(`/api/dictionary/lookup?${new URLSearchParams({ language, word, ...(songId !== undefined ? { song_id: String(songId) } : {}), ...(line ? { line } : {}) })}`),
  addWord: (body: AddWordBody) => request<DictEntryDto>("/api/dictionary/entries", json("POST", body)),
  getWord: (id: number) => request<DictEntryDto>(`/api/dictionary/${id}`),
  exportDictionary: async (opts: { format: "apkg" | "txt"; schedule: boolean; status: DictStatus; language?: string; q?: string }): Promise<{ filename: string; mime: string; bytes: Uint8Array }> => {
    const query = new URLSearchParams({ format: opts.format, schedule: String(opts.schedule), status: opts.status, ...(opts.language ? { language: opts.language } : {}), ...(opts.q ? { q: opts.q } : {}) });
    let res: Response;
    try {
      res = await fetch(`/api/dictionary/export?${query}`);
    } catch {
      throw new ApiError("network", "Cannot reach the server.", 0);
    }
    if (!res.ok) {
      const e = ((await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null)?.error;
      throw new ApiError(e?.code ?? "http_error", e?.message ?? res.statusText ?? "Request failed", res.status);
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `chorus-dictionary.${opts.format}`;
    return { filename: name, mime: res.headers.get("content-type") ?? "application/octet-stream", bytes: new Uint8Array(await res.arrayBuffer()) };
  },
  importDeck: (file: File, language: string, schedule: boolean) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("language", language);
    fd.append("schedule", String(schedule));
    return request<DeckImportDto>("/api/dictionary/import-deck", { method: "POST", body: fd });
  },
  dictionaryAudioUrl: async (id: number) => `/api/dictionary/${id}/audio`, // the recording that came with an imported deck
  importWords: () => request<{ added: number; words: number }>("/api/dictionary/import-from-games", { method: "POST" }),
  reviewSummary: (scope?: ReviewScope) => request<ReviewSummaryDto>(`/api/dictionary/review/summary?${scopeQuery(scope)}`),
  reviewNext: (exclude: number[] = [], scope?: ReviewScope) => request<ReviewNextDto>(`/api/dictionary/review/next?exclude=${exclude.join(",")}&${scopeQuery(scope)}`),
  rate: (id: number, rating: Rating) => request<RatedDto>(`/api/dictionary/review/${id}/answer`, json("POST", { rating })),
  undoRating: (id: number, previous: ScheduleDto) => request<DictEntryDto>(`/api/dictionary/review/${id}/undo`, json("POST", previous)),
  users: () => request<UserDto[]>("/api/users"),
  deleteUser: (id: number) => request<{ deleted: number }>(`/api/users/${id}`, { method: "DELETE" }),
};
