"""Which change an undo said in words means (calendar_change.undo_by_words).

One rule, in find: an undo runs only when exactly one live change fits what he pointed at. He points with the card or
message he replies to; Cain with a change's number, a message id, or "last". Every kind of change counts (_changes), also
those no undo in words reaches, so a newer one is never passed over. Anything else undoes nothing: the words say why and
offer what Cain can ask about, each with its number. Nothing here picks among several."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timedelta

from . import render

SLACK = timedelta(seconds=5)               # Discord's clock beside this one
RUN_OFF_WORDS = "I left one school run off your calendar"      # how the sync's line starts (sync_plan.py, run_off)
JUST_UNDONE = "the last thing done was an undo, and nothing has changed since"
UNDER_WAY = ("undoing", "That undo is already under way.")
NONE_LEFT = "There's no change of his left to undo there, so nothing was undone."
RUNNING = ("requested", "undoing", "settling")
SPENT = ("refused", "stale", "changed", "absent", "fence_refused")     # ended with nothing written, when no undo is kept


@dataclass(frozen=True)
class Asked:
    """His message asking for the undo."""
    id: str = ""                           # its Discord id
    at: datetime | None = None             # when he sent it
    ref_at: datetime | None = None         # when the message Cain names was sent
    reply_at: datetime | None = None       # when the message it replies to was sent
    card: bool = False                     # it replies to one of Harness's own cards
    jobs: tuple = ()                       # the requests that card, or that message of his, stands for
    why: str = "the card he replied to changed nothing"


@dataclass(frozen=True)
class Change:
    """A change of any kind. `row` is None when no undo in words reaches it, and `note` says why."""
    at: datetime
    row: object = None
    note: str = ""


def number(row) -> str:
    """A change's number for Cain: at most 10 digits, so never a Discord id, and always the same."""
    return str(int(hashlib.sha256(row["proposal_id"].encode()).hexdigest()[:8], 16))


def _root(ledger, job: str) -> str:
    return ledger.get_meta(f"job_parent:{job}") or job


def _undo_times(db, rows: list) -> dict:
    """When each change's undo was asked for: his words, or his tap. Never updated_at alone: later reads of a change
    not confirmed yet (calendar_change._follow_up, _watch, _undo_not_yet) and a restart save the row again."""
    asked = [(json.loads(e["detail"]).get("proposal"), e["at"]) for e in db.execute(
        "SELECT detail, at FROM events WHERE kind='calendar_change_undo_by_words'").fetchall()]
    asked += [(pid, c["consumed_at"]) for c in db.execute("SELECT target, consumed_at FROM choices WHERE"
              " kind='calendar_change_undo' AND consumed_at IS NOT NULL").fetchall() for pid in c["target"].split()]
    at: dict = {}
    for pid, when in asked:
        at[pid] = max(when, at.get(pid, ""))
    for r in rows:                               # neither: taken off by itself after his Decline
        at.setdefault(r["proposal_id"], json.loads(r["settle_json"] or "{}").get("undone_at") or r["updated_at"])
    return at


def _changes(ledger, rows: list, until: datetime) -> list[Change]:
    """Every live change he may mean, newest first."""
    db, when = ledger.db, datetime.fromisoformat
    undo_at = _undo_times(db, rows)
    # An undo still running counts from when he asked for it, so nothing older passes for the newest meanwhile.
    out = [Change(when(undo_at[r["proposal_id"]] if r["undo_state"] in RUNNING else r["created_at"]), r,
                  "" if r["undo_state"] != "none" else
                  "his last change there changed nothing" if _spent(r) else
                  "the newest change isn't done yet, or can't be undone from here")
           for r in rows if r["undo_state"] != "undone"]
    # A request whose change never got as far as a row (turned down, or waiting for his answer).
    tops = {_root(ledger, r["job_id"]) for r in rows} | {r["job_id"] for r in rows}
    out += [Change(when(j["created_at"]), None, "what he asked for last changed nothing, or isn't done yet")
            for j in db.execute("SELECT j.id, j.created_at FROM jobs j JOIN meta m ON m.key='job_change:'||j.id"
                                " WHERE j.message_id>0").fetchall()
            if j["id"] not in tops and _root(ledger, j["id"]) not in tops]
    # A correction that ended so: its message has a change, but none since. One still on its way makes the undo wait
    # (controller._undo_waits).
    last = {_root(ledger, r["job_id"]): r["created_at"] for r in reversed(rows)}
    out += [Change(when(j["created_at"]), None, "his last correction changed nothing, or isn't done yet")
            for j in db.execute("SELECT j.id, j.created_at FROM jobs j JOIN meta m ON m.key='job_asked:'||j.id"
                                " WHERE j.message_id<0 AND j.state NOT IN ('received','running')").fetchall()
            if last.get(_root(ledger, j["id"]), "") < j["created_at"]]
    out += [Change(when(d["at"]), None, f"\u201c{d['what']}\u201d went on from his mail, and only the Undo button on "
                                        "that message takes it off") for d in db.execute(
        "SELECT d.what, c.created_at AS at FROM choices c JOIN mail_dates d ON c.target IN (d.batch, d.told_batch)"
        " WHERE c.kind='mail_dates_undo' AND d.state IN ('live','fam_live')").fetchall()]
    out += [Change(when(e["at"]), None, "an invitation update from his mail was applied, and only its organizer can "
                                        "take that back") for e in db.execute(
        "SELECT at FROM events WHERE kind='imip_done'").fetchall()]
    out += [Change(until, None, "a change he approved is still being done") for _ in db.execute(
        "SELECT key FROM mail_dates WHERE state IN ('to_family','fam_add') UNION ALL SELECT p.id FROM proposals p"
        " LEFT JOIN calendar_changes x ON x.proposal_id=p.id WHERE p.effect_type='calendar_change' AND"
        " p.state IN ('approved','auto_approved') AND x.proposal_id IS NULL").fetchall()]
    # A copy or block the sync writes is no change of his, and he is never told of one: it follows its event.
    # The one line it sends about a block of its own is a school run left off, and "undo that" may answer that line.
    out += [Change(when(x["sent_at"]), None, f"Harness told him since: \u201c{' '.join(render.plain(x['text']).split())}"
                                             "\u201d Its school runs follow the calendar, so that has no undo") for x in
            db.execute("SELECT text, sent_at FROM outbox WHERE kind='notice' AND state='sent' AND text LIKE ?||'%'",
                       (RUN_OFF_WORDS,)).fetchall() if when(x["sent_at"]) <= until]
    # Right after an undo, "undo that" is most likely about that undo, or said twice: never the next older change.
    back = [undo_at[r["proposal_id"]] for r in rows if r["undo_state"] == "undone"] + [c["consumed_at"] for c in db.execute(
        "SELECT consumed_at FROM choices WHERE kind='mail_dates_undo' AND consumed_at IS NOT NULL").fetchall()]
    if out and back and all(c.at <= when(max(back)) for c in out):
        out.append(Change(min(when(max(back)), until), None, JUST_UNDONE))
    return sorted(out, key=lambda c: (c.at, c.row is None), reverse=True)


def _spent(row) -> bool:
    return row["undo_state"] == "none" and row["state"] in SPENT and row["undo_json"] in ("", "[]")


def find(cc, ref: str, asked: Asked, chat_id: int | None, ttl: timedelta):
    """(the change's row, "", "") when exactly one fits, or (None, status, words for Cain)."""
    ledger, now = cc.ledger, cc.ledger.now()
    rows = ledger.db.execute("SELECT * FROM calendar_changes ORDER BY created_at DESC, rowid DESC").fetchall()
    until = (asked.at or now) + SLACK
    every = _changes(ledger, rows, until)
    opens = [c for c in every if c.row is not None and c.row["undo_state"] == "open"]
    is_number = ref.isdigit() and len(ref) <= 10

    def after_he_asked(c: Change) -> bool:       # or made from the undo message itself
        job = ledger.job(_root(ledger, c.row["job_id"])) if c.row is not None else None
        return c.at > until or (job is not None and str(job["message_id"]) == asked.id)

    # What he, and Cain, pointed at by name: each a set of changes, and what to say when it is empty.
    named: list[tuple[list, str]] = []
    since = None
    if is_number:
        named.append(([r for r in rows if number(r) == ref], "no change has that number"))
    elif ref not in ("last", asked.id):
        job = ledger.db.execute("SELECT id FROM jobs WHERE message_id=? AND (? IS NULL OR chat_id=?)",
                                (int(ref), chat_id, chat_id)).fetchone() if ref.isdigit() else None
        since = asked.ref_at
        if job is not None or since is None:
            named.append((_of_message(cc, rows, job["id"]) if job is not None else [],
                          "what he asked in that message changed nothing"))
    if asked.card:                               # a receipt is that change and no other, never its message's others
        named.append(([r for r in rows if r["job_id"] in asked.jobs], asked.why))
    elif asked.jobs and not is_number:
        named.append((_of_message(cc, rows, asked.jobs[0]), "what he asked in the message he replied to changed nothing"))

    if named:
        ids = set.intersection(*({r["proposal_id"] for r in own} for own, _ in named))
        why = next((why for own, why in named if not own), "what he replied to and what was named aren't the same change")
        if ids and all(r["undo_state"] == "undone" or _spent(r) for r in rows if r["proposal_id"] in ids):
            return None, "nothing", NONE_LEFT
        fits = [c for c in every if c.row is not None and c.row["proposal_id"] in ids and not _spent(c.row)]
    elif since is not None:
        why, fits = "no change came after that message", [c for c in every if c.at >= since - SLACK]
    else:                                        # "last": the newest of every kind, with any that came after he asked
        why = ""
        end = min(until, (asked.reply_at or now) + SLACK)
        late = [c for c in every if c.at > end or after_he_asked(c)]
        fits = late + [c for c in every if c not in late][:1]
        if not fits:
            return None, "nothing", NONE_LEFT

    # The one rule.
    one = fits[0] if len(fits) == 1 else None
    if len(fits) > 1:
        why = "; ".join(dict.fromkeys(["more than one change fits what he said"] + [c.note for c in fits if c.note]))
    elif one is not None and one.note:
        why = one.note
    elif one is not None and one.row["undo_state"] != "open":
        return None, *UNDER_WAY
    elif one is not None and not is_number and after_he_asked(one):
        why = "that change came after he asked"
    elif one is not None and not named and now - one.at > ttl:
        why = "his newest change still open is over a week old"
    elif one is not None:
        return one.row, "", ""
    words = f"Nothing was undone: {why}."
    offer = [c.row for c in fits if c in opens] or \
        [c.row for c in opens[:3 if any(c.note == JUST_UNDONE for c in fits) else 1]]
    if offer:
        each = " or ".join(f"{cc._undo_left(r)}, from {cc._local(r['created_at'])} (--undo {number(r)})" for r in offer)
        words += (f" Ask him in words whether he means {each}. On his yes, hand over that --undo with his answer's id as "
                  "--message; the number is for you, not him. If the message you just handed over already names one of "
                  "them, don't ask: hand over that --undo with the same --message.")
    return None, "nothing", words


def _of_message(cc, rows: list, job: str) -> list:
    """The changes made from one message of his, Add anyway on its card included."""
    ids, top = cc._family_ids(job), _root(cc.ledger, job)
    return [r for r in rows if r["job_id"] in ids or _root(cc.ledger, r["job_id"]) == top]
