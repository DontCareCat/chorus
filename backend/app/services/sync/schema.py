"""What a state document may contain, checked field by field before anything is written to the database (a damaged file, a backup from elsewhere, or a
newer app must never be able to break the app's own tables). `sanitize` drops what is invalid (a sync round) or refuses it (a restore)."""
import copy
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr, ValidationError, field_validator

from app.services.sync.hlc import parse_stamp
from app.schemas.theme import ThemeIn
from app.services.sync.model import PROFILE_KEY, SYNCED_SETTINGS, THEME_KEY, parse_iso, valid_song_key

Num = StrictInt | StrictFloat
Short = Annotated[StrictStr, Field(max_length=300)]
GAME_ID = re.compile(r"^[0-9a-fA-F-]{8,36}$")


def _stamp(v: str) -> str:
    parse_stamp(v)
    return v


def _iso(v: str | None) -> str | None:
    if v is not None:
        parse_iso(v)
    return v


class _Base(BaseModel):
    model_config = ConfigDict(extra="allow")
    updated_at: StrictStr

    @field_validator("updated_at")
    @classmethod
    def _valid_stamp(cls, v: str) -> str:
        return _stamp(v)


class _Song(_Base):
    kind: Literal["file", "youtube"]
    title: Short
    artist: Short = ""
    album: Short | None = None
    language: Annotated[StrictStr, Field(min_length=1, max_length=16)]
    language_source: Literal["default", "detected", "manual"] = "default"
    lyrics_offset: Num = 0.0
    duration: Num = 0.0
    youtube_channel: Short | None = None
    file_name: Short | None = None


class _Lyrics(_Base):
    source: Literal["lrclib", "sidecar", "upload"]
    external_id: Annotated[StrictStr, Field(max_length=64)] | None = None
    is_synced: StrictBool
    lines: list[tuple[Num | None, Num | None, StrictStr]] | None = None


class _Timing(_Base):
    times: list[Num | None] | None


class _Game(BaseModel):
    model_config = ConfigDict(extra="allow")
    song_key: StrictStr
    language: Annotated[StrictStr, Field(min_length=1, max_length=16)]
    difficulty: Annotated[StrictStr, Field(min_length=1, max_length=16)]
    mode: Literal["choice", "typing"] = "choice"
    question_version: StrictInt = 1
    started_at: StrictStr
    finished_at: StrictStr
    score: StrictInt
    correct_count: StrictInt
    streak: StrictInt
    multiplier: StrictInt
    best_multiplier: StrictInt

    @field_validator("started_at", "finished_at")
    @classmethod
    def _dates(cls, v: str) -> str:
        parse_iso(v)
        return v


class _Example(BaseModel):
    model_config = ConfigDict(extra="allow")
    song_key: StrictStr | None = None
    sentence: StrictStr
    translation: StrictStr | None = None
    audio_start: Num | None = None
    audio_end: Num | None = None


class _Review(BaseModel):
    model_config = ConfigDict(extra="allow")
    due_at: StrictStr | None = None
    interval_seconds: StrictInt = 0
    reps: StrictInt = 0
    lapses: StrictInt = 0
    introduced_at: StrictStr | None = None
    last_reviewed_at: StrictStr | None = None

    @field_validator("due_at", "introduced_at", "last_reviewed_at")
    @classmethod
    def _dates(cls, v: str | None) -> str | None:
        return _iso(v)


class _Word(_Base):
    language: Annotated[StrictStr, Field(min_length=1, max_length=16)]
    word: Annotated[StrictStr, Field(min_length=1, max_length=100)]
    surface: Annotated[StrictStr, Field(max_length=100)]
    lemma: Annotated[StrictStr, Field(max_length=100)] | None = None
    article: Annotated[StrictStr, Field(max_length=16)] | None = None
    translation: Short | None = None
    translation_language: Annotated[StrictStr, Field(max_length=16)] | None = None
    pos: Annotated[StrictStr, Field(max_length=16)] | None = None
    zipf: Num | None = None
    source: Annotated[StrictStr, Field(max_length=8)] | None = None
    meaning_edited: StrictBool = False
    suspended: StrictBool = False
    added_at: StrictStr | None = None
    examples: list[_Example] = []
    review: _Review | None = None

    @field_validator("added_at")
    @classmethod
    def _added(cls, v: str | None) -> str | None:
        return _iso(v)


class _Playlist(_Base):
    name: Annotated[StrictStr, Field(min_length=1, max_length=120)]
    songs: list[StrictStr]


class _Theme(_Base, ThemeIn):
    created_at: StrictStr | None = None

    @field_validator("created_at")
    @classmethod
    def _created(cls, v: str | None) -> str | None:
        return _iso(v)


class _Profile(_Base):
    display_name: Annotated[StrictStr, Field(min_length=1, max_length=64)]
    daily_card_limit: Annotated[StrictInt, Field(ge=0)]
    translation_language: Annotated[StrictStr, Field(min_length=1, max_length=16)]
    dictionary_mode: Literal["auto", "manual"]


MODELS = {"songs": _Song, "lyrics": _Lyrics, "timing": _Timing, "dictionary": _Word, "playlists": _Playlist, "themes": _Theme, "profile": _Profile}


def problem(kind: str, key: str, rec: object) -> str | None:
    """Why this record cannot be used (None when it can)."""
    if not isinstance(rec, dict):
        return "not an object"
    try:
        if kind in ("songs", "lyrics", "timing") and not valid_song_key(key):
            return "not a song key"
        if kind == "games":
            if not GAME_ID.match(key) or not valid_song_key(rec.get("song_key", "")):
                return "bad game"
            _Game.model_validate(rec)
        elif kind == "settings":
            from app.services.settings import RuntimeSettings  # (a setting that does not fit its field would break every request that reads the settings)

            if key not in SYNCED_SETTINGS or "updated_at" not in rec:
                return "not a synced setting"
            _stamp(rec["updated_at"])
            RuntimeSettings.model_validate({key: rec.get("value")}, strict=True)
        elif kind == "profile":
            if key != PROFILE_KEY:
                return "bad profile key"
            _Profile.model_validate(rec)
        else:
            model = MODELS[kind].model_validate(rec)
            if kind == "dictionary" and key != f"{model.language}:{model.word}":
                return "the key is not language:word"
            if kind == "themes" and not THEME_KEY.match(key):
                return "not a theme key"
            if kind == "playlists":
                if key != model.name.lower():
                    return "the key is not the name"
                if not all(valid_song_key(k) for k in model.songs):
                    return "a bad song key in the playlist"
            if kind == "dictionary" and any(x.song_key is not None and not valid_song_key(x.song_key) for x in model.examples):
                return "a bad song key in an example"
    except (ValidationError, ValueError) as e:
        return str(e).splitlines()[0][:120]
    return None


def sanitize(records: dict, strict: bool = False) -> tuple[dict, list[str]]:
    """(records without the invalid ones, what was dropped). `strict`: the first invalid record raises ValueError instead (a restore refuses a damaged file)."""
    out = copy.deepcopy(records)
    dropped: list[str] = []
    for kind, recs in out.items():
        if not isinstance(recs, dict):
            raise ValueError(f"{kind} is damaged")
        for key in list(recs):
            why = problem(kind, key, recs[key])
            if why:
                if strict:
                    raise ValueError(f"{kind} {key!r}: {why}")
                dropped.append(f"{kind}:{key}")
                del recs[key]
    return out, dropped
