"""Encryption of what Chorus keeps in the hidden Drive folder: device states and backups (AES-256-GCM), under a random data key that is
wrapped by a key derived (scrypt) from the sync password. The format is written down here and pinned by shared/sync-crypto-vectors.json,
so the phone app reads and writes the same bytes.

key.json (plain JSON, `chorus-sync/v1/key.json` in appDataFolder):
    {"format": "chorus-key", "version": 1, "keyId": "<16 hex>",
     "kdf": {"name": "scrypt", "n": 131072, "r": 8, "p": 1, "salt": "<base64, 16 bytes>"},
     "wrap": {"alg": "AES-256-GCM", "nonce": "<base64, 12 bytes>", "ciphertext": "<base64: data key (32 bytes) + 16-byte tag>"}}
    kek = scrypt(password as UTF-8 NFC, salt, n, r, p, length 32); ciphertext = AES-256-GCM(kek, nonce, data key, aad = "chorus-key:v1:" + keyId)

An encrypted file (state or backup) is binary:
    "CHSY" (4 bytes) | version 0x01 (1) | keyId (8 bytes, the raw bytes of the hex id) | nonce (12) | ciphertext + 16-byte tag
    ciphertext = AES-256-GCM(data key, nonce, gzip(JSON), aad = the first 13 bytes (magic, version, keyId))
A wrong password or a damaged key.json fails the tag check of the wrapped key; a file written under another key id is recognised before decrypting.
"""
import base64
import json
import os
import unicodedata

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

KEY_FILE = "chorus-sync/v1/key.json"
KEY_FORMAT = "chorus-key"
MAGIC = b"CHSY"
VERSION = 1
SCRYPT_N, SCRYPT_R, SCRYPT_P = 131072, 8, 1  # 2^17 (128 MiB); files written with 2^15 are still read
MAX_N, MAX_R, MAX_P, MAX_MEMORY = 2**20, 16, 16, 1024 * 1024 * 1024  # what a key file may ask for: a file from Drive must not be able to exhaust the server
MIN_PASSWORD = 8


class WrongPassword(Exception):
    pass


class BadFile(Exception):
    """Not an encrypted Chorus file, or written by a newer format."""


class OtherKey(Exception):
    """Written under a different data key (a cloud copy that was started over)."""

    def __init__(self, key_id: str):
        super().__init__(key_id)
        self.key_id = key_id


def _b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode()


def _unb64(text: str) -> bytes:
    return base64.b64decode(text)


def derive(password: str, salt: bytes, n: int = SCRYPT_N, r: int = SCRYPT_R, p: int = SCRYPT_P) -> bytes:
    return Scrypt(salt=salt, length=32, n=n, r=r, p=p).derive(unicodedata.normalize("NFC", password).encode("utf-8"))


def new_key(password: str, *, data_key: bytes | None = None, key_id: str | None = None, salt: bytes | None = None, nonce: bytes | None = None, n: int = SCRYPT_N) -> tuple[dict, bytes]:
    """(key.json document, data key) for a new sync password. The keyword arguments are for the shared test vectors."""
    data_key = data_key or os.urandom(32)
    key_id = key_id or os.urandom(8).hex()
    salt = salt or os.urandom(16)
    nonce = nonce or os.urandom(12)
    kek = derive(password, salt, n)
    wrapped = AESGCM(kek).encrypt(nonce, data_key, f"chorus-key:v1:{key_id}".encode())
    doc = {
        "format": KEY_FORMAT, "version": VERSION, "keyId": key_id, "kdf": {"name": "scrypt", "n": n, "r": SCRYPT_R, "p": SCRYPT_P, "salt": _b64(salt)},
        "wrap": {"alg": "AES-256-GCM", "nonce": _b64(nonce), "ciphertext": _b64(wrapped)},
    }
    return doc, data_key


def unwrap(doc: dict, password: str) -> bytes:
    """The data key, or WrongPassword."""
    try:
        if doc["format"] != KEY_FORMAT or doc["version"] != VERSION or doc["kdf"]["name"] != "scrypt" or doc["wrap"]["alg"] != "AES-256-GCM":
            raise BadFile("This cloud copy was made by a newer version of Chorus.")
        k = doc["kdf"]
        n, r, p = int(k["n"]), int(k["r"]), int(k["p"])
        if n < 2 or n & (n - 1) or n > MAX_N or not 1 <= r <= MAX_R or not 1 <= p <= MAX_P or 128 * n * r > MAX_MEMORY:
            raise BadFile("The key file in Drive asks for more work than Chorus allows.")
        kek = derive(password, _unb64(k["salt"]), n, r, p)
        return AESGCM(kek).decrypt(_unb64(doc["wrap"]["nonce"]), _unb64(doc["wrap"]["ciphertext"]), f"chorus-key:v1:{doc['keyId']}".encode())
    except InvalidTag as e:
        raise WrongPassword from e
    except (KeyError, TypeError, ValueError) as e:
        raise BadFile("The key file in Drive is damaged.") from e


def parse_key_file(raw: bytes) -> dict:
    try:
        doc = json.loads(raw)
    except ValueError as e:
        raise BadFile("The key file in Drive is damaged.") from e
    if not isinstance(doc, dict) or doc.get("format") != KEY_FORMAT or not isinstance(doc.get("keyId"), str):
        raise BadFile("The key file in Drive is damaged.")
    return doc


def encrypt(data_key: bytes, key_id: str, plain: bytes, nonce: bytes | None = None) -> bytes:
    header = MAGIC + bytes([VERSION]) + bytes.fromhex(key_id)
    nonce = nonce or os.urandom(12)
    return header + nonce + AESGCM(data_key).encrypt(nonce, plain, header)


def key_id_of(blob: bytes) -> str:
    if len(blob) < 13 + 12 + 16 or blob[:4] != MAGIC:
        raise BadFile("Not an encrypted Chorus file.")
    if blob[4] != VERSION:
        raise BadFile("This file was made by a newer version of Chorus.")
    return blob[5:13].hex()


def decrypt(data_key: bytes, key_id: str, blob: bytes) -> bytes:
    found = key_id_of(blob)
    if found != key_id:
        raise OtherKey(found)
    try:
        return AESGCM(data_key).decrypt(blob[13:25], blob[25:], blob[:13])
    except InvalidTag as e:
        raise BadFile("The file is damaged.") from e
