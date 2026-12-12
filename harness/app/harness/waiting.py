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
  card on its way  any other live approval of an open proposal, or any card send of the job whose
                   outbox state is not a finished one (ledger.OUTBOX_DONE: sent, dead, dropped), so
                   queued, held, a resend and any state not known here all count (review round 2)
  held             held until the post-install check (calendar_change.HELD) on an open proposal
  card expired     a card was posted for it once, and its buttons ran out or were used up
  no card          no card was ever posted for it
  can't tell       its records don't read (no proposal, a time that doesn't parse)

Nothing here expires anything by itself: a request whose card ran out or never went out stays in
the digest as "nothing changed" until Cain clears it on purpose (expire, keeper.sh waiting expire
<id>), and that is refused for card up, card on its way, held and can't tell. None of this ever
writes to a calendar. Every reader takes the work screen as a required argument, so a work title
is "(work item, title not kept)" in the digest, Cain's listing and the expire reply alike.

Review round 2: each line names the change of the proposal that supplied its card and its reason, beside
that card's message id, never the newest proposal's change beside an older one's card; a request with
more than one open proposal of different changes has a line for each. Expire still acts on the whole
request, and is refused while the clock can't be trusted (migrate.clock_stall).

The second change (supersedes pull request 184):
- A request with one open change whose reason came from another proposal (an older one still proposed but run out,
  with a posted card) has two items: the open change, its reason taken over its own proposals alone, and the run-out
  card's change with that card's reason. So a waiting change never hides behind an old card's line.
- What goes to Cain (the listing, its lines, expire's replies and its receipt) carries no event title at all: only the
  change, the calendar, the day and time, why it waits, when he asked and the card's message id. His own digest keeps
  its titles (work screen as before).
- (Replaced in review round 1 of pull request 185 by run-time evidence, below: a 24 hour wall-clock margin.)
- (Replaced in review round 1 of pull request 185, below.)

Review round 1 of pull request 185:
- The digest Cain folds into his morning message is a title-free copy (cain_digest_line, the listing's fields); only
  the copy that goes straight to him without Cain (the digest posted on its own, the add-on page) keeps titles.
- Expire's age evidence is the ledger's own run time (migrate.heartbeat, summed from the monotonic clock), never the
  wall clock: the run time kept when the request's newest proposal was made and when a card of it was last minted,
  queued, posted or bound (Ledger.stamp_run_time). A request that had any approval or card send is refused until
  the run time since then exceeds its cards' lifetime; one with no card until an hour of run time has passed since
  its newest proposal; and any request whose evidence is missing (from before this round). clock_stall still refuses.
- Each move, removal or series end is joined to the card's read of its event by the change's own index (the "change"
  the read kept on each bound event); when none or more than one match, the line says only the change as asked.
- With more than one open change, an unfinished card send bound only to a proposal no longer open, and a still
  proposed proposal's run-out posted card, each get their own item on that proposal's own change, never an open one.
- Expire is bound to the revision the listing showed (revision_of: a short hash of the request's proposal ids and
  states), refused if any other request has an approval on the same card's message, and its receipt says the whole
  request was cleared.
- A request whose records don't read (a changes field that isn't a list, say) is one can't-tell item, never a
  failure of the whole listing or digest.

Review round 2 of pull request 185:
- /digest serves only Cain's title-free copy; with none kept it gives no digest (daily.deliver never stores the
  titled text for him).
- The revision covers the evidence behind the status shown (revision_of), and the listing reads its items and their
  revisions in one transaction; expire recomputes it in its own and refuses on any difference.
- A bound event is used for a line only when it is the one record with the change's index, on the change's calendar.
- Expire is also refused when a card send binding this request's approvals binds another request's too.
"""
from __future__ import annotations

import hashlib
import json
import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from . import effects, ingress_filter, migrate, render
from .ledger import CARD_MARKS_SINCE, CARD_QUEUED, OUTBOX_DONE, RUN_TIME_STAMP, Ledger, iso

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
NO_CARD_RUN_S = 3600                    # expire refuses a request with no card younger than this, in run time
NOTE_CARD_S = migrate.CARD_TTL_S        # the longest a card bound to no approval of the request keeps its buttons


@dataclass(frozen=True)
class Part:
    change: str          # add, move, remove or rule
    title: str           # as the calendar has it, when the card read it; else as asked
    when: str            # its day and time, in words; "" when it has none (a rule)
    calendar: str        # Gmail or Family; "" when unknown


@dataclass(frozen=True)
class Item:
    job_id: str
    proposal_ids: tuple        # every proposal of the job, newest first (expire acts on the whole job)
    proposal_id: str | None    # the proposal that supplied its card and its reason, whose change `parts` says
    parts: tuple
    reason: str
    message_id: int | None     # the Discord message of its card (that same proposal's), when one was posted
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


def _found(bound: list, index: int, cal: str) -> dict | None:
    """The card's read of the event one change targets, joined by the change's own index (the "change" the read
    kept on each bound event, calendar_change._plan_all), never by order. Review round 2 of pull request 185: only
    when exactly one bound event has that index and it is on the change's own calendar; none, more than one, or one
    on another calendar: None, and the line says the change as asked."""
    mine = [b for b in bound if isinstance(b.get("change"), int) and not isinstance(b.get("change"), bool)
            and b["change"] == index]
    return mine[0] if len(mine) == 1 and mine[0].get("calendar") == cal else None


def _parts(db, p, local: ZoneInfo, today: date, screen) -> tuple:
    try:
        params = json.loads(p["params_json"])
    except (ValueError, TypeError):
        params = {}
    if not isinstance(params, dict):
        params = {}
    if p["effect_type"] == effects.FAMILY_ADD:
        changes = [(0, {"op": "add", "calendar": "family", "title": params.get("title", ""),
                        "start": params.get("start", "")})]
    else:
        listed = params.get("changes")
        if listed is not None and not isinstance(listed, list):
            # Review round 1 of pull request 185: said as can't tell (classify), never a guess or a failed listing.
            raise ValueError("its changes aren't a list")
        changes = [(i, c) for i, c in enumerate(listed or []) if isinstance(c, dict)]
    bound = _bound(db, p["id"])
    out = []
    for index, c in changes:
        op = str(c.get("op") or "")
        cal = str(c.get("calendar") or "")
        asked_title = str(c.get("title") or "")
        found = _found(bound, index, cal) if op in ("move", "remove", "end_series") else None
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


def _open(p, now: datetime) -> bool:
    """A proposal still waiting: in state proposed and not run out (a time that doesn't read counts as open, so
    it is shown, never hidden)."""
    if p["state"] != "proposed":
        return False
    try:
        return datetime.fromisoformat(p["expires_at"]) > now
    except (ValueError, TypeError):
        return True


def _binds(r) -> set:
    try:
        binds = json.loads(r["binds_json"]) if r["binds_json"] else []
    except (ValueError, TypeError):
        binds = []
    if not isinstance(binds, list):
        return set()
    # Only string nonces: a null or missing one is skipped, so a set of them always sorts.
    return {b["nonce"] for b in binds if isinstance(b, dict) and isinstance(b.get("nonce"), str)}


def card_sends(db, job_id: str, nonces, *, own_rows: bool = True, job_nonces=None) -> list:
    """The job's card sends not finished yet: any card row whose state is not one of the outbox's finished states
    (ledger.OUTBOX_DONE), so a resend, a held row and any state not known here count as on its way, never as
    finished (review round 2). A row counts when it binds one of `nonces`, or (own_rows) when it is the job's own
    and binds none of the job's approvals (`job_nonces`, default `nonces`): a note card of the job."""
    marks = ",".join("?" * len(OUTBOX_DONE))
    rows = db.execute(f"SELECT * FROM outbox WHERE kind='card' AND (state IS NULL OR state NOT IN ({marks}))"
                      " ORDER BY id", tuple(OUTBOX_DONE)).fetchall()
    mine = set(nonces)
    all_of_job = set(job_nonces) if job_nonces is not None else mine
    out = []
    for r in rows:
        bound = _binds(r)
        if bound & mine or (own_rows and r["job_id"] == job_id and not bound & all_of_job):
            out.append(r)
    return out


def _reason(db, job_id: str, props: list, now: datetime, *, own_rows: bool = True,
            job_nonces=None) -> tuple[str, int | None, str | None]:
    """Why these proposals of a request still wait (the order in the module's doc), its card's Discord message id
    when one was posted, and the proposal that supplied that card and reason (None when none did: no card, or a note
    card of the job's own)."""
    if not props:
        return UNKNOWN, None, None
    by_id = {p["id"]: p for p in props}
    marks = ",".join("?" * len(props))
    approvals = db.execute(f"SELECT * FROM approvals WHERE proposal_id IN ({marks})"
                           " ORDER BY created_at DESC, rowid DESC", tuple(by_id)).fetchall()
    live = [a for a in approvals if _live(a, by_id[a["proposal_id"]], now)]
    up = [a for a in live if a["message_id"]]
    if up:
        return CARD_UP, int(up[0]["message_id"]), up[0]["proposal_id"]
    if live:
        return CARD_SENDING, None, live[0]["proposal_id"]
    sends = card_sends(db, job_id, [a["nonce"] for a in approvals], own_rows=own_rows,
                       job_nonces=job_nonces)
    if sends:
        nonce_of = {a["nonce"]: a["proposal_id"] for a in approvals}
        pid = next((nonce_of[n] for r in sends for n in sorted(_binds(r)) if n in nonce_of), None)
        return CARD_SENDING, None, pid
    held = next((p for p in props if p["state"] == "proposed" and _meta(db, f"{CALENDAR_HELD}{p['id']}") is not None),
                None)
    if held is not None:
        return HELD, None, held["id"]
    posted = [a for a in approvals if a["message_id"]]
    if posted:
        return CARD_EXPIRED, int(posted[0]["message_id"]), posted[0]["proposal_id"]
    return NO_CARD, None, None


def _read(db, job, now: datetime):
    """A request's proposals (newest first) and why the whole request waits: (props, reason, message id, proposal)."""
    props = db.execute("SELECT * FROM proposals WHERE job_id=? ORDER BY created_at DESC, rowid DESC",
                       (job["id"],)).fetchall()
    try:
        return (props, *_reason(db, job["id"], props, now))
    except (ValueError, TypeError, KeyError) as e:     # a record that doesn't read: said, never guessed
        log.warning("waiting: can't tell why request %s waits (%s)", render.short(job["id"]), type(e).__name__)
        return props, UNKNOWN, None, None


def classify(ledger: Ledger, job, tz: str, *, screen, db=None) -> list[Item]:
    """One proposed request, read through `db` (a transaction's own handle) when given, as its waiting items.
    `screen` is required: the work screen (screen_for), so a work title never leaves here as words.

    Review round 2: each item says the change of the proposal that supplied its card and its reason, beside that
    card. When the request has more than one proposal still open (proposed, not run out) with different changes,
    each change is its own item, with its own card and reason; otherwise it is one item, its reason taken over
    every proposal of the request (an older posted card that ran out never hides a fresh one)."""
    db = db if db is not None else ledger.db
    asked, since = datetime.fromisoformat(job["created_at"]), datetime.fromisoformat(job["updated_at"])
    try:
        return _classify(ledger, job, tz, screen, db, asked, since)
    except (ValueError, TypeError, KeyError, AttributeError) as e:
        # Review round 1 of pull request 185: a request whose records don't read is one can't-tell item (expire
        # refuses it), never a failure of the whole listing or digest.
        log.warning("waiting: can't tell what request %s is (%s)", render.short(job["id"]), type(e).__name__)
        ids = tuple(r["id"] for r in db.execute("SELECT id FROM proposals WHERE job_id=? ORDER BY created_at DESC,"
                                                " rowid DESC", (job["id"],)).fetchall())
        return [Item(job["id"], ids, None, (), UNKNOWN, None, asked, since)]


def _classify(ledger: Ledger, job, tz: str, screen, db, asked: datetime, since: datetime) -> list[Item]:
    now = ledger.now()
    local = ZoneInfo(tz)
    today = now.astimezone(local).date()
    props, reason, mid, pid = _read(db, job, now)
    by_id = {p["id"]: p for p in props}
    ids = tuple(p["id"] for p in props)
    cache: dict = {}

    def parts_of(p) -> tuple:
        if p["id"] not in cache:
            cache[p["id"]] = _parts(db, p, local, today, screen)
        return cache[p["id"]]

    groups: dict = {}                 # change -> its open proposals, newest first; in order, newest change first
    for p in props:
        if _open(p, now):
            groups.setdefault(parts_of(p), []).append(p)

    def nonces() -> tuple[list, list]:
        """Every approval nonce of the job, and those of its proposals no longer open."""
        open_ids = {p["id"] for g in groups.values() for p in g}
        rows = db.execute(f"SELECT nonce, proposal_id FROM approvals WHERE proposal_id IN ({','.join('?' * len(ids))})",
                          ids).fetchall() if ids else []
        return [r["nonce"] for r in rows], [r["nonce"] for r in rows if r["proposal_id"] not in open_ids]

    def group_reason(group, **kw):
        try:
            return _reason(db, job["id"], group, now, **kw)
        except (ValueError, TypeError, KeyError) as e:
            log.warning("waiting: can't tell why request %s waits (%s)", render.short(job["id"]), type(e).__name__)
            return UNKNOWN, None, None

    if len(groups) > 1:
        all_nonces, _ = nonces()
        out = []
        for n, (parts, group) in enumerate(groups.items()):
            # A note card of the job's own (binding no proposal) is the newest change's.
            g_reason, g_mid, g_pid = group_reason(group, own_rows=n == 0, job_nonces=all_nonces)
            out.append(Item(job["id"], ids, g_pid or group[0]["id"], parts, g_reason, g_mid, asked, since))
        # Review round 1 of pull request 185: a proposal no longer open whose card send isn't finished, or one still
        # proposed whose posted card ran out (or held), is its own item on its own change, as the one-change split
        # does, never credited to an open change. Each still blocks expire.
        open_ids = {p["id"] for g in groups.values() for p in g}
        for p in props:
            if p["id"] in open_ids:
                continue
            c_reason, c_mid, _ = group_reason([p], own_rows=False, job_nonces=all_nonces)
            if c_reason in (CARD_SENDING, UNKNOWN) or (c_reason in (CARD_EXPIRED, HELD) and p["state"] == "proposed"):
                out.append(Item(job["id"], ids, p["id"], parts_of(p), c_reason, c_mid, asked, since))
        return out
    group = next(iter(groups.values()), None)
    source = by_id.get(pid) if pid else None
    if group is not None and source is not None and (
            pid not in {p["id"] for p in group} or parts_of(source) != parts_of(group[0])):
        # The reason came from a proposal outside the open change (an older one still proposed but run out, with a
        # posted card): the open change is its own item, its reason over its own proposals alone, and the run-out
        # card's change is another, with that card's reason.
        all_nonces, _ = nonces()
        g_reason, g_mid, g_pid = group_reason(group, own_rows=True, job_nonces=all_nonces)
        return [Item(job["id"], ids, g_pid or group[0]["id"], parts_of(group[0]), g_reason, g_mid, asked, since),
                Item(job["id"], ids, pid, parts_of(source), reason, mid, asked, since)]
    # One item: the change of the proposal that supplied its card and reason, else of its newest open proposal,
    # else its newest still proposed, else its newest.
    shown = source or (group[0] if group else None) \
        or next((p for p in props if p["state"] == "proposed"), props[0] if props else None)
    parts = parts_of(shown) if shown is not None else ()
    return [Item(job["id"], ids, shown["id"] if shown is not None else None, parts, reason, mid, asked, since)]


def items(ledger: Ledger, tz: str, *, screen, db=None) -> list[Item]:
    db = db if db is not None else ledger.db
    rows = db.execute("SELECT * FROM jobs WHERE state='proposed' ORDER BY created_at").fetchall()
    return [it for job in rows for it in classify(ledger, job, tz, screen=screen, db=db)]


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


# What goes to Cain carries no event title at all, screened or not: only words from closed sets (the change, the
# calendar) and times. His own digest keeps its titles.
def cain_part_words(part: Part) -> str:
    """Move on Gmail, Wed Nov 11 at 11:00 AM, to Wed Nov 11 at 11:30 AM."""
    where = f" on {part.calendar}" if part.calendar else ""
    when = f", {part.when}" if part.when else ""
    return f"{part.change.capitalize()}{where}{when}"


def cain_what_words(parts) -> str:
    return "; ".join(dict.fromkeys(cain_part_words(x) for x in parts)) or "A change you asked for"


def cain_line(item: Item, tz: str) -> str:
    """The listing's line for Cain: the digest line's shape, with no title."""
    return f"{cain_what_words(item.parts)}, asked {_asked_words(item.asked, tz)}: {DIGEST_WHY[item.reason]}"


def screen_for(config):
    """The work screen (daily._screened's): True for a title that hits the work filter."""
    return lambda text: bool(text) and ingress_filter.check(
        text, work_domains=config.work_domains, markers=config.work_markers) is not None


def for_digest(ledger: Ledger, config) -> list[tuple[Item, str]]:
    """The waiting lines for the digest, every proposed request each morning until it is settled. No write: a
    digest never expires anything (review round 1). These carry titles: only for what goes straight to him."""
    return [(it, digest_line(it, config.timezone))
            for it in items(ledger, config.timezone, screen=screen_for(config))]


def for_digests(ledger: Ledger, config) -> list[tuple[Item, str, str]]:
    """Review round 1 of pull request 185: each waiting item with its two lines, the owner's (titled, screened) and
    Cain's (no title, cain_digest_line), from one read."""
    return [(it, digest_line(it, config.timezone), cain_digest_line(it, config.timezone))
            for it in items(ledger, config.timezone, screen=screen_for(config))]


def revision_of(db, job_id: str) -> str:
    """Review round 1 of pull request 185: the request as the listing showed it, a short hash. keeper.sh waiting
    prints it and keeper.sh waiting expire hands it back; expire recomputes it in its own transaction and refuses on
    any difference. Review round 2: it covers the evidence behind the status shown, not only the proposals: each
    proposal's id, state and expiry; each approval's nonce, consumed state, expiry and message id; each card send of
    the request (its own, or one binding its approvals) with its state and message id; and its held marks. Read
    through `db`, the same transaction the listing or expire reads the rest through."""
    seen: list = [job_id]
    props = db.execute("SELECT id, state, expires_at FROM proposals WHERE job_id=? ORDER BY id", (job_id,)).fetchall()
    pids = tuple(r["id"] for r in props)
    seen += [["proposal", r["id"], r["state"], r["expires_at"]] for r in props]
    nonces: set = set()
    if pids:
        marks = ",".join("?" * len(pids))
        for a in db.execute(f"SELECT nonce, proposal_id, consumed_at, outcome, expires_at, message_id FROM approvals"
                            f" WHERE proposal_id IN ({marks}) ORDER BY nonce", pids).fetchall():
            nonces.add(a["nonce"])
            seen.append(["approval", *(a[k] for k in ("nonce", "proposal_id", "consumed_at", "outcome", "expires_at",
                                                      "message_id"))])
        seen += [["held", p, _meta(db, CALENDAR_HELD + p)] for p in pids]
    for r in db.execute("SELECT id, job_id, state, message_id, binds_json FROM outbox WHERE kind='card'"
                        " ORDER BY id").fetchall():
        if r["job_id"] == job_id or _binds(r) & nonces:
            seen.append(["send", r["id"], r["state"], r["message_id"], r["binds_json"]])
    return hashlib.sha256(json.dumps(seen, default=str).encode()).hexdigest()[:12]


def cain_digest_line(item: Item, tz: str) -> str:
    """The waiting line in the digest Cain folds into his morning message: the listing's line, no title at all."""
    return cain_line(item, tz)


def listing(ledger: Ledger, tz: str, *, screen) -> list[dict]:
    """Every proposed request, for Cain (keeper.sh waiting): its id, the change, the calendar, the day and time, why
    it waits, its card's Discord message id when one was posted, and when it was asked. No event title at all.
    Review round 2 of pull request 185: the items and each one's revision come from one read, a single transaction,
    so the revision names exactly the records the status shown was read from. Nothing is written."""
    with ledger.tx() as db:
        return _listing(ledger, tz, screen, db)


def _listing(ledger: Ledger, tz: str, screen, db) -> list[dict]:
    out = []
    today = ledger.now().astimezone(ZoneInfo(tz)).date()
    revisions: dict = {}
    for it in items(ledger, tz, screen=screen, db=db):
        if it.job_id not in revisions:
            revisions[it.job_id] = revision_of(db, it.job_id)
        local = it.asked.astimezone(ZoneInfo(tz))
        out.append({
            "id": it.job_id,
            "change": " and ".join(dict.fromkeys(x.change for x in it.parts)) or "change",
            "when": "; ".join(x.when for x in it.parts if x.when),
            "calendar": " and ".join(dict.fromkeys(x.calendar for x in it.parts if x.calendar)),
            "why": WHY[it.reason],
            "card_message": str(it.message_id) if it.message_id else None,
            "asked": f"{render.date_words(local.date(), today)} at {render.clock_words(local, suffix=True)}",
            "asked_at": iso(it.asked),
            "line": render.plain(cain_line(it, tz)),
            "revision": revisions[it.job_id],
        })
    return out


REFUSED = {
    CARD_UP: "its card is still up with buttons{mid}, so his tap can still come",
    CARD_SENDING: "its card is on its way to him with buttons",
    HELD: "it is held until the post-install check, and comes back on a fresh card after it",
    UNKNOWN: "its records don't say why it waits",
}


def _stamps(db, job_id: str) -> dict:
    row = db.execute("SELECT value FROM meta WHERE key=?", (f"{RUN_TIME_STAMP}{job_id}",)).fetchone()
    try:
        kept = json.loads(row["value"]) if row and row["value"] else {}
    except (ValueError, TypeError):
        kept = {}
    return kept if isinstance(kept, dict) else {}


def _stamp(kept: dict, what: str) -> float | None:
    v = kept.get(what)
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else None


def _run_time_refusal(ledger: Ledger, db, job_id: str, pids: tuple) -> str | None:
    """Review round 1 of pull request 185: why the run time doesn't yet show this request's cards ran out, or None.
    The run time (migrate.heartbeat, summed from the monotonic clock) only ever runs slower than real time, so a
    forward jump of the wall clock, of any size, never makes a live card read as gone here. Evidence missing (a
    request from before this round, say) refuses, and the run time kept now is noted for it, a point at or after
    every approval and send it had, so it can be cleared once the App has run that long."""
    now_rt = migrate.heartbeat(ledger, write=False)
    kept = _stamps(db, job_id)
    marks = ",".join("?" * len(pids))
    approvals = db.execute(f"SELECT nonce, created_at, expires_at, message_id FROM approvals WHERE proposal_id IN ({marks})",
                           pids).fetchall() if pids else []
    nonces = {a["nonce"] for a in approvals}
    sends = [r for r in db.execute("SELECT job_id, binds_json FROM outbox WHERE kind='card'").fetchall()
             if r["job_id"] == job_id or _binds(r) & nonces]
    # An approval sets a card lifetime when it was ever queued on a card (its ever-queued mark, or a send still
    # binding it) or posted (a message id). One with neither sets none only if it was made after this version
    # first ran, when every card send leaves its mark; an older one, whose send history can't be shown, is
    # waited out in full.
    queued = set().union(*(_binds(r) for r in sends)) if sends else set()
    since = _marks_since(db)
    approvals = [a for a in approvals if a["nonce"] in queued or a["message_id"] or _ever_queued(db, a["nonce"])
                 or not _made_since(a["created_at"], since)]
    nonces = {a["nonce"] for a in approvals}
    missing = []
    if approvals or sends:
        lifetime = 0.0
        for a in approvals:
            try:
                lifetime = max(lifetime, (datetime.fromisoformat(a["expires_at"])
                                          - datetime.fromisoformat(a["created_at"])).total_seconds())
            except (ValueError, TypeError):
                return "its card's lifetime doesn't read"
        if any(not (_binds(r) & nonces) for r in sends):
            lifetime = max(lifetime, float(NOTE_CARD_S))
        card = _stamp(kept, "card")
        if card is None:
            missing.append("card")
        elif now_rt - card <= lifetime + migrate.HEARTBEAT_S:
            left = lifetime + migrate.HEARTBEAT_S - (now_rt - card)
            return (f"Harness has run for {_span(now_rt - card)} since its newest card was made or sent, less than "
                    f"that card's lifetime ({_span(lifetime)}), so it may still be live; it can be cleared after "
                    f"about {_span(left)} more of Harness running")
    proposal = _stamp(kept, "proposal")
    if proposal is None:
        missing.append("proposal")
    elif now_rt - proposal < NO_CARD_RUN_S + migrate.HEARTBEAT_S:
        return ("its newest change was asked for less than an hour of Harness running ago, and its card may still "
                "be on the way; it can be cleared once Harness has run an hour since")
    if missing:
        for what in missing:
            ledger.stamp_run_time([job_id], what, db)
        return ("Harness has no record of how long it has run since its newest change or card (a request from "
                "before this was kept), so whether its card ran out can't be told; it counts from now, and it can be "
                "cleared once Harness has run longer than its card's lifetime")
    return None


def _marks_since(db) -> datetime | None:
    row = db.execute("SELECT value FROM meta WHERE key=?", (CARD_MARKS_SINCE,)).fetchone()
    try:
        return datetime.fromisoformat(row["value"]) if row and row["value"] else None
    except (ValueError, TypeError):
        return None


def _ever_queued(db, nonce: str) -> bool:
    return db.execute("SELECT 1 FROM meta WHERE key=?", (CARD_QUEUED + nonce,)).fetchone() is not None


def _made_since(created_at, since: datetime | None) -> bool:
    """Made at or after the ever-queued marks began; False when either time doesn't read."""
    if since is None:
        return False
    try:
        return datetime.fromisoformat(created_at) >= since
    except (ValueError, TypeError):
        return False


def _span(s: float) -> str:
    s = max(0, int(s))
    if s >= 2 * 86400:
        return f"{s // 86400} days"
    if s >= 2 * 3600:
        return f"{s // 3600} hours"
    return f"{max(1, s // 60)} minutes"


def _shared_message(db, job_id: str, pids: tuple) -> tuple[bool, int | None]:
    """Review round 1 of pull request 185: whether a card of this request is also another request's, so taking its
    buttons off (or dropping its send) would touch that one too, and that card's Discord message id when it has one.
    Shared when another request has an approval on the same posted message, or (review round 2) when any outbox card
    row binding one of this request's approvals also binds an approval of another request, whatever its message id
    (posted or not, with one or none)."""
    if not pids:
        return False, None
    marks = ",".join("?" * len(pids))
    row = db.execute(f"SELECT a.message_id FROM approvals a JOIN approvals o ON o.message_id=a.message_id"
                     f" JOIN proposals op ON op.id=o.proposal_id"
                     f" WHERE a.proposal_id IN ({marks}) AND a.message_id IS NOT NULL AND op.job_id<>?"
                     f" LIMIT 1", (*pids, job_id)).fetchone()
    if row is not None:
        return True, int(row["message_id"])
    mine = {r["nonce"] for r in db.execute(f"SELECT nonce FROM approvals WHERE proposal_id IN ({marks})", pids)}
    if not mine:
        return False, None
    for r in db.execute("SELECT message_id, binds_json FROM outbox WHERE kind='card' ORDER BY id").fetchall():
        bound = _binds(r)
        others = bound - mine
        if not (bound & mine) or not others:
            continue
        omarks = ",".join("?" * len(others))
        other = db.execute(f"SELECT 1 FROM approvals a JOIN proposals p ON p.id=a.proposal_id"
                           f" WHERE a.nonce IN ({omarks}) AND p.job_id<>? LIMIT 1",
                           (*sorted(others), job_id)).fetchone()
        if other is not None:
            try:
                return True, int(r["message_id"]) if r["message_id"] else None
            except (TypeError, ValueError):
                return True, None
    return False, None


def expire(ledger: Ledger, tz: str, job_id: str, *, screen, revision: str, by: str = "cain") -> tuple[str, str]:
    """Marks one proposed request expired, on purpose (Cain's keeper.sh waiting expire): only one whose card
    expired or that never got a card. In one transaction, every read through its own handle: the approvals of every
    proposal of that job consumed and their posted cards unbuttoned, every proposal of it still open expired, its
    unfinished card sends dropped, its held marks cleared, and the job expired with a receipt. Nothing else is
    written, and never a calendar. Refused while the clock can't be trusted (review round 2). Review round 1 of pull
    request 185: refused unless `revision` is the request's as the listing showed it (revision_of), until the run
    time shows its cards ran out (_run_time_refusal), and while another request has an approval on one of its
    cards' messages."""
    with ledger.tx() as db:
        job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job is None or job["state"] != "proposed":
            return "refused", "Not expired: no request waiting on his tap has that id. Nothing changed."
        if not revision or revision != revision_of(db, job_id):
            return "refused", ("Not expired: the request changed since the listing it was named from (or no listing "
                               "was named); list again with keeper.sh waiting and name it with its new revision. "
                               "Nothing changed.")
        # Review round 2: never while the clock can't be trusted (migrate.clock_stall: earlier than the newest time the
        # records hold, or not set yet). A clock that jumped ahead makes a live card read as run out; once it comes
        # back, the records stamped while it was ahead hold expire off until the clock is taken as right.
        try:
            stall = migrate.clock_stall(ledger)
        except Exception as e:                          # noqa: BLE001: an unreadable clock check counts as a stall
            log.warning("waiting expire: couldn't check the clock (%s)", type(e).__name__)
            stall = {"why": "the clock couldn't be checked"}
        if stall:
            return "refused", (f"Not expired: the clock can't be trusted yet ({stall.get('why') or 'it moved'}), so "
                               "whether its card ran out can't be told. Nothing changed.")
        try:
            got = classify(ledger, job, tz, screen=screen, db=db)
            props, reason, mid, _ = _read(db, job, ledger.now())
        except Exception as e:                          # noqa: BLE001: can't classify, so refused
            log.warning("waiting expire: couldn't read request %s (%s)", render.short(job_id), type(e).__name__)
            return "refused", "Not expired: its records don't read, so it can't be told apart. Nothing changed."
        # Every item of it must be clearable too, not only the request as a whole.
        blocking = next((it for it in got if it.reason not in CLEARABLE), None)
        if reason in CLEARABLE and blocking is not None:
            reason, mid = blocking.reason, blocking.message_id
        if reason not in CLEARABLE:
            mid_words = f" (Discord message {mid})" if mid else ""
            why = REFUSED.get(reason, REFUSED[UNKNOWN]).format(mid=mid_words)
            return "refused", f"Not expired: {why}. Nothing changed."
        # Review round 1 of pull request 185: the age evidence is the run time, never the wall clock, so no forward
        # jump of any size, and no approval still waiting for its message id, can clear a live card.
        pids = tuple(p["id"] for p in props)
        try:
            late = _run_time_refusal(ledger, db, job_id, pids)
        except Exception as e:                          # noqa: BLE001: no evidence read, so refused
            log.warning("waiting expire: couldn't read the run time (%s)", type(e).__name__)
            late = "Harness's run time couldn't be read"
        if late is not None:
            return "refused", f"Not expired: {late}. The request itself is unchanged."
        shared, shared_mid = _shared_message(db, job_id, pids)
        if shared:
            on = f" (Discord message {shared_mid})" if shared_mid else ""
            return "refused", (f"Not expired: its card{on} is also another request's card, so "
                               "its buttons can't be taken off for this one alone. Nothing changed.")
        # The receipt names every proposal this actually expires (each still proposed), as change, calendar and time.
        local = ZoneInfo(tz)
        today = ledger.now().astimezone(local).date()
        expiring = [p for p in props if p["state"] == "proposed"]
        what = cain_what_words([x for p in expiring for x in _parts(db, p, local, today, screen)])
        now = iso(ledger.now())
        props = tuple(p["id"] for p in props)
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
            {"reason": "expired", "outcome": reason, "by": by, "calendar_write": False, "what": what,
             "whole_request": True, "changes": len(expiring), "revision": revision}, sort_keys=True))
        ledger.event("waiting_expired", {"job": job_id, "why": reason, "by": by}, db=db)
    log.info("waiting request %s marked expired by %s (%s)", render.short(job_id), by, reason)
    return "ok", (f"Marked the whole request expired ({WHY[reason]}), every change of it, with a receipt: "
                  f"{render.plain(what)}. Nothing was written to a calendar.")
