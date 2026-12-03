"""Which school runs the sync puts on his Gmail calendar ahead (Harness 0.26.0): his standing rule.

family_gmail.py puts the school runs on the school days of this week and next (SCHOOL_WEEKS). Until 0.26.0 that was
both runs, drop-off and pickup, every school day, and he took the ones he doesn't do off each week. Now a stored rule
says which runs go on ahead, in the grammar of remove_runs's days (effects.KEEP_RUNS: "dropoff" or "pickup", each
alone or with a weekday, like "pickup:FR" for Friday pickups), or "both" (as before, and the rule while none is
stored) or "none".

  * The sync adds only the runs the rule names. It never removes or moves a block because of the rule: a run block
    already on Gmail stays exactly as it was, followed the usual way (family_gmail._school_runs). Blocks he edited or
    removed by hand keep their own rules.
  * The rule is set by his tap, never by an App option. While none is stored, one card asks him, with three buttons
    (ask): posted once, and if it runs out untapped, not again by itself for a week (ASK_AGAIN). A restart doesn't post
    it again: when it was last asked is in the ledger.
  * A plain-words request ("only block Friday pickups ahead") may set it too, on a card he approves: the calendar
    change path's rule op with kind "runs" (calendar_change._runs_rule), which stores it with put() and can be undone.
  * Fixed templates only; nothing here reads or writes a calendar.
"""
from __future__ import annotations

import json
import logging
import secrets
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from . import choices, effects, render
from .ledger import Ledger, iso

log = logging.getLogger("harness.school_rule")

RULE = "school_runs_rule"              # the stored rule: "both", "none" or KEEP_RUNS; absent while none is set
RULE_AT = "school_runs_rule_at"        # when it was last set (the digest says so once)
ASKED = "school_runs_rule_asked"       # {"at": when the card was last posted, "id": its target}
DEFAULT = "both"
ASK_AGAIN = timedelta(days=7)          # a card that ran out untapped is posted again at most this often
CARD_TTL_S = 3 * 24 * 3600             # well inside ASK_AGAIN, so two of these cards are never open at once
KIND = "school_runs_rule"              # the choice kind of the card's buttons (choices.KINDS)
QUESTION = "Which school runs should go on your Gmail calendar ahead each week?"
BUTTONS = (("Only Friday pickups", "pickup:FR"), ("Both runs every school day", "both"), ("None", "none"))
SPEC = effects.RUNS_RULE
_WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_WEEKDAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


def valid(spec: str) -> bool:
    return isinstance(spec, str) and bool(SPEC.fullmatch(spec))


def stored(ledger: Ledger) -> str:
    """The rule he set, or "" while he hasn't (or what's kept can't be read)."""
    spec = ledger.get_meta(RULE) or ""
    return spec if valid(spec) else ""


def in_force(ledger: Ledger) -> str:
    """The rule the sync follows: his, or "both" (as before 0.26.0) while none is set."""
    return stored(ledger) or DEFAULT


def put(ledger: Ledger, spec: str | None, db) -> None:
    """Store his rule (None: back to none set, an Undo of the first one)."""
    if spec is not None and not valid(spec):
        raise ValueError("not a school-runs rule")
    ledger.set_meta(RULE, spec or "", db)
    ledger.set_meta(RULE_AT, iso(ledger.now()), db)
    ledger.event("school_runs_rule", {"rule": spec or ""}, db=db)


def run_kind(title: str) -> str:
    """"dropoff" or "pickup": which school run one of Harness's run blocks is, by its title."""
    return "dropoff" if "drop-off" in title else "pickup"


def names(spec: str, title: str, weekday: int) -> bool:
    """The rule puts this run on ahead: a run block of `title` on a day of `weekday` (0 is Monday, his time zone)."""
    if spec == "both":
        return True
    if spec == "none" or not valid(spec):
        return False
    run = run_kind(title)
    for token in spec.split(","):
        kind, _, day = token.partition(":")
        if kind == run and (not day or _WEEKDAYS.index(day) == weekday):
            return True
    return False


def words(spec: str) -> str:
    """"both runs every school day", "none", "only Friday pickups", "only every drop-off and Friday pickups"."""
    if spec == "both":
        return "both runs every school day"
    if spec == "none" or not valid(spec):
        return "none"
    seen = []
    for token in spec.split(","):
        kind, _, day = token.partition(":")
        key = (_WEEKDAYS.index(day) if day else -1, kind)
        if key not in seen:
            seen.append(key)
    out = []
    for day, kind in sorted(seen):
        run = "drop-off" if kind == "dropoff" else "pickup"
        out.append(f"every {run}" if day < 0 else f"{_WEEKDAY_NAMES[day]} {run}s")
    joined = " and ".join([", ".join(out[:-1]), out[-1]] if len(out) > 2 else out)
    return "only " + joined


def status_line(ledger: Ledger) -> str:
    """For the status page: which rule is in force."""
    spec = stored(ledger)
    if not spec:
        return "School runs put on Gmail ahead: both runs every school day (no rule set yet)"
    return f"School runs put on Gmail ahead: {words(spec)} (your rule)"


def digest_line(ledger: Ledger, since: datetime | None) -> str:
    """Once, in the first digest after he set it: which rule is now in force."""
    spec = stored(ledger)
    at = ledger.meta_time(RULE_AT)
    if not spec or at is None or (since is not None and at < since):
        return ""
    return f"School runs on Gmail ahead: {words(spec)}, your rule since the last digest."


def _asked(ledger: Ledger) -> dict:
    try:
        got = json.loads(ledger.get_meta(ASKED) or "{}")
    except ValueError:
        return {}
    return got if isinstance(got, dict) else {}


def due(ledger: Ledger, now: datetime) -> bool:
    """No rule stored, and the card not posted within ASK_AGAIN."""
    if stored(ledger):
        return False
    try:
        at = datetime.fromisoformat(_asked(ledger).get("at", ""))
    except (ValueError, TypeError):
        return True
    return now - at >= ASK_AGAIN


def ask(ledger: Ledger, chat_id: int | None, now: datetime, tz: str, *, from_time=None) -> bool:
    """Post the one card, with three buttons, when due. Not before `from_time` in his time zone. True when posted."""
    if chat_id is None or not due(ledger, now):
        return False
    if from_time is not None and now.astimezone(ZoneInfo(tz)).time() < from_time:
        return False
    aid = secrets.token_hex(8)
    with ledger.tx() as db:
        nonces = [choices.mint(ledger, kind=KIND, target=json.dumps({"id": aid, "rule": spec}), chat_id=chat_id,
                               ttl_s=CARD_TTL_S, db=db) for _, spec in BUTTONS]
        ledger.enqueue(chat_id=chat_id, kind="card", db=db,
                       text=render.fit(f"<b>{QUESTION}</b> This week's and next week's runs go on by this rule from "
                                       "the next sync. Blocks already on your calendar stay as they are."),
                       buttons=[[(label, choices.callback_data(n)) for (label, _), n in zip(BUTTONS, nonces)]],
                       binds=[{"type": "choice", "nonce": n} for n in nonces])
        ledger.set_meta(ASKED, json.dumps({"at": iso(now), "id": aid}), db)
        ledger.event("school_runs_rule_asked", {}, db=db)
    return True


def on_choice(ledger: Ledger, target: str) -> str:
    """His tap on the card: the rule is stored, and the receipt says what and when."""
    try:
        got = json.loads(target or "{}")
        spec = got["rule"]
    except (ValueError, KeyError, TypeError):
        return "Nothing changed."
    if not valid(spec):
        return "Nothing changed."
    with ledger.tx() as db:
        put(ledger, spec, db)
    if spec == "none":
        what = "no school runs go on your Gmail calendar ahead"
    elif spec == "both":
        what = "both runs, drop-off and pickup, go on your Gmail calendar every school day ahead"
    else:
        what = f"{words(spec)} go on your Gmail calendar ahead"
    return (f"Stored: {what}. It takes effect at the next sync, within a few minutes. Blocks already on your "
            "calendar stay as they are.")
