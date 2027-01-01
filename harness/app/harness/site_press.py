"""An ordinary press from his site, the kind Cain's link passes on for a card's own button (site_change.py has the signed
taps): which device pressed, and whether that device may. It is held to what a signed tap is held to: a thumbs up of his
for changes that still stands, not removed, not paused, counted toward the hourly limit (site_guard.py), when he presses
and again right before each write (site_guard.why). A tap of his in Discord never comes here.

What a button can do decides, never its words (what): one that only says no, or leaves things as they are, needs no thumbs
up; an Undo goes on while a device is paused; one that says yes to a rule or setting, or turns one on, off or back, is
checked in full, though it isn't a change of his calendar and doesn't count as one; anything not listed here is a write.
So are the buttons that bring a request up again (Propose again, Try again): one Cain handed over is written with no card
between. A press that names no device takes only the first sort.

In the ledger's meta, so a restart forgets nothing:
- site_press:<press> = "<when> {"device", "label", "counts"}", for KEEP: whose press it was.
- site_press_job:<job> = the press a job without a card of its own runs on, "" for a tap in Discord, or "of:<proposal>":
  whoever took that one (site_guard._by)."""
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

NOTHING, UNDO, CHECKED, WRITE = "nothing", "undo", "checked", "write"
# Every kind is in one of these four, and one in none of them is a write (tests/test_site_press_device.py).
NOTHINGS = frozenset({                     # decline, skip, leave, keep as it is
    "mail_dates_skip", "mail_dates_move_leave", "place_skip", "drive_skip", "drive_keep", "stopped_drop",
    "family_add_keep", "rule_decline", "settings_decline"})
CHECKEDS = frozenset({                     # approve, enable, override, restore, or a rule put back
    "rule_approve", "rule_undo", "rule_keep_new", "rule_keep_old", "settings_approve", "family_add_enable",
    "migration_check", "migration_override", "migration_restore", "migration_clock", "calendar_change_fast_keep",
    "calendar_change_fast_off", "mail_dates_gmail", "meaning_undo", "cain_question"})
# The rest, each with the place that asks this file's question again right before it writes: "" when all it does is done
# inside the press itself, which check() has just let through.
_CHANGE = "calendar_change.CalendarChange._attempt"
UNDOS = {"calendar_change_undo": "calendar_change.CalendarChange._undo_gone", "mail_dates_undo":
         "mail_dates.MailDates._undo_requested school_dates.SchoolDates._step", "family_add_undo":
         "family_add.FamilyAdd._undo family_add.FamilyAdd._settle_undo", "drive_undo": "family_gmail.FamilyGmail._drive_undo"}
WRITES = {**dict.fromkeys(("calendar_change_add_anyway", "calendar_change_conform_again", "calendar_change_which",
                           "calendar_change_propose_again", "calendar_change_try_again", "calendar_change_restart",
                           "stopped_redo", "tap_reconfirm", "invite_test"), _CHANGE),
          **dict.fromkeys(("calendar_change_fast_on", "calendar_change_gate_open", "calendar_change_smoke_clear",
                           "calendar_change_step_start", "family_add_loosen", "school_runs_rule"), ""),
          "drive_remove": "drive_cards.DriveCards.approved_at", "mail_dates_move": "mail_dates.MailDates._move_asked",
          "mail_dates_family": "mail_dates.MailDates._send_to_family school_dates.SchoolDates._step " + _CHANGE,
          "meaning_answer": "meaning_live.MeaningLive._taken"}

# (what the link hears, what he reads). The link cuts a line at 120 characters.
# Each: its code, which the link knows too (site.ts PRESS_WHYS) and which is no other reply's word, and what the card says.
NO_DEVICE = ("device_unknown", "Answer this one in Discord. Cain's part of your site can't say yet which device you tapped on.")
REMOVED = ("device_removed", "You removed this device in Discord, so its taps don't count. Answer this one in Discord.")
THUMBS_UP = ("device_thumbs_up", "This device needs your thumbs up first, on the message in Discord that shows its ID. Then tap again.")
NOT_ASKED = ("device_thumbs_up", "This device needs your thumbs up first. Tap again in {wait} or later, and Discord asks you for it.")
PAUSED = ("device_paused", "This device is paused. Tap Go on in my message in Discord, or answer this one there. Undo still works.")
UNREAD = ("device_unread", "I couldn't read your thumbs up in Discord just now. Tap again in a minute.")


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
    return NOTHING if kind in NOTHINGS else UNDO if kind in UNDOS else CHECKED if kind in CHECKEDS else WRITE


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
    does, device = what(ledger, str(press["custom_id"]).removeprefix(choices.LINK_PREFIX)), device_of(press.get("device"))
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
    by = site_guard._press(ledger, press)      # one from his site that nothing is kept of stays one that may write nothing
    if by:
        at = (ledger.get_meta(f"site_press:{press}") or "").partition(" ")[0] or ledger.now().isoformat()
        with ledger.tx() as db:
            ledger.set_meta(f"site_press:{inner}", f"{at} " + json.dumps(
                {"device": by["device"], "label": by["label"], "counts": False}), db)
