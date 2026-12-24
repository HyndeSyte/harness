"""Checking an ECDSA P-256 signature, in plain Python.

The devices he added to his site sign each message with a P-256 key (WebCrypto, SHA-256, the signature as r||s).
This App installs no library, so the check is here: verification only, over public values, so nothing in it
needs to run in constant time. Nothing here signs.
"""
from __future__ import annotations

import hashlib

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
G = (0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
     0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5)
Point = tuple[int, int] | None             # None is the point at infinity


def add(a: Point, b: Point) -> Point:
    if a is None or b is None:
        return a or b
    (x1, y1), (x2, y2) = a, b
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if a == b:
        slope = 3 * (x1 * x1 - 1) * pow(2 * y1, -1, P) % P       # the curve's a is -3
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (slope * slope - x1 - x2) % P
    return x3, (slope * (x1 - x3) - y1) % P


def times(k: int, point: Point) -> Point:
    out: Point = None
    while k:
        if k & 1:
            out = add(out, point)
        point = add(point, point)
        k >>= 1
    return out


def public_point(raw: bytes) -> Point:
    """A raw public key (65 bytes: 4, x, y) as a point on the curve, or None when it isn't one."""
    if len(raw) != 65 or raw[0] != 4:
        return None
    x, y = int.from_bytes(raw[1:33], "big"), int.from_bytes(raw[33:], "big")
    if not (x < P and y < P) or (y * y - (x * x * x - 3 * x + B)) % P:
        return None
    return x, y


def verify(raw_key: bytes, message: bytes, signature: bytes) -> bool:
    """Whether `signature` (64 bytes, r||s) is that key's over SHA-256 of `message`."""
    q = public_point(raw_key)
    if q is None or len(signature) != 64:
        return False
    r, s = int.from_bytes(signature[:32], "big"), int.from_bytes(signature[32:], "big")
    if not (0 < r < N and 0 < s < N):
        return False
    e = int.from_bytes(hashlib.sha256(message).digest(), "big")
    w = pow(s, -1, N)
    at = add(times(e * w % N, G), times(r * w % N, q))
    return at is not None and at[0] % N == r
