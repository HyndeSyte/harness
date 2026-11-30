"""Harness 0.25.0, round 2: the post-update self-check is gone. Nothing is held after an update, nothing is made on
any calendar or account to test it, and protection lives at each real write: a calendar whose answer shows it
didn't honour the version sent (a write that changed the event and kept its version, or no strong version
offered) gets that change on a card marked Unprotected, decided per write and kept. Requests 0.24.x held come
back once, each on one fresh card, restarts included; approvals and writes started under the version before an
install are reconciled, never replayed blind. All names and ids invented.
"""
import json
import pathlib
from urllib.parse import unquote, urlsplit

import pytest

from harness import calendar_change, migrate
from harness.net import HttpResponse
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (Morning, ask, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import DROP_SWIM, MOVE_SWIM, SWIM_PATH, swim_at, swim_ics
from test_handover_round6 import card_for
from test_handover_round10 import _weak_etags
from fake_caldav import no_network  # noqa: F401  (autouse)

ROOT = pathlib.Path(__file__).resolve().parents[1]
APP = ROOT / "harness" / "app" / "harness"
SWIM_LATER = change("family", "move", "Swim", start=at(18).isoformat(), end=at(19).isoformat())


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def seed_swim(m):
    m.icloud.seed(SWIM_PATH, swim_ics("20261111T210000Z", "20261111T220000Z"))


def keeps_versions(m):
    """iCloud taking every write and leaving the event's version as it was: its version check is broken, since a
    write sent later with that same old version would be taken too."""
    real = m.icloud.request

    def request(method, url, *, headers=None, **kw):
        path = unquote(urlsplit(url).path)
        old = m.icloud.events.get(path)
        got = real(method, url, headers=headers, **kw)
        if method == "PUT" and old and got.status < 300 and path in m.icloud.events:
            m.icloud.events[path] = (old[0], m.icloud.events[path][1])
            got = HttpResponse(got.status, {**got.headers, "etag": old[0]}, got.body)
        return got
    m.icloud.request = request


# -- 1. no self-check: nothing made, nothing run --------------------------------------------------------------

def test_the_self_check_is_gone():
    assert not (APP / "self_check.py").exists()
    from harness import caldav, net
    assert "MKCALENDAR" not in net.CalDavTransport.METHODS
    assert not hasattr(caldav, "CheckCollection")
    for name in ("calendar_change.py", "migrate.py", "controller.py", "runner.py", "caldav.py"):
        text = (APP / name).read_text(encoding="utf-8")
        assert "self_check" not in text and "Harness self-check" not in text, name


def test_an_install_makes_nothing_and_holds_nothing(m):
    seed_swim(m)
    m.c.tick()
    before = list(m.icloud.log)
    got = migrate.install(m.ledger, m.cc, version="0.25.0", build="b-round2-test")
    m.c.tick()
    m.c.tick()
    assert got and "self_check" not in got
    assert not [x for x in m.icloud.log[len(before):] if x[0] in ("PUT", "DELETE", "MKCALENDAR")]
    assert calendar_change.closed_providers(m.ledger) == []
    out = m.tells("move swim to 5 today", ask(MOVE_SWIM))
    assert out["status"] == "executed" and swim_at(m) == "20261111T220000Z"


# -- 2. protection at each real write -------------------------------------------------------------------------

def test_an_update_with_a_broken_version_check_goes_on_a_card_not_silently_through(m):
    seed_swim(m)
    keeps_versions(m)
    out = m.tells("move swim to 5 today", ask(MOVE_SWIM))
    # The first write is the one that shows it: it landed, and its receipt says so plainly.
    assert out["status"] == "executed" and swim_at(m) == "20261111T220000Z"
    receipt = [t for t in m.seen() if t.startswith("Done")][-1]
    assert "Unprotected: Family took this change and left the event's version as it was" in receipt
    seen = calendar_change.unprotected_seen(m.ledger)
    assert "family" in seen and "left its version" in seen["family"]["why"]
    # From then on, even with the no-card path on: a card marked Unprotected, nothing written without his tap.
    m.clock.advance(seconds=600)
    out = m.tells("actually make swim 6", ask(SWIM_LATER))
    assert out["status"] == "waiting for his tap"
    assert swim_at(m) == "20261111T220000Z"
    card = m.seen()[-1]
    assert "Unprotected: Family is changed without the calendar's version check" in card
    assert "An earlier write found Family doesn't honour that check" in card
    m.tap("Approve")
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T230000Z"
    # Kept in the ledger: never undone by Harness itself, a restart included.
    assert "family" in calendar_change.unprotected_seen(m.ledger)
    assert not m.cc.fast_path_ok({"changes": [SWIM_LATER]})


def test_no_version_offered_sends_nothing_and_comes_on_an_unprotected_card(m):
    seed_swim(m)
    _weak_etags(m)
    m.tells("no swim today", ask(DROP_SWIM))
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) is not None                                   # nothing sent without his tap
    said = "\n".join(m.seen())
    assert "Not applied" in said and "offered no version to guard it" in said
    assert "It follows on a card marked Unprotected" in said
    assert "Unprotected: Family is changed without the calendar's version check" in m.seen()[-1]
    assert "family" in calendar_change.unprotected_seen(m.ledger)
    m.tap("Approve")
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) is None
    done = [t for t in m.seen() if t.startswith("Done")]
    assert done and "Unprotected: Family was changed without the calendar's version check" in done[-1]


@pytest.mark.card_only
def test_a_card_from_before_the_finding_is_offered_again_marked_unprotected(m):
    seed_swim(m)
    card_for(m, "move swim to 5 today", ask(MOVE_SWIM))
    assert "Unprotected" not in m.seen()[-1]
    with m.ledger.tx() as db:                                      # an earlier write found it meanwhile
        m.ledger.set_meta(calendar_change.UNPROTECTED_SEEN, json.dumps(
            {"family": {"at": "2026-11-11T09:00:00-05:00", "why": "test", "write": ""}}), db)
    m.tap("Approve")
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T210000Z"                         # not written on the old card
    assert "Unprotected: Family" in m.seen()[-1]
    m.tap("Approve")
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T220000Z"


# -- 3 and 4. requests 0.24.x held: one fresh card each, restarts included ------------------------------------

def hold_like_0_24(m, words, output, at_iso):
    """A request as 0.24.x held it: its proposal open with no Approve, and its record in the held queue."""
    pid = card_for(m, words, ask(output))
    with m.ledger.tx() as db:
        db.execute("DELETE FROM approvals WHERE proposal_id=?", (pid,))
        m.ledger.set_meta(f"{calendar_change.HELD}{pid}", json.dumps(
            {"job": "", "providers": [output["calendar"]], "at": at_iso}), db)
    return pid


def carded(m) -> dict:
    """Each held request's fresh card, by its old proposal, from the markers saved with each card."""
    out = {}
    for key, value in m.ledger.db.execute("SELECT key, value FROM meta WHERE key LIKE ?",
                                          (f"{calendar_change.HELD_CARD}%",)):
        got = json.loads(value)
        out.setdefault(got["from"], []).append(got["card"])
    return out


def cards_for(m, old_pid) -> int:
    """Open cards for the same message as a held request, other than the held one itself."""
    p = m.ledger.db.execute("SELECT job_id FROM proposals WHERE id=?", (old_pid,)).fetchone()
    root = m.ledger.get_meta(f"job_parent:{p['job_id']}") or p["job_id"]
    jobs = [root] + json.loads(m.ledger.get_meta(f"job_parts:{root}") or "[]")
    marks = ",".join("?" * len(jobs))
    return m.ledger.db.execute(f"SELECT COUNT(*) FROM proposals WHERE job_id IN ({marks}) AND id<>? AND "
                               "state='proposed'", (*jobs, old_pid)).fetchone()[0]


def two_held(m, monkeypatch):
    seed_swim(m)
    monkeypatch.setattr(m.cc, "held_card", None)                   # nothing comes back while we set it up
    a = hold_like_0_24(m, "move swim to 5 today", MOVE_SWIM, "2026-11-11T08:00:00-05:00")
    b = hold_like_0_24(m, "add the dentist at 3 tomorrow",
                       change("gmail", "add", "Dentist", dates="", start=at(15, day=12).isoformat(),
                              end=at(16, day=12).isoformat()), "2026-11-11T08:05:00-05:00")
    monkeypatch.undo()
    return a, b


@pytest.mark.card_only
def test_each_held_request_comes_back_on_one_fresh_card(m, monkeypatch):
    a, b = two_held(m, monkeypatch)
    m.c.tick()
    m.c.tick()
    m.c.outbox.flush()
    assert {k: len(v) for k, v in carded(m).items()} == {a: 1, b: 1}
    assert cards_for(m, a) == 1 and cards_for(m, b) == 1
    assert not m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE ?", (f"{calendar_change.HELD}%",)).fetchone()
    for pid in (a, b):
        assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] == "superseded"
    # The dates and times are those resolved when his message came, never read again from now.
    new = carded(m)[b][0]
    params = json.loads(m.ledger.db.execute("SELECT params_json FROM proposals WHERE id=?", (new,)).fetchone()[0])
    assert params["changes"][0]["start"] == at(15, day=12).isoformat()
    assert sum("after an earlier update" in t for t in m.seen()) == 2
    assert swim_at(m) == "20261111T210000Z"                          # a card, never written by itself
    # More ticks and a restart bring nothing more.
    m.c.tick()
    m.cc.release_held()
    assert cards_for(m, a) == 1 and cards_for(m, b) == 1


class Died(BaseException):
    """The process going away mid-migration: nothing catches it."""


@pytest.mark.card_only
def test_a_restart_during_the_migration_leaves_one_card_each(m, monkeypatch):
    a, b = two_held(m, monkeypatch)
    real = m.cc.held_card
    calls = []

    def dies(p, changes, why, saved):
        calls.append(p["id"])
        if len(calls) == 1:
            def then_die(db, new_pid):                              # the card is written, then the process dies
                saved(db, new_pid)
                raise Died()
            return real(p, changes, why, then_die)
        if len(calls) == 2:
            real(p, changes, why, saved)                            # this one's card is saved
            raise Died()                                            # and the process dies right after
        return real(p, changes, why, saved)
    m.cc.held_card = dies
    with pytest.raises(Died):
        m.cc.release_held()                                         # the first card's transaction is rolled back
    assert carded(m) == {} and cards_for(m, a) == 0
    assert m.ledger.get_meta(f"{calendar_change.HELD}{a}") is not None     # its record is kept until its card is
    with pytest.raises(Died):
        m.cc.release_held()                                         # a restart: the first card saved, then death
    assert {k: len(v) for k, v in carded(m).items()} == {a: 1}
    m.cc.held_card = real
    m.cc.release_held()                                             # the next start
    m.cc.release_held()
    assert {k: len(v) for k, v in carded(m).items()} == {a: 1, b: 1}
    assert cards_for(m, a) == 1 and cards_for(m, b) == 1


@pytest.mark.card_only
def test_a_held_request_already_applied_or_carded_is_only_retired(m, monkeypatch):
    a, b = two_held(m, monkeypatch)
    with m.ledger.tx() as db:
        db.execute("UPDATE proposals SET state='executed' WHERE id=?", (a,))     # applied meanwhile
        db.execute("UPDATE proposals SET state='superseded' WHERE id=?", (b,))   # replaced by a correction
    assert m.cc.release_held() == 0
    assert carded(m) == {}
    assert not m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE ?", (f"{calendar_change.HELD}%",)).fetchone()
    assert calendar_change.held_id(a) == calendar_change.held_id(a) != calendar_change.held_id(b)


# -- 5. the fence at an install --------------------------------------------------------------------------------

@pytest.mark.card_only
def test_an_approval_from_the_version_before_is_read_again_on_a_card_never_written_blind(m):
    seed_swim(m)
    pid = card_for(m, "move swim to 5 today", ask(MOVE_SWIM))
    with m.ledger.tx() as db:                                       # tapped under the version before, not started
        db.execute("UPDATE proposals SET state='approved' WHERE id=?", (pid,))
        db.execute("UPDATE jobs SET state='approved' WHERE id=(SELECT job_id FROM proposals WHERE id=?)", (pid,))
        got = migrate.install(m.ledger, m.cc, version="0.25.0", build="b-fence-test", db=db)
    assert got["fenced"] == {"writes": 0, "approvals": 1}
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T210000Z"
    assert "approved just before Harness was updated" in m.seen()[-1]
    m.tap("Approve")
    m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T220000Z"


def test_a_write_cut_short_by_an_update_is_read_and_carded_never_sent_again(m):
    seed_swim(m)
    m.icloud.force_status = 503                                     # not applied, and no answer it can trust
    m.tells("move swim to 5 today", ask(MOVE_SWIM))
    row = m.ledger.db.execute("SELECT state FROM calendar_changes").fetchone()
    assert row["state"] == "settling"
    puts = sum(1 for x in m.icloud.log if x[0] == "PUT")
    got = migrate.install(m.ledger, m.cc, version="0.25.0", build="b-fence-write")
    assert got["fenced"] == {"writes": 1, "approvals": 0}
    for _ in range(4):
        m.clock.advance(seconds=120)
        m.c.tick()
    m.c.outbox.flush()
    assert sum(1 for x in m.icloud.log if x[0] == "PUT") == puts    # never sent again blind
    assert swim_at(m) == "20261111T210000Z"
    said = "\n".join(m.seen())
    assert "Not written again" in said and "being written when Harness was updated" in said
    assert "Approve" in m.labels()


def test_a_write_from_the_version_before_that_landed_is_marked_done(m):
    seed_swim(m)
    m.icloud.drop_response_next = True                              # it lands; its answer is lost
    m.tells("move swim to 5 today", ask(MOVE_SWIM))
    assert m.ledger.db.execute("SELECT state FROM calendar_changes").fetchone()["state"] == "settling"
    migrate.install(m.ledger, m.cc, version="0.25.0", build="b-fence-landed")
    for _ in range(4):
        m.clock.advance(seconds=120)
        m.c.tick()
    m.c.outbox.flush()
    assert swim_at(m) == "20261111T220000Z"
    assert m.ledger.db.execute("SELECT state FROM calendar_changes").fetchone()["state"] == "done"


# -- 6. Cain's rules -------------------------------------------------------------------------------------------

def test_cains_rules_have_no_smoke_run_turn_on_held_cards_or_self_check():
    rules = (ROOT / "cain/rootfs/opt/cain/CLAUDE.md").read_text(encoding="utf-8")
    para = rules[rules.index("- Nothing is held after an update (0.25.0)"):]
    para = para[:para.index("\n- ")]
    assert "no smoke run, no Turn on, no held cards and no self-check" in para
    assert "cards marked Unprotected" in para
    assert "test calendar" not in rules and "check after installing ... failed" not in rules
