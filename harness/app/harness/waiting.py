"""What each request waiting on his tap is, and why it still waits (0.27.0).

Dec 6: the morning digest listed eight lines like "a change you asked for at 7:12 AM Mon, waiting
for your tap (waiting 5d)". Nothing in them said which event, which calendar, what change, or
whether a card with buttons was still up, so neither he nor Cain could find, bring back or clear
them. Here each proposed request is read from the ledger alone (every proposal of the job, their
approvals and the outbox) and said in plain words: the change, the event's title as the calendar
has it (the card's own read of it, else the title asked for), its day and time, the calendar, and
why it waits. Review round 1: the reason is taken in this order, over every proposal of the job
still in state proposed, never only the newest, so an older posted card that ran out never hides a
fresh one:

  card up          a live approval of an open proposal, bound to a posted Discord message
  card on its way  any other live approval of an open proposal, or any card send of the job still
                   in an unfinished outbox state (ledger.OUTBOX_OPEN: queued or held; resends go
                   back to queued, so they count)
  held             held until the post-install check (calendar_change.HELD) on an open proposal
  card expired     a card was posted for it once, and its buttons ran out or were used up
  no card          no card was ever posted for it
  can't tell       its records don't read (no proposal, a time that doesn't parse)

Nothing here expires anything by itself: a request whose card ran out or never went out stays in
the digest as "nothing changed" until Cain clears it on purpose (expire, keeper.sh waiting expire
<id>), and that is refused for card up, card on its way, held and can't tell. None of this ever
writes to a calendar. Every reader takes the work screen as a required argument, so a work title
is "(work item, title not kept)" in the digest, Cain's listing and the expire reply alike.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from . import effects, ingress_filter, render
from .ledger import OUTBOX_OPEN, Ledger, iso

log = logging.getLogger("harness.waiting")

CARD_UP = "card_up"
CARD_SENDING = "card_sending"
HELD = "held"
CARD_EXPIRED = "card_expired"
NO_CARD = "no_card"
UNKNOWN = "unknown"
CLEARABLE = (CARD_EXPIRED, NO_CARD)      # the only ones Cain may mark expired; never by a timer or a digest

# How each reason reads in the digest, after the request's own words.
DIGEST_WHY = {
    CARD_UP: "card up, waiting for your tap",
    CARD_SENDING: "card on its way, waiting for your tap",
    HELD: "held until the post-install check",
    CARD_EXPIRED: "card expired, nothing changed",
    NO_CARD: "no card, nothing changed",
    UNKNOWN: "waiting, its records don't say why",
}
# How each reads for Cain's listing.
WHY = {
    CARD_UP: "card up",
    CARD_SENDING: "card on its way",
    HELD: "held until the post-install check",
    CARD_EXPIRED: "card expired",
    NO_CARD: "no card",
    UNKNOWN: "can't tell",
}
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
    proposal_ids: tuple        # every proposal of the job, newest first
    parts: tuple
    reason: str
    message_id: int | None     # the Discord message of its card, when one was posted
    asked: datetime            # when he asked (the job's created_at)
    since: datetime            # the digest's age (the job's updated_at), as before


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


def _meta(db, key: str) -> str | None:
    row = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else None


def _bound(db, pid: str) -> list[dict]:
    """The events the card's own read found for it (calendar_change.note_lines), as the calendar has them."""
    raw = _meta(db, f"calendar_change_bound:{pid}")
    try:
        kept = json.loads(raw) if raw else {}
        bound = kept.get("bound") if isinstance(kept, dict) else None
    except (ValueError, TypeError):
        bound = None
    return [b for b in bound or [] if isinstance(b, dict)]


def _parts(db, p, local: ZoneInfo, today: date, screen) -> tuple:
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
    bound = _bound(db, p["id"])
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


def _live(a, p, now: datetime) -> bool:
    """An approval his tap can still use: not consumed, not run out, on a proposal still open."""
    return (a["consumed_at"] is None and datetime.fromisoformat(a["expires_at"]) > now
            and p["state"] == "proposed" and datetime.fromisoformat(p["expires_at"]) > now)


def card_sends(db, job_id: str, nonces) -> list:
    """The job's card sends not finished yet: any card row in an unfinished outbox state (OUTBOX_OPEN, a resend
    included) that is the job's own or binds one of its approvals."""
    marks = ",".join("?" * len(OUTBOX_OPEN))
    rows = db.execute(f"SELECT * FROM outbox WHERE kind='card' AND state IN ({marks}) ORDER BY id",
                      tuple(OUTBOX_OPEN)).fetchall()
    out = []
    for r in rows:
        try:
            binds = json.loads(r["binds_json"]) if r["binds_json"] else []
        except (ValueError, TypeError):
            binds = []
        ours = {b.get("nonce") for b in binds if isinstance(b, dict)} & set(nonces)
        if r["job_id"] == job_id or ours:
            out.append(r)
    return out


def _reason(db, job_id: str, props: list, now: datetime) -> tuple[str, int | None]:
    """Why it still waits, and its card's Discord message id when one was posted (the order in the module's doc)."""
    if not props:
        return UNKNOWN, None
    by_id = {p["id"]: p for p in props}
    marks = ",".join("?" * len(props))
    approvals = db.execute(f"SELECT * FROM approvals WHERE proposal_id IN ({marks})"
                           " ORDER BY created_at DESC, rowid DESC", tuple(by_id)).fetchall()
    live = [a for a in approvals if _live(a, by_id[a["proposal_id"]], now)]
    up = [a for a in live if a["message_id"]]
    if up:
        return CARD_UP, int(up[0]["message_id"])
    if live or card_sends(db, job_id, [a["nonce"] for a in approvals]):
        return CARD_SENDING, None
    if any(p["state"] == "proposed" and _meta(db, f"{CALENDAR_HELD}{p['id']}") is not None for p in props):
        return HELD, None
    posted = [a for a in approvals if a["message_id"]]
    if posted:
        return CARD_EXPIRED, int(posted[0]["message_id"])
    return NO_CARD, None


def classify(ledger: Ledger, job, tz: str, *, screen, db=None) -> Item:
    """One proposed request, read through `db` (a transaction's own handle) when given. `screen` is required: the
    work screen (screen_for), so a work title never leaves here as words."""
    db = db if db is not None else ledger.db
    now = ledger.now()
    local = ZoneInfo(tz)
    today = now.astimezone(local).date()
    props = db.execute("SELECT * FROM proposals WHERE job_id=? ORDER BY created_at DESC, rowid DESC",
                       (job["id"],)).fetchall()
    try:
        reason, mid = _reason(db, job["id"], props, now)
    except (ValueError, TypeError, KeyError) as e:     # a record that doesn't read: said, never guessed
        log.warning("waiting: can't tell why request %s waits (%s)", render.short(job["id"]), type(e).__name__)
        reason, mid = UNKNOWN, None
    # What it is, from its newest proposal still open, else its newest.
    newest = next((p for p in props if p["state"] == "proposed"), props[0] if props else None)
    parts = _parts(db, newest, local, today, screen) if newest is not None else ()
    return Item(job["id"], tuple(p["id"] for p in props), parts, reason, mid,
                datetime.fromisoformat(job["created_at"]), datetime.fromisoformat(job["updated_at"]))


def items(ledger: Ledger, tz: str, *, screen, db=None) -> list[Item]:
    db = db if db is not None else ledger.db
    rows = db.execute("SELECT * FROM jobs WHERE state='proposed' ORDER BY created_at").fetchall()
    return [classify(ledger, job, tz, screen=screen, db=db) for job in rows]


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
    """The work screen (daily._screened's): True for a title that hits the work filter."""
    return lambda text: bool(text) and ingress_filter.check(
        text, work_domains=config.work_domains, markers=config.work_markers) is not None


def for_digest(ledger: Ledger, config) -> list[tuple[Item, str]]:
    """The waiting lines for the digest, every proposed request each morning until it is settled. No write: a
    digest never expires anything (review round 1)."""
    return [(it, digest_line(it, config.timezone))
            for it in items(ledger, config.timezone, screen=screen_for(config))]


def listing(ledger: Ledger, tz: str, *, screen) -> list[dict]:
    """Every proposed request, for Cain (keeper.sh waiting): its id, the event, calendar, change, why it
    waits, its card's Discord message id when one was posted, and when it was asked. Work titles screened."""
    out = []
    today = ledger.now().astimezone(ZoneInfo(tz)).date()
    for it in items(ledger, tz, screen=screen):
        local = it.asked.astimezone(ZoneInfo(tz))
        out.append({
            "id": it.job_id,
            "change": " and ".join(dict.fromkeys(x.change for x in it.parts)) or "change",
            "event": "; ".join(x.title for x in it.parts),
            "when": "; ".join(x.when for x in it.parts if x.when),
            "calendar": " and ".join(dict.fromkeys(x.calendar for x in it.parts if x.calendar)),
            "why": WHY[it.reason],
            "card_message": str(it.message_id) if it.message_id else None,
            "asked": f"{render.date_words(local.date(), today)} at {render.clock_words(local, suffix=True)}",
            "asked_at": iso(it.asked),
            "line": render.plain(digest_line(it, tz)),
        })
    return out


REFUSED = {
    CARD_UP: "its card is still up with buttons{mid}, so his tap can still come",
    CARD_SENDING: "its card is on its way to him with buttons",
    HELD: "it is held until the post-install check, and comes back on a fresh card after it",
    UNKNOWN: "its records don't say why it waits",
}


def expire(ledger: Ledger, tz: str, job_id: str, *, screen, by: str = "cain") -> tuple[str, str]:
    """Marks one proposed request expired, on purpose (Cain's keeper.sh waiting expire): only one whose card
    expired or that never got a card. In one transaction, every read through its own handle: the approvals of every
    proposal of that job consumed and their posted cards unbuttoned, every proposal of it still open expired, its
    unfinished card sends dropped, its held marks cleared, and the job expired with a receipt. Nothing else is
    written, and never a calendar."""
    with ledger.tx() as db:
        job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job is None or job["state"] != "proposed":
            return "refused", "Not expired: no request waiting on his tap has that id. Nothing changed."
        try:
            item = classify(ledger, job, tz, screen=screen, db=db)
        except Exception as e:                          # noqa: BLE001: can't classify, so refused
            log.warning("waiting expire: couldn't read request %s (%s)", render.short(job_id), type(e).__name__)
            return "refused", "Not expired: its records don't read, so it can't be told apart. Nothing changed."
        if item.reason not in CLEARABLE:
            mid = f" (Discord message {item.message_id})" if item.message_id else ""
            why = REFUSED.get(item.reason, REFUSED[UNKNOWN]).format(mid=mid)
            return "refused", f"Not expired: {why}. Nothing changed."
        now = iso(ledger.now())
        props = item.proposal_ids
        if props:
            marks = ",".join("?" * len(props))
            for a in db.execute(f"SELECT * FROM approvals WHERE proposal_id IN ({marks}) AND consumed_at IS NULL",
                                props).fetchall():
                db.execute("UPDATE approvals SET consumed_at=?, outcome='expired' WHERE nonce=? AND consumed_at IS NULL",
                           (now, a["nonce"]))
                if a["message_id"]:
                    ledger.enqueue(chat_id=a["chat_id"], kind="unbutton", text=str(a["message_id"]), job_id=job_id,
                                   db=db)
            nonces = [r["nonce"] for r in db.execute(f"SELECT nonce FROM approvals WHERE proposal_id IN ({marks})",
                                                     props).fetchall()]
            db.execute(f"UPDATE proposals SET state='expired' WHERE job_id=? AND state='proposed' AND id IN ({marks})",
                       (job_id, *props))
            db.execute(f"DELETE FROM meta WHERE key IN ({marks})", tuple(f"{CALENDAR_HELD}{p}" for p in props))
        else:
            nonces = []
        for r in card_sends(db, job_id, nonces):
            db.execute("UPDATE outbox SET state='dropped', last_error=? WHERE id=?",
                       ("its request was marked expired", r["id"]))
        ledger.transition(job_id, "expired", db=db, receipt=json.dumps(
            {"reason": "expired", "outcome": item.reason, "by": by, "calendar_write": False}, sort_keys=True))
        ledger.event("waiting_expired", {"job": job_id, "why": item.reason, "by": by}, db=db)
    log.info("waiting request %s marked expired by %s (%s)", render.short(job_id), by, item.reason)
    return "ok", (f"Marked expired ({WHY[item.reason]}), with a receipt: {render.plain(what_words(item))}. "
                  "Nothing was written to a calendar.")
