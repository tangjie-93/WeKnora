"""Fail-closed AES-256-GCM compatible with Go's enc:v1: storage format."""

import base64
import binascii
import os
import re

from cryptography.exceptions import InternalError, InvalidTag, UnsupportedAlgorithm
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.domain.models import ModelFailure, invalid

PREFIX = "enc:v1:"
MAX_KEY_BYTES = 4096
MAX_ENCODED_BYTES = ((12 + MAX_KEY_BYTES + 16) * 8 + 5) // 6


def unavailable():
    return ModelFailure(503, 1008, "凭据不可用，请重新配置")


def validate_api_key(value):
    """Accept only a fresh visible ASCII secret, never a mask or stored ciphertext."""
    if (type(value) is not str or not 1 <= len(value) <= MAX_KEY_BYTES or
            any(not 33 <= ord(char) <= 126 for char in value) or value.lower().startswith("enc:") or
            "*" in value or value.lower() in ("[redacted]", "<redacted>", "redacted")):
        raise invalid("密钥格式无效，请重新录入")
    return value


def _key(settings):
    try:
        value = settings.aes_key.encode("utf-8")
        if len(value) != 32:
            raise ValueError
        return value
    except (AttributeError, UnicodeError, ValueError):
        raise unavailable() from None


def encrypt_api_key(plaintext, settings):
    """Encrypt every new secret with a fresh 12-byte nonce and no AAD."""
    validate_api_key(plaintext)
    key = _key(settings)
    try:
        nonce = os.urandom(12)
        data = nonce + AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), None)
        return PREFIX + base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")
    except (ValueError, OverflowError, OSError, UnsupportedAlgorithm, InternalError):
        raise unavailable() from None


def decrypt_api_key(stored, settings):
    """Reject legacy plaintext, unknown versions, invalid encoding and authentication tags."""
    if stored == "":
        return ""
    if (type(stored) is not str or not stored.startswith(PREFIX) or
            not 1 <= len(stored) - len(PREFIX) <= MAX_ENCODED_BYTES):
        raise unavailable()
    encoded = stored[len(PREFIX):]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", encoded):
        raise unavailable()
    try:
        data = base64.b64decode(encoded + "=" * (-len(encoded) % 4), altchars=b"-_", validate=True)
        if (not 28 <= len(data) <= 12 + MAX_KEY_BYTES + 16 or
                base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii") != encoded):
            raise ValueError
        plaintext = AESGCM(_key(settings)).decrypt(data[:12], data[12:], None).decode("utf-8")
        validate_api_key(plaintext)
        return plaintext
    except (ValueError, UnicodeError, binascii.Error, InvalidTag, UnsupportedAlgorithm, InternalError, ModelFailure):
        raise unavailable() from None
