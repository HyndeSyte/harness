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
    (ask). It counts as asked only once the outbox has posted it (posting, posted): its buttons' expiry and the
    weekly re-ask (ASK_AGAIN) run from that post. A restart doesn't post it again: the card is in the ledger.
  * One card, one answer (fix round of #155): a tap counts only on the current card, and only while no rule was
    stored after that card was made (the rule's revision, REV). Every write (put) retires the open card in the same
    transaction: its buttons are used up and the card shows the choice stored.
  * A plain-words request ("only block Friday pickups ahead") may set it too, on a card he approves: the calendar
    change path's rule op with kind "runs" (calendar_change._runs_rule), which stores it with put(). Its Undo puts
    back what was stored before only while its own revision is still the current one.
  * A stored value that can't be read is not "no rule": no new runs are added ("none"), a warning is logged, and the
    status page and digest say so until he sets it again (the card may ask again).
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
REV = "school_runs_rule_rev"           # every write of the rule, by either path, moves this on by one
ASKED = "school_runs_rule_asked"       # the card: {"id", "nonces", "rev", "queued", "at" (posted), "open"}
DEFAULT = "both"
UNREADABLE = "none"                    # what the sync follows while the stored value can't be read
ASK_AGAIN = timedelta(days=7)          # a card that ran out untapped is posted again at most this often
CARD_TTL_S = 3 * 24 * 3600             # well inside ASK_AGAIN, so two of these cards are never open at once
KIND = "school_runs_rule"              # the choice kind of the card's buttons (choices.KINDS)
QUESTION = "Which school runs should go on your Gmail calendar ahead each week?"
BUTTONS = (("Only Friday pickups", "pickup:FR"), ("Both runs every school day", "both"), ("None", "none"))
# 0.26.1: the same words on the card, its receipt, the typed card's line and DOCS.md.
APPLIES = "The rule applies to every run added from now on. Runs already on your calendar stay; ask me to take any off."
PROBLEM_LINE = "Problem: the school-runs rule can't be read, so no new school runs are added. Set it again."
# 0.26.1: an Undo that put that unreadable rule back says the same, never that no rule is set.
UNDONE_UNREADABLE = ("Your school-runs rule is back to the one that can't be read, so no new school runs are added "
                     "until you set it again.")
SPEC = effects.RUNS_RULE
_WEEKDAYS = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_WEEKDAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
_warned: set[str] = set()


def valid(spec: str) -> bool:
    return isinstance(spec, str) and bool(SPEC.fullmatch(spec))


def state(ledger: Ledger) -> tuple[str, str]:
    """("absent", ""), ("set", his rule) or ("invalid", "") for a stored value that can't be read."""
    raw = ledger.get_meta(RULE) or ""
    if not raw:
        return "absent", ""
    return ("set", raw) if valid(raw) else ("invalid", "")


def stored(ledger: Ledger) -> str:
    """The rule he set, or "" while he hasn't or what's kept can't be read (unreadable tells those apart)."""
    return state(ledger)[1]


def unreadable(ledger: Ledger) -> bool:
    return state(ledger)[0] == "invalid"


def in_force(ledger: Ledger) -> str:
    """The rule the sync follows: his; "both" (as before 0.26.0) while none is set; "none" while what's stored can't
    be read, so nothing is added that he may not want (logged once a process)."""
    kind, spec = state(ledger)
    if kind == "invalid":
        raw = ledger.get_meta(RULE) or ""
        if raw not in _warned:
            _warned.add(raw)
            log.warning("the stored school-runs rule can't be read: no new school runs are added until it is set again")
        return UNREADABLE
    return spec or DEFAULT


def revision(ledger: Ledger) -> int:
    try:
        return int(ledger.get_meta(REV) or 0)
    except ValueError:
        return 0


def _asked(ledger: Ledger) -> dict:
    try:
        got = json.loads(ledger.get_meta(ASKED) or "{}")
    except ValueError:
        return {}
    return got if isinstance(got, dict) else {}


def _label(spec: str) -> str:
    """The stored choice, as the card shows it once answered."""
    name = next((label for label, s in BUTTONS if s == spec), "")
    if not name:
        w = words(spec)
        name = w[:1].upper() + w[1:]
    return render.no_dashes(("Stored: " + name))[:80]


def put(ledger: Ledger, spec: str | None, db, *, unreadable: str | None = None) -> int:
    """Store his rule (None: back to none set, an Undo of the first one), in the caller's transaction. Moves the
    revision on and returns it; retires the open card, its buttons used up and the stored choice shown on it. Back
    to none set, the card isn't posted again at once: the next one waits ASK_AGAIN.

    0.26.1: `unreadable` (with spec None) puts back exactly the value that couldn't be read, an Undo of a typed rule
    that replaced it: the sync again adds no new runs ("none"), never "both" as for no rule set."""
    if spec is not None and not valid(spec):
        raise ValueError("not a school-runs rule")
    if unreadable is not None and (spec is not None or not unreadable or valid(unreadable)):
        raise ValueError("not an unreadable school-runs rule")
    rev = revision(ledger) + 1
    now = ledger.now()
    ledger.set_meta(RULE, spec or unreadable or "", db)
    ledger.set_meta(RULE_AT, iso(now), db)
    ledger.set_meta(REV, str(rev), db)
    retire(ledger, db, shown=spec)
    if spec is None:
        ledger.set_meta(ASKED, json.dumps({**_asked(ledger), "open": False, "at": iso(now)}), db)
    ledger.event("school_runs_rule", {"rule": spec or "", "rev": rev, "unreadable": unreadable is not None}, db=db)
    return rev


def _show(ledger: Ledger, db, card: dict, chat, mid, shown: str | None) -> None:
    """The posted card `mid` edited: its buttons replaced by one showing the stored choice, or taken off."""
    now = iso(ledger.now())
    if shown:
        # A used-up button that names the choice: a tap on it is refused as already used.
        n = choices.mint(ledger, kind=KIND, target=json.dumps({"id": card.get("id", ""), "shown": shown}),
                         chat_id=chat, ttl_s=60, db=db)
        db.execute("UPDATE choices SET message_id=?, consumed_at=? WHERE nonce=?", (mid, now, n))
        ledger.enqueue(chat_id=chat, kind="rebutton", text=str(mid),
                       buttons=[[(_label(shown), choices.callback_data(n))]], db=db)
    else:
        ledger.enqueue(chat_id=chat, kind="unbutton", text=str(mid), db=db)


def retire(ledger: Ledger, db, *, shown: str | None) -> bool:
    """The open card, if any, answered: every button on it used up and, once posted, its buttons replaced by one
    showing the stored choice (none taken off: `shown` None); a card not posted yet never goes, and one already on its
    way is edited by posted() once it's out (0.26.1). True when one was."""
    card = _asked(ledger)
    if not card.get("open"):
        return False
    nonces = [n for n in card.get("nonces", []) if isinstance(n, str)]
    now = iso(ledger.now())
    mid, chat = None, None
    for n in nonces:
        row = db.execute("SELECT chat_id, message_id FROM choices WHERE nonce=?", (n,)).fetchone()
        if row is not None:
            chat, mid = row["chat_id"], row["message_id"] or mid
        db.execute("UPDATE choices SET consumed_at=? WHERE nonce=? AND consumed_at IS NULL", (now, n))
    unbound = False
    if mid:
        _show(ledger, db, card, chat, mid, shown)
    else:
        for n in nonces:
            db.execute("UPDATE outbox SET state='dead', last_error=? WHERE state IN ('queued','held')"
                       " AND binds_json LIKE ?", ("school-runs rule stored before its card went", f"%{n}%"))
        # 0.26.1: no message id bound yet, but the card may be on its way: between posting() and choices.bind() its
        # row is in flight (the outbox marks it sent whatever this did to it). A flag, so that if it does go out,
        # posted() edits it to show what's stored instead of leaving its used-up buttons on it.
        unbound = True
    ledger.set_meta(ASKED, json.dumps({**card, "open": False, **({"unbound": True} if unbound else {})}), db)
    ledger.event("school_runs_rule_card_retired", {"posted": bool(mid)}, db=db)
    return True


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
    kind, spec = state(ledger)
    if kind == "invalid":
        return PROBLEM_LINE
    if not spec:
        return "School runs put on Gmail ahead: both runs every school day (no rule set yet)"
    return f"School runs put on Gmail ahead: {words(spec)} (your rule)"


def digest_line(ledger: Ledger, since: datetime | None) -> str:
    """Once, in the first digest after he set it: which rule is now in force. Every digest while it can't be read."""
    kind, spec = state(ledger)
    if kind == "invalid":
        return PROBLEM_LINE
    at = ledger.meta_time(RULE_AT)
    if not spec or at is None or (since is not None and at < since):
        return ""
    return f"School runs on Gmail ahead: {words(spec)}, your rule since the last digest."


def _posted_at(ledger: Ledger, card: dict) -> datetime | None:
    """When the card went out: as recorded at its post, or (a stop between the post and that record) the outbox's."""
    try:
        return datetime.fromisoformat(card["at"])
    except (KeyError, ValueError, TypeError):
        pass
    for n in card.get("nonces", [])[:1]:
        row = ledger.db.execute("SELECT state, sent_at FROM outbox WHERE binds_json LIKE ? ORDER BY id DESC LIMIT 1",
                                (f"%{n}%",)).fetchone()
        if row is not None and row["state"] == "sent" and row["sent_at"]:
            return datetime.fromisoformat(row["sent_at"])
    return None


def _waiting(ledger: Ledger, card: dict) -> bool:
    """The card is queued and not posted yet."""
    for n in card.get("nonces", [])[:1]:
        row = ledger.db.execute("SELECT state FROM outbox WHERE binds_json LIKE ? ORDER BY id DESC LIMIT 1",
                                (f"%{n}%",)).fetchone()
        return row is not None and row["state"] in ("queued", "held")
    return False


def due(ledger: Ledger, now: datetime) -> bool:
    """No readable rule stored, no card waiting to go, and none posted within ASK_AGAIN."""
    if state(ledger)[0] == "set":
        return False
    card = _asked(ledger)
    at = _posted_at(ledger, card)
    if at is None:
        return not (card.get("open") and _waiting(ledger, card))
    return now - at >= ASK_AGAIN


def ask(ledger: Ledger, chat_id: int | None, now: datetime, tz: str, *, from_time=None) -> bool:
    """Queue the one card, with three buttons, when due. Not before `from_time` in his time zone. True when queued.
    It counts as asked once the outbox posts it (posted)."""
    if chat_id is None or not due(ledger, now):
        return False
    if from_time is not None and now.astimezone(ZoneInfo(tz)).time() < from_time:
        return False
    aid = secrets.token_hex(8)
    with ledger.tx() as db:
        nonces = [choices.mint(ledger, kind=KIND, target=json.dumps({"id": aid, "rule": spec}), chat_id=chat_id,
                               ttl_s=CARD_TTL_S, db=db) for _, spec in BUTTONS]
        ledger.enqueue(chat_id=chat_id, kind="card", db=db,
                       text=render.fit(f"<b>{QUESTION}</b> {APPLIES}"),
                       buttons=[[(label, choices.callback_data(n)) for (label, _), n in zip(BUTTONS, nonces)]],
                       binds=[{"type": "choice", "nonce": n} for n in nonces])
        ledger.set_meta(ASKED, json.dumps({"id": aid, "nonces": nonces, "rev": revision(ledger), "queued": iso(now),
                                           "open": True}), db)
        ledger.event("school_runs_rule_queued", {}, db=db)
    return True


def _ours(ledger: Ledger, binds: list) -> dict | None:
    card = _asked(ledger)
    mine = set(card.get("nonces", []))
    if not card.get("open") or not mine:
        return None
    got = {b.get("nonce") for b in binds or [] if isinstance(b, dict) and b.get("type") == "choice"}
    return card if got and got <= mine else None


def posting(ledger: Ledger, binds: list) -> None:
    """The outbox is about to post a card: when it's this one, its buttons' expiry starts now."""
    card = _ours(ledger, binds)
    if card is None:
        return
    ends = iso(ledger.now() + timedelta(seconds=CARD_TTL_S))
    with ledger.tx() as db:
        for n in card["nonces"]:
            db.execute("UPDATE choices SET expires_at=? WHERE nonce=? AND consumed_at IS NULL", (ends, n))


def posted(ledger: Ledger, binds: list, message_id: int | None = None) -> None:
    """The outbox posted a card: when it's this one, it now counts as asked, and the weekly re-ask runs from now.
    0.26.1: when it's this one but a rule was stored while it was on its way (retire left the flag), its buttons are
    replaced at once by one showing the rule stored now (or taken off while none is).

    The order is pinned: the outbox binds the card's buttons to `message_id` (choices.bind) and only then calls this,
    passing the id it was just posted with, so the edit never rests on re-reading choices for it."""
    if _late(ledger, binds, message_id):
        return
    card = _ours(ledger, binds)
    if card is None:
        return
    with ledger.tx() as db:
        ledger.set_meta(ASKED, json.dumps({**card, "at": iso(ledger.now())}), db)
        ledger.event("school_runs_rule_asked", {}, db=db)


def _late(ledger: Ledger, binds: list, message_id: int | None = None) -> bool:
    """posted() for a card retired before its message id was bound: edited now to show what's stored. True when so.
    The binds are matched to the current card (closed, flagged unbound) inside the same transaction that queues the
    edit and clears the flag, so a delayed call for an older card never takes a newer card's flag. While no message
    id is known yet the flag stays, so the next posted() for it tries again."""
    got = {b.get("nonce") for b in binds or [] if isinstance(b, dict) and b.get("type") == "choice"}
    if not got:
        return False
    with ledger.tx() as db:
        card = _asked(ledger)
        mine = {n for n in card.get("nonces", []) if isinstance(n, str)}
        if card.get("open") or not card.get("unbound") or not got <= mine:
            return False
        chat, mid = None, message_id if isinstance(message_id, int) and message_id > 0 else None
        for n in card.get("nonces", []):
            row = db.execute("SELECT chat_id, message_id FROM choices WHERE nonce=?", (n,)).fetchone()
            if row is None:
                continue
            chat = row["chat_id"] if chat is None else chat
            if mid is None and row["message_id"]:
                mid = row["message_id"]
            if chat is not None and mid is not None:
                break
        if not mid or chat is None:
            ledger.event("school_runs_rule_card_retired_late", {"bound": False}, db=db)
            return True                             # the flag stays: the next posted() edits it once the id is known
        rest = {k: v for k, v in card.items() if k != "unbound"}
        _show(ledger, db, card, chat, mid, stored(ledger) or None)
        rest["at"] = iso(ledger.now())              # it did go out: the weekly re-ask runs from this post
        ledger.set_meta(ASKED, json.dumps(rest), db)
        ledger.event("school_runs_rule_card_retired_late", {"bound": True}, db=db)
    return True


def on_choice(ledger: Ledger, target: str) -> str:
    """His tap on the card: taken only on the current card, and only while no rule was stored since it was made.
    Stored, the card's other buttons used up and the card showing the choice, in one transaction; the receipt says
    what and when."""
    try:
        got = json.loads(target or "{}")
        spec, aid = got["rule"], got["id"]
    except (ValueError, KeyError, TypeError):
        return "Nothing changed."
    if not valid(spec):
        return "Nothing changed."
    with ledger.tx() as db:
        card = _asked(ledger)
        if card.get("id") != aid or not card.get("open"):
            return "That card isn't the current one, so nothing changed."
        if revision(ledger) != card.get("rev"):
            retire(ledger, db, shown=stored(ledger) or None)
            return "Your school-runs rule was set since that card was posted, so nothing changed."
        put(ledger, spec, db)
    if spec == "none":
        what = "no school runs go on your Gmail calendar ahead"
    elif spec == "both":
        what = "both runs, drop-off and pickup, go on your Gmail calendar every school day ahead"
    else:
        what = f"{words(spec)} go on your Gmail calendar ahead"
    return f"Stored: {what}. {APPLIES}"
