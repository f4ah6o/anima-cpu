"""ANIM v1. Only definite lengths and text map keys are supported."""
import io
import math
import os
import struct

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

LIMIT = 32 << 20
HEADER = struct.Struct(">4sBBBI12s")


def require(ok):
    if not ok:
        raise ValueError("invalid message")


def prefix(kind, n):
    if n < 24:
        return bytes([kind * 32 + n])
    for i in range(4):
        if n < (1 << (8 << i)):
            return bytes([kind * 32 + 24 + i]) + n.to_bytes(1 << i, "big")
    raise ValueError()


def encode(x, depth=0):
    require(depth <= 8)
    if x is None:
        return b"\xf6"
    if isinstance(x, bool):
        return bytes([244 + x])
    if isinstance(x, int):
        return prefix(0, x) if x >= 0 else prefix(1, ~x)
    if isinstance(x, float):
        require(math.isfinite(x))
        return struct.pack(">Bd", 251, x)
    if isinstance(x, bytes):
        return prefix(2, len(x)) + x
    if isinstance(x, str):
        data = x.encode()
        require(len(data) <= 65536)
        return prefix(3, len(data)) + data
    require(isinstance(x, (list, dict)) and len(x) <= 64)
    if isinstance(x, list):
        items = x
    else:
        require(all(isinstance(k, str) for k in x))
        items = [v for pair in x.items() for v in pair]
    return prefix(4 if isinstance(x, list) else 5, len(x)) + b"".join(
        encode(v, depth + 1) for v in items)


def decode(data):
    require(len(data) <= LIMIT)
    stream = io.BytesIO(data)
    budget = 4096

    def take(n):
        require(n <= LIMIT)
        b = stream.read(n)
        require(len(b) == n)
        return b

    def read(depth):
        nonlocal budget
        budget -= 1
        require(depth <= 8 and budget >= 0)
        b = take(1)[0]
        if b in (244, 245, 246):
            return (False, True, None)[b - 244]
        if b == 251:
            f, = struct.unpack(">d", take(8))
            require(math.isfinite(f))
            return f
        kind, ai = divmod(b, 32)
        require(kind <= 5 and ai <= 27)
        n = ai if ai < 24 else int.from_bytes(take(1 << (ai - 24)), "big")
        if kind < 2:
            return n if kind == 0 else ~n
        if kind == 2:
            return take(n)
        if kind == 3:
            require(n <= 65536)
            return take(n).decode()
        require(n <= 64)
        if kind == 4:
            return [read(depth + 1) for _ in range(n)]
        out = {}
        for _ in range(n):
            k = read(depth + 1)
            require(type(k) is str and k not in out)
            out[k] = read(depth + 1)
        return out

    result = read(0)
    require(not stream.read(1))
    return result


def inspect(frame):
    require(HEADER.size + 16 < len(frame) <= LIMIT)
    magic, version, suite, kind, size, nonce = HEADER.unpack_from(frame)
    require((magic, version, suite) == (b"ANIM", 1, 1))
    require(kind in (1, 2) and size == len(frame) - HEADER.size)
    return kind, nonce


def seal(key, kind, data):
    require(len(key) == 32 and kind in (1, 2))
    require(0 < len(data) <= LIMIT - HEADER.size - 16)
    nonce = os.urandom(12)
    header = HEADER.pack(b"ANIM", 1, 1, kind, len(data) + 16, nonce)
    return header + AESGCM(key).encrypt(nonce, data, header)


def unseal(key, frame, expected=None):
    kind, nonce = inspect(frame)
    require(len(key) == 32 and expected in (None, kind))
    return AESGCM(key).decrypt(nonce, frame[HEADER.size:], frame[:HEADER.size])
