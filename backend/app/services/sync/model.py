"""The state document one device writes for sync (`chorus-sync`, schema 1), as plain dicts so Python and TypeScript read the same JSON.

    {format, schema, deviceId, deviceName, account, generatedAt,
     records: {songs, lyrics, timing, games, dictionary, playlists, themes, settings, profile}   # each: {sync key: record}
     tombstones: {songs, dictionary, playlists, themes}}                                         # each: {sync key: deleted_at}

Every record except a game carries `updated_at`, a clock stamp (hlc.py). Sync keys (the same on every device, row ids never travel):
songs `audio:<sha256>` / `youtube:<id>`; lyrics and timing: the song's key; games: public_id; dictionary `<language>:<word>`;
playlists: the lower-cased name; themes: `theme:<uuid>`; settings: the setting's key; profile: `me`.
"""
import re
from datetime import datetime, timezone

FORMAT = "chorus-sync"
SCHEMA = 1

KINDS = ("songs", "lyrics", "timing", "games", "dictionary", "playlists", "themes", "settings", "profile")
TOMBSTONE_ENTITIES = ("songs", "dictionary", "playlists", "themes")  # what a deletion is remembered for; the records they delete are of the same name

# Settings that follow the person from device to device. Everything else (library folders, the lyrics service, who may register,
# sync's own switches) belongs to one device and never travels.
SYNCED_SETTINGS = (
    "allow_unsynchronized_lyrics", "auto_fetch_lyrics", "default_language", "default_queue_difficulty", "queue_autoplay", "queue_fade",
    "queue_fade_seconds", "lyrics_timeout_minutes", "auto_pick_closest", "auto_detect_language", "auto_fetch_covers", "translation_enabled",
    "youtube_enabled",
)

PROFILE_FIELDS = ("display_name", "daily_card_limit", "translation_language", "dictionary_mode")
PROFILE_KEY = "me"
THEME_KEY = re.compile(r"^theme:[0-9a-f-]{8,36}$")


def theme_key(uuid: str) -> str:
    return f"theme:{uuid}"
REVIEW_FIELDS = ("due_at", "interval_seconds", "reps", "lapses", "introduced_at", "last_reviewed_at")


SONG_KEY = re.compile(r"^(audio:[0-9a-f]{64}|youtube:[A-Za-z0-9_-]{11})$")


def valid_song_key(key: object) -> bool:
    """A song key is `audio:` + 64 hex digits or `youtube:` + the 11-character video id: anything else is not from a Chorus (it ends up in file names and columns)."""
    return isinstance(key, str) and SONG_KEY.match(key) is not None


def song_key(content_hash: str) -> str:
    """`youtube:<id>` stays as it is, the SHA-256 of a file becomes `audio:<sha256>`."""
    return content_hash if content_hash.startswith("youtube:") else f"audio:{content_hash}"


def content_hash_of(key: str) -> str:
    return key.removeprefix("audio:")


def iso(value: datetime | None) -> str | None:
    """UTC, milliseconds, `Z`: the one date format of the document (it compares as a string)."""
    if value is None:
        return None
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def parse_iso(value: str | None) -> datetime | None:
    return None if value is None else datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


def empty_records() -> dict:
    return {k: {} for k in KINDS}


def empty_tombstones() -> dict:
    return {e: {} for e in TOMBSTONE_ENTITIES}


def new_state(device_id: str, device_name: str = "", account: dict | None = None, generated_at: datetime | None = None) -> dict:
    return {
        "format": FORMAT, "schema": SCHEMA, "deviceId": device_id, "deviceName": device_name, "account": account or {},
        "generatedAt": iso(generated_at or datetime.now(timezone.utc)), "records": empty_records(), "tombstones": empty_tombstones(),
    }


def is_state(doc: object) -> bool:
    return isinstance(doc, dict) and doc.get("format") == FORMAT and isinstance(doc.get("records"), dict) and isinstance(doc.get("schema"), int)
