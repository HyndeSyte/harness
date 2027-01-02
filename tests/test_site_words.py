"""The calendar App's own check of a message his device signed on his site (site_words.py, p256.py), and its own
list of his devices. All names, keys and ids are invented.
"""
from __future__ import annotations

import base64
import hashlib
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

    def signed(self, label="Chrome on Windows", nonce="ab" * 16):
        """What a reader hands on once the device's signature checked out."""
        return site_words.Signed(self.id, self.key, nonce, NOW, label)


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

    def edit(self, channel, message_id, *, text=None, rows=None):
        self.message(channel, message_id)
        next(x for x in self.sent if x["id"] == str(message_id)).update(content=text, edited_timestamp="2026-11-11T14:59:00+00:00")

    def message(self, channel, message_id):
        if self.down:
            raise DiscordError(0, "down")
        msg = next((x for x in self.sent if x["id"] == str(message_id)), None)
        if msg is None:
            raise DiscordError(404, "Unknown Message")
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


def test_a_device_is_listed_only_by_his_thumbs_up_on_the_apps_own_message(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    assert not devices.cleared(s) and len(d.sent) == 1
    # The message shows the whole ID of the key that signed, as the device shows it on his site.
    assert site_words.code(dev.id) in d.sent[0]["content"] and len(site_words.code(dev.id).replace(" ", "")) == 16
    assert d.sent[0]["content"].startswith("This device's ID: " + site_words.code(dev.id) + ".") and "Your site says it is Chrome on Windows" in d.sent[0]["content"]
    d.thumbs_up(who=BOT)
    d.thumbs_up(who="555", emoji=UP + "\U0001F3FD")
    assert not devices.cleared(s) and not devices.stands(dev.id, dev.key) and len(d.sent) == 1
    d.thumbs_up(emoji=UP + "\U0001F3FD")                                # his, with a skin tone
    assert devices.cleared(s) and devices.stands(dev.id, dev.key) and not devices.stands(dev.id, "other")


def test_a_thumbs_up_on_an_edited_message_lists_nothing(rig):
    ledger, d, devices = rig
    s = Device(0x1D0C5).signed()
    devices.cleared(s)
    d.thumbs_up()
    d.sent[-1]["edited_timestamp"] = "2026-11-11T14:59:00+00:00"        # the bot's token can edit its own message
    assert not devices.cleared(s)


def test_a_key_the_link_made_shows_its_own_code_and_no_second_message_comes_so_soon(rig):
    ledger, d, devices = rig
    his, thief = Device(0x1D0C5), Device(0xBAD)
    assert not devices.cleared(thief.signed())
    assert site_words.code(thief.id) in d.sent[0]["content"] and site_words.code(his.id) not in d.sent[0]["content"]
    assert not devices.cleared(his.signed()) and len(d.sent) == 1
    d.thumbs_up()                                                       # on the thief's message
    assert not devices.cleared(his.signed())       # lists only the key it was posted for


def test_his_thumbs_up_taken_back_takes_the_device_off_the_list(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and devices.stands(dev.id, dev.key)
    d.down = True
    with pytest.raises(DiscordError):                                   # Discord unread: nothing is decided
        devices.stands(dev.id, dev.key)
    d.down = False
    assert devices.stands(dev.id, dev.key)
    d.reacted.clear()
    assert not devices.stands(dev.id, dev.key)


def test_the_same_key_written_another_way_is_the_same_key(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    raw = base64.b64decode(dev.key)
    assert len(raw) % 3 == 2                                            # so the last character has spare bits
    other = dev.key[:-2] + chr(ord(dev.key[-2]) + 1) + "="
    assert other != dev.key and base64.b64decode(other) == raw
    assert site_words.same_key(other) == dev.key and devices.stands(dev.id, other)


def test_a_thumbs_up_taken_off_counts_at_the_next_message_and_a_listed_device_is_never_written_over(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s) and devices.cleared(s)
    # Another key under the same device id (only a made-up row can show it): refused, and the row stays his.
    other = site_words.Signed(s.device, Device(0xBAD).key, s.nonce, s.at, s.label)
    assert not devices.cleared(other) and devices.stands(dev.id, dev.key) and len(d.sent) == 1
    d.reacted.clear()                                                   # he takes it off
    assert not devices.cleared(s) and not devices.stands(dev.id, dev.key) and not devices.cleared(other)
    ledger.at = NOW + timedelta(hours=23)
    assert not devices.cleared(s) and len(d.sent) == 1                  # not asked again every 10 minutes
    d.thumbs_up()
    assert devices.cleared(s)                                           # back on the same message: it counts again
    d.reacted.clear()
    assert not devices.stands(dev.id, dev.key)
    ledger.at += timedelta(hours=24)
    assert not devices.cleared(s) and len(d.sent) == 2                  # a day after it was found taken off
    ledger.at += timedelta(hours=23)
    assert not devices.cleared(s) and len(d.sent) == 2                  # and once a day while it isn't given
    ledger.at += timedelta(hours=1)
    assert not devices.cleared(s) and len(d.sent) == 3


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


def test_the_apps_own_line_names_the_device_and_offers_the_undo():
    dev = Device(0x1D0C5)
    line = site_words.told_text({"device": dev.id, "label": "Chrome on Windows"}, "Added Dentist.")
    assert site_words.code(dev.id) in line and "Chrome on Windows" in line
    assert "undo that" in line and "undo that" not in site_words.told_text({"device": dev.id, "undo": True}, "Undone.")


def test_a_device_removed_at_his_site_counts_for_nothing_until_a_new_thumbs_up(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    devices.removed(dev.id)
    assert devices.is_removed(dev.id) and not devices.cleared(s) and not devices.stands(dev.id, dev.key)


def test_a_removed_device_is_asked_about_at_once_and_then_once_a_day(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    ledger.at = NOW + timedelta(days=30)                                # long after its first message
    devices.removed(dev.id)
    assert not devices.cleared(s) and not devices.is_removed(dev.id) and len(d.sent) == 2      # a slip: at once
    assert devices.no_ask(s) is None
    for _ in range(3):                                                  # a link that says removed and added, over and over
        devices.removed(dev.id)
        ledger.at += timedelta(hours=7)
        assert not devices.cleared(s) and devices.is_removed(dev.id) and len(d.sent) == 2
    assert devices.no_ask(s) == timedelta(hours=3)
    ledger.at += timedelta(hours=3)
    assert not devices.cleared(s) and len(d.sent) == 3
    ledger.at += timedelta(hours=23)
    assert not devices.cleared(s) and len(d.sent) == 3                  # and no sooner while it isn't given
    d.thumbs_up()
    assert devices.cleared(s) and devices.stands(dev.id, dev.key)
    devices.removed(dev.id)                                             # his thumbs up between doesn't start it over
    assert not devices.cleared(s) and len(d.sent) == 3


def test_a_thumbs_up_taken_off_and_then_the_device_too_is_asked_about_at_once(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    d.reacted.clear()
    assert not devices.stands(dev.id, dev.key) and devices.no_ask(s) is None and len(d.sent) == 1
    devices.removed(dev.id)
    assert not devices.cleared(s) and len(d.sent) == 2


def test_a_deleted_message_is_asked_for_anew_and_never_said_to_be_there(rig):
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s = dev.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    ledger.at += timedelta(hours=1)
    d.sent.clear()                                                      # he deletes it in Discord
    assert not devices.stands(dev.id, dev.key) and devices.no_ask(s) == timedelta(0)
    assert not devices.cleared(s) and len(d.sent) == 1 and devices.no_ask(s) is None
    ledger.at += timedelta(hours=1)
    d.sent.clear()
    assert not devices.cleared(s) and d.sent == [] and devices.no_ask(s) == timedelta(hours=23)


def test_of_all_messages_about_a_device_only_the_newest_ever_counts(rig):
    """Each record of an earlier message, put back later, finds that one ended in Discord: he is asked anew."""
    ledger, d, devices = rig
    dev = Device(0x1D0C5)
    s, key = dev.signed(), f"site_device:{dev.id}"
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    was = ledger.get_meta(key)                                          # listed, on the first message
    devices.removed(dev.id)
    edit, d.edit = d.edit, lambda *a, **kw: (_ for _ in ()).throw(DiscordError(503, "down"))
    with pytest.raises(DiscordError):                                   # never a second one while the first may count
        devices.cleared(s)
    assert len(d.sent) == 1
    d.edit, send, d.send = edit, d.send, d.edit
    d.send = lambda *a, **kw: (_ for _ in ()).throw(DiscordError(503, "down"))
    with pytest.raises(DiscordError):
        devices.cleared(s)
    d.send = send
    assert not devices.cleared(s) and len(d.sent) == 2                  # at once, no day's wait for that
    d.thumbs_up()
    assert devices.cleared(s) and d.sent[0]["content"] == site_words.REPLACED
    ledger.set_meta(key, was)
    assert not devices.stands(dev.id, dev.key) and not devices.is_off(dev.id)
    assert not devices.cleared(s) and len(d.sent) == 3 and d.sent[2]["content"] == site_words.ask_text(s)


def test_another_key_under_an_id_that_has_a_row_is_refused(rig):
    ledger, d, devices = rig
    s = Device(0x1D0C5).signed()
    devices.cleared(s)                                                  # asked for the first time, no thumbs up yet
    other = site_words.Signed(s.device, Device(0xBAD).key, s.nonce, s.at, s.label)
    ledger.at += timedelta(hours=1)
    assert not devices.cleared(other) and len(d.sent) == 1
    d.thumbs_up()
    assert devices.cleared(s) and not devices.cleared(other)


def test_keys_a_link_makes_up_cant_use_up_the_turn_of_a_device_he_listed(rig):
    ledger, d, devices = rig
    mine, s = Device(0x1D0C5), None
    s = mine.signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s)
    d.reacted.clear()                                                   # his thumbs up is lost
    assert not devices.cleared(s)
    ledger.at = NOW + timedelta(hours=24)
    made_up = Device(0x2222).signed()
    assert not devices.cleared(made_up) and len(d.sent) == 2            # a made-up key takes the shared turn
    assert not devices.cleared(Device(0x3333).signed()) and len(d.sent) == 2   # the next waits
    assert not devices.cleared(s) and len(d.sent) == 3                  # his own device is asked all the same
    assert not devices.cleared(s) and len(d.sent) == 3                  # and once only within the ten minutes


def test_a_thumbs_up_on_words_that_named_no_changes_gives_none_and_he_is_asked_once_more(rig, monkeypatch):
    ledger, d, devices = rig
    s = Device(0x51).signed()
    with monkeypatch.context() as was:
        was.setattr(site_words, "ask_text", lambda s: "It lets what is tapped on that device act for you, on your own calendar too.")
        assert not devices.cleared(s)
        d.thumbs_up()
    assert devices.cleared(s) and devices.stands(s.device, s.key) and len(d.sent) == 1       # an answer to an invitation: as before
    assert not devices.stands(s.device, s.key, changes=True)
    for _ in range(3):
        ledger.at += timedelta(minutes=20)
        assert not devices.cleared(s, changes=True) and len(d.sent) == 2
    assert site_words.GIVES in d.sent[1]["content"]
    d.thumbs_up()
    assert devices.cleared(s, changes=True) and devices.stands(s.device, s.key, changes=True) and len(d.sent) == 2


def test_a_device_waiting_on_the_older_words_is_asked_in_the_new_ones_at_its_first_change(rig, monkeypatch):
    ledger, d, devices = rig
    s = Device(0x52).signed()
    with monkeypatch.context() as was:
        was.setattr(site_words, "ask_text", lambda s: "The older words.")
        devices.cleared(s)
        d.thumbs_up()
    ledger.at += timedelta(minutes=20)
    assert not devices.cleared(s, changes=True) and len(d.sent) == 2


def test_a_device_he_removed_himself_counts_for_nothing_and_no_message_asks_about_it(rig):
    ledger, d, devices = rig
    s, waiting = Device(0x53).signed(), Device(0x54).signed()
    devices.cleared(s)
    d.thumbs_up()
    assert devices.cleared(s, changes=True)
    ledger.at += timedelta(minutes=20)
    devices.cleared(waiting)                                     # one he hasn't answered about yet
    for x in (s, waiting):
        devices.turn_off(x.device)
    d.thumbs_up()                                                # a slip on the message it left behind
    for x in (s, waiting):
        for _ in range(3):
            assert not devices.cleared(x) and not devices.cleared(x, changes=True) and not devices.stands(x.device, x.key)
            devices.removed(x.device)                            # nor does the link's word that it went and came back
            ledger.at += timedelta(days=2)
        assert devices.is_off(x.device)
    assert len(d.sent) == 2
