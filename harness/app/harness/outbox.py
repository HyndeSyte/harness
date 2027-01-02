"""Delivering what the controller decided to say.

Everything he receives goes through the outbox: written in the same
transaction as the job state it reports, then sent here, in order, with
retries. Cards and choice buttons are bound to the message id the chat
returns -- after the send, never before -- so a button can only ever
match the exact message it was sent on. If the process dies between the
send and the bind, the buttons simply never work (fail closed) and the
offer expires; nothing is ever approved by accident.
"""
from __future__ import annotations

import html
import json
import logging
import re
import sqlite3
import time
import uuid
from datetime import datetime, timedelta
from typing import Callable
from zoneinfo import ZoneInfo

from . import approvals, choices, outward, render
from .cain_relay import SEND_DEADLINE_S
from .scrub import scrub as scrubbed   # twenty-sixth round: exception text, scrubbed
from .chat import ChatError
from .ledger import Ledger, LedgerError, iso

log = logging.getLogger("harness.outbox")

SPACING_S = 1.1        # about one message per second
DELAYED_AFTER_S = 600  # a reply this late says so
# Cain's link remembers each operation 8 days (link/auth.ts KEEP_MS), so a row is never retried
# past 7: a retry it had forgotten could be taken for a new message (C1 code review, C1-8).
MAX_AGE_S = 7 * 24 * 3600
# #117's successor: a plain line marked as being sent ("sending") that hears no outcome within this long, or one
# found so at start, goes back to owed and is sent again (Outbox._lapse).
LEASE_S = 300
# Round 1 of the successor's review: a send to the link gives up (and is aborted) well inside the lease, so a send in
# flight is never still running when its lease is taken back; the margin covers the plain retry after a markup error.
assert 2 * SEND_DEADLINE_S + 60 <= LEASE_S


def _backoff(attempts: int) -> float:
    return min(600.0, 5.0 * (2 ** max(0, min(attempts, 12) - 1)))


def _plain(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", text))


# Eighteenth round: Cain's link refuses a card that tells him to use a button it doesn't carry, with this reason
# (cain/rootfs/opt/cain/link/core.ts): `the card names "Go ahead", which it doesn't carry`.
_LINK_REFUSED = re.compile(r"the card names (.+), which it doesn't carry")

END_TRIES = 4      # sends held back by the database alone; then it goes without his site's part
GONE, BARE = "gone", "bare"    # a send with that part may have arrived; it was given up, so it goes without
NEVER_LEFT = ("ConnectionRefusedError", "gaierror", "no bot token set")       # the link's own words for a send that can't have


def refused_labels(e: ChatError) -> list[str]:
    """The button labels a link refusal names, or [] when the error isn't that refusal."""
    if getattr(e, "code", 0) != 400:
        return []
    m = _LINK_REFUSED.search(e.description or "")
    return re.findall(r'"([^"]{1,60})"', m.group(1)) if m else []


# Nineteenth round: the link's own imperative patterns, mirrored exactly from cain/rootfs/opt/cain/gate/rules.ts
# (Q, IMPERATIVE_BEFORE, IMPERATIVE_AFTER; tests/test_outbox_round19.py compares the sources and runs the shared
# cases in tests/imperative_cases.json, which cain/tests/imperative-cases.test.ts runs through the link's own code).
# A label is told to be used when the words right before it are "tap", "press", "click" or "hit" (or their -ing
# forms, "on" and "the" allowed between), or the word right after it is "button"; quotes or bold markup around it.
Q = "[\"\u201c\u201d'\u2018\u2019*_]*"
IMPERATIVE_BEFORE = re.compile(r"(?<![A-Za-z])(?:tap|tapping|press|pressing|click|clicking|hit|hitting)\s+(?:on\s+)?"
                               r"(?:the\s+)?" + Q + r"$", re.I)
IMPERATIVE_AFTER = re.compile(r"^" + Q + r"\s+buttons?(?![A-Za-z])", re.I)


def imperative(text: str, at: int, end: int) -> bool:
    """The link's imperative(): whether the label at text[at:end] is told to be used."""
    t = str(text or "")
    return bool(IMPERATIVE_BEFORE.search(t[:at]) or IMPERATIVE_AFTER.search(t[end:]))


def tells_to_use(text: str, label: str) -> bool:
    """Whether `text` (plain words) tells him to use the button `label`: an occurrence of the label, as a whole
    word, in an imperative position (imperative)."""
    for m in re.finditer(r"(?<![A-Za-z0-9])" + re.escape(label) + r"(?![A-Za-z0-9])", text or ""):
        if imperative(text, m.start(), m.end()):
            return True
    return False


# Twentieth round: the link's own label finder too, mirrored from cain/rootfs/opt/cain/gate/rules.ts (VERB,
# STATIC_LABELS, WITH_LABELS, named() and the button part of check(), with hidden()), so the outbox strips exactly
# what the link refuses: the wider verb list (choose, pick, select), a label after a line break ("Tap" at a line's
# end, the label on the next), quoted and bold labels, and every label the link knows, not only the ones a refusal
# named. tests/test_outbox_round20.py compares these with the link's source, and both suites run the shared cases
# in tests/imperative_cases.json.
VERB = "(?:[Tt]ap|[Tt]apping|[Pp]ress|[Pp]ressing|[Hh]it|[Cc]lick|[Cc]hoose|[Pp]ick|[Ss]elect)"
STATIC_LABELS = (
    "Ship", "Not now", "Stop", "Turn back on", "Start", "Open connector settings", "Do it", "I'll do it", "Drop it",
    "Approve", "Decline", "Undo", "Undo both", "Undo these", "Use new", "Keep old", "Not mine", "Wrong time",
    "Not this time", "Yes", "No", "Depends", "All of it", "Part of it", "Skip", "Keep rule", "Drop rule",
    "Turn on", "None wrong: stop checking", "Something was off: keep checking", "Do it now",
)
WITH_LABELS = (
    "Undo", "Undo both", "Undo these", "Not mine", "Wrong time", "Not this time", "Turn back on", "Not now",
    "Use new", "Keep old", "Keep rule", "Drop rule", "All of it", "Part of it", "None wrong: stop checking",
    "Something was off: keep checking", "Open connector settings",
)
HIDE = "\u0000"


def hidden(text: str) -> str:
    """The link's hidden(text): link targets, code and bare links covered in place (same length, new lines kept)."""
    t = list(text)

    def cover(a: int, b: int) -> None:
        for i in range(a, b):
            if t[i] != "\n":
                t[i] = HIDE
    for m in re.finditer(r"\]\([^)\s]*\)", text):
        cover(m.start() + 1, m.end())
    for pat in (r"```[\s\S]*?```", r"`[^`\n]+`", r"<?https?://[^\s<>()]+>?"):
        for m in re.finditer(pat, text):
            cover(m.start(), m.end())
    return "".join(t)


def named(seen: str, label: str) -> list[tuple[int, int, int, int]]:
    """The link's named(seen, label): each place the label is named as a button, as (match start, match end,
    label start, label end), the first form to find a label's start keeping it."""
    lab = re.escape(label)
    forms = [
        re.compile(r"(?<![A-Za-z])" + VERB + r"\s+(?:(?:on\s+)?the\s+|on\s+)?" + Q + "(" + lab + ")" + Q
                   + r"(?![A-Za-z0-9])"),
        re.compile(r"(?<![A-Za-z0-9])" + Q + "(" + lab + ")" + Q + r"\s+[Bb]uttons?\b"),
    ]
    if label in WITH_LABELS:
        forms.append(re.compile(r"(?<![A-Za-z])[Ww]ith\s+(?:the\s+)?" + Q + "(" + lab + ")" + Q
                                + r"(?![A-Za-z0-9])"))
    out, starts = [], set()
    for rx in forms:
        for m in rx.finditer(seen):
            if m.start(1) not in starts:
                starts.add(m.start(1))
                out.append((m.start(), m.end(), m.start(1), m.end(1)))
    return out


def refused_spans(text: str, carried, known=()) -> list[tuple[int, int, str]]:
    """What the link refuses a specialist's card for (core.ts addCard with check()'s button rule): every known label
    (STATIC_LABELS and `known`, longest first, spans never overlapping) named as a button the card doesn't carry
    (`carried`), in an imperative position. Each as (start, end, label), start..end covering the verb (or "button")
    and the label."""
    t = str(text or "")
    seen = hidden(t)
    has = {str(x) for x in carried or ()}
    labels = sorted({str(x).strip() for x in (*STATIC_LABELS, *(known or ())) if str(x).strip()},
                    key=lambda x: -len(x))
    taken: list[tuple[int, int]] = []
    out = []
    for label in labels:
        for a, b, at, end in named(seen, label):
            if any(x < end and at < y for x, y in taken):
                continue
            taken.append((at, end))
            if label in has:
                continue
            if imperative(t, at, end):
                out.append((min(a, at), max(b, end), label))
    return sorted(out)


# A sentence ends at ".", "!" or "?", a closing bold or italic tag after it kept with it (twentieth round: "<b>Done.</b>
# Tap ..." is two sentences, so a head in bold isn't lost with the sentence after it).
SENTENCE_END = re.compile(r"(?<=[.!?])\s+|(?<=[.!?]</b>)\s+|(?<=[.!?]</i>)\s+")


def strip_button_words(text: str, labels: list[str], carried=()) -> str:
    """The card's text with every sentence the link would refuse it for taken out (refused_spans, read across line
    breaks, against every label the link knows and the refusal's own `labels`), keeping its lines, so what's left
    says what happened without pointing at a button that isn't there. A sentence that merely holds the words ("we'll
    go ahead with it", "undo this later") stays."""
    segs: list[tuple[int, str]] = []            # (line number, sentence), in order
    lines = text.split("\n")
    for n, line in enumerate(lines):
        for x in SENTENCE_END.split(line):
            segs.append((n, x))
    plain, spans = "", []
    for i, (n, x) in enumerate(segs):
        if i:
            plain += "\n" if segs[i - 1][0] != n else " "
        a = len(plain)
        plain += _plain(x)
        spans.append((a, len(plain)))
    hits = refused_spans(plain, carried, known=labels)
    drop = {i for i, (a, b) in enumerate(spans) for x, y, _ in hits if x < max(b, a + 1) and a < y}
    out = []
    for n, line in enumerate(lines):
        keep = [x for i, (ln, x) in enumerate(segs) if ln == n and i not in drop]
        if keep or not line.strip():
            out.append(" ".join(keep))
    return "\n".join(out).strip()


def _head(text: str) -> str:
    """A card's first line, its required fact: what it's about (its bold head, or its first sentence)."""
    first = next((x for x in (text or "").split("\n") if x.strip()), "")
    return _plain(SENTENCE_END.split(first)[0]).strip()


def _note(rec, key: str, state: str, ref=None) -> None:
    """One line in the outward record that can never raise in place of, or mask, what the send itself did."""
    try:
        rec.note(key, state, "message", ref)
    except Exception as e:                   # noqa: BLE001: the record is never why a send fails
        log.error("the outward record couldn't note a send (%s)", type(e).__name__)


class Outbox:
    def __init__(self, ledger: Ledger, api, *, sleep: Callable[[float], None] = time.sleep,
                 tz: str = "America/New_York"):
        self.ledger = ledger
        self.api = api
        self.sleep = sleep
        self.tz = ZoneInfo(tz)
        self._started = False            # the first flush after a start takes back every in-flight mark (_lapse)
        # Round 1 of the successor's review: a lease's age is read from this process's monotonic clock for a mark it
        # made (attempt token -> when), so a wall clock step can't lapse a live send or keep a dead one; a mark from
        # another run is taken back at the start anyway, and one with no reading here falls back to the ledger's time.
        self._inflight: dict[str, float] = {}
        # message -> [END_TRIES used, GONE or BARE or ""]: kept with its row's own retry (_failed), so also over a restart
        self._unanswered: dict[int, list] = {}
        self._pointers, self._unpointed = True, ""   # whether his site may be owed a pointer (_point), and why one waits
        self.record = None               # 0.29.0: the outward record (outward.py), set at the start; None: none kept

    # Twentieth round: the fixed card for a refusal: fixed words only, no quoted message and nothing the model or a
    # calendar wrote, checked in tests against every label the link knows (refused_spans), so it can't be refused.
    TEMPLATE_HEAD = "<b>An update from Harness</b>, written {when}."
    TEMPLATE_BODY = "Harness has an update on this; its full words couldn't be shown here."
    TEMPLATE_JOB = "It's about a message of yours."

    # Twenty-first round: what happened, in one of a few pre-vetted phrases chosen by the card's outcome (an enum,
    # Ledger.OUTCOMES, set when it was queued), never its own words. Each is in tests/imperative_cases.json, which
    # both suites check against the link's filter.
    TEMPLATE_OUTCOMES = {"done": "What it was about is done.",
                         "not_done": "What it was about isn't done.",
                         "unverified": "Harness couldn't verify how it went."}

    def _outcome(self, row) -> str:
        try:
            got = self.ledger.get_meta(f"outbox_outcome:{row['id']}")
        except Exception:                       # noqa: BLE001: no outcome read: the template says none
            return ""
        return self.TEMPLATE_OUTCOMES.get(got or "", "")

    def _template(self, row) -> str:
        """Twentieth round: the fixed card posted when a refused card's stripped words would lose its head, leave
        nothing, or are refused again: when it was written, whether it's about a message of his, and that its full
        words couldn't be shown, all fixed text. The card keeps its own buttons. Twenty-first round: with what
        happened (TEMPLATE_OUTCOMES) when the card carries an outcome; each use is logged and recorded."""
        when = datetime.fromisoformat(row["created_at"]).astimezone(self.tz).strftime("%a %-I:%M %p")
        outcome = self._outcome(row)
        log.warning("a card went as the fixed template (outcome: %s)", outcome and "given" or "none")
        if not self.ledger.fenced:
            try:
                self.ledger.event("outbox_template", {"outbox": row["id"], "outcome": bool(outcome)})
            except Exception:                   # noqa: BLE001: the card still goes
                pass
        return "\n".join(x for x in (self.TEMPLATE_HEAD.format(when=when),
                                      self.TEMPLATE_JOB if row["job_id"] else "", outcome,
                                      self.TEMPLATE_BODY) if x)

    def flush(self, *, limit: int = 20) -> int:
        """Send what is due. Returns how many were delivered."""
        self._lapse(everything=not self._started)
        self._started = True
        self._point()
        sent = 0
        for row in self.ledger.due_outbox()[:limit]:
            if sent:
                self.sleep(SPACING_S)
            if self._send(row):
                sent += 1
        self.tell_unshown()
        # Round 2 of #117's review: a plain line still owed, or refused for good, goes now, oldest first, once a send
        # to his chat has worked again or he has written since (owed_lines).
        for row in self.owed_lines():
            if sent:
                self.sleep(SPACING_S)
            if self._send(row):
                sent += 1
        return sent

    # 0.24.7 (#115 follow-up): the one plain line he gets when a card posted under his words can never go.
    UNSHOWN = "The change you asked for couldn't be shown with your words, so nothing was changed. It's kept for " \
              "Cain to bring back: {line}"
    # #117's successor: the same line for a request whose time ran out before it could be shown: it isn't kept, but
    # he is still told, naming the change the same way.
    EXPIRED = "The change you asked for ran out before it could be shown with your words, so nothing was changed: " \
              "{line}"
    # Round 1 of the successor's review: the same lines when his words were given up part way (_resend's cap), some
    # parts of them already posted above.
    PARTIAL = "Your message above is incomplete: not all of it could be shown, so no approval card will follow and " \
              "nothing was changed. It's kept for Cain to bring back: {line}"
    PARTIAL_EXPIRED = "Your message above is incomplete: not all of it could be shown before it ran out, so no " \
                      "approval card will follow and nothing was changed: {line}"

    def tell_unshown(self) -> int:
        """0.24.7 (#115 follow-up): a card posted under his whole words (runner._offer_card) that is dead for good,
        its own or because a part of his words is (_lead), is never posted, so his request would vanish. Instead
        he gets one plain line, with no buttons, naming the change (the card's change line), and the proposal is
        left unapproved and marked (`calendar_change_unshown:<proposal>`, an event, and a count on /health) so
        Cain can bring it back. Read from the records each flush, so a restart between the card's death and this
        still tells him, and only once (`outbox_unshown:<card row>`, and the line's once-key). How many told."""
        if self.ledger.fenced:
            return 0                         # the fence takes no write; the next unfenced flush tells him
        rows = self.ledger.db.execute(
            "SELECT o.* FROM outbox o JOIN meta a ON a.key = 'outbox_after:' || o.id"
            " WHERE o.state='dead' AND o.kind='card'"
            " AND NOT EXISTS (SELECT 1 FROM meta t WHERE t.key = 'outbox_unshown:' || o.id) ORDER BY o.id").fetchall()
        told = 0
        for row in rows:
            try:
                told += self._unshown(row)
            except Exception as e:           # noqa: BLE001: tried again at the next flush
                log.warning("couldn't tell him about card %s that can't be shown: %s", row["id"], type(e).__name__)
        return told

    def _unshown(self, row) -> int:
        pid = None
        for b in json.loads(row["binds_json"]) if row["binds_json"] else []:
            if b.get("type") == "approval":
                got = self.ledger.db.execute("SELECT proposal_id FROM approvals WHERE nonce=?",
                                             (b.get("nonce"),)).fetchone()
                pid = got["proposal_id"] if got else pid
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"outbox_unshown:{row['id']}", pid or "", db)
            state = db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone() if pid else None
            if state is None or state["state"] not in ("proposed", "expired"):
                # Replaced by a newer card (its buttons taken off), approved or declined: nothing of his vanished.
                # #117's successor: one that ran out is still told (EXPIRED), never silently lost.
                self.ledger.event("card_unshown", {"outbox": row["id"], "told": False}, db=db)
                return 0
            # Round 1 of the successor's review: when his words were given up after too many rounds of sending again
            # (_resend) while some of their parts are already posted, the line says those parts are incomplete and no
            # card with Approve follows them.
            partial = self._partial(row, db)
            # A plain reply with no buttons, not the alert path his words took (which may be what refused them); it
            # reaches Cain like any card, so he sees it too. Round 1 of #117's review: queued in this same
            # transaction as the mark, under an operation key at the link made from the proposal alone
            # (`unshown-<proposal>`), so a restart at any step tells him exactly once.
            nid = self.ledger.enqueue(chat_id=row["chat_id"], kind="reply",
                                      text=self._line_text(pid, expired=state["state"] == "expired",
                                                           partial=partial),
                                      job_id=row["job_id"], db=db, once=f"unshown:{pid}")
            self.ledger.set_meta(f"outbox_op:{nid}", f"unshown-{pid}", db)
            self.ledger.set_meta(f"outbox_notice:{nid}", pid, db)
            mark = {"at": iso(self.ledger.now()), "outbox": row["id"], "notice": "owed", "notice_row": nid}
            if partial:
                mark["partial"] = True
            self.ledger.set_meta(f"calendar_change_unshown:{pid}", json.dumps(mark), db)
            self.ledger.event("proposal_unshown", {"proposal": pid, "outbox": row["id"]}, db=db)
        log.warning("card %s can't be shown with his words: he's told, and its proposal is kept for Cain", row["id"])
        return 1

    def _partial(self, card, db) -> bool:
        """Whether a dead card's words were given up at the cap on rounds of sending again (`outbox_capped:<part>`)
        with some part of them already confirmed posted."""
        raw = self.ledger.get_meta(f"outbox_after:{card['id']}")
        try:
            ids = [int(x) for x in json.loads(raw)] if raw else []
        except (TypeError, ValueError):
            return False
        if not ids:
            return False
        marks = ",".join("?" * len(ids))
        capped = db.execute(f"SELECT 1 FROM meta WHERE key IN ({marks})",
                            [f"outbox_capped:{i}" for i in ids]).fetchone()
        posted = db.execute(f"SELECT 1 FROM outbox WHERE id IN ({marks}) AND state='sent' AND message_id IS NOT NULL",
                            ids).fetchone()
        return capped is not None and posted is not None

    def _line_text(self, pid: str, *, expired: bool, partial: bool | None = None) -> str:
        """The plain line's words: unshown or ran out, and (round 1 of the successor's review) for words given up part
        way, that the parts above are incomplete and no card with Approve follows. `partial` read from the mark when
        not given."""
        if partial is None:
            try:
                mark = json.loads(self.ledger.get_meta(f"calendar_change_unshown:{pid}") or "{}")
            except ValueError:
                mark = {}
            partial = isinstance(mark, dict) and bool(mark.get("partial"))
        if partial:
            words = self.PARTIAL_EXPIRED if expired else self.PARTIAL
        else:
            words = self.EXPIRED if expired else self.UNSHOWN
        return render.fit(words.format(line=self._change_line(pid)))

    def _change_line(self, pid: str) -> str:
        """The change a plain line names: the card's change line."""
        raw = self.ledger.get_meta(f"calendar_change_summary:{pid}") or \
            self.ledger.get_meta(f"calendar_change_lines:{pid}")
        try:
            lines = [str(x) for x in json.loads(raw)] if raw else []
        except ValueError:
            lines = []
        return render.clip("; ".join(x for x in lines if x) or "a calendar change", render.CARD_LINE_MAX)

    # Round 1 of #117's review: what became of the plain line he is owed (_unshown), kept apart from the mark itself:
    # "owed" until it goes, then "delivered"; "dropped" when the proposal stopped being current before it went (no
    # line then); "failed" when it was refused for good or aged out, which /health and the status page show as
    # owner_unreachable, apart from the unshown count.
    def _notice(self, row, state: str, db, *, attempt: str | None = None, token: str | None = None,
                flags: dict | None = None) -> bool:
        """Round 1 of the successor's review: `token`, the fresh attempt token of a "sending" mark; `attempt`, the
        token of the send an outcome belongs to. An outcome is a compare-and-set on it: one whose attempt no longer
        holds the mark (its lease was taken back, and the line maybe delivered since) is stale and ignored, except a
        delivery, which is evidence the line reached him and is kept. Whether it was applied."""
        pid = self.ledger.get_meta(f"outbox_notice:{row['id']}")
        if not pid:
            return True
        raw = db.execute("SELECT value FROM meta WHERE key=?", (f"calendar_change_unshown:{pid}",)).fetchone()
        try:
            mark = json.loads(raw["value"]) if raw else {}
        except (TypeError, ValueError):
            mark = {}
        if not isinstance(mark, dict):
            mark = {}
        if attempt is not None and mark.get("attempt") != attempt:
            if state != "delivered" or mark.get("notice") == "delivered":
                self.ledger.event("unshown_notice", {"proposal": pid, "outbox": row["id"], "notice": state,
                                                     "stale": True}, db=db)
                log.warning("a plain line's send answered after its lease was taken back: its %s is ignored", state)
                return False
        mark["notice"] = state
        # Round 2 of #117's review: when a line still owed (a retry waiting) or refused for good last failed, so a
        # send to his chat that works after it, or a message from him after it, brings it back (owed_lines).
        if state in ("owed", "failed"):
            mark["since"] = iso(self.ledger.now())
        else:
            mark.pop("since", None)
        # #117's successor: an in-flight mark carries when it was made and (round 1 of its review) its attempt token,
        # so one that never hears its outcome is taken back (_lapse) and a late outcome is told apart.
        if state == "sending":
            mark["sending_at"] = iso(self.ledger.now())
            mark["attempt"] = token or uuid.uuid4().hex
        else:
            mark.pop("sending_at", None)
            mark.pop("attempt", None)
        # Round 1 of the successor's review: a line that didn't reach him counts as owner_unreachable, once, until it
        # is delivered or no longer owed, whatever state it passes through meanwhile (unreachable_lines).
        if state == "failed":
            mark["unreachable"] = True
        mark.update(flags or {})
        if state in ("delivered", "dropped"):
            mark.pop("lapsed", None)
            mark.pop("unreachable", None)
        self.ledger.set_meta(f"calendar_change_unshown:{pid}", json.dumps(mark), db)
        self.ledger.event("unshown_notice", {"proposal": pid, "outbox": row["id"], "notice": state}, db=db)
        if state == "failed":
            log.error("the line telling him his request couldn't be shown didn't reach him either (proposal kept)")
        return True

    def _still_current(self, pid: str, db=None) -> str:
        """Round 1 of #117's review: whether the plain line about a proposal still goes. Round 2: and still marked
        unshown, read inside the caller's transaction when one is given (_claim_line).

        #117's successor: only his own act or a newer request drops it (approved, replaced, declined, or no longer
        marked): "" then. One still waiting on him is "current"; one whose time ran out (expired, or its approval
        past its time) is "expired", and its line still goes, saying so (EXPIRED)."""
        db = db or self.ledger.db
        if db.execute("SELECT 1 FROM meta WHERE key=?", (f"calendar_change_unshown:{pid}",)).fetchone() is None:
            return ""
        p = db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()
        if p is None or p["state"] not in ("proposed", "expired"):
            return ""
        if p["state"] == "expired":
            return "expired"
        now = self.ledger.now()
        for a in db.execute("SELECT expires_at FROM approvals WHERE proposal_id=? AND consumed_at IS NULL", (pid,)):
            try:
                if datetime.fromisoformat(a["expires_at"]) > now:
                    return "current"
            except (TypeError, ValueError):
                continue
        if db.execute("SELECT 1 FROM approvals WHERE proposal_id=? AND consumed_at IS NOT NULL"
                      " AND COALESCE(outcome, '') NOT IN ('', 'expired')", (pid,)).fetchone():
            return ""                        # an approval of it already used (a tap, or replaced): not his to hear
        return "expired"

    def _resends(self, row) -> int:
        try:
            return int(self.ledger.get_meta(f"outbox_again:{row['id']}") or 0)
        except ValueError:
            return 0

    def _op(self, row) -> str:
        """One operation at the link per row across every retry (the row and when it was written, unique even if the
        database is new), or the key fixed when it was queued (`outbox_op:<row>`). Round 1 of #117's review: a part
        of his words sent again after the link lost its record of it goes under a fresh key (`-again<n>`), so the
        link posts it rather than answering from a record it no longer has."""
        base = self.ledger.get_meta(f"outbox_op:{row['id']}") or f"outbox-{row['id']}-{row['created_at']}"
        n = self._resends(row)
        return f"{base}-again{n}" if n else base

    def _mark(self, row) -> str | None:
        """0.29.0, round 1 of #282's review: the key of a row's send in the outward record (outward.py). Not the link's
        operation id (_op): that is made of the row id, its queueing time and per-row or per-proposal counters, all of
        which a rewound ledger can give again to a different message. This is the random token minted with the row
        when it was queued and stored in it, so the same row queued again after a rewind matches its line and a new
        row never does; a part sent again on purpose (_resend) adds its count, so it is never taken as already sent.
        A row with no token (queued by an earlier version) isn't recorded: None."""
        try:
            token = row["token"]
        except (IndexError, KeyError):
            return None
        if not isinstance(token, str) or not token:
            return None
        n = self._resends(row)
        return f"outbox-{token}-again{n}" if n else f"outbox-{token}"

    def _resend(self, row, why: str) -> None:
        """Round 1 of #117's review: a part of his words the link can't confirm (409: it lost its record of the
        send, or stopped part way), or one it answered with no message id, is never taken as sent: it may never have
        gone, and a card with Approve under words that are missing a part would have him approve against less than
        he said. It is queued again under a fresh operation key (_op), marked "(sent again)" after its position
        label (a part seen twice is harmless). If that send is refused for good, the part is dead and the card with
        it (_lead), and he is told in one plain line (tell_unshown).

        Round 2 of #117's review: it and every part after it that already went are sent again, in order (a later part
        waits for every part before it to be confirmed, _ahead), so his words read top to bottom and the card replies
        to the true last part, after a backoff.

        Round 1 of the successor's review: what is capped is rounds, not messages. One round is a part sent again with
        every part after it that already went; one quote has at most ROUNDS_MAX rounds (`quote_rounds:<first part>`),
        however many parts each round carries. Past that, the part is refused for good (`outbox_capped:<part>`): dead,
        so the card is too, and he gets the plain line instead (tell_unshown), saying the parts above are incomplete
        when some are already posted (_partial)."""
        ids = self._group(row["id"])
        later = ids[ids.index(row["id"]) + 1:] if row["id"] in ids else []
        now = self.ledger.now()
        key = f"quote_rounds:{ids[0] if ids else row['id']}"
        with self.ledger.outbox_tx() as db:
            got = db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
            try:
                rounds = int(got["value"]) if got else 0
            except (TypeError, ValueError):
                rounds = self.ROUNDS_MAX
            if rounds >= self.ROUNDS_MAX:
                db.execute("UPDATE outbox SET state='dead', message_id=NULL, last_error=? WHERE id=?",
                           (f"not confirmed sent after {self.ROUNDS_MAX} rounds of sending his words again:"
                            " refused for good", row["id"]))
                self.ledger.set_meta(f"outbox_capped:{row['id']}", str(rounds), db)
                self.ledger.event("delivery_failed", {"outbox": row["id"], "kind": row["kind"],
                                                      "error": "quote_sent_again_3_rounds"}, db=db)
                log.warning("part %s of his words still isn't confirmed after %d rounds of sending again: given up",
                            row["id"], self.ROUNDS_MAX)
                return
            rounds += 1
            self.ledger.set_meta(key, str(rounds), db)
            for rid in [row["id"]] + later:
                r = db.execute("SELECT * FROM outbox WHERE id=?", (rid,)).fetchone()
                if r is None or (rid != row["id"] and r["state"] != "sent"):
                    continue                 # a later part not out yet just waits its turn
                n = self._resends(r) + 1     # its own count, for its fresh key at the link (_op)
                db.execute("UPDATE outbox SET state='queued', message_id=NULL, attempts=attempts+1, last_error=?,"
                           " not_before=? WHERE id=?",
                           (("not confirmed sent, so it is sent again under a fresh key: " + why)[:200]
                            if rid == row["id"] else "sent again after an earlier part of his words",
                            iso(now + timedelta(seconds=_backoff(rounds))), rid))
                self.ledger.set_meta(f"outbox_again:{rid}", str(n), db)
                self.ledger.event("quote_outcome_unknown", {"outbox": rid, "again": n, "round": rounds}, db=db)
        log.warning("part %s of his words isn't confirmed sent; it and the parts after it are sent again (round %d)",
                    row["id"], rounds)

    ROUNDS_MAX = 3      # round 1 of the successor's review: rounds of sending his words again, per quote

    def _group(self, part_id: int) -> list[int]:
        """The parts of his words a part belongs to, in order (the card's `outbox_after` list), or [] for a row that
        isn't one."""
        for r in self.ledger.db.execute("SELECT value FROM meta WHERE key >= 'outbox_after:' AND key < 'outbox_after;'"):
            try:
                ids = [int(x) for x in json.loads(r["value"])]
            except (TypeError, ValueError):
                continue
            if part_id in ids:
                return ids
        return []

    def _ahead(self, row):
        """Round 2 of #117's review: whether a part of his words may go now: True once every part before it is
        confirmed sent (with a message id), None while one isn't yet (it waits), and False when one never can go
        (it is dead then too: no stray tail of his words under nothing)."""
        ids = self._group(row["id"])
        before = ids[:ids.index(row["id"])] if row["id"] in ids else []
        if not before:
            return True
        marks = ",".join("?" * len(before))
        got = self.ledger.db.execute(f"SELECT state, message_id FROM outbox WHERE id IN ({marks})", before).fetchall()
        if len(got) != len(before) or any(r["state"] == "dead" for r in got):
            with self.ledger.outbox_tx() as db:
                db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=?",
                           ("an earlier part of his words couldn't be posted, so this one isn't either", row["id"]))
            return False
        if any(r["state"] != "sent" or not r["message_id"] for r in got):
            return None
        return True

    def _claim_line(self, row, pid: str) -> tuple[str, str | None, str | None]:
        """Round 2 of #117's review: just before the plain line goes, in one transaction, its proposal is checked to
        be still unshown (not approved, replaced or declined) and the line is marked as being sent ("sending"), so a
        replace or decline committing at the same moment sees it in flight. A proposal that moved on drops the line.
        #117's successor: one that only ran out still goes, as EXPIRED.

        Round 1 of the successor's review: a line's text is never changed under a key already tried. Only a line never
        marked in flight (`outbox_tried:<row>`) is worded as ran out; one already tried keeps its words and its key,
        so a send whose outcome wasn't heard is settled under its original key first (the link answering with the
        post it already made closes it). Each in-flight mark carries a fresh attempt token, and every outcome is
        compared against it (_notice). What goes ("current", "expired" or ""), the words to send, and the token."""
        with self.ledger.outbox_tx() as db:
            how = self._still_current(pid, db)
            if how:
                got = db.execute("SELECT text FROM outbox WHERE id=?", (row["id"],)).fetchone()
                text = got["text"] if got else row["text"]
                tried = db.execute("SELECT 1 FROM meta WHERE key=?", (f"outbox_tried:{row['id']}",)).fetchone()
                if how == "expired" and tried is None:
                    text = self._line_text(pid, expired=True)
                    db.execute("UPDATE outbox SET text=? WHERE id=?", (text, row["id"]))
                self.ledger.set_meta(f"outbox_tried:{row['id']}", "1", db)
                token = uuid.uuid4().hex
                self._notice(row, "sending", db, token=token)
            else:
                db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=?",
                           ("dropped: what it was about is no longer waiting on him", row["id"]))
                self._notice(row, "dropped", db)
                return "", None, None
        self._inflight[token] = self.mono()
        return how, text, token

    def mono(self) -> float:
        """This process's monotonic clock, for the ages of the leases it holds."""
        return time.monotonic()

    def _lease_age(self, mark: dict) -> float | None:
        """How long an in-flight mark has been out: by this process's monotonic clock when it made the mark, else by
        the ledger's time it was written with; None when neither can be read (taken as past its lease)."""
        started = self._inflight.get(str(mark.get("attempt") or ""))
        if started is not None:
            return self.mono() - started
        try:
            return (self.ledger.now() - datetime.fromisoformat(mark.get("sending_at") or "")).total_seconds()
        except (TypeError, ValueError):
            return None

    def _lapse(self, *, everything: bool = False) -> int:
        """#117's successor: an in-flight mark ("sending") has a lease. One found at start (`everything`), or older
        than LEASE_S, belonged to a send whose outcome was never heard (the App stopped between the mark and the
        answer): the line goes back to owed, due at once, and is sent again under its same operation key and its same
        words, so the link answers a post it already made rather than making a second one. It counts as
        owner_unreachable until it is delivered. Round 1 of the successor's review: taken back only if the mark still
        carries the attempt token read here (a compare-and-set), and that attempt's own answer, if it ever comes, is
        then stale: ignored except as evidence of delivery (_notice). How many taken back."""
        if self.ledger.fenced:
            return 0
        back = 0
        for r in self.ledger.db.execute(
                "SELECT m.key, m.value FROM meta m JOIN proposals p ON m.key = 'calendar_change_unshown:' || p.id"
                " WHERE p.state IN ('proposed','expired')").fetchall():
            try:
                mark = json.loads(r["value"])
            except (TypeError, ValueError):
                continue
            if not isinstance(mark, dict) or mark.get("notice") != "sending" or not mark.get("notice_row"):
                continue
            if not everything:
                age = self._lease_age(mark)
                if age is not None and age < LEASE_S:
                    continue
            token = mark.get("attempt")
            pid = r["key"].split(":", 1)[1]
            with self.ledger.outbox_tx() as db:
                raw = db.execute("SELECT value FROM meta WHERE key=?", (r["key"],)).fetchone()
                try:
                    now_mark = json.loads(raw["value"]) if raw else {}
                except (TypeError, ValueError):
                    now_mark = {}
                if not isinstance(now_mark, dict) or now_mark.get("notice") != "sending" \
                        or now_mark.get("attempt") != token:
                    continue                     # its outcome came in meanwhile: nothing to take back
                row = db.execute("SELECT * FROM outbox WHERE id=?", (int(mark["notice_row"]),)).fetchone()
                if row is None:
                    continue
                if row["state"] == "queued":
                    db.execute("UPDATE outbox SET not_before=? WHERE id=?", (iso(self.ledger.now()), row["id"]))
                    self._notice(row, "owed", db, attempt=token, flags={"lapsed": True, "unreachable": True})
                elif row["state"] == "dead":
                    self._notice(row, "failed", db, attempt=token, flags={"lapsed": True})
                else:
                    self._notice(row, "delivered", db, attempt=token)
                    continue
                self.ledger.event("unshown_notice", {"proposal": pid, "outbox": row["id"], "notice": "lapsed"}, db=db)
            self._inflight.pop(str(token or ""), None)
            back += 1
            log.warning("a plain line in flight never heard back: it is owed again and sent again")
        return back

    def unreachable_lines(self, rows=None) -> set[str]:
        """Round 1 of the successor's review: the plain lines that haven't reached him, counted once each by the
        request they are about (one line per request, whatever row or state it is in now): one refused for good or
        aged out, one in flight past its lease, or one ever taken back or refused that isn't delivered yet (the
        mark's `unreachable`, kept through owed and sent again until it is delivered or dropped). `rows`: those
        marks (key, value) when the caller already read them."""
        out = set()
        if rows is None:
            rows = self.ledger.db.execute(
                "SELECT m.key, m.value FROM meta m JOIN proposals p ON m.key = 'calendar_change_unshown:' || p.id"
                " WHERE p.state IN ('proposed','expired')").fetchall()
        for r in rows:
            try:
                mark = json.loads(r["value"])
            except (TypeError, ValueError):
                continue
            if not isinstance(mark, dict):
                continue
            notice = mark.get("notice")
            if notice in ("delivered", "dropped"):
                continue
            stale = False
            if notice == "sending":
                age = self._lease_age(mark)
                stale = age is None or age >= LEASE_S
            if notice == "failed" or mark.get("lapsed") or mark.get("unreachable") or stale:
                out.add(r["key"].split(":", 1)[1])
        return out

    def owed_lines(self) -> list:
        """Round 2 of #117's review: plain lines (tell_unshown) are never lost. One still owed (a retry waiting) or
        refused for good is brought back once a send to his chat has worked since it last failed, or he has written
        since: an owed one is due at once, a failed one is queued again as a new message under a fresh key
        (`unshown-<proposal>-again<n>`), and its mark goes back to owed, so it no longer counts as owner_unreachable.
        Oldest first; a line delivered is never brought back, so each arrives once. The rows now due, in order."""
        if self.ledger.fenced:
            return []
        marks = []
        for r in self.ledger.db.execute(
                "SELECT m.key, m.value FROM meta m JOIN proposals p ON m.key = 'calendar_change_unshown:' || p.id"
                " WHERE p.state IN ('proposed','expired')"):
            try:
                mark = json.loads(r["value"])
            except (TypeError, ValueError):
                continue
            if isinstance(mark, dict) and mark.get("notice") in ("owed", "failed") and mark.get("since") \
                    and mark.get("notice_row"):
                marks.append((int(mark["notice_row"]), r["key"].split(":", 1)[1], mark))
        due = []
        for nid, pid, mark in sorted(marks):
            row = self.ledger.outbox_row(nid)
            if row is None or not self._reached_since(row["chat_id"], mark["since"]):
                continue
            try:
                with self.ledger.tx() as db:
                    if row["state"] == "queued":
                        db.execute("UPDATE outbox SET not_before=? WHERE id=?", (iso(self.ledger.now()), nid))
                        mark.pop("since", None)
                        self.ledger.set_meta(f"calendar_change_unshown:{pid}", json.dumps(mark), db)
                        due.append(nid)
                    elif row["state"] == "dead":
                        k = int(mark.get("again") or 0) + 1
                        new = self.ledger.enqueue(chat_id=row["chat_id"], kind=row["kind"], text=row["text"],
                                                  job_id=row["job_id"], db=db, once=f"unshown:{pid}:again{k}")
                        self.ledger.set_meta(f"outbox_op:{new}", f"unshown-{pid}-again{k}", db)
                        self.ledger.set_meta(f"outbox_notice:{new}", pid, db)
                        mark.update(notice="owed", notice_row=new, again=k)
                        mark.pop("since", None)
                        self.ledger.set_meta(f"calendar_change_unshown:{pid}", json.dumps(mark), db)
                        self.ledger.event("unshown_notice", {"proposal": pid, "outbox": new, "notice": "owed",
                                                             "again": k}, db=db)
                        due.append(new)
            except Exception as e:           # noqa: BLE001: tried again at the next flush
                log.warning("couldn't bring back an owed line: %s", type(e).__name__)
        return [r for r in (self.ledger.outbox_row(i) for i in due) if r is not None and r["state"] == "queued"]

    def _reached_since(self, chat_id: int, since: str) -> bool:
        """Whether, after `since`, a message to his chat went through or he wrote (a request of his own words: a
        job from a real message, id above zero)."""
        if self.ledger.db.execute("SELECT 1 FROM outbox WHERE chat_id=? AND state='sent' AND message_id IS NOT NULL"
                                  " AND sent_at > ? LIMIT 1", (chat_id, since)).fetchone():
            return True
        return self.ledger.db.execute("SELECT 1 FROM jobs WHERE chat_id=? AND message_id > 0 AND created_at > ?"
                                      " LIMIT 1", (chat_id, since)).fetchone() is not None

    def _send(self, row) -> bool:
        if row["kind"] in ("unbutton", "rebutton"):
            return self._unbutton(row)
        buttons = json.loads(row["buttons_json"]) if row["buttons_json"] else None
        if buttons:
            buttons = [[tuple(b) for b in r] for r in buttons]
        text = row["text"]
        if row["kind"] == "quote":
            # Round 2 of #117's review: a part goes only after every part before it is confirmed, so his words read
            # in order; one sent again says so right after its position label.
            ahead = self._ahead(row)
            if not ahead:
                return False
            if self._resends(row):
                text = render.resent(text)
        written = datetime.fromisoformat(row["created_at"])
        notice = self.ledger.get_meta(f"outbox_notice:{row['id']}")
        attempt = None
        if notice:
            # Round 1 of #117's review: the line about a card that couldn't be shown goes only while its proposal
            # still waits on him; replaced or declined meanwhile, it is dropped with no line. Round 2: the check and
            # the in-flight mark in one transaction (_claim_line). #117's successor: one that ran out still goes,
            # saying it ran out before it could be shown, naming the change the same way. Round 1 of its review:
            # with the words fixed for its key, and every outcome below checked against this attempt's token.
            how, claimed, attempt = self._claim_line(row, notice)
            if not how:
                return False
            text = claimed
        if (self.ledger.now() - written).total_seconds() > MAX_AGE_S:
            with self.ledger.tx() as db:
                self._answered(row["id"], db)
                db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=?",
                           ("unsent after 7 days: dropped, never retried as new", row["id"]))
                self.ledger.event("delivery_expired", {"outbox": row["id"], "kind": row["kind"]}, db=db)
                self._notice(row, "failed", db, attempt=attempt)
            log.warning("message %s unsent after 7 days: dropped", row["id"])
            return False
        if (self.ledger.now() - written).total_seconds() > DELAYED_AFTER_S and \
                row["kind"] != "digest":
            # He should know this isn't fresh: say when it was written. Round 1 of #117's review: always, a card
            # under his words included; its room was kept when it was measured (render.fits_card), so it still fits.
            when = written.astimezone(self.tz).strftime("%a %-I:%M %p")
            text = render.fit(render.delayed_line(when) + text)
        lead = self._lead(row)
        if lead is False:
            return False
        binds = json.loads(row["binds_json"]) if row["binds_json"] else []
        if binds and self.ledger.fenced:
            # Fifteenth round: no card with buttons goes out while a staged restore fences the records, so no
            # button is ever left unbound. It stays queued; at the next unfenced start it's sent and bound as
            # usual (the fence is engaged and lifted only on the controller's thread, which also runs this).
            return False
        if binds:
            # Harness 0.26.0, fix round of #155: the school-runs card's buttons run out from its post, not its queueing.
            from . import school_rule
            try:
                school_rule.posting(self.ledger, binds)
            except Exception as e:           # noqa: BLE001: its buttons then run out from their queueing, as before
                log.warning("couldn't restart the school-runs card's expiry: %s", type(e).__name__)
        mark = self._mark(row)               # its key in the outward record (0.29.0)
        end = None
        if row["attempts"] and row["kind"] == "reply" and row["id"] not in self._unanswered:
            was = self.ledger.get_meta(f"outbox_unanswered:{row['id']}")
            if was:
                self._unanswered[row["id"]] = json.loads(was)
        try:
            end = self._end(row)
            # One operation, one id at the link across every retry, though the text may gain its
            # "Delayed" line: the row and when it was written (unique even if the database is new).
            mid = self._deliver(row["chat_id"], text, buttons, row["kind"], self._expires(binds),
                                op=self._op(row), after=lead, mark=mark, end=end)
        except ChatError as e:
            if row["kind"] == "quote" and e.code == 409:
                # Round 1 of #117's review: the link can't say whether this part of his words went. It is never
                # taken as sent: it goes again under a fresh key (_resend), and the card waits for it (_lead).
                self._resend(row, scrubbed(e))
                return False
            labels = refused_labels(e)
            if not labels:
                self._failed(row, e, attempt, end)
                return False
            if row["kind"] == "quote":
                # Review round 2 of #115: his words are never cut, so a quote the link refuses isn't sent shortened;
                # it is dead, and so is the card waiting on it (_lead): no Approve without his words.
                self._failed(row, ChatError(400, "his quote was refused by the link, and it is never sent shortened"),
                             attempt)
                return False
            # Eighteenth round: the link refused it for naming a button it doesn't carry. Not dead: it goes once
            # more as plain words with those sentences taken out, its own buttons kept, and the refusal is
            # recorded here (the link writes its gate-report entry), so the relay's "logged for a fix" holds.
            # Nineteenth round: only the sentences matching the link's own imperative patterns go; if nothing is
            # left, or the card's head (its required fact) went with them, a fixed template from its structured
            # fields goes instead (_template), its buttons kept.
            carried = [str(b[0]) for r in (buttons or []) for b in r]
            stripped = strip_button_words(text, labels, carried)
            head = _head(text)
            templated = not stripped.strip() or bool(head and head not in _plain(stripped))
            text = render.fit(self._template(row) if templated else stripped)
            log.error("Cain's link refused a card for naming %s; it goes %s", ", ".join(labels),
                      "as a fixed template" if templated else "without those words")
            if not self.ledger.fenced:
                self.ledger.event("link_refused_card", {"outbox": row["id"], "labels": labels[:5],
                                                        "said": e.description[:200], "template": bool(templated)})
            try:
                mid = self._deliver(row["chat_id"], text, buttons, row["kind"], self._expires(binds), after=lead,
                                    mark=mark, end=end)
            except ChatError as e2:
                again = refused_labels(e2)
                if not again or templated:
                    self._failed(row, e2, attempt, end)
                    return False
                # Twentieth round: refused a second time (it named a label the first refusal didn't): the fixed
                # template goes, its buttons kept, never a dead card.
                log.error("Cain's link refused the card again for naming %s; it goes as a fixed template",
                          ", ".join(again))
                if not self.ledger.fenced:
                    self.ledger.event("link_refused_card", {"outbox": row["id"], "labels": again[:5],
                                                            "said": e2.description[:200], "template": True,
                                                            "second": True})
                try:
                    mid = self._deliver(row["chat_id"], render.fit(self._template(row)), buttons, row["kind"],
                                        self._expires(binds), after=lead, mark=mark, end=end)
                except ChatError as e3:
                    self._failed(row, e3, attempt, end)
                    return False
        if row["kind"] == "quote" and not mid:
            self._resend(row, "the link answered with no message id")   # only a real message id confirms a part
            return False
        now = self.ledger.now()
        # Fourteenth round: the delivery marks are exempt from a staged restore's fence (the restart card goes
        # out and isn't sent twice). Fifteenth round: through the ledger's outbox-only method.
        with self.ledger.outbox_tx() as db:
            db.execute("UPDATE outbox SET state='sent', sent_at=?, message_id=?,"
                       " attempts=attempts+1, last_error=NULL WHERE id=?",
                       (iso(now), mid, row["id"]))
            if self._answered(row["id"], db) == BARE:            # in one save with the mark that it went
                self.ledger.set_meta(f"site_change_owed:{row['id']}", "1", db)
                self._pointers = True
            if row["kind"] == "card":         # its post time, as run time: waiting.expire's age evidence (pull request 185)
                self.ledger.stamp_card_run_time(job_id=row["job_id"], binds=binds, db=db)
            # A late answer (its lease taken back meanwhile) still counts as evidence the line reached him.
            self._notice(row, "delivered", db, attempt=attempt)
            try:
                self.ledger.record_outbound(chat_id=row["chat_id"], message_id=mid,
                                            kind=row["kind"], text=row["text"],
                                            job_id=row["job_id"], db=db)
            except LedgerError:
                # message id 0: nothing can bind to it; leave the buttons dead
                binds = []
                self.ledger.event("unbindable_message", {"outbox": row["id"]}, db=db)
        if attempt is not None:
            self._inflight.pop(attempt, None)
        if self._unanswered.pop(row["id"], None):
            self._point()
        for b in binds:
            try:
                if b["type"] == "approval":
                    approvals.bind_message(self.ledger, b["nonce"], mid)
                elif b["type"] == "choice":
                    choices.bind(self.ledger, b["nonce"], mid)
            except (ValueError, LedgerError) as e:
                self.ledger.event("bind_failed", {"outbox": row["id"], "error": scrubbed(e)[:100]})
        if binds:
            from . import school_rule
            try:
                # After the binds above, never before: posted() is handed the id the card was just posted with.
                school_rule.posted(self.ledger, binds, mid)   # 0.26.0: the school-runs card counts as asked from its post
            except Exception as e:           # noqa: BLE001: due() reads the post time from the outbox instead
                log.warning("couldn't record the school-runs card's post: %s", type(e).__name__)
        return True

    def _unbutton(self, row) -> bool:
        """A card replaced by a newer one (approvals.supersede_open): its buttons come off. Its
        approval is already used up, so a tap that beats this is refused anyway."""
        buttons = json.loads(row["buttons_json"]) if row["kind"] == "rebutton" and row["buttons_json"] else None
        if buttons:
            buttons = [[tuple(b) for b in r] for r in buttons]
        try:
            # Harness 0.27.1: an edit says what the card is now, so the link rewrites what it keeps (Cain 0.27.5);
            # one whose role can't be read goes exactly as before, and the link then keeps none (round 2 of review).
            role = self._role(buttons, edit=True)
            ordinary = self._ordinary(buttons) if buttons else None
            self.api.edit_reply_markup(row["chat_id"], int(row["text"]), buttons, **({"role": role} if role else {}),
                                       **({"ordinary": ordinary} if ordinary is not None else {}))
        except ChatError as e:
            self._failed(row, e)
            return False
        except ValueError:
            pass
        with self.ledger.outbox_tx() as db:
            db.execute("UPDATE outbox SET state='sent', sent_at=?, attempts=attempts+1, last_error=NULL"
                       " WHERE id=?", (iso(self.ledger.now()), row["id"]))
        return True

    def _expires(self, binds: list) -> str | None:
        """When a card's buttons lapse: the last of its own approvals and choices to expire, so
        Cain's link can take them off then (Cain 0.7.0; an older link ignores it). None for a
        card with no buttons of its own, or one whose expiry can't be read."""
        ends = []
        for b in binds:
            table = {"approval": "approvals", "choice": "choices"}.get(b.get("type"))
            row = self.ledger.db.execute(f"SELECT expires_at FROM {table} WHERE nonce=?",
                                         (b.get("nonce"),)).fetchone() if table else None
            if row is None:
                return None
            ends.append(datetime.fromisoformat(row["expires_at"]))
        return max(ends).isoformat() if ends else None

    def _lead(self, row):
        """Review round 2 of #115: a card posted under his whole words (runner._offer_card) goes only once every
        message of them is out, as a reply to the last: that one's card id at the link, or None for a row with no
        words above it. False while one isn't out yet; and a card whose words can never go is dead, never posted
        without them."""
        raw = self.ledger.get_meta(f"outbox_after:{row['id']}")
        if not raw:
            return None
        ids = [int(x) for x in json.loads(raw)]
        marks = ",".join("?" * len(ids))
        got = {r["id"]: r for r in self.ledger.db.execute(
            f"SELECT * FROM outbox WHERE id IN ({marks})", ids)} if ids else {}
        if not ids or any(i not in got or got[i]["state"] == "dead" for i in ids):
            with self.ledger.outbox_tx() as db:
                db.execute("UPDATE outbox SET state='dead', last_error=? WHERE id=?",
                           ("his words above it couldn't be posted, so it isn't either", row["id"]))
                self.ledger.event("delivery_failed", {"outbox": row["id"], "kind": row["kind"],
                                                      "error": "quote_not_posted"}, db=db)
            log.warning("message %s not sent: his words above it couldn't be posted", row["id"])
            return False
        # Round 1 of #117's review: the card goes only once every part of his words is confirmed sent, with a real
        # message id; a part marked sent without one is sent again (_resend) and the card waits for it.
        for i in ids:
            if got[i]["state"] == "sent" and not got[i]["message_id"]:
                self._resend(got[i], "it was marked sent with no message id")
                return False
        if any(got[i]["state"] != "sent" for i in ids):
            return False                     # waits for his words; the next flush looks again
        return got[ids[-1]]["message_id"]

    def _role(self, buttons, *, edit: bool = False) -> str | None:
        """Round 2 of review: what a card is (choices.card_role), or None when it can't be read for any reason (a
        ledger read, an odd button shape, anything): a role never holds a card back or changes what goes out."""
        try:
            return choices.card_role(self.ledger.db, buttons, edit=edit)
        except Exception as e:           # noqa: BLE001: the card goes without a role, and Needs you counts it
            log.warning("couldn't read what a card is (%s): it goes without a role", type(e).__name__)
            return None

    def _ordinary(self, buttons) -> list[str]:
        """Cain 0.28.0 review round 2: the buttons an answer from his site may press without his passkey
        (choices.ordinary_ids), empty when none are or they can't be read: the link then counts every one strong.
        Review round 3: always a list, even empty, on a card with buttons. Its presence is how the link knows this
        specialist takes presses from his site (an older one never sends it), so it offers the card there only then."""
        try:
            return list(choices.ordinary_ids(self.ledger.db, buttons))
        except Exception as e:           # noqa: BLE001: the card goes with every choice strong
            log.warning("couldn't read which choices are ordinary (%s): every one stays strong", type(e).__name__)
            return []

    def _end(self, row) -> dict | None:
        """The change typed on his site this message says the outcome of (site_change.end), or None. While the
        database gives no answer it is tried again, END_TRIES times, then goes for Discord alone, and stays so."""
        if self._unanswered.get(row["id"], [0, ""])[1] == BARE:
            return None
        try:
            from . import site_change
            return site_change.end(self.ledger, row)
        except Exception as e:           # noqa: BLE001: the message goes without it, and is read in Discord
            if isinstance(e, sqlite3.Error):
                self._no_answer(row["id"], e, "the outcome for his site couldn't be read yet")
                self._unanswered[row["id"]][1] = self._unanswered[row["id"]][1] or BARE
            log.warning("couldn't tie a message to his site (%s)", type(e).__name__)
            return None

    def _no_answer(self, id: int, e, why: str) -> None:
        """The database gave no answer about message `id`: put off, until its END_TRIES are used."""
        tries = self._unanswered.setdefault(id, [0, ""])
        if tries[0] < END_TRIES:
            tries[0] += 1
            raise ChatError(0, why) from e

    def _answered(self, id: int, db) -> str:
        """Nothing is kept for message `id` from this save on: it went, or never will. How its last send went."""
        if id not in self._unanswered:
            return ""
        db.execute("DELETE FROM meta WHERE key=?", (f"outbox_unanswered:{id}",))
        return self._unanswered[id][1]

    def _point(self) -> None:
        """His site is pointed to each outcome that went without a word for it (site_change.owed). That it is owed is kept
        until the pointer is queued, in one save with it: a stop or a failed save loses none. Once after a start, then
        only while one is owed."""
        if not self._pointers or self.ledger.fenced:
            return
        from . import site_change
        why = ""
        try:
            owed = self.ledger.db.execute("SELECT key FROM meta WHERE key GLOB 'site_change_owed:*'").fetchall()
        except sqlite3.Error as e:
            owed, why = [], type(e).__name__
        for key in [r["key"] for r in owed]:
            try:
                with self.ledger.tx() as db:
                    row = db.execute("SELECT * FROM outbox WHERE id=?", (int(key.split(":")[1]),)).fetchone()
                    if row is not None:
                        site_change.owed(self.ledger, row, db, self.tz)
                    db.execute("DELETE FROM meta WHERE key=?", (key,))
            except Exception as e:           # noqa: BLE001: it went; his site is pointed to it on a later flush
                why = type(e).__name__
        if why and why != self._unpointed:
            log.warning("couldn't point his site to a change's outcome yet: %s", why)
        self._pointers, self._unpointed = bool(why), why
    def _deliver(self, chat_id: int, text: str, buttons, kind: str | None = None,
                 expires: str | None = None, op: str | None = None, after=None, mark: str | None = None,
                 end: dict | None = None) -> int:
        """0.29.0: a row's send is noted in the outward record (outward.py) under `mark` (Outbox._mark: the row's own
        random token, never the link's operation id), before it goes and with its outcome. A row the record already
        shows sent is not sent again: its message id is answered from the record, as the link would for a repeated
        operation. With no mark nothing is recorded or skipped. The record never changes what the send does: any
        failure of its own is swallowed and logged in fixed words, and the send's own error always reaches the caller
        unchanged."""
        rec = self.record if mark else None
        if rec is None:
            return self._post(chat_id, text, buttons, kind, expires, op, after, end)
        try:
            was, mid = rec.done(mark)
        except Exception as e:               # noqa: BLE001: not proof either way; it is sent as normal
            log.error("the outward record couldn't be read for a send (%s): it goes", type(e).__name__)
            was = False
        if was:
            log.warning("a message was already sent, by the outward record: not sent again")
            return mid
        _note(rec, mark, "pending")
        try:
            mid = self._post(chat_id, text, buttons, kind, expires, op, after, end)
        except BaseException as e:
            try:
                refused = (isinstance(e, ChatError) and not getattr(e, "retryable", True)
                           and getattr(e, "code", None) != 409)
            except Exception:                # noqa: BLE001: a property that raises: taken as not refused
                refused = False
            _note(rec, mark, "refused" if refused else "unknown")
            raise
        if outward.message_id(mid):
            _note(rec, mark, "done", mid)
        else:                                # sent, but with no id to show for it: never "done" in the record
            _note(rec, mark, "unknown")
        return mid

    def _post(self, chat_id: int, text: str, buttons, kind: str | None = None,
              expires: str | None = None, op: str | None = None, after=None, end: dict | None = None) -> int:
        lapse = {"expires": expires} if expires else {}
        # Harness 0.27.1: what the card is (choices.card_role, from what its buttons do), for Cain's link to keep with
        # the message; his site's Needs you lists only the cards that ask him to choose (Cain 0.27.5).
        role = self._role(buttons)
        if role:
            lapse["role"] = role
        if buttons:
            lapse["ordinary"] = self._ordinary(buttons)   # always on a card with buttons (review round 3)
            try:
                from . import site_change
                site = site_change.offer(self.ledger, text, buttons, self.tz)
                if isinstance(site, str):        # his site can't show it whole: said on the card, answered in Discord only
                    site, text = None, text + "\n" + render.escape(site)
            except Exception as e:       # noqa: BLE001: the card goes without it, and is answered in Discord
                log.warning("no site offer for a card (%s)", type(e).__name__)
                site = None
            if site:
                lapse["site"] = site      # a change typed on his site: its strings and id, for his signed tap
        if end:
            from . import site_change
            try:
                lapse["end"] = site_change.end_said(self.ledger, end, text, buttons, lapse.get("site"), self.tz)
            except Exception as e:           # noqa: BLE001: his site is then pointed to the message in Discord
                if isinstance(e, sqlite3.Error):
                    self._no_answer(end["n"], e, "the outcome for his site couldn't be worded yet")
                lapse["end"] = {"id": end["id"], "n": end["n"], "text": site_change.END_UNSAID}
                log.warning("couldn't word a change's outcome for his site (%s)", type(e).__name__)
        if op:
            lapse["op"] = op
        if after is not None:
            lapse["after"] = after
        try:
            return self.api.send_message(chat_id, text, buttons, kind=kind, **lapse)
        except ChatError as e:
            # Every character is escaped by render, so a markup error means
            # a bug there. Deliver it plainly rather than not at all.
            if e.code == 400 and "parse" in e.description.lower():
                if not self.ledger.fenced:
                    self.ledger.event("html_fallback", {"error": e.description[:100]})
                # The plain retry is its own operation: the first one's refusal is its answer.
                if op:
                    lapse["op"] = op + "-plain"
                return self.api.send_message(chat_id, _plain(text), buttons, html=False, kind=kind, **lapse)
            raise

    def _failed(self, row, e: ChatError, attempt: str | None = None, end: dict | None = None) -> None:
        if attempt is not None:
            # Round 1 of the successor's review: a plain line's failure is a compare-and-set on its attempt token. One
            # whose lease was taken back meanwhile is stale: its row and mark are left as the newer attempt left them
            # (a replacement may have delivered it already), so a late failure never undoes a delivery.
            self._inflight.pop(attempt, None)
            with self.ledger.outbox_tx() as db:
                pid = self.ledger.get_meta(f"outbox_notice:{row['id']}")
                raw = db.execute("SELECT value FROM meta WHERE key=?",
                                 (f"calendar_change_unshown:{pid}",)).fetchone() if pid else None
                try:
                    mark = json.loads(raw["value"]) if raw else {}
                except (TypeError, ValueError):
                    mark = {}
                if not isinstance(mark, dict) or mark.get("attempt") != attempt:
                    self.ledger.event("unshown_notice", {"proposal": pid, "outbox": row["id"], "notice": "failed",
                                                         "stale": True}, db=db)
                    log.warning("a plain line's send failed after its lease was taken back: ignored")
                    return
        attempts = row["attempts"] + 1
        now = self.ledger.now()
        if e.retryable:
            # An outage delays a reply; it never loses one. Only a refusal
            # that will never change (blocked bot, bad request) is final.
            wait = max(e.retry_after or 0, _backoff(attempts))
            if end and e.code != 429 and e.description not in NEVER_LEFT and not isinstance(e.__cause__, sqlite3.Error):
                self._unanswered.setdefault(row["id"], [0, ""])[1] = GONE
            with self.ledger.outbox_tx() as db:
                if row["id"] in self._unanswered:
                    self.ledger.set_meta(f"outbox_unanswered:{row['id']}", json.dumps(self._unanswered[row["id"]]), db)
                db.execute("UPDATE outbox SET attempts=?, last_error=?, not_before=?"
                           " WHERE id=?", (attempts, str(e)[:200],
                                           iso(now + timedelta(seconds=wait)), row["id"]))
                self._notice(row, "owed", db, attempt=attempt)   # round 2 of #117's review: owed again
            return
        with self.ledger.outbox_tx() as db:
            db.execute("UPDATE outbox SET state='dead', attempts=?, last_error=? WHERE id=?",
                       (attempts, str(e)[:200], row["id"]))
            self._answered(row["id"], db)
            self.ledger.event("delivery_failed", {"outbox": row["id"], "kind": row["kind"],
                                                  "error": str(e)[:200]}, db=db)
            self._notice(row, "failed", db, attempt=attempt)
        self._unanswered.pop(row["id"], None)
        log.warning("message %s undeliverable: %s", row["id"], e)
