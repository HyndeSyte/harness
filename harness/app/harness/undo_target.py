"""Which change an undo said in words means (calendar_change.undo_by_words).

He says "undo that" to Cain, and Cain names a message of his, or "last". A change made by a tap on a card has no message
behind it, so it is looked for from what he replied to, the message Cain named and the times. Unless exactly one fits,
nothing is undone, and the words say why and what Cain can ask, each change with a number to name it by."""
from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta

from .ledger import iso

SLACK = timedelta(seconds=5)               # Discord's clock beside this one, and a tap still being carried out
UNDER_WAY = ("undoing", "That undo is already under way.")
NONE_LEFT = "There's no change of his left to undo there, so nothing was undone."


@dataclass(frozen=True)
class Asked:
    """His message asking for the undo."""
    id: str = ""                           # its Discord id
    at: datetime | None = None             # when he sent it
    ref_at: datetime | None = None         # when the message Cain names was sent
    reply_at: datetime | None = None       # when the message it replies to was sent
    job: str = ""                          # the request behind the card or message it replies to
    card: bool = False                     # it replies to one of Harness's own cards
    mail: bool = False                     # and that card asked about a date from his mail


def number(row) -> str:
    """A change's number for Cain: far shorter than any Discord id, and always the same."""
    return str(int(hashlib.sha256(row["proposal_id"].encode()).hexdigest()[:8], 16))


def find(cc, ref: str, asked: Asked, chat_id: int | None, ttl: timedelta):
    """(the change's row, "", "") when there is exactly one he can mean, or (None, status, words for Cain)."""
    ledger = cc.ledger
    rows = ledger.db.execute("SELECT * FROM calendar_changes ORDER BY created_at DESC, rowid DESC").fetchall()
    live = [r for r in rows if r["undo_state"] != "undone"]
    opens = [r for r in live if r["undo_state"] == "open"]
    now = ledger.now()

    def made(row) -> datetime:
        return datetime.fromisoformat(row["created_at"])

    def root(job: str) -> str:
        return ledger.get_meta(f"job_parent:{job}") or job

    def message(row) -> int:               # below 0: it came by a card
        return (ledger.job(root(row["job_id"])) or {"message_id": 0})["message_id"]

    def made_by(job: str) -> list:         # Add anyway on that request's card included
        ids, top = cc._family_ids(job), root(job)
        return [r for r in rows if r["job_id"] in ids or root(r["job_id"]) == top]

    def named(own: list):
        got = next((r for r in own if r["undo_state"] not in ("none", "undone")), None)
        if got is None:
            return None, "nothing", NONE_LEFT
        return (got, "", "") if got["undo_state"] == "open" else (None, *UNDER_WAY)

    def unsure(why: str, some: list):
        words = f"Nothing was undone: {why}."
        if some:
            each = " or ".join(f"{cc._undo_words([r])}, from {cc._local(r['created_at'])} (--undo {number(r)})"
                               for r in some)
            words += (f" Ask him in words whether he means {each}. On his yes, hand over that --undo with his answer's "
                      "id as --message; the number is for you, not him.")
        return None, "nothing", words

    def newer(since: datetime, until: datetime) -> str:
        """What he may mean that no undo in words reaches: a date told from his mail, or a tap still being done."""
        told = ledger.db.execute(
            "SELECT d.what, c.created_at FROM choices c JOIN mail_dates d ON c.target IN (d.batch, d.told_batch)"
            " WHERE c.kind='mail_dates_undo' AND d.state IN ('live','fam_live')").fetchall()
        what = "; ".join(dict.fromkeys(r["what"] for r in told if since <= made(r) <= until))
        if what:
            return f"\u201c{what}\u201d went on from his mail since, and only the Undo button on that message takes it off"
        waits = ledger.db.execute(
            "SELECT 1 FROM mail_dates WHERE state IN ('to_family','fam_add') UNION ALL SELECT 1 FROM proposals p WHERE"
            " p.effect_type='calendar_change' AND p.state IN ('approved','auto_approved') AND p.created_at>? AND NOT"
            " EXISTS (SELECT 1 FROM calendar_changes x WHERE x.proposal_id=p.id)", (iso(since),)).fetchone()
        return "a change he approved is still being done" if waits else ""

    def old(row) -> bool:
        return now - made(row) > ttl

    def by_card(since: datetime | None):
        until = (asked.at or now) + SLACK
        since = (since or until) - SLACK
        got = [r for r in live if since <= made(r) <= until and message(r) < 0]
        why = newer(since, until)
        if why:
            return unsure(why, [r for r in got if r in opens])
        if len(got) == 1 and got[0]["undo_state"] != "none" and not old(got[0]):
            return named(got)
        if not got:
            return unsure("no change came from that message, or from a card he tapped after it", opens[:1])
        return unsure("more than one change came from cards after that message" if len(got) > 1 else
                      "the change from the card after that message can't be undone from here",
                      [r for r in got if r in opens])

    if ref != "last" and not ref.isdigit():
        return None, "nothing", NONE_LEFT
    if len(ref) <= 10:
        got = [r for r in rows if number(r) == ref]
        if got:
            return named(got)
    if asked.job and made_by(asked.job):   # what he replied to says it better than the id Cain picked
        return named(made_by(asked.job))
    other = ref not in ("last", asked.id)  # the undo message's own id says no more than "last"
    if other:
        job = ledger.db.execute("SELECT id FROM jobs WHERE message_id=? AND (? IS NULL OR chat_id=?)",
                                (int(ref), chat_id, chat_id)).fetchone()
        if job is not None:
            own = made_by(job["id"])
            return named(own) if own else unsure("what he asked in that message changed nothing", opens[:1])
    if asked.card and not asked.mail:
        return unsure("the card he replied to changed nothing", opens[:1])
    if asked.card or other:
        return by_card(asked.reply_at if asked.card else asked.ref_at)

    # "last": the newest change, unless something newer could be what he means.
    until = min(asked.at or now, asked.reply_at or now) + SLACK
    pick = next((r for r in live if r["undo_state"] != "none"), None)
    if pick is not None and pick["undo_state"] != "open":
        return None, *UNDER_WAY
    why = newer(made(pick) if pick is not None else now - ttl, until)
    if why:
        return unsure(why, opens[:1])
    if pick is None:
        return None, "nothing", NONE_LEFT
    before = next((i for i, r in enumerate(opens) if made(r) <= until and str(message(r)) != asked.id), len(opens))
    if before:
        return unsure("the newest change came after he asked, or after what he replied to", opens[:before + 1])
    asked_since = ledger.db.execute(       # a change he asked for since, with nothing to show for it
        "SELECT j.id FROM jobs j JOIN meta m ON m.key='job_change:'||j.id WHERE j.message_id>0 AND j.message_id<?"
        " AND j.created_at>?", (int(asked.id or 2 ** 63 - 1), pick["created_at"])).fetchall()
    if next(r for r in live if made(r) <= until) is not pick or any(not made_by(j["id"]) for j in asked_since):
        return unsure("what he asked for last changed nothing, or isn't done yet", [pick])
    if old(pick):
        return unsure("his newest change still open is over a week old", [pick])
    return pick, "", ""
