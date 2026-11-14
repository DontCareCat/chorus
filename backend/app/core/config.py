from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "sqlite:///./app.db"
    media_dir: str = "./media"
    library_dirs: str = ""  # comma-separated; default for the library_dirs runtime setting
    max_upload_mb: int = 500
    frontend_dist: str = ""  # path of the built frontend (frontend/dist); empty = API only (development uses Vite)
    lrclib_base_url: str = ""  # no lyrics service until the administrator picks one (the startup window offers https://lrclib.net); LRCLIB_BASE_URL in the environment sets it for a server or a test
    musicbrainz_base_url: str = "https://musicbrainz.org/ws/2"
    coverart_base_url: str = "https://coverartarchive.org"
    translate_base_url: str = "https://api.mymemory.translated.net"  # word and sentence translations in the dictionary
    wiktionary_base_url: str = "https://en.wiktionary.org"  # articles (noun genders) in the dictionary
    path_access: str = "local"  # who may browse folders and import by path: "local" = this machine and the administrator; "open" = anyone who can use the app
    google_client_id: str = ""  # cloud sync: an OAuth client of type "TVs and Limited Input devices" (GOOGLE_CLIENT_ID; config.toml; ~/.chorus-google.toml). Empty = sync is unavailable
    google_client_secret: str = ""  # (device-flow secrets are not confidential, by Google's own description)
    google_web_client_id: str = ""  # a "Web application" OAuth client: sign-in in a popup when Chorus is opened at localhost or an https address (GOOGLE_WEB_CLIENT_ID)
    google_web_client_secret: str = ""
    google_auth_base: str = "https://accounts.google.com"  # where the popup goes (overridable for tests)
    google_oauth_base: str = "https://oauth2.googleapis.com"  # overridable for tests
    google_drive_base: str = "https://www.googleapis.com"  # overridable for tests
    sync_runner: bool = True  # the background sync thread (only started when a Google client is configured)
    covers_dir: str = ""  # where covers found online are kept; empty = a "covers" folder next to MEDIA_DIR


def _google_file_fallback(s: Settings) -> Settings:
    """~/.chorus-google.toml (client_id, client_secret) fills what the environment and config.toml left empty."""
    import os
    import tomllib
    from pathlib import Path

    path = Path(os.environ.get("CHORUS_GOOGLE_FILE") or Path.home() / ".chorus-google.toml")
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
        data = {}
    if not s.google_web_client_id:
        s.google_web_client_id = str(data.get("web_client_id") or data.get("google_web_client_id") or "")
        s.google_web_client_secret = s.google_web_client_secret or str(data.get("web_client_secret") or data.get("google_web_client_secret") or "")
    if not s.google_client_id:
        s.google_client_id = str(data.get("client_id") or data.get("google_client_id") or "")
        s.google_client_secret = s.google_client_secret or str(data.get("client_secret") or data.get("google_client_secret") or "")
    return s


settings = _google_file_fallback(Settings())
