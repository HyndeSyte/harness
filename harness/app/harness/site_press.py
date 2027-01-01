"""An ordinary press from his site, the kind Cain's link passes on for a card's own button (site_change.py has the signed
taps): which device pressed, and whether that device may. It is held to what a signed tap is held to: a thumbs up of his
for changes that still stands, not removed, not paused, counted toward the hourly limit (site_guard.py), when he presses
and again right before each write (site_guard.why). A tap of his in Discord never comes here.

What a button can do decides, never its words (what): one that can only say no, or that writes nothing, needs no thumbs
up; an Undo goes on while a device is paused; anything not listed here is a write.

In the ledger's meta, so a restart forgets nothing:
- site_press:<press> = "<when> {"device", "label", "counts"}", for KEEP: whose press it was.
- site_press_job:<job> = the press a job without a card of its own runs on, "" for a tap in Discord."""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from datetime import timedelta

from . import approvals, choices, commands, scrub, site_guard, site_taps
from .discord_api import DiscordError
from .site_words import Signed, same_key

log = logging.getLogger(__name__)
KEEP = timedelta(days=40)                  # longer than any card of his waits

NOTHING, UNDO, CARD, WRITE = "nothing", "undo", "card", "write"
# Every kind is in one of these or is a write (tests/test_site_press_device.py has them all).
NOTHINGS = frozenset({
    "mail_dates_skip", "mail_dates_move_leave", "mail_dates_gmail", "place_skip", "drive_skip", "drive_keep",
    "stopped_drop", "family_add_keep", "family_add_enable", "rule_undo", "rule_approve", "rule_decline",
    "rule_keep_new", "rule_keep_old", "settings_approve", "settings_decline", "migration_check", "migration_override",
    "migration_restore", "migration_clock", "calendar_change_fast_keep", "calendar_change_fast_off", "cain_question",
    "meaning_undo"})
UNDOS = frozenset({"calendar_change_undo", "mail_dates_undo", "family_add_undo", "drive_undo"})
CARDS = frozenset({"calendar_change_which", "calendar_change_propose_again", "calendar_change_try_again",
                   "calendar_change_restart"})             # each only brings up a card of its own

# (what the link hears, what he reads). The link cuts a line at 120 characters.
NO_DEVICE = ("no_device", "Answer this one in Discord. Cain's part of your site can't say yet which device you tapped on.")
REMOVED = ("removed", "You removed this device in Discord, so its taps don't count. Answer this one in Discord.")
THUMBS_UP = ("thumbs_up", "This device needs your thumbs up first, on the message in Discord that shows its ID. Then tap again.")
NOT_ASKED = ("thumbs_up", "This device needs your thumbs up first. Tap again in {wait} or later, and Discord asks you for it.")
PAUSED = ("paused", "This device is paused. Tap Go on in my message in Discord, or answer this one there. Undo still works.")
UNREAD = ("unread", "I couldn't read your thumbs up in Discord just now. Tap again in a minute.")


def what(ledger, data: str) -> str:
    """What the button behind this data can do."""
    got, nonce = approvals.parse_callback_data(data), choices.parse(data)
    if nonce is None:
        return NOTHING if got is not None and got[0] == "decline" else WRITE
    row = ledger.db.execute("SELECT kind, target FROM choices WHERE nonce=?", (nonce,)).fetchone()
    kind, target = (row["kind"], str(row["target"])) if row is not None else ("", "")
    if kind == "stopped_redo" and target.startswith(commands.UNDO):
        return UNDO
    if kind == "tap_reconfirm":
        try:
            return UNDO if json.loads(target)["op"]["effect"] == "undo" else WRITE
        except (ValueError, TypeError, KeyError):
            return WRITE
    if kind == "invite_test" and not target.startswith("run "):
        return NOTHING
    return NOTHING if kind in NOTHINGS else UNDO if kind in UNDOS else CARD if kind in CARDS else WRITE


def device_of(given) -> dict:
    """The device a press names, as the App keeps it: {} when it names none, or not one."""
    key, label = (same_key(given.get("key")), given.get("label")) if isinstance(given, dict) else ("", None)
    if not key or hashlib.sha256(base64.b64decode(key)).hexdigest()[:16] != given.get("id"):
        return {}
    named = isinstance(label, str) and re.fullmatch("[A-Za-z][A-Za-z ]{0,39}", label)
    return {"id": given["id"], "key": key, "label": label if named else "a device"}


def check(ledger, devices, press: dict) -> tuple[str, str] | None:
    """Why this press can't be taken, or None; one that may write is then kept as this device's."""
    if settle(ledger, press["id"]):
        return None                        # the same press again: its card says it was used, and it isn't counted twice
    does, device = what(ledger, str(press["custom_id"])[2:]), device_of(press.get("device"))
    if not device:
        return None if does == NOTHING else NO_DEVICE
    if devices.is_off(device["id"]):
        return REMOVED
    if does == NOTHING:
        return None
    s = Signed(device["id"], device["key"], str(press["id"]), ledger.now(), device["label"])
    try:
        if not devices.cleared(s, changes=True):
            wait = devices.no_ask(s)
            return THUMBS_UP if wait is None else (NOT_ASKED[0], NOT_ASKED[1].format(wait=site_taps._in(wait)))
    except DiscordError as e:
        log.warning("his thumbs up for a device couldn't be read (%s)", scrub.scrub(e.code))
        return UNREAD
    if does != UNDO and site_guard.over(ledger, s.device, s.label):
        return PAUSED
    with ledger.tx() as db:
        db.execute("DELETE FROM meta WHERE key>='site_press:' AND key<'site_press;' AND value<?",
                   ((ledger.now() - KEEP).isoformat(),))
        ledger.set_meta(f"site_press:{int(press['id'])}", f"{ledger.now().isoformat()} " + json.dumps(
            {"device": s.device, "label": s.label, "counts": does == WRITE}), db)
    return None


def settle(ledger, press) -> bool:
    """Whether a card took this press. One no card took did nothing, so it is forgotten and doesn't count."""
    press = int(press)
    if ledger.db.execute("SELECT 1 FROM approvals WHERE consumed_update_id=? UNION SELECT 1 FROM choices WHERE "
                         "consumed_update_id=?", (press, press)).fetchone():
        return True
    with ledger.tx() as db:
        db.execute("DELETE FROM meta WHERE key=?", (f"site_press:{press}",))
    return False


def again(ledger, press, inner: int) -> None:
    """The press `press` takes an earlier tap up again, under the id `inner`: it is the same device's, counted once."""
    raw = ledger.get_meta(f"site_press:{press}") if press is not None else None
    if raw is not None:
        at, _, kept = raw.partition(" ")
        with ledger.tx() as db:
            ledger.set_meta(f"site_press:{inner}", f"{at} " + json.dumps({**json.loads(kept), "counts": False}), db)
