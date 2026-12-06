"""Sealing the messages between jim and the phone camera page.

jim and the Jim Remote page talk through a public MQTT broker, so anyone can
read or send on any topic. Every eye/req and eye/res message is therefore
encrypted and signed with a key both sides derive from the camera key (the
short secret in data/cam_key.txt that the user types into the page once):

    K         = HKDF-SHA256(ikm=utf8(cam_key), salt=b"jim-eye", info=b"v1", length=32)
    message   = iv (12 random bytes) || AES-256-GCM(K, iv, plaintext, aad=utf8(topic))
                (the GCM output is the ciphertext followed by its 16-byte tag)
    plaintext = UTF-8 JSON

The topic is the "additional data", so a request can't be replayed as a
response (or onto another robot's topic). The page does the same with
WebCrypto (remote/site/eye.js).

The cryptography package is imported only when a key is used, so this file
(and everything that imports it) loads on a laptop without it.
"""

import json
import os

SALT = b"jim-eye"
INFO = b"v1"
IV_BYTES = 12
TAG_BYTES = 16


def derive_key(cam_key):
    """The 32-byte AES key for a camera key string."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=SALT, info=INFO).derive(cam_key.encode("utf-8"))


def seal(key, topic, obj, iv=None):
    """obj (a JSON-able dict) -> bytes to publish on topic. iv is only for tests."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    iv = iv or os.urandom(IV_BYTES)
    plain = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    return iv + AESGCM(key).encrypt(iv, plain, topic.encode("utf-8"))


def open_sealed(key, topic, data):
    """bytes from topic -> dict. Raises ValueError for anything wrong: too
    short, wrong key, tampered, sent on another topic, not JSON, not a dict."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < IV_BYTES + TAG_BYTES:
        raise ValueError("message too short")
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    try:
        plain = AESGCM(key).decrypt(bytes(data[:IV_BYTES]), bytes(data[IV_BYTES:]), topic.encode("utf-8"))
    except InvalidTag:
        raise ValueError("wrong key, tampered, or sent on another topic")
    return _json_dict(plain)


def _json_dict(raw):
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ValueError("not JSON")
    if not isinstance(obj, dict):
        raise ValueError("not a JSON object")
    return obj


class AesCodec:
    """What PhoneVision uses on the board: seal/open with one key."""

    def __init__(self, cam_key):
        self.key = derive_key(cam_key)

    def seal(self, topic, obj):
        return seal(self.key, topic, obj)

    def open(self, topic, data):
        return open_sealed(self.key, topic, data)


class PlainCodec:
    """JSON bytes with no crypto at all, for the offline tests."""

    def seal(self, topic, obj):
        return json.dumps(obj).encode("utf-8")

    def open(self, topic, data):
        return _json_dict(bytes(data))
