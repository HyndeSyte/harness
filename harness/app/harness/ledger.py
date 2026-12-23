"""The ledger: the harness's only system of record.

Chat history is not state. Model sessions are not state. This SQLite file
is. Every inbound update, every job, every proposal, approval and receipt
lives here, so a restart, a model outage or a vendor change loses nothing
and nothing has to be reconstructed from a conversation.

Two rules carry most of the weight:

  * EVERY INBOUND TAP OR MESSAGE IS RECORDED ONCE. Its id (scoped by the
    bot's id) is the primary key, so a second delivery of the same tap or
    message is absorbed, and an accepted message becomes its job in the
    same transaction that records it.
  * EVERY JOB ENDS IN A RECEIPT. A job with no terminal receipt is, by
    definition, something the digest must surface.
"""
from __future__ import annotations

import json
import logging
import os
import secrets
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Callable, Iterable

from . import scrub as _scrub
from .canonical import canonical_hash

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS updates(
  bot_id INTEGER NOT NULL DEFAULT 0,
  update_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  user_id INTEGER,
  chat_id INTEGER,
  message_id INTEGER,
  accepted INTEGER NOT NULL,
  reason TEXT,
  received_at TEXT NOT NULL,
  PRIMARY KEY(bot_id, update_id)
);
CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY,
  bot_id INTEGER NOT NULL DEFAULT 0,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  reply_to_message_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  engine TEXT,
  started_at TEXT,
  slow_notice_at TEXT,
  UNIQUE(bot_id, chat_id, message_id)
);
CREATE TABLE IF NOT EXISTS outbound(
  bot_id INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  job_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(bot_id, chat_id, message_id)
);
CREATE TABLE IF NOT EXISTS outbox(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  job_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  buttons_json TEXT,
  binds_json TEXT,
  state TEXT NOT NULL,
  not_before TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  message_id INTEGER,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS choices(
  nonce TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  chat_id INTEGER NOT NULL,
  message_id INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_update_id INTEGER
);
CREATE TABLE IF NOT EXISTS spend(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  month TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  job_id TEXT,
  purpose TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  usd REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS job_text(
  job_id TEXT PRIMARY KEY REFERENCES jobs(id),
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals(
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  effect_type TEXT NOT NULL,
  params_json TEXT NOT NULL,
  params_hash TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals(
  nonce TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL UNIQUE REFERENCES proposals(id),
  owner_user_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  message_id INTEGER,
  params_hash TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_update_id INTEGER,
  outcome TEXT
);
CREATE TABLE IF NOT EXISTS rules(
  id TEXT PRIMARY KEY,
  rule_type TEXT NOT NULL,
  scope TEXT NOT NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  literal TEXT NOT NULL,
  provenance_job_id TEXT,
  version INTEGER NOT NULL,
  supersedes TEXT,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inputs(
  name TEXT PRIMARY KEY,
  last_success_at TEXT,
  last_error_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mirror_shadow(
  event_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  title TEXT NOT NULL,
  label TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_adds(
  proposal_id TEXT PRIMARY KEY REFERENCES proposals(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  uid TEXT NOT NULL,
  state TEXT NOT NULL,
  http_status INTEGER,
  etag TEXT,
  undo_state TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS calendar_changes(
  proposal_id TEXT PRIMARY KEY REFERENCES proposals(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  state TEXT NOT NULL,
  undo_state TEXT NOT NULL,
  undo_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mail_dates(
  key TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  what TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  event_id TEXT NOT NULL,
  batch TEXT,
  created_at TEXT NOT NULL,
  at TEXT
);
CREATE TABLE IF NOT EXISTS mail_calls(
  key TEXT PRIMARY KEY,
  outcome TEXT NOT NULL,
  verdict TEXT
);
CREATE TABLE IF NOT EXISTS mail_pending(
  key TEXT PRIMARY KEY,
  uid INTEGER NOT NULL,
  validity TEXT NOT NULL,
  judged_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  acted TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_rules(
  said TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS calendar_removed(
  calendar TEXT NOT NULL,
  uid TEXT NOT NULL,
  instance TEXT NOT NULL,
  title TEXT NOT NULL,
  day TEXT NOT NULL,
  removed_at TEXT NOT NULL,
  told_at TEXT,
  PRIMARY KEY(calendar, uid, instance)
);
CREATE TABLE IF NOT EXISTS family_copies(
  key TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  href TEXT NOT NULL,
  hand INTEGER NOT NULL,
  seen TEXT NOT NULL,
  word TEXT NOT NULL,
  title TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  state TEXT NOT NULL,
  missing INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meaning_examples(
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  said TEXT NOT NULL,
  words TEXT NOT NULL,
  who TEXT NOT NULL,
  series TEXT NOT NULL,
  types TEXT NOT NULL,
  place TEXT NOT NULL,
  month INTEGER,
  confirmed INTEGER NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meaning_judgments(
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  anchor TEXT NOT NULL,
  obligations TEXT NOT NULL,
  cites TEXT NOT NULL,
  unsure INTEGER NOT NULL,
  status TEXT NOT NULL,
  failure TEXT NOT NULL,
  tries INTEGER NOT NULL,
  policy_version TEXT NOT NULL,
  examples_version TEXT NOT NULL,
  model TEXT NOT NULL,
  judged_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meaning_questions(
  id TEXT PRIMARY KEY,
  kind_key TEXT NOT NULL,
  event_key TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  ask TEXT NOT NULL,
  each INTEGER NOT NULL,
  said TEXT NOT NULL,
  features TEXT NOT NULL,
  starts TEXT NOT NULL,
  expires TEXT NOT NULL,
  state TEXT NOT NULL,
  answer TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meaning_kinds(
  kind_key TEXT PRIMARY KEY,
  ask_each_time INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meaning_event_answers(
  words TEXT NOT NULL,
  day TEXT NOT NULL,
  meaning TEXT NOT NULL,
  said_on TEXT NOT NULL,
  PRIMARY KEY(words, day)
);
CREATE TABLE IF NOT EXISTS meaning_receipts(
  id TEXT PRIMARY KEY,
  gmail_key TEXT NOT NULL,
  title TEXT NOT NULL,
  said TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  features TEXT NOT NULL,
  state TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS places(
  key TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  skip INTEGER NOT NULL,
  said_on TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS place_asks(
  key TEXT PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  said TEXT NOT NULL,
  starts TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drive_cards(
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  said TEXT NOT NULL,
  start TEXT NOT NULL,
  receipt TEXT NOT NULL,
  what TEXT NOT NULL,
  rid TEXT NOT NULL,
  ask TEXT NOT NULL,
  reason TEXT NOT NULL,
  aid TEXT NOT NULL,
  fails INTEGER NOT NULL,
  uid TEXT NOT NULL DEFAULT '',
  until TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  wait_since TEXT NOT NULL DEFAULT '',
  inst TEXT NOT NULL DEFAULT '',
  missed INTEGER NOT NULL DEFAULT 0,
  missed_read TEXT NOT NULL DEFAULT '',
  shown TEXT NOT NULL DEFAULT '',
  hold TEXT NOT NULL DEFAULT '',
  bid TEXT NOT NULL DEFAULT '',
  conflict TEXT NOT NULL DEFAULT '',
  listed TEXT NOT NULL DEFAULT '',
  approved_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS family_gmail(
  key TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  intent TEXT NOT NULL,
  title TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  state TEXT NOT NULL,
  missing INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_source(
  cal TEXT NOT NULL,
  rid TEXT NOT NULL,
  etag TEXT NOT NULL DEFAULT '',
  raw TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  PRIMARY KEY(cal, rid)
);
CREATE TABLE IF NOT EXISTS sync_cursor(
  cal TEXT PRIMARY KEY,
  token TEXT NOT NULL DEFAULT '',
  ctag TEXT NOT NULL DEFAULT '',
  full_at TEXT NOT NULL DEFAULT '',
  complete INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_owned(
  key TEXT PRIMARY KEY,
  cal TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  href TEXT NOT NULL DEFAULT '',
  etag TEXT NOT NULL DEFAULT '',
  gen INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL,
  title TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT '',
  day TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL,
  written_at TEXT NOT NULL,
  written_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sync_owned_ext ON sync_owned(ext_id);
CREATE TABLE IF NOT EXISTS sync_journal(
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  cal TEXT NOT NULL,
  op TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  gen INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  before TEXT NOT NULL DEFAULT '',
  after TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  fence INTEGER NOT NULL,
  why TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sync_journal_state ON sync_journal(state);
CREATE TABLE IF NOT EXISTS sync_exception(
  role TEXT NOT NULL,
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  PRIMARY KEY(role, day, source)
);
CREATE TABLE IF NOT EXISTS sync_health(
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL,
  first_at TEXT NOT NULL,
  due TEXT NOT NULL,
  told_at TEXT,
  cleared_at TEXT
);
"""

# Job states and the only transitions allowed between them. Anything else
# is a bug, refused loudly rather than written quietly.
TERMINAL = frozenset({"answered", "no_action", "needs_clarification",
                      "failed", "rejected", "declined", "expired",
                      "executed", "cancelled"})
TRANSITIONS = {
    "received": {"running", "rejected", "cancelled"},
    "running": {"answered", "proposed", "needs_clarification", "no_action",
                "failed", "cancelled"},
    "proposed": {"approved", "declined", "expired", "cancelled"},
    # "proposed": an add going in without a tap, when the tap came back before its write, is his
    # card again (family_add)
    "approved": {"executed", "failed", "proposed"},
    "failed": {"received"},          # a retry of a failure that wasn't his doing (runner)
    "needs_clarification": {"received"},   # a note from Cain for the question it asked (controller)
    "answered": {"received"},        # a note from Cain for a request answered to Cain alone (controller)
    "no_action": {"received"},       # an add he asked for while adds were off, once his tap turns them on (family_add)
    "cancelled": {"received"},       # a request he sent while stopped, at his tap on its card (commands)
}


# The outbox's row states (0.27.0, review round 1 of the waiting lines): a row is queued (to send, a resend going back
# here), or held (until release_held); then sent, dead (refused for good) or dropped (no longer owed). The first two
# are a send not finished yet; the rest are final. Every state the code writes is one of these
# (tests/test_digest_waiting_lines.py reads the source to hold it so). Review round 2: a reader that asks whether a
# send is finished checks OUTBOX_DONE, so a state not named here counts as not finished (waiting.card_sends).
OUTBOX_OPEN = ("queued", "held")
OUTBOX_DONE = ("sent", "dead", "dropped")

# Review round 1 of pull request 185: the App's run time (migrate.UPTIME, summed from the monotonic clock, never the
# wall clock) as the ledger held it when a request's newest proposal was made, and when one of its cards was last
# minted, queued, posted or bound (stamp_run_time). waiting.expire takes its age evidence from these alone.
RUN_TIME = "ledger_uptime_s"            # the one run-time key: migrate.UPTIME is this name, imported from here
RUN_TIME_STAMP = "waiting_run_time:"    # + the job id: {"proposal": run time, "card": run time}
# 0.28.2: an approval ever bound to a card send, written with that send and never removed (outbox cleanup and
# restores leave meta alone), and when this version first opened the ledger (written once): waiting.expire's proof
# that a card was never sent.
CARD_QUEUED = "card_ever_queued:"       # + the approval's nonce: "1"
CARD_MARKS_SINCE = "card_marks_since"   # ISO time: approvals made from then on have a mark if ever queued

def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# Failures only he can fix (a key turned down, Gmail wanting a sign-in on the web first, a calendar
# not shared): counted apart (inputs.py).
NEEDS_HIM = ("refused", "web", "denied")


def _rehome_sync_health(db) -> None:
    """Once, as 0.29.4 first opens the file (round 2 of its review). What 0.29.3 told him through Cain is marked
    told before ("before"), so it still earns its one "working again" once it is really over. Its one write item for
    both calendars (write|any) moves onto each calendar whose last write still failed, told and with its deadline; with
    none failing it is let go quietly, never as cleared and told. A told read outage is the input watch's where the
    watch told him of that input and it is still down; any other is let go, to be judged afresh."""
    db.execute("UPDATE sync_health SET told_by='before' WHERE told_at IS NOT NULL")
    old = db.execute("SELECT * FROM sync_health WHERE key='write|any'").fetchone()
    if old is not None:
        db.execute("DELETE FROM sync_health WHERE key='write|any'")
        if old["told_at"] and not old["cleared_at"]:
            for (cal,) in db.execute("SELECT DISTINCT cal FROM sync_journal").fetchall():
                last = db.execute("SELECT state FROM sync_journal WHERE cal=? AND state NOT IN ('planned', 'sent', 'confirmed')"
                                  " ORDER BY id DESC LIMIT 1", (cal,)).fetchone()
                if last is not None and last[0] in ("failed", "unknown", "conflict"):
                    db.execute("INSERT OR REPLACE INTO sync_health(key, kind, detail, first_at, due, told_at, cleared_at,"
                               " told_by, told_outbox, why) VALUES(?, ?, ?, ?, ?, ?, NULL, 'before', NULL, '')",
                               (f"write|{cal}", old["kind"], old["detail"], old["first_at"], old["due"],
                                old["told_at"]))
    watch = {"personal": "google", "family": "family"}
    for r in db.execute("SELECT * FROM sync_health WHERE key LIKE 'read|%' AND told_at IS NOT NULL").fetchall():
        name = watch.get(r["key"].removeprefix("read|"))
        i = db.execute("SELECT * FROM inputs WHERE name=?", (name,)).fetchone() if name else None
        if r["cleared_at"] is None and i is not None and told(i) and i["failing_since"] and i["last_error_at"] and \
                (not i["last_success_at"] or i["last_error_at"] > i["last_success_at"]):
            db.execute("UPDATE sync_health SET told_by='watch' WHERE key=?", (r["key"],))
        else:
            db.execute("DELETE FROM sync_health WHERE key=?", (r["key"],))


def told(row) -> bool:
    """He was told about this input's open outage: not about one that ended since."""
    return bool(row["told_at"]) and (not row["last_success_at"] or row["told_at"] > row["last_success_at"])


def iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        raise ValueError("naive datetime in the ledger")
    return dt.astimezone(timezone.utc).isoformat()


class LedgerError(RuntimeError):
    pass


# 0.24.0, twelfth round: the migration holds every other writer of a ledger file off (Ledger.hold_writers).
# Keyed by the file's absolute path, so a second Ledger opened on the same file in this process waits too.
_GATE = threading.Condition()
_HELD: dict[str, int] = {}                 # file -> the thread holding its writers off
_ACTIVE: dict[str, dict[int, int]] = {}    # file -> {thread: open write transactions}
# Thirteenth round: a writer kept waiting by another thread's hold waits in bounded slices, logging each one and
# trying again, and gives up (LedgerBusy) after WRITER_WAIT_MAX_S rather than hang. Every such wait is noted in
# _CROSS: in the App every ledger write is on the controller's thread (Discord taps and Cain's handovers are
# queued in memory by the HTTP threads, which never write), so a write from another thread under the hold is a
# bug. With STRICT_HOLD on (the tests), it's an AssertionError at once.
WRITER_WAIT_S = 5.0
WRITER_WAIT_MAX_S = 300.0
STRICT_HOLD = False
_CROSS: list[dict] = []                     # {"file", "thread", "waited_s"}: writes from another thread under a hold


class LedgerBusy(TimeoutError):
    """A write waited WRITER_WAIT_MAX_S for another thread's hold on the ledger and gave up; nothing was written."""


_OUTBOX_PASS = object()     # sixteenth round: the one key to the fence exemption, handed only by Ledger.outbox_tx


class LedgerFenced(_scrub.OwnerRefusal, RuntimeError):
    """Fourteenth round: a restore is staged, so the ledger takes no write (Ledger.fence): it fails at once with
    the plain reason, never waits. Only the outbox's delivery bookkeeping is exempt (Ledger.outbox_tx). Twenty-eighth
    round: that reason is owner text (scrub.OwnerRefusal), the fence's own words."""


# Fourteenth round: the staged restore's fence is a mode flag per ledger file, not a held lock.
_FENCED: dict[str, str] = {}               # file -> the plain reason a write is refused


def cross_thread_writes() -> list[dict]:
    """Writes another thread tried while a hold was on (thirteenth round): none is expected."""
    with _GATE:
        return list(_CROSS)


def _scrubbed_json(value):
    """Twenty-sixth round: a record kept as JSON text with its exception-text fields (scrub.ERROR_FIELDS) scrubbed;
    any other value as it is. Re-encoded only when the scrub changed something.

    Thirty-first round: a tag naming his words (scrub.OWNER_TAG) is honoured only in text the serialiser wrote
    (scrub.dumps, checked with scrub.serialised); in any other text every tag is dropped before the scrub, so a tag
    forged in plain JSON or in text from outside gets the whole scrub and never reads back as his words."""
    if not isinstance(value, str) or not value[:1] in ("{", "["):
        return value
    trusted = _scrub.serialised(value)
    if not any(f'"{f}"' in value for f in _scrub.ERROR_FIELDS) and (trusted or _scrub.OWNER_TAG not in value):
        return value
    try:
        got = json.loads(value)
    except ValueError:
        return value
    clean = _scrub.scrub_fields(got if trusted else _scrub.untag(got))
    return value if clean == got else json.dumps(clean)


def _hand_off(box: list, e: BaseException) -> None:
    """Twenty-sixth round: an error caught whole (BaseException) handed to the code that raises it after, by name,
    so the source scan can tell a hand-off from a swallow (tests/test_outbox_round26.py)."""
    box.append(e)


class TransactionAborted(BaseException):
    """Twenty-fourth round: an enqueue savepoint whose cleanup failed, so the transaction it ran in is gone: rolled
    back in full (or its connection closed and opened again), any outer work a caller believed pending with it. A
    BaseException, so no caller's `except Exception` swallows it and runs later statements as if the transaction
    held: the whole settle (the tick's work) stops there, and the main loop logs it and goes on at the next tick.
    Its cause is the original exception, whose own cause is the cleanup's.

    Twenty-fifth round: each tap's work is its own boundary. The controller catches it by name around one tap (after
    the rollback or reopen here), puts that tap off on its back-off and goes on with the next; only reopen_failed
    (the records were left with no working connection) still ends the tick."""
    reopen_failed = False


# 0.26.3: every write of a copy's record, by any writer (the copier, a calendar change, its Undo, an older version
# opening this file), takes the next number of one counter the ledger keeps, by trigger. The number never goes back
# and is never handed out twice, so a row read at revision N is that very row while it still reads N, whatever the
# clock says. Added with IF NOT EXISTS, so an older version opening the file keeps the counter moving. Round 2: the
# update trigger fires on every update, one that writes rev itself included (SQLite's recursive triggers are off, so
# its own UPDATE doesn't fire it again); an INSERT OR REPLACE is an insert, so it takes a new number too.
FAMILY_COPY_TRIGGERS = ("family_copies_rev_insert", "family_copies_rev_update")
FAMILY_COPY_REVS = (
    "CREATE TABLE IF NOT EXISTS row_revs(name TEXT PRIMARY KEY, n INTEGER NOT NULL)",
    "INSERT OR IGNORE INTO row_revs(name, n) VALUES('family_copies', 0)",
    "CREATE TRIGGER IF NOT EXISTS family_copies_rev_insert AFTER INSERT ON family_copies BEGIN"
    " UPDATE row_revs SET n=n+1 WHERE name='family_copies';"
    " UPDATE family_copies SET rev=(SELECT n FROM row_revs WHERE name='family_copies') WHERE key=NEW.key; END",
    "CREATE TRIGGER IF NOT EXISTS family_copies_rev_update AFTER UPDATE ON family_copies"
    " BEGIN UPDATE row_revs SET n=n+1 WHERE name='family_copies';"
    " UPDATE family_copies SET rev=(SELECT n FROM row_revs WHERE name='family_copies') WHERE key=NEW.key; END",
)
COPY_REVS_PROBLEM = ("Harness's records are missing the counter that tells one write of a Family copy's record from "
                     "the next, so an event that already ended keeps its Family copy when you take it off Gmail "
                     "(restore a backup, or tell Cain).")


class Ledger:
    def __init__(self, path: str, clock: Callable[[], datetime] = utcnow):
        self.path = path
        self.clock = clock
        self.db = sqlite3.connect(path, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        cur = self.get_meta("schema_version")
        if cur is None:
            self.set_meta("schema_version", str(SCHEMA_VERSION))
        elif int(cur) != SCHEMA_VERSION:
            raise LedgerError(f"ledger schema {cur}, code expects {SCHEMA_VERSION}")
        self._rules_need_a_tap()
        # 0.13.2: the time a date from mail is at, if it has one. Added, never required, so an
        # older add-on opening this file just doesn't read it.
        if "at" not in {r[1] for r in self.db.execute("PRAGMA table_info(mail_dates)")}:
            self.db.execute("ALTER TABLE mail_dates ADD COLUMN at TEXT")
        # 0.19.0: what event meaning needs for his answers and Undo (meaning.py). Added with
        # defaults, never required, so 0.18 opening this file just doesn't read them.
        added = {
            "meaning_examples": (("trusted", "INTEGER NOT NULL DEFAULT 1"),
                                 ("scope", "TEXT NOT NULL DEFAULT ''")),
            "meaning_judgments": (("candidates", "TEXT NOT NULL DEFAULT '[]'"),
                                  ("features", "TEXT NOT NULL DEFAULT '{}'"),
                                  ("stale", "INTEGER NOT NULL DEFAULT 0"),
                                  ("good", "INTEGER NOT NULL DEFAULT 0")),
            # 0.19.6: the street address written on a block, so his own edit to it still shows.
            # 0.23.0: whether a block Google said it wrote, but that never existed, was written
            # once more, and whether a read ever found it there, so a later "never had" is his
            # removal, not a write to make again (family_gmail.py). Each block kept from before
            # counts as found there (below); each new one is written unseen.
            "family_gmail": (("place", "TEXT NOT NULL DEFAULT ''"), ("rewritten", "INTEGER NOT NULL DEFAULT 0"),
                             ("seen", "INTEGER NOT NULL DEFAULT 0")),
            # 0.21.0: a timed appointment from his mail is busy, at the address an email gave:
            # who sent it, the address found, the one written, and whether it was written busy.
            # 0.22.0: what a read must still find before it's told ("added" or "moved", then
            # "told", or "unconfirmed" once reads haven't found it), how many reads didn't find it,
            # when it was last written, and the batch of the last message that told it (its first
            # message keeps "batch", so the Undo on either message takes it off).
            "mail_dates": (("sender", "TEXT NOT NULL DEFAULT ''"), ("place", "TEXT NOT NULL DEFAULT ''"),
                           ("shown", "TEXT NOT NULL DEFAULT ''"), ("busy", "INTEGER NOT NULL DEFAULT 0"),
                           ("told", "TEXT NOT NULL DEFAULT ''"), ("reads", "INTEGER NOT NULL DEFAULT 0"),
                           ("wrote_at", "TEXT NOT NULL DEFAULT ''"), ("told_batch", "TEXT NOT NULL DEFAULT ''"),
                           # 0.24.0: whose it is (mail_dates.whose): "family" and "unclear" ask on a
                           # card and never go on his Gmail calendar by themselves.
                           ("cal", "TEXT NOT NULL DEFAULT ''")),
            # 0.21.1: an input that stops is told (inputs.py). Its outage: the last failure's
            # kind, the first failure, how many failures and refusals were seen, what he was told
            # and by which message, whether a digest named it, when one he knew about came back,
            # and the name it was last read under. An input already failing when this version
            # first opens the file starts its outage over at its next failure.
            "inputs": (("kind", "TEXT NOT NULL DEFAULT ''"), ("failing_since", "TEXT"),
                       ("failures", "INTEGER NOT NULL DEFAULT 0"),
                       ("refusals", "INTEGER NOT NULL DEFAULT 0"),
                       ("told_at", "TEXT"), ("told_kind", "TEXT NOT NULL DEFAULT ''"),
                       ("told_outbox", "INTEGER"), ("named", "INTEGER NOT NULL DEFAULT 0"),
                       ("back_at", "TEXT"), ("label", "TEXT NOT NULL DEFAULT ''")),
            # 0.22.0: a receipt goes out only once a read finds what was written: how many reads
            # haven't found it yet (meaning_live.py, family_add.py).
            # 0.23.0: an outcome a write couldn't confirm is settled by reading (calendar_change.py,
            # family_add.py): each write recorded before it's sent, and how the reads are going.
            "meaning_receipts": (("reads", "INTEGER NOT NULL DEFAULT 0"),),
            "family_adds": (("reads", "INTEGER NOT NULL DEFAULT 0"), ("settle_json", "TEXT NOT NULL DEFAULT ''")),
            "calendar_changes": (("settle_json", "TEXT NOT NULL DEFAULT ''"),),
            # 0.26.3: a copy's record revision (FAMILY_COPY_REVS), the write identity an ended copy's removal
            # and its Undo compare, never a clock reading.
            "family_copies": (("rev", "INTEGER NOT NULL DEFAULT 0"),),
            # 0.29.0: a random token minted with each outbox row as it is queued, the key of its send in the outward
            # record (outward.py, Outbox._mark): a rewound ledger queuing the same row again matches its line, and a
            # new row, even one given the same row id, never does. A row from before has none and isn't recorded.
            "outbox": (("token", "TEXT NOT NULL DEFAULT ''"),),
            # 0.29.4: who told him of a sync health item ("sync": its own line, "watch": the input watch's,
            # "quiet": nothing to say) and the outbox row of the sync's own line, so a line still waiting is taken
            # back when its problem clears first, and "working again" follows only a line of its own.
            # Round 2: why it failed ("connection": no answer; else what was refused), so a failed write folds into a
            # read outage he was told of only when both are the same lost connection.
            "sync_health": (("told_by", "TEXT NOT NULL DEFAULT 'sync'"), ("told_outbox", "INTEGER"),
                            ("why", "TEXT NOT NULL DEFAULT ''"))}
        with self.tx() as db:              # all or nothing: a stop halfway leaves the file as it was
            unread = "reads" not in {r[1] for r in db.execute("PRAGMA table_info(meaning_receipts)")}
            untold = "told_by" not in {r[1] for r in db.execute("PRAGMA table_info(sync_health)")}
            unseen = "seen" not in {r[1] for r in db.execute("PRAGMA table_info(family_gmail)")}
            for table, cols in added.items():
                have = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
                for name, decl in cols:
                    if name not in have:
                        db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
            if unread:
                # Once, as 0.22.0 first opens the file: a receipt still waiting to go out was never
                # read back, so it waits for a read like any new one, and nothing goes out unread.
                db.execute("UPDATE meaning_receipts SET state='written' WHERE state='new'")
            if unseen:
                # Once, as 0.23.0 first opens the file: a block an earlier version kept was written
                # and kept by versions that retired blocks gone missing, so each counts as found
                # there, and Google later having nothing for it is his removal, never a write again.
                db.execute("UPDATE family_gmail SET seen=1")
            if untold:
                _rehome_sync_health(db)
            for sql in FAMILY_COPY_REVS:
                db.execute(sql)
            db.execute("INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)", (CARD_MARKS_SINCE, iso(self.clock())))
        self.copy_revs_problem = self._copy_revs_check()

    def _copy_revs_check(self) -> str:
        """0.26.3, round 2: both revision triggers (FAMILY_COPY_REVS) are there, firing on every write, and the
        counter's row with them. "" when they are; otherwise the problem, said in /status and the digest
        (controller.startup), and an ended event's copy never goes with it (calendar_change._pool)."""
        try:
            have = {r[0]: r[1] or "" for r in self.db.execute(
                "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='family_copies'")}
            counter = self.db.execute("SELECT n FROM row_revs WHERE name='family_copies'").fetchone()
            recursive = self.db.execute("PRAGMA recursive_triggers").fetchone()[0]
        except sqlite3.Error:
            return COPY_REVS_PROBLEM
        if counter is None or recursive or any(name not in have or " WHEN " in have[name].upper()
                                               for name in FAMILY_COPY_TRIGGERS):
            return COPY_REVS_PROBLEM
        return ""

    @property
    def copy_revs_ok(self) -> bool:
        return not getattr(self, "copy_revs_problem", COPY_REVS_PROBLEM)

    def _rules_need_a_tap(self) -> None:
        """Once, on the first open by 0.5.1 or later: rules stored before his tap existed
        stop being active, so their text can't reach a prompt until he keeps them. No
        table changes, and no version bump: 0.5.0 opening this file just ignores them."""
        if self.get_meta("rules_need_tap") is not None:
            return
        with self.tx() as db:
            db.execute("UPDATE rules SET state='legacy_pending'"
                       " WHERE state IN ('active','quarantined')")
            db.execute("UPDATE rules SET state='legacy_superseded' WHERE state='superseded'")
            self.set_meta("rules_need_tap", "1", db)

    # -- plumbing ------------------------------------------------------
    def _key(self) -> str:
        return f"mem:{id(self)}" if not self.path or self.path == ":memory:" else os.path.abspath(self.path)

    def tx(self):
        """One write transaction (_tx). Fails at once with LedgerFenced while a staged restore fences the ledger."""
        return self._tx(None)

    def outbox_tx(self):
        """Fifteenth round: the one write a staged restore's fence lets through, the outbox's own delivery
        bookkeeping (sent marks, retries, a card's button binds), so the restart card goes out and nothing is
        posted twice. Nothing else may use it: the exemption is this method, not an argument any caller can pass.
        Sixteenth round: asserted at run time. _tx takes the exemption only as this module's private pass, which only
        this method hands it; anything else (True included) is refused with a TypeError. Seventeenth round, said
        plainly: this is a guard against accidents (a stray flag or a wrong argument), not against intent. Python
        code in the same process can reach a module-private name, so the pass stops mistakes, not a caller set on
        getting past the fence; the controller stays the ledger's one writer by design and by review."""
        return self._tx(_OUTBOX_PASS)

    @contextmanager
    def _tx(self, exempt_pass):
        """One write transaction. BEGIN IMMEDIATE so two writers can never
        interleave a read-check-write. Twelfth round: while another thread holds this ledger's
        writers off (hold_writers, the migration), it waits until that's over. Fourteenth round: while a
        restore is staged (fence) it fails at once with LedgerFenced, unless fence_exempt (the outbox's own
        delivery bookkeeping, so the restart card and replies still go out)."""
        if exempt_pass is not None and exempt_pass is not _OUTBOX_PASS:
            raise TypeError("the fence exemption is the outbox's own (Ledger.outbox_tx)")
        fence_exempt = exempt_pass is _OUTBOX_PASS
        key, me = self._key(), threading.get_ident()
        with _GATE:
            if key in _FENCED and not fence_exempt:
                raise LedgerFenced(_FENCED[key])
            if _HELD.get(key, me) != me:
                self._wait_for_hold(key, me)
            mine = _ACTIVE.setdefault(key, {})
            mine[me] = mine.get(me, 0) + 1
        try:
            self.db.execute("BEGIN IMMEDIATE")
            try:
                yield self.db
            except BaseException:
                # Twenty-fourth round: a transaction already ended under it (TransactionAborted closed and opened the
                # connection again, or rolled it back) has nothing left to roll back; the error goes on as it was.
                if self.db.in_transaction:
                    self.db.execute("ROLLBACK")
                raise
            else:
                self.db.execute("COMMIT")
        finally:
            with _GATE:
                mine = _ACTIVE.get(key, {})
                mine[me] = mine.get(me, 1) - 1
                if mine[me] <= 0:
                    mine.pop(me, None)
                _GATE.notify_all()

    def _wait_for_hold(self, key: str, me: int) -> None:
        """Called with _GATE held, when another thread holds this ledger's writers off (thirteenth round)."""
        name = threading.current_thread().name
        _CROSS.append({"file": os.path.basename(key), "thread": name, "waited_s": 0.0})
        if STRICT_HOLD:
            raise AssertionError(f"a ledger write from thread {name} while another thread holds the writers")
        start = time.monotonic()
        while _HELD.get(key, me) != me:
            _GATE.wait(WRITER_WAIT_S)
            waited = time.monotonic() - start
            _CROSS[-1]["waited_s"] = round(waited, 1)
            if _HELD.get(key, me) == me:
                break
            if waited >= WRITER_WAIT_MAX_S:
                logging.getLogger("harness.ledger").error(
                    "a ledger write on thread %s gave up after %.0fs waiting for the hold", name, waited)
                raise LedgerBusy(f"the ledger was held for {waited:.0f}s")
            logging.getLogger("harness.ledger").warning(
                "a ledger write on thread %s has waited %.0fs for the hold; trying again", name, waited)

    def engage_hold(self) -> None:
        """Thirteenth round: holds this ledger's writers off from this thread until release_hold (a staged
        restore: everything from now on is set aside at the restart). Other threads' writes wait, bounded."""
        key, me = self._key(), threading.get_ident()
        with _GATE:
            if _HELD.get(key) not in (None, me):
                raise TimeoutError("another hold on the ledger is on")
            _HELD[key] = me
            _GATE.notify_all()

    def fence(self, reason: str) -> None:
        """Fourteenth round: a restore is staged. From now until the restart every write fails at once with
        LedgerFenced(reason) (no lock is held, so nothing ever waits on it), except the outbox's delivery marks."""
        with _GATE:
            _FENCED[self._key()] = reason or "a restore is staged"
            _GATE.notify_all()

    def unfence(self) -> None:
        with _GATE:
            _FENCED.pop(self._key(), None)
            _GATE.notify_all()

    @property
    def fenced(self) -> str:
        """The fence's plain reason while a staged restore fences writes, else ""."""
        with _GATE:
            return _FENCED.get(self._key(), "")

    def release_hold(self) -> None:
        key, me = self._key(), threading.get_ident()
        with _GATE:
            if _HELD.get(key) == me:
                _HELD.pop(key, None)
            _GATE.notify_all()

    @contextmanager
    def hold_writers(self, timeout_s: float = 60.0):
        """Twelfth round: every other thread's write transaction on this ledger file waits until this ends,
        and the ones already open are drained first (each runs to its end). For the migration at startup: the
        poller, Discord taps and the handover service write only through tx(), so none of them interleaves
        with the backup or the migration. Nested holds on the same thread are fine. Raises TimeoutError when
        an open transaction doesn't end within timeout_s (nothing is held then)."""
        key, me = self._key(), threading.get_ident()
        with _GATE:
            if _HELD.get(key) == me:
                nested = True
            else:
                nested = False
                if not _GATE.wait_for(lambda: key not in _HELD, timeout_s):
                    raise TimeoutError("another hold on the ledger didn't end")
                _HELD[key] = me
                drained = _GATE.wait_for(
                    lambda: not any(n for t, n in _ACTIVE.get(key, {}).items() if t != me), timeout_s)
                if not drained:
                    _HELD.pop(key, None)
                    _GATE.notify_all()
                    raise TimeoutError("a write transaction on the ledger didn't end")
        try:
            yield
        finally:
            if not nested:
                with _GATE:
                    _HELD.pop(key, None)
                    _GATE.notify_all()

    def writers_held(self) -> bool:
        with _GATE:
            return self._key() in _HELD

    def now(self) -> datetime:
        return self.clock()

    def close(self) -> None:
        """Fold the write-ahead log into the main file and close, so a cold
        backup taken after the add-on stops is one self-contained file."""
        try:
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            self.db.close()

    def integrity_ok(self) -> bool:
        return self.db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"

    def get_meta(self, key: str) -> str | None:
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def meta_record(self, key: str):
        """Thirtieth round: a record kept as JSON text read back with his words as OwnerText (scrub.loads); None when
        there's none or it doesn't read."""
        raw = self.get_meta(key)
        if raw is None:
            return None
        try:
            return _scrub.loads(raw)
        except ValueError:
            return None

    def set_meta(self, key: str, value: str, db=None) -> None:
        (db or self.db).execute(
            "INSERT INTO meta(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, _scrubbed_json(value)))

    def event(self, kind: str, detail: dict | str, db=None) -> None:
        # Twenty-sixth round: exception text in an event's fields is scrubbed here, at the sink.
        # Thirtieth round: his words in it (OwnerText) kept with their tag (scrub.dumps), so they read back as his.
        text = _scrubbed_json(detail) if isinstance(detail, str) else _scrub.dumps(detail, sort_keys=True)
        (db or self.db).execute(
            "INSERT INTO events(at, kind, detail) VALUES(?, ?, ?)",
            (iso(self.now()), kind, text))

    # -- ingress ------------------------------------------------------
    # Inbound ids and message ids all belong to ONE bot. A new bot token
    # (after a reset, or a replaced token) means new ids, so they are
    # scoped by the bot's id.
    def bot_id(self) -> int:
        return int(self.get_meta("bot_id") or 0)

    def set_bot(self, bot_id: int) -> bool:
        """Record which bot this ledger is talking to. Returns True if it
        changed."""
        if not isinstance(bot_id, int) or bot_id <= 0:
            raise LedgerError(f"not a bot id: {bot_id!r}")
        old = self.bot_id()
        if old == bot_id:
            return False
        with self.tx() as db:
            self.set_meta("bot_id", str(bot_id), db)
            self.event("bot_changed", {"from": old, "to": bot_id}, db=db)
        return True

    def ingest(self, batch: Iterable) -> list[str]:
        """Record a batch of chat.Decision in ONE transaction. Returns new
        job ids.

        Rejected input is recorded minimally -- ids and the reason -- and
        its text is never stored. Accepted messages become jobs. An empty
        batch proves the path to him is up (last_poll_success)."""
        batch = list(batch)
        now = iso(self.now())
        new_jobs: list[str] = []
        if not batch:
            # Recording every check would be thousands of writes a day to
            # the Pi's storage for nothing; once a minute is enough.
            last = self.last_poll_success()
            if last is not None and (self.now() - last).total_seconds() < 60:
                return []
            with self.tx() as db:
                self.set_meta("last_poll_success", now, db)
            return []
        bot = self.bot_id()
        with self.tx() as db:
            for d in batch:
                inc = d.incoming
                cur = db.execute(
                    "INSERT OR IGNORE INTO updates(bot_id, update_id, kind, user_id, chat_id,"
                    " message_id, accepted, reason, received_at)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (bot, inc.update_id, inc.kind, inc.user_id, inc.chat_id,
                     inc.message_id, int(d.accepted), d.reason, now))
                if cur.rowcount == 0:
                    continue        # delivered twice: already here
                if d.accepted and d.job_kind is not None:
                    job_id = str(uuid.uuid4())
                    db.execute(
                        "INSERT INTO jobs(id, bot_id, chat_id, message_id, kind, state,"
                        " text_hash, reply_to_message_id, created_at, updated_at)"
                        " VALUES(?,?,?,?,?,?,?,?,?,?)",
                        (job_id, bot, inc.chat_id, inc.message_id, d.job_kind, "received",
                         canonical_hash(inc.text or ""), inc.reply_to_message_id,
                         now, now))
                    db.execute("INSERT INTO job_text(job_id, text) VALUES(?, ?)",
                               (job_id, inc.text or ""))
                    new_jobs.append(job_id)
            self.set_meta("last_poll_success", now, db)
        return new_jobs

    def last_poll_success(self) -> datetime | None:
        v = self.get_meta("last_poll_success")
        return datetime.fromisoformat(v) if v else None

    def meta_time(self, key: str) -> datetime | None:
        v = self.get_meta(key)
        return datetime.fromisoformat(v) if v else None

    def run_time_kept(self, db=None) -> float | None:
        """The run time the ledger holds now (migrate.uptime's value); None when none is kept or it doesn't read
        (review round 2 of pull request 185: never taken as 0.0)."""
        row = (db or self.db).execute("SELECT value FROM meta WHERE key=?", (RUN_TIME,)).fetchone()
        try:
            v = float(row[0]) if row and row[0] is not None else None
        except (TypeError, ValueError):
            return None
        return v if v is not None and v >= 0 and v == v and v != float("inf") else None

    def stamp_run_time(self, job_ids, what: str, db=None) -> None:
        """Review round 1 of pull request 185: the run time now, as `what` ("proposal" or "card") of each job, for
        waiting.expire's age evidence. The value kept is the ledger's (it lags the live run time by at most a
        heartbeat, which expire allows for), so it never reads later than the event it stamps."""
        conn = db or self.db
        now = self.run_time_kept(conn)
        if now is None:                  # review round 2: no run time read, so no stamp (never 0.0)
            return
        for job_id in {j for j in job_ids if j}:
            key = f"{RUN_TIME_STAMP}{job_id}"
            row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
            try:
                kept = json.loads(row[0]) if row and row[0] else {}
            except (TypeError, ValueError):
                kept = {}
            kept = kept if isinstance(kept, dict) else {}
            kept[what] = round(now, 1)
            self.set_meta(key, json.dumps(kept, sort_keys=True), conn)

    def stamp_card_run_time(self, *, job_id=None, binds=None, db=None) -> None:
        """A card of a job (its own job id, and the job of every approval it binds) minted, queued or posted now."""
        conn = db or self.db
        jobs = {job_id} if job_id else set()
        for b in binds or []:
            if isinstance(b, dict) and b.get("type") == "approval" and isinstance(b.get("nonce"), str):
                row = conn.execute("SELECT p.job_id FROM approvals a JOIN proposals p ON p.id=a.proposal_id"
                                   " WHERE a.nonce=?", (b["nonce"],)).fetchone()
                if row is not None:
                    jobs.add(row[0])
        self.stamp_run_time(jobs, "card", conn)

    def set_meta_time(self, key: str, when: datetime, db=None) -> None:
        self.set_meta(key, iso(when), db)

    # -- jobs -----------------------------------------------------------
    def job(self, job_id: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()

    def made_job(self, chat_id: int, text: str, *, kind: str, db, reply_to: int | None = None,
                 created_at: str | None = None, engine: str | None = None,
                 started_at: str | None = None, state: str = "running") -> str:
        """A request the harness makes itself, under an id no Discord message can have: one part of
        a message (part_job), or a date from his mail he sent to Family (controller). Born running,
        so it goes on to proposed like any request; never run on a model."""
        n = db.execute("SELECT COUNT(*) FROM jobs WHERE chat_id=? AND message_id<0", (chat_id,)).fetchone()[0]
        new = str(uuid.uuid4())
        now = iso(self.now())
        db.execute("INSERT INTO jobs(id, bot_id, chat_id, message_id, kind, state, text_hash,"
                   " reply_to_message_id, created_at, updated_at, engine, started_at)"
                   " VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                   (new, self.bot_id(), chat_id, -(n + 1), kind, state, canonical_hash(text),
                    reply_to, created_at or now, now, engine, started_at))
        db.execute("INSERT INTO job_text(job_id, text) VALUES(?, ?)", (new, text))
        return new

    def part_job(self, job_id: str, *, db) -> str:
        """Another request for one part of a message (runner._split): its own proposal, card and
        receipt, with his words and their flags."""
        job = db.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        new = self.made_job(job["chat_id"], self.job_text(job_id), kind="message_part", db=db,
                            reply_to=job["reply_to_message_id"], created_at=job["created_at"],
                            engine=job["engine"], started_at=job["started_at"])
        flags = self.get_meta(f"job_flags:{job_id}")
        if flags:
            self.set_meta(f"job_flags:{new}", flags, db)
        root = self.get_meta(f"job_parent:{job_id}") or job_id
        self.set_meta(f"job_parent:{new}", root, db)     # its message: its card's quote, its reruns
        return new

    def job_text(self, job_id: str) -> str:
        row = self.db.execute("SELECT text FROM job_text WHERE job_id=?",
                              (job_id,)).fetchone()
        return row["text"] if row else ""

    def transition(self, job_id: str, new_state: str, *, receipt: str | None = None,
                   db=None) -> None:
        """Move a job along the state machine. A terminal state requires a
        receipt, so no job can end silently."""
        own = db is None
        ctx = self.tx() if own else _null(db)
        with ctx as d:
            row = d.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
            if row is None:
                raise LedgerError(f"no job {job_id}")
            old = row["state"]
            if new_state not in TRANSITIONS.get(old, set()):
                raise LedgerError(f"job {job_id}: {old} -> {new_state} not allowed")
            if new_state in TERMINAL and not receipt:
                raise LedgerError(f"job {job_id}: terminal {new_state} needs a receipt")
            d.execute("UPDATE jobs SET state=?, updated_at=? WHERE id=?",
                      (new_state, iso(self.now()), job_id))
            if receipt:
                d.execute("INSERT INTO receipts(job_id, kind, detail, created_at)"
                          " VALUES(?,?,?,?)",
                          (job_id, new_state, receipt, iso(self.now())))

    def open_jobs(self) -> list[sqlite3.Row]:
        marks = ",".join("?" * len(TERMINAL))
        return self.db.execute(
            f"SELECT * FROM jobs WHERE state NOT IN ({marks}) ORDER BY created_at",
            tuple(TERMINAL)).fetchall()

    def receipts(self, job_id: str) -> list[sqlite3.Row]:
        return self.db.execute("SELECT * FROM receipts WHERE job_id=? ORDER BY id",
                               (job_id,)).fetchall()

    _JOB_FIELDS = frozenset({"engine", "started_at", "slow_notice_at"})

    def job_set(self, job_id: str, db=None, **fields) -> None:
        bad = set(fields) - self._JOB_FIELDS
        if bad:
            raise LedgerError(f"not settable on a job: {sorted(bad)}")
        sets = ", ".join(f"{k}=?" for k in fields)
        vals = [iso(v) if isinstance(v, datetime) else v for v in fields.values()]
        (db or self.db).execute(f"UPDATE jobs SET {sets} WHERE id=?", (*vals, job_id))

    def jobs_in(self, *states: str) -> list[sqlite3.Row]:
        marks = ",".join("?" * len(states))
        return self.db.execute(
            f"SELECT * FROM jobs WHERE state IN ({marks}) ORDER BY created_at",
            states).fetchall()

    def jobs_since(self, since: datetime, *states: str) -> list[sqlite3.Row]:
        marks = ",".join("?" * len(states))
        return self.db.execute(
            f"SELECT * FROM jobs WHERE state IN ({marks}) AND updated_at>=?"
            " ORDER BY updated_at", (*states, iso(since))).fetchall()

    # -- what the controller said (cards bind to these ids) ---------------
    def record_outbound(self, *, chat_id: int, message_id: int, kind: str,
                        text: str, job_id: str | None = None, db=None) -> None:
        if not isinstance(message_id, int) or message_id <= 0:
            # A card that is not a real message can never be tapped, so never bound.
            raise LedgerError(f"not a real message id: {message_id!r}")
        (db or self.db).execute(
            "INSERT OR REPLACE INTO outbound(bot_id, message_id, chat_id, job_id, kind, text,"
            " created_at) VALUES(?,?,?,?,?,?,?)",
            (self.bot_id(), message_id, chat_id, job_id, kind, text[:4096], iso(self.now())))

    def outbound(self, chat_id: int, message_id: int) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM outbound WHERE bot_id=? AND chat_id=?"
                               " AND message_id=?",
                               (self.bot_id(), chat_id, message_id)).fetchone()

    # -- the outbox: replies are committed with the job, sent after ----------
    # A job's terminal state and the message that tells him about it are
    # written in ONE transaction. Sending happens afterwards and is retried,
    # so a chat outage delays a reply but never loses one, and a crash
    # between the two leaves a queued message, not a silent job.
    # Twenty-first round: what a card's fixed template may say happened, by enum (outbox.Outbox.TEMPLATE_OUTCOMES).
    OUTCOMES = ("done", "not_done", "unverified")

    def enqueue(self, *, chat_id: int, kind: str, text: str, job_id: str | None = None,
                buttons: list | None = None, binds: list | None = None,
                held: bool = False, db=None, once: str | None = None, outcome: str | None = None) -> int:
        """One message queued. Twenty-first round: `once`, a key naming what it's about: a message already queued
        under that key, in any state, is never queued again, and its id is returned. `outcome`, one of OUTCOMES,
        for the fixed template a refused card falls back to.

        Twenty-second round: `once` names the card's purpose, not the tap alone (Ledger.once_key: the tap, the
        card's kind and its outcome or attempt), so a second card with a purpose of its own for one tap (an outcome
        and then its retry card) still goes, while a true duplicate is refused. The outcome is checked before
        anything is written, and the row, its once-key and its outcome are written together under a savepoint, on
        an autocommit connection as inside a transaction: all of them or none."""
        if outcome is not None and outcome not in self.OUTCOMES:
            raise ValueError(f"not an outcome: {outcome}")
        conn = db or self.db
        outer = conn.in_transaction            # twenty-third round: whether a caller's transaction holds it
        conn.execute("SAVEPOINT enqueue")
        try:
            if once is not None:
                had = conn.execute("SELECT value FROM meta WHERE key=?", (f"outbox_once:{once}",)).fetchone()
                if had is not None:
                    conn.execute("RELEASE SAVEPOINT enqueue")
                    return int(had[0])
            now = iso(self.now())
            cur = conn.execute(
                "INSERT INTO outbox(chat_id, job_id, kind, text, buttons_json, binds_json,"
                " state, not_before, created_at, token) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (chat_id, job_id, kind, text,
                 json.dumps(buttons) if buttons else None,
                 json.dumps(binds) if binds else None,
                 "held" if held else "queued", now, now, secrets.token_hex(16)))
            oid = int(cur.lastrowid)
            if kind == "card":
                self.stamp_card_run_time(job_id=job_id, binds=binds, db=conn)   # waiting.expire's age evidence
                for b in binds or []:       # 0.28.2: each approval it binds, marked ever queued, in this same write
                    if isinstance(b, dict) and b.get("type") == "approval" and isinstance(b.get("nonce"), str):
                        conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES(?, '1')",
                                     (CARD_QUEUED + b["nonce"],))
            if once is not None:
                self.set_meta(f"outbox_once:{once}", str(oid), conn)
            if outcome is not None:
                self.set_meta(f"outbox_outcome:{oid}", outcome, conn)
        except BaseException as e:
            # Twenty-third round: the rollback-to and then the release, in a finally, so a failing rollback never
            # replaces the original exception, and never leaves the autocommit connection inside a transaction
            # holding the write lock. If the rollback-to fails the savepoint isn't released (on the autocommit
            # connection that would commit what it holds): its own transaction is rolled back in full (or the
            # connection closed and opened again), and the original exception is raised with the cleanup's chained.
            # Twenty-sixth round: each cleanup error handed off explicitly (_hand_off), chained to the original below.
            kept: list[BaseException] = []
            try:
                conn.execute("ROLLBACK TO SAVEPOINT enqueue")
            except BaseException as rb:        # noqa: BLE001: kept, chained to the original below
                _hand_off(kept, rb)
            finally:
                if not kept:
                    try:
                        conn.execute("RELEASE SAVEPOINT enqueue")
                    except BaseException as rel:   # noqa: BLE001: kept, chained to the original below
                        _hand_off(kept, rel)
            cleanup: BaseException | None = kept[0] if kept else None
            if cleanup is not None:
                # Twenty-fourth round: a distinct error, chained as before (the original, its cause the cleanup's),
                # since the transaction the caller believed pending is gone.
                if isinstance(e, TransactionAborted):
                    raise
                reopened = self._unstick(conn, outer)
                e.__cause__ = cleanup
                aborted = TransactionAborted("the records' transaction was aborted: a savepoint couldn't be cleaned "
                                             "up")
                aborted.reopen_failed = not reopened
                raise aborted from e
            raise
        conn.execute("RELEASE SAVEPOINT enqueue")
        return oid

    def _unstick(self, conn, outer: bool) -> bool:
        """Twenty-third round: after a savepoint whose cleanup failed. Inside a caller's transaction, that
        transaction's own rollback (its exception reaches it) ends it. On the autocommit connection the savepoint
        opened the transaction, so it's rolled back here in full; if even that fails, the connection is closed and
        opened again, so later writes commit. Twenty-fifth round: False only when that reopen itself failed (the
        records have no working connection), which the TransactionAborted it raises carries as reopen_failed."""
        if outer or not conn.in_transaction:
            return True
        try:
            conn.rollback()
            if not conn.in_transaction:
                return True
        except Exception:                      # noqa: BLE001: closed and opened again below
            # Twenty-fifth round: ordinary errors only; anything else (an interrupt) goes on as it is.
            pass
        if conn is not self.db:
            return True
        logging.getLogger("harness.ledger").error("the records' connection was left inside a transaction; it's "
                                                  "opened again")
        try:
            conn.close()
        except Exception:                      # noqa: BLE001: replaced whatever its state
            pass
        try:
            db = sqlite3.connect(self.path, isolation_level=None)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
        except Exception as e:                 # noqa: BLE001: said by the caller's TransactionAborted
            logging.getLogger("harness.ledger").error("the records' connection couldn't be opened again (%s)",
                                                      type(e).__name__)
            return False
        self.db = db
        return True

    @staticmethod
    def once_key(tap: str, kind: str, purpose: str) -> str:
        """Twenty-second round: an outbox once-key for a card about a tap: the tap, the card's kind (its outcome
        card, its retry card, a told-once note) and its purpose (the outcome, or the attempt)."""
        return f"tap:{tap}|{kind}|{purpose}"

    def release_held(self, db=None) -> int:
        cur = (db or self.db).execute(
            "UPDATE outbox SET state='queued', not_before=? WHERE state='held'",
            (iso(self.now()),))
        return cur.rowcount

    def due_outbox(self) -> list[sqlite3.Row]:
        return self.db.execute(
            "SELECT * FROM outbox WHERE state='queued' AND not_before<=? ORDER BY id",
            (iso(self.now()),)).fetchall()

    def outbox_row(self, row_id: int) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM outbox WHERE id=?", (row_id,)).fetchone()

    def outbox_in(self, *states: str) -> list[sqlite3.Row]:
        marks = ",".join("?" * len(states))
        return self.db.execute(f"SELECT * FROM outbox WHERE state IN ({marks}) ORDER BY id",
                               states).fetchall()

    def last_outbound(self, kind: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM outbound WHERE kind=? ORDER BY created_at DESC"
                               " LIMIT 1", (kind,)).fetchone()

    # -- spend (counted locally; prepaid balances are not an instant cutoff) --
    def add_spend(self, *, provider: str, model: str, purpose: str, input_tokens: int,
                  output_tokens: int, usd: float, job_id: str | None = None, db=None) -> None:
        """One charge. With db, inside the caller's transaction (it commits or rolls back with it); else its own."""
        if db is None:
            with self.tx() as db:
                return self.add_spend(provider=provider, model=model, purpose=purpose, input_tokens=input_tokens,
                                      output_tokens=output_tokens, usd=usd, job_id=job_id, db=db)
        now = self.now()
        db.execute(
            "INSERT INTO spend(at, month, provider, model, job_id, purpose,"
            " input_tokens, output_tokens, usd) VALUES(?,?,?,?,?,?,?,?,?)",
            (iso(now), now.strftime("%Y-%m"), provider, model, job_id, purpose,
             int(input_tokens), int(output_tokens), float(usd)))

    def spend_month(self, provider: str, month: str | None = None) -> float:
        month = month or self.now().strftime("%Y-%m")
        row = self.db.execute("SELECT COALESCE(SUM(usd), 0) AS s FROM spend"
                              " WHERE provider=? AND month=?", (provider, month)).fetchone()
        return float(row["s"])

    # -- inputs (for the digest's coverage, and the alerts in inputs.py) ------
    # An outage runs from a failure to the next success: failing_since is its first failure,
    # failures and refusals how many of each were seen in it, told_at, told_kind and told_outbox
    # what he was told and by which message, named whether a digest named it. A success ends it,
    # and when he knew about it, back_at says when, for the next digest.
    def input_ok(self, name: str, label: str = "") -> None:
        """`label`: the name it was read under (a calendar's own name), kept for his messages."""
        with self.tx() as db:
            row = db.execute("SELECT * FROM inputs WHERE name=?", (name,)).fetchone()
            knew = False
            if row is not None and row["failing_since"] is not None:
                reached = told(row) and self._reached(db, row)      # always looked at: it may be dropped
                knew = reached or bool(row["named"])
            db.execute("INSERT INTO inputs(name, last_success_at, label) VALUES(?, ?, ?)"
                       " ON CONFLICT(name) DO UPDATE SET last_success_at=excluded.last_success_at,"
                       " label=CASE WHEN excluded.label<>'' THEN excluded.label ELSE label END,"
                       " back_at=CASE WHEN ? THEN excluded.last_success_at ELSE back_at END,"
                       " failing_since=NULL, failures=0, refusals=0, told_at=NULL, told_kind='',"
                       " told_outbox=NULL, named=0",
                       (name, iso(self.now()), label, 1 if knew else 0))

    def _reached(self, db, row) -> bool:
        """Did the message that told him about this outage go out? One tried already may have, so it
        counts and is never dropped. One still waiting and never tried, that tells of nothing else
        still down, is dropped: the outage it's about is over (Nov 11 review). One that tells of more
        is said again without this one (inputs.Watch.refresh)."""
        box = row["told_outbox"]
        if not box:
            return True
        out = db.execute("SELECT state, attempts FROM outbox WHERE id=?", (box,)).fetchone()
        if out is None or out["state"] == "sent" or (out["state"] == "queued" and out["attempts"]):
            return True
        if out["state"] == "queued" and db.execute(
                "SELECT 1 FROM inputs WHERE told_outbox=? AND name<>? AND failing_since IS NOT NULL",
                (box, row["name"])).fetchone() is None:
            db.execute("UPDATE outbox SET state='dropped' WHERE id=?", (box,))
            self.event("input_message_dropped", {"input": row["name"], "outbox": box}, db=db)
        return False

    def input_failed(self, name: str, error: str, kind: str = "") -> None:
        """`error`: what went wrong, in his words. `kind`: "refused" or "denied" for what only he
        can fix, told from its second (inputs.py); anything else waits six hours. An outage opens
        at the first failure, or again when the open one began before the last success (a file
        an older version wrote to in between): counts and what he was told start over."""
        now = iso(self.now())
        new = "(failing_since IS NULL OR (last_success_at IS NOT NULL AND failing_since<last_success_at))"
        with self.tx() as db:
            db.execute("INSERT INTO inputs(name, last_error_at, last_error, kind, failing_since, failures,"
                       " refusals) VALUES(?, ?, ?, ?, ?, 1, ?)"
                       " ON CONFLICT(name) DO UPDATE SET last_error_at=excluded.last_error_at,"
                       " last_error=excluded.last_error, kind=excluded.kind,"
                       f" failing_since=CASE WHEN {new} THEN excluded.failing_since ELSE failing_since END,"
                       f" failures=CASE WHEN {new} THEN 1 ELSE failures+1 END,"
                       f" refusals=CASE WHEN {new} THEN excluded.refusals ELSE refusals+excluded.refusals END,"
                       f" told_at=CASE WHEN {new} THEN NULL ELSE told_at END,"
                       f" told_kind=CASE WHEN {new} THEN '' ELSE told_kind END,"
                       f" told_outbox=CASE WHEN {new} THEN NULL ELSE told_outbox END,"
                       f" named=CASE WHEN {new} THEN 0 ELSE named END",
                       (name, now, _scrub.scrub(error)[:300], kind, now, 1 if kind in NEEDS_HIM else 0))

    def inputs(self) -> dict[str, sqlite3.Row]:
        return {r["name"]: r for r in self.db.execute("SELECT * FROM inputs")}


class _null:
    """Context manager that reuses an open transaction."""
    def __init__(self, db):
        self.db = db

    def __enter__(self):
        return self.db

    def __exit__(self, *exc):
        return False
