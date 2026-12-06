"""What each request waiting on his tap is, and why it still waits (0.27.0).

Dec 6: the morning digest listed eight lines like "a change you asked for at 7:12 AM Mon, waiting
for your tap (waiting 5d)". Nothing in them said which event, which calendar, what change, or
whether a card with buttons was still up, so neither he nor Cain could find, bring back or clear
them. Here each proposed request is read from the ledger alone (its newest proposal, that
proposal's approvals and the outbox) and said in plain words: the change, the event's title as the
calendar has it (the card's own read of it, else the title asked for), its day and time, the
calendar, and why it waits:

  card up        a live card with buttons, bound to a posted Discord message
  card on its way  a live card not posted yet (the outbox still has it)
  card expired   its card was posted, and its buttons ran out or were used up
  held           held until the post-install check (calendar_change.HELD)
  no card        no card was ever posted for it

A request whose card expired, or that never got a card, is said once in the digest as "nothing
changed", and after that one digest it is marked expired with a receipt (settle_digest) and is no
longer listed. Cain lists them all (listing) and can mark one expired at a time (expire), never one
whose card is still up. None of this ever writes to a calendar.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from . import effects, ingress_filter, render
from .ledger import Ledger, iso

log = logging.getLogger("harness.waiting")

CARD_UP = "card_up"
CARD_SENDING = "card_sending"
CARD_EXPIRED = "card_expired"
HELD = "held"
NO_CARD = "no_card"
STALE = (CARD_EXPIRED, NO_CARD)          # said once as nothing changed, then expired
LIVE = (CARD_UP, CARD_SENDING)           # never expired from here: his tap can still come

# How each reason reads in the digest, after the request's own words.
DIGEST_WHY = {
    CARD_UP: "card up, waiting for your tap",
    CARD_SENDING: "card on its way, waiting for your tap",
    CARD_EXPIRED: "card expired, nothing changed",
    HELD: "held until the post-install check",
    NO_CARD: "no card, nothing changed",
}
# How each reads for Cain's listing.
WHY = {
    CARD_UP: "card up",
    CARD_SENDING: "card on its way",
    CARD_EXPIRED: "card expired",
    HELD: "held until the post-install check",
    NO_CARD: "no card",
}
SHOWN = "waiting_shown_stale:"           # + job id: the local date of the digest that said it was stale
CALENDAR_HELD = "calendar_change_held:"  # calendar_change.HELD, named here so this module needs nothing of it
VERBS = {"add": "add", "add_series": "add", "move": "move", "remove": "remove",
         "remove_runs": "remove", "end_series": "remove", "rule": "rule"}
CALENDARS = {"gmail": "Gmail", "family": "Family"}
WORK_TITLE = "(work item, title not kept)"


@dataclass(frozen=True)
class Part:
    change: str          # add, move, remove or rule
    title: str           # as the calendar has it, when the card read it; else as asked
    when: str            # its day and time, in words; "" when it has none (a rule)
    calendar: str        # Gmail or Family; "" when unknown


@dataclass(frozen=True)
class Item:
    job_id: str
    proposal_id: str
    parts: tuple
    reason: str
    message_id: int | None     # the Discord message of its card, when one was posted
    asked: datetime            # when he asked (the job's created_at)
    since: datetime            # the digest's age (the job's updated_at), as before


def _row(db, sql: str, args: tuple):
    return db.execute(sql, args).fetchone()


def _when_words(text: str, local: ZoneInfo, today: date) -> str:
    """A start or a list of dates, as he reads it: Wed Nov 11 at 11:30 AM, or Wed Nov 11. Never ISO."""
    if not text:
        return ""
    try:
        if "T" in text:
            t = datetime.fromisoformat(text).astimezone(local)
            return f"{render.date_words(t.date(), today)} at {render.clock_words(t, suffix=True)}"
        days = [date.fromisoformat(x.strip()) for x in text.split(",") if x.strip()]
    except (ValueError, TypeError):
        return ""
    return ", ".join(render.date_words(d, today) for d in days)


def _bound(ledger: Ledger, pid: str) -> list[dict]:
    """The events the card's own read found for it (calendar_change.note_lines), as the calendar has them."""
    raw = ledger.get_meta(f"calendar_change_bound:{pid}")
    try:
        kept = json.loads(raw) if raw else {}
        bound = kept.get("bound") if isinstance(kept, dict) else None
    except (ValueError, TypeError):
        bound = None
    return [b for b in bound or [] if isinstance(b, dict)]


def _parts(ledger: Ledger, p, local: ZoneInfo, today: date, screen) -> tuple:
    try:
        params = json.loads(p["params_json"])
    except (ValueError, TypeError):
        params = {}
    if not isinstance(params, dict):
        params = {}
    if p["effect_type"] == effects.FAMILY_ADD:
        changes = [{"op": "add", "calendar": "family", "title": params.get("title", ""),
                    "start": params.get("start", "")}]
    else:
        changes = [c for c in params.get("changes") or [] if isinstance(c, dict)]
    bound = _bound(ledger, p["id"])
    used: set[int] = set()
    out = []
    for c in changes:
        op = str(c.get("op") or "")
        cal = str(c.get("calendar") or "")
        asked_title = str(c.get("title") or "")
        found = None
        if op in ("move", "remove", "end_series"):
            # The card's read of the event it changes, in order: the first one on that calendar not yet named.
            i = next((i for i, b in enumerate(bound) if i not in used and b.get("calendar") == cal), None)
            if i is not None:
                used.add(i)
                found = bound[i]
        title = " ".join(str((found or {}).get("title") or asked_title).split())
        # Work content stops at the door here too (daily._screened): a hit is kept as a slot, not as words.
        title = WORK_TITLE if screen(title) else (render.defang(render.no_dashes(title))[:60] or "(no title)")
        if op == "move":
            was = _when_words(str((found or {}).get("start") or c.get("dates") or ""), local, today)
            new = _when_words(str(c.get("start") or ""), local, today)
            when = f"{was}, to {new}" if was and new else (f"to {new}" if new else was)
        elif op in ("add", "add_series"):
            when = _when_words(str(c.get("start") or ""), local, today)
        elif op == "rule":
            when = ""
        else:
            when = _when_words(str((found or {}).get("start") or c.get("dates") or ""), local, today)
        out.append(Part(VERBS.get(op, "change"), title, when, CALENDARS.get(cal, "")))
    return tuple(out)


def _reason(ledger: Ledger, job_id: str, p, now: datetime) -> tuple[str, int | None]:
    """Why it still waits, and its card's Discord message id when one was posted."""
    db = ledger.db
    if p is not None and ledger.get_meta(f"{CALENDAR_HELD}{p['id']}") is not None:
        return HELD, None
    rows = db.execute("SELECT * FROM approvals WHERE proposal_id=? ORDER BY created_at DESC, rowid DESC",
                      (p["id"],)).fetchall() if p is not None else []
    open_p = p is not None and p["state"] == "proposed" and datetime.fromisoformat(p["expires_at"]) > now
    live = [a for a in rows if a["consumed_at"] is None and datetime.fromisoformat(a["expires_at"]) > now]
    if open_p:
        posted = [a for a in live if a["message_id"]]
        if posted:
            return CARD_UP, int(posted[0]["message_id"])
    posted = [a for a in rows if a["message_id"]]
    if posted:
        return CARD_EXPIRED, int(posted[0]["message_id"])
    if open_p and live and _row(db, "SELECT 1 FROM outbox WHERE job_id=? AND kind='card' AND message_id IS NULL"
                                    " AND state IN ('queued','held') LIMIT 1",
                                (job_id,)):
        return CARD_SENDING, None
    return NO_CARD, None


def classify(ledger: Ledger, job, tz: str, *, screen=None) -> Item:
    now = ledger.now()
    local = ZoneInfo(tz)
    today = now.astimezone(local).date()
    p = _row(ledger.db, "SELECT * FROM proposals WHERE job_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1",
             (job["id"],))
    reason, mid = _reason(ledger, job["id"], p, now)
    parts = _parts(ledger, p, local, today, screen or (lambda text: False)) if p is not None else ()
    return Item(job["id"], p["id"] if p is not None else "", parts, reason, mid,
                datetime.fromisoformat(job["created_at"]), datetime.fromisoformat(job["updated_at"]))


def items(ledger: Ledger, tz: str, *, screen=None) -> list[Item]:
    return [classify(ledger, job, tz, screen=screen) for job in ledger.jobs_in("proposed")]


def _asked_words(t: datetime, tz: str) -> str:
    a = t.astimezone(ZoneInfo(tz))
    return f"{a.hour % 12 or 12}:{a:%M} {'AM' if a.hour < 12 else 'PM'} {a:%a}"


def part_words(part: Part) -> str:
    """Move “PT” on Gmail, Wed Nov 11 at 11:00 AM, to Wed Nov 11 at 11:30 AM."""
    where = f" on {part.calendar}" if part.calendar else ""
    when = f", {part.when}" if part.when else ""
    return f"{part.change.capitalize()} “{part.title}”{where}{when}"


def what_words(item: Item) -> str:
    return "; ".join(part_words(x) for x in item.parts) or "A change you asked for"


def digest_line(item: Item, tz: str) -> str:
    """One waiting line, plain text (digest.compose escapes it). No job number, card id or ISO time."""
    return f"{what_words(item)}, asked {_asked_words(item.asked, tz)}: {DIGEST_WHY[item.reason]}"


def screen_for(config):
    return lambda text: bool(text) and ingress_filter.check(
        text, work_domains=config.work_domains, markers=config.work_markers) is not None


def for_digest(ledger: Ledger, config) -> tuple[list[tuple[Item, str]], tuple[str, ...]]:
    """The waiting lines for the digest, and the ids of those it says are stale. One already said stale in
    an earlier digest is left out: settle_digest marks it expired when this digest is recorded. No write."""
    today = ledger.now().astimezone(ZoneInfo(config.timezone)).date().isoformat()
    out: list[tuple[Item, str]] = []
    stale: list[str] = []
    for it in items(ledger, config.timezone, screen=screen_for(config)):
        if it.reason in STALE:
            shown = ledger.get_meta(SHOWN + it.job_id)
            if shown and shown < today:
                continue
            stale.append(it.job_id)
        out.append((it, digest_line(it, config.timezone)))
    return out, tuple(stale)


def _expire(ledger: Ledger, db, item: Item, by: str) -> None:
    """Marks one waiting request expired with a receipt, its open proposal and buttons with it. No calendar
    write: nothing was approved, so nothing was or will be changed."""
    now = iso(ledger.now())
    if item.proposal_id:
        db.execute("UPDATE proposals SET state='expired' WHERE id=? AND state='proposed'", (item.proposal_id,))
        for a in db.execute("SELECT * FROM approvals WHERE proposal_id=? AND consumed_at IS NULL",
                            (item.proposal_id,)).fetchall():
            db.execute("UPDATE approvals SET consumed_at=?, outcome='expired' WHERE nonce=? AND consumed_at IS NULL",
                       (now, a["nonce"]))
            if a["message_id"]:
                ledger.enqueue(chat_id=a["chat_id"], kind="unbutton", text=str(a["message_id"]), db=db)
        db.execute("DELETE FROM meta WHERE key=?", (f"{CALENDAR_HELD}{item.proposal_id}",))
    ledger.transition(item.job_id, "expired", db=db, receipt=json.dumps(
        {"reason": "expired", "outcome": item.reason, "by": by, "calendar_write": False}, sort_keys=True))
    db.execute("DELETE FROM meta WHERE key=?", (SHOWN + item.job_id,))
    ledger.event("waiting_expired", {"job": item.job_id, "why": item.reason, "by": by}, db=db)


def settle_digest(ledger: Ledger, tz: str, stale: tuple[str, ...], db) -> int:
    """When a digest is recorded: each request it said was stale is marked as said today, and each said stale
    in an earlier digest and still stale now is marked expired with a receipt. How many were expired."""
    today = ledger.now().astimezone(ZoneInfo(tz)).date().isoformat()
    for job_id in stale:
        if ledger.get_meta(SHOWN + job_id) is None:
            ledger.set_meta(SHOWN + job_id, today, db)
    n = 0
    for row in db.execute("SELECT key, value FROM meta WHERE key LIKE ?", (SHOWN + "%",)).fetchall():
        job_id = row["key"][len(SHOWN):]
        job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job is None or job["state"] != "proposed":
            db.execute("DELETE FROM meta WHERE key=?", (row["key"],))
            continue
        if row["value"] >= today:
            continue
        item = classify(ledger, job, tz)
        if item.reason not in STALE:
            continue                       # a card came back meanwhile: it is waiting again
        _expire(ledger, db, item, "digest")
        n += 1
    if n:
        log.info("%d waiting request(s) said stale in an earlier digest are now marked expired", n)
    return n


def listing(ledger: Ledger, tz: str) -> list[dict]:
    """Every proposed request, for Cain (keeper.sh waiting): its id, the event, calendar, change, why it
    waits, its card's Discord message id when one was posted, and when it was asked."""
    out = []
    for it in items(ledger, tz):
        local = it.asked.astimezone(ZoneInfo(tz))
        out.append({
            "id": it.job_id,
            "change": " and ".join(dict.fromkeys(x.change for x in it.parts)) or "change",
            "event": "; ".join(x.title for x in it.parts),
            "when": "; ".join(x.when for x in it.parts if x.when),
            "calendar": " and ".join(dict.fromkeys(x.calendar for x in it.parts if x.calendar)),
            "why": WHY[it.reason],
            "card_message": str(it.message_id) if it.message_id else None,
            "asked": f"{render.date_words(local.date(), ledger.now().astimezone(ZoneInfo(tz)).date())} at "
                     f"{render.clock_words(local, suffix=True)}",
            "asked_at": iso(it.asked),
            "line": render.plain(digest_line(it, tz)),
        })
    return out


def expire(ledger: Ledger, tz: str, job_id: str, *, by: str = "cain") -> tuple[str, str]:
    """Marks one proposed request expired (Cain's keeper.sh waiting expire): no calendar write. Refused for one
    whose card is still up with buttons, or on its way to him."""
    with ledger.tx() as db:
        job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job is None or job["state"] != "proposed":
            return "refused", "Not expired: no request waiting on his tap has that id. Nothing changed."
        item = classify(ledger, job, tz)
        if item.reason == CARD_UP:
            return "refused", (f"Not expired: its card is still up with buttons (Discord message {item.message_id}), "
                               "so his tap can still come. Nothing changed.")
        if item.reason == CARD_SENDING:
            return "refused", "Not expired: its card is on its way to him with buttons. Nothing changed."
        _expire(ledger, db, item, by)
    log.info("waiting request %s marked expired by %s (%s)", render.short(job_id), by, item.reason)
    return "ok", (f"Marked expired ({WHY[item.reason]}), with a receipt: {render.plain(what_words(item))}. "
                  "Nothing was written to a calendar.")
