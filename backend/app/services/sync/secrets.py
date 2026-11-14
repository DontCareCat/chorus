"""The refresh token is kept encrypted (Fernet) in sync_state; the key is a file in the data folder, never in the database or in git."""
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings as env

KEY_FILE = "sync.key"


def key_path() -> Path:
    return Path(env.media_dir).resolve().parent / KEY_FILE


def _fernet() -> Fernet:
    path = key_path()
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(Fernet.generate_key())
        path.chmod(0o600)
    return Fernet(path.read_bytes())


def encrypt(text: str) -> str:
    return _fernet().encrypt(text.encode()).decode()


def decrypt(token: str) -> str | None:
    """None when the key file is gone or does not fit (the person connects again)."""
    try:
        return _fernet().decrypt(token.encode()).decode()
    except InvalidToken:
        return None
