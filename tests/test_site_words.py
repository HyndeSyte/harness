"""The calendar App's own check of a message his device signed on his site (site_words.py, p256.py), and its own
list of his devices. Nothing calls these yet. All names, keys and ids are invented.
"""
from __future__ import annotations

import base64
import hashlib
import json
from datetime import datetime, timedelta, timezone

import pytest

from harness import p256, site_words
from harness.discord_api import DiscordError

NOW = datetime(2026, 11, 11, 15, 0, tzinfo=timezone.utc)
OWNER, BOT, UP = "42", "999", site_words.THUMBS_UP


class Device:
    """A device's key, signing as a browser does (ECDSA P-256, SHA-256, r||s)."""

    def __init__(self, secret):
        self.d = secret
        x, y = p256.times(secret, p256.G)
        self.raw = b"\x04" + x.to_bytes(32, "big") + y.to_bytes(32, "big")
        self.key = base64.b64encode(self.raw).decode()
        self.id = hashlib.sha256(self.raw).hexdigest()[:16]

    def sign(self, data):
        z, k = int.from_bytes(hashlib.sha256(data).digest(), "big"), 0x5EED
        r = p256.times(k, p256.G)[0] % p256.N
        s = pow(k, -1, p256.N) * (z + r * self.d) % p256.N
        return base64.b64encode(r.to_bytes(32, "big") + s.to_bytes(32, "big")).decode()

    def proof(self, at=NOW, text="add the dentist", label="Chrome on Windows", nonce="ab" * 16):
        m = {"v": 1, "purpose": "heycain-message", "device": self.id, "box": "Ym94", "iv": "aXY=", "ct": "Y3Q=",
             "at": at.isoformat().replace("+00:00", "Z"), "nonce": nonce}
        signed = json.dumps(m, sort_keys=True, separators=(",", ":")).encode()
        return {"message": m, "sig": self.sign(signed), "key": self.key, "label": label,
                "said": {"about": None, "text": text}, "added": True}


class Ledger:
    def __init__(self):
        self.meta, self.events, self.at = {}, [], NOW
        self.db = self

    def now(self):
        return self.at

    def get_meta(self, k):
        return self.meta.get(k)

    def set_meta(self, k, v, db=None):
        self.meta[k] = v

    def event(self, kind, data, db=None):
        self.events.append(kind)

    def execute(self, sql, args=()):
        assert sql.startswith("DELETE FROM meta WHERE key=?")
        self.meta.pop(args[0], None)

    def tx(self):
        import contextlib
        return contextlib.nullcontext(self)


class Discord:
    def __init__(self):
        self.sent, self.reacted, self.down = [], {}, False

    def bot_id(self):
        return BOT

    def send(self, channel, text, rows=None, **kw):
        self.sent.append({"id": str(70000 + len(self.sent)), "content": text, "author": {"id": BOT},
                          "edited_timestamp": None})
        return self.sent[-1]

    def message(self, channel, message_id):
        if self.down:
            raise DiscordError(0, "down")
        msg = next(x for x in self.sent if x["id"] == str(message_id))
        return {**msg, "reactions": [{"emoji": {"name": e}} for e in self.reacted.get(msg["id"], {})]}

    def reactors(self, channel, message_id, emoji):
        return [{"id": u} for u in self.reacted.get(str(message_id), {}).get(emoji, [])]

    def thumbs_up(self, who=OWNER, emoji=UP):
        self.reacted.setdefault(self.sent[-1]["id"], {}).setdefault(emoji, []).append(who)


@pytest.fixture
def rig():
    ledger, d = Ledger(), Discord()
    return ledger, d, site_words.Devices(ledger, d, lambda: "1", lambda: OWNER)


def test_a_browsers_own_signature_checks_out_and_a_changed_byte_doesnt():
    # Made with WebCrypto (ECDSA P-256, SHA-256, r||s) over these bytes, by a key made for this test.
    key = base64.b64decode("BE8DMr6ELbX1h0UMRcThJD4J7qYOckVLsMIMAQkQB8mtr1XOFsSHIvCcyiTeZXeTA18YmIZ5rNU96eoWjtuEndk=")
    sig = base64.b64decode("ADyDucHeRwhkATM25kK+YDaOdR29XHMMhgAJ6C7e1ij487Wah1Ea0enXe0eBvkrKVvvvr4/YMxrct5mAvy5lNA==")
    signed = b'{"at":"2026-11-11T15:00:00.000Z","v":1}'
    assert p256.verify(key, signed, sig)
    assert not p256.verify(key, signed.replace(b"15:00", b"15:01"), sig)
    assert not p256.verify(key, signed, sig[:-1] + bytes([sig[-1] ^ 1]))
    assert not p256.verify(b"\x04" + bytes(64), signed, sig) and not p256.verify(key, signed, bytes(64))


def test_a_signed_message_reads_and_one_changed_or_late_doesnt():
    dev, other = Device(0x1D0C5), Device(0xBAD)
    s = site_words.read(dev.proof(), NOW)
    assert (s.device, s.key, s.claimed, s.label) == (dev.id, dev.key, "add the dentist", "Chrome on Windows")
    late = dev.proof(at=NOW - timedelta(minutes=6))
    ahead = dev.proof(at=NOW + timedelta(minutes=2))
    forged = {**dev.proof(), "sig": other.sign(b"anything")}
    borrowed = {**other.proof(), "key": dev.key}                       # another key under his device's key
    moved = dev.proof()
    moved["message"]["nonce"] = "cd" * 16                               # changed after it was signed
    for bad in (late, ahead, forged, borrowed, moved, {}, None, {**dev.proof(), "said": {"text": " "}}):
        with pytest.raises(site_words.NotHis):
            site_words.read(bad, NOW)
    assert site_words.read(dev.proof(at=NOW - timedelta(minutes=4)), NOW).device == dev.id


def test_a_device_is_listed_only_by_his_thumbs_up_on_the_apps_own_message(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    assert not devices.cleared(s) and len(d.sent) == 1
    # The message shows the whole ID of the key that signed, as the device shows it on his site.
    assert site_words.code(dev.id) in d.sent[0]["content"] and len(site_words.code(dev.id).replace(" ", "")) == 16
    assert d.sent[0]["content"].startswith("This device's ID: " + site_words.code(dev.id) + ".") and "your site says it is Chrome on Windows" in d.sent[0]["content"]
    d.thumbs_up(who=BOT)
    d.thumbs_up(who="555", emoji=UP + "\U0001F3FD")
    assert not devices.cleared(s) and not devices.listed(dev.id) and len(d.sent) == 1
    d.thumbs_up(emoji=UP + "\U0001F3FD")                                # his, with a skin tone
    assert devices.cleared(s) and devices.listed(dev.id, dev.key) and not devices.listed(dev.id, "other")


def test_a_thumbs_up_on_an_edited_message_lists_nothing(rig):
    ledger, d, devices = rig
    s = site_words.read(Device(0x1D0C5).proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    d.sent[-1]["edited_timestamp"] = "2026-11-11T14:59:00+00:00"        # the bot's token can edit its own message
    assert not devices.cleared(s)


def test_a_key_the_link_made_shows_its_own_code_and_no_second_message_comes_so_soon(rig):
    ledger, d, devices = rig
    his, thief = Device(0x1D0C5), Device(0xBAD)
    assert not devices.cleared(site_words.read(thief.proof(), NOW))
    assert site_words.code(thief.id) in d.sent[0]["content"] and site_words.code(his.id) not in d.sent[0]["content"]
    assert not devices.cleared(site_words.read(his.proof(), NOW)) and len(d.sent) == 1
    d.thumbs_up()                                                       # on the thief's message
    assert not devices.cleared(site_words.read(his.proof(), NOW))       # lists only the key it was posted for


def test_his_thumbs_up_taken_back_takes_the_device_off_the_list(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and devices.stands(dev.id, dev.key)
    d.down = True
    with pytest.raises(DiscordError):                                   # Discord unread: nothing is decided
        devices.stands(dev.id, dev.key)
    d.down = False
    assert devices.listed(dev.id)
    d.reacted.clear()
    assert not devices.stands(dev.id, dev.key) and not devices.listed(dev.id)


def test_the_same_key_written_another_way_is_the_same_key_and_a_new_events_title_is_his_word_for_word(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    raw = base64.b64decode(dev.key)
    assert len(raw) % 3 == 2                                            # so the last character has spare bits
    other = dev.key[:-2] + chr(ord(dev.key[-2]) + 1) + "="
    assert other != dev.key and base64.b64decode(other) == raw
    again = site_words.read({**dev.proof(), "key": other}, NOW)
    assert again.key == dev.key and devices.cleared(again) and devices.listed(dev.id, other)
    # A new event's title is Cain's to write: every word of it must be his. An event there needs one.
    assert site_words.names("Dentist", "add the dentist 3 to 4", whole=True)
    assert not site_words.names("Dentist wire money", "add the dentist 3 to 4", whole=True)
    assert site_words.names("Lunch with Sam", "move lunch to 1") and not site_words.names("PT", "move it to 1")


def test_the_digest_of_his_words_is_the_same_bytes_the_site_signs():
    # The same examples the site's own function is tested against (cain/tests/site-talk.test.ts and
    # surface/shared/talk.test.ts).
    from pathlib import Path
    vectors = json.loads((Path(__file__).parent / "fixtures" / "site-said-vectors.json").read_text("utf-8"))["vectors"]
    assert len(vectors) >= 6
    for v in vectors:
        digest = site_words.said_digest(v["salt"], v["head"], v["about"], v["text"])
        assert digest == v["digest"] == v["digest_in_fours"].replace(" ", ""), v["text"][:20]
        assert base64.b64encode(bytes.fromhex(digest)[:12]).decode() == v["iv"]
        assert site_words.said_head(json.loads(v["head"])) == v["head"]
    # The same words sent again at another time are another message: another iv, never the same one twice.
    assert vectors[0]["text"] == vectors[-1]["text"] and vectors[0]["iv"] != vectors[-1]["iv"]
    # No about and an empty about are different messages, and a part can't slide from one field to the next.
    h = vectors[0]["head"]
    assert site_words.said_digest("00" * 32, h, None, "a") != site_words.said_digest("00" * 32, h, "", "a")
    assert site_words.said_digest("00" * 32, h, "ab", "c") != site_words.said_digest("00" * 32, h, "a", "bc")
    assert site_words.said_digest("00" * 32, h + "a", None, "b") != site_words.said_digest("00" * 32, h, "a", "b")


def signing(dev, salt, about, text, **kw):
    """A proof from a page that signs its words: the message's iv is the start of their digest."""
    old = dev.proof(text=text, **kw)
    m = old["message"]
    m = {**m, "iv": base64.b64encode(bytes.fromhex(
        site_words.said_digest(salt, site_words.said_head(m), about, text))[:12]).decode()}
    signed = json.dumps(m, sort_keys=True, separators=(",", ":")).encode()
    return {**old, "message": m, "sig": dev.sign(signed), "said": {"about": about, "text": text, "salt": salt}}


def test_words_count_as_signed_only_when_they_hash_to_what_the_device_signed():
    dev = Device(0x1D0C5)
    old = dev.proof()
    assert site_words.read(old, NOW).bound is False                     # a page that doesn't sign its words
    salt = "5a" * 32
    new = signing(dev, salt, None, "add the dentist")
    assert set(new["message"]) == set(old["message"])                   # the same fields as ever
    assert site_words.read(new, NOW).bound is True
    # Other words, another about, no salt or another salt: never taken for the words he signed.
    for said in ({"about": None, "text": "remove the dentist", "salt": salt}, {"about": "x", "text": "add the dentist", "salt": salt},
                 {"about": None, "text": "add the dentist"}, {"about": None, "text": "add the dentist", "salt": "5b" * 32},
                 {"about": None, "text": "add the dentist", "salt": 7}):
        s = site_words.read({**new, "said": said}, NOW)
        assert (s.bound, s.text, s.about) == (False, "", None)
    with pytest.raises(site_words.NotHis):                              # a field of its own for it is no message
        site_words.read({**new, "message": {**new["message"], "said": "00" * 32}}, NOW)


def test_a_thumbs_up_taken_off_counts_at_the_next_message_and_a_listed_device_is_never_written_over(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and devices.cleared(s)
    # Another key under the same device id (only a made-up row can show it): refused, and the row stays his.
    other = site_words.Signed(s.device, Device(0xBAD).key, s.nonce, s.at, s.text, s.about, s.label)
    assert not devices.cleared(other) and devices.listed(dev.id, dev.key) and len(d.sent) == 1
    d.reacted.clear()                                                   # he takes it off
    ledger.at = NOW + timedelta(minutes=11)
    assert not devices.cleared(s) and not devices.listed(dev.id)
    assert len(d.sent) == 2                                             # asked anew, as a device never seen


def test_the_curve_is_the_published_one_and_odd_keys_and_signatures_are_refused():
    assert p256.P == 2**256 - 2**224 + 2**192 + 2**96 - 1
    assert p256.N == 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
    x, y = p256.G
    assert (y * y - (x * x * x - 3 * x + p256.B)) % p256.P == 0 and p256.times(p256.N, p256.G) is None
    dev = Device(0x1D0C5)
    data = b"signed bytes"
    sig = base64.b64decode(dev.sign(data))
    r, s = sig[:32], int.from_bytes(sig[32:], "big")
    assert p256.verify(dev.raw, data, sig)
    # The twin with the other s checks out too, on purpose: a message is told apart by its device and one-time
    # id, never by its signature's bytes.
    assert p256.verify(dev.raw, data, r + (p256.N - s).to_bytes(32, "big"))
    zero, n = bytes(32), p256.N.to_bytes(32, "big")
    for bad in (zero + sig[32:], n + sig[32:], r + zero, r + n, sig[:-1], sig + b"\x00"):
        assert not p256.verify(dev.raw, data, bad)
    off = dev.raw[:-1] + bytes([dev.raw[-1] ^ 1])                       # not on the curve
    big = b"\x04" + p256.P.to_bytes(32, "big") + dev.raw[33:]           # x not below P
    for key in (off, big, b"\x02" + dev.raw[1:], dev.raw[1:], dev.raw + b"\x00", b""):
        assert not p256.verify(key, data, sig)


def test_unsigned_words_are_the_links_claim_and_a_signed_about_comes_back_whole():
    dev = Device(0x1D0C5)
    old = dev.proof()
    s = site_words.read(old, NOW)
    assert (s.bound, s.text, s.about) == (False, "", None) and s.claimed == old["said"]["text"]
    line = site_words.told_text({"device": dev.id, "label": "Chrome on Windows", "claimed": s.claimed}, "Added Dentist.")
    assert "It was sent as" not in line and "didn't sign the words" in line
    assert "undo that" in line and "undo that" not in site_words.told_text({"device": dev.id, "undo": True}, "Undone.")
    salt, about = "5a" * 32, "x" * 81
    s = site_words.read(signing(dev, salt, about, "add the dentist"), NOW)
    assert (s.bound, s.text, s.about, s.claimed) == (True, "add the dentist", about, "")


def test_listed_reads_his_thumbs_up_each_time(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and devices.listed(dev.id) and devices.listed(dev.id, dev.key)
    d.reacted.clear()
    assert not devices.listed(dev.id)


def test_a_device_that_has_signed_its_words_is_known_as_one_that_does(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = site_words.read(dev.proof(), NOW)
    assert not devices.signs(dev.id, seen=True)                         # not listed: nothing is written down
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and not devices.signs(dev.id)
    assert devices.signs(dev.id, seen=True) and devices.signs(dev.id) and devices.cleared(s)
    # The mark is its own: a removal, his thumbs up taken off (the row dropped) and a new ask all leave it.
    devices.removed(dev.id)
    assert devices.signs(dev.id) and devices.is_removed(dev.id)
    devices.drop(dev.id)
    assert devices.signs(dev.id)
    ledger.set_meta("site_device_asked", (NOW - timedelta(hours=1)).isoformat())
    assert not devices.cleared(s) and devices.signs(dev.id)


def test_keys_a_link_makes_up_cant_use_up_the_turn_of_a_device_he_listed(rig):
    ledger, d, devices = rig
    mine, s = Device(0x1D0C5), None
    s = site_words.read(mine.proof(), NOW)
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    d.reacted.clear()                                                   # his thumbs up is lost
    ledger.set_meta("site_device_asked", (NOW - timedelta(hours=1)).isoformat())
    made_up = site_words.read(Device(0x2222).proof(), NOW)
    assert not devices.cleared(made_up) and len(d.sent) == 2            # a made-up key takes the shared turn
    assert not devices.cleared(site_words.read(Device(0x3333).proof(), NOW)) and len(d.sent) == 2   # the next waits
    assert not devices.cleared(s) and len(d.sent) == 3                  # his own device is asked all the same
    assert not devices.cleared(s) and len(d.sent) == 3                  # and once only within the ten minutes
