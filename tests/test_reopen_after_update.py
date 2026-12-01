"""Harness 0.25.0: an update reopens the calendars by itself after a passing check; only a failure reaches him.

After an install Harness runs its own check of each calendar in the background (the conformance item on its
own test events). A calendar that refused every out of date write, with strong versions, opens with no tap
or command; one whose check fails or gives weak versions stays closed with one plain message. Only a result
of this very build and version counts, and a write from before the install never lands after it. All names
and ids invented.
"""
import json

import pytest

from harness import calendar_change, migrate
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round4 import DENTIST
from test_handover_round5 import MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import _gmail_takes_any_if_match, _icloud_takes_any_if_match, labels_of, last_card
from fake_caldav import no_network  # noqa: F401  (autouse)

SELF_CHECK = calendar_change.CalendarChange.self_check      # the real one (conftest stubs it for older tests)


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def run_check(m, monkeypatch):
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    return m.cc.self_check()


def closed_told(m, name):
    m.c.outbox.flush()
    return [t for t in m.seen() if t.startswith(f"{name} stays closed after the update.")]


def _gmail_gives_weak_versions(m, monkeypatch):
    look, chg, drop = m.gmail.look, m.gmail.change, m.gmail.drop

    def unweak(etag):
        return etag[2:] if isinstance(etag, str) and etag.startswith("W/") else etag

    def look_(address, uid):
        kind, ev = look(address, uid)
        if ev and ev.get("etag"):
            ev = {**ev, "etag": "W/" + ev["etag"]}
        return kind, ev
    monkeypatch.setattr(m.gmail, "look", look_)
    monkeypatch.setattr(m.gmail, "change", lambda a, uid, f, etag: chg(a, uid, f, unweak(etag)))
    monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: drop(a, uid, unweak(etag)))


# -- (a) strong calendars reopen with no command ------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.self_check
def test_an_install_on_strong_calendars_reopens_both_by_itself_and_says_nothing(m):
    # The fixture's own start and first tick are all it takes: no smoke run, no Open, no tap.
    assert calendar_change.closed_providers(m.ledger) == []
    gate = calendar_change.card_gate(m.ledger)
    for p in ("gmail", "family"):
        mine = gate["self_check"][p]
        assert mine["result"] == "enforced" and mine["strength"] == "strong"
        assert mine["build"] == calendar_change.app_build() == gate["build"]
        assert gate["conformance"][p]["build"] == calendar_change.app_build()
        assert gate["verified"][p] and not gate["override"].get(p)
    assert not closed_told(m, "Gmail") and not closed_told(m, "Family")
    # Its test events are gone, and his request now gets a card he can approve.
    assert not [e for e in m.gmail.events.values() if "Smoke test" in str(e.get("summary"))
                and e.get("status") != "cancelled"]
    m.tells("add the dentist at 3 today", ask(DENTIST))
    assert "Approve" in labels_of(last_card(m))
    # Once per install: another tick checks nothing again.
    before = json.dumps(calendar_change.card_gate(m.ledger)["self_check"], sort_keys=True)
    m.c.tick()
    assert json.dumps(calendar_change.card_gate(m.ledger)["self_check"], sort_keys=True) == before


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_request_held_while_the_check_runs_comes_back_once_it_passes(m, monkeypatch):
    m.tells("add the dentist at 3 today", ask(DENTIST))
    held = last_card(m)
    assert held["text"].startswith("**Waiting for the check after installing on Gmail.**")
    assert run_check(m, monkeypatch) == ["gmail", "family"]
    m.c.tick()
    card = last_card(m)
    assert "Approve" in labels_of(card) and "for the check after installing" in card["text"]


# -- (b) a weak or failed check stays closed, with one message ------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_weak_versions_keep_that_calendar_closed_with_one_plain_message(m, monkeypatch):
    _gmail_gives_weak_versions(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["family"]
    assert calendar_change.closed_providers(m.ledger) == ["gmail"]
    gate = calendar_change.card_gate(m.ledger)
    assert gate["self_check"]["gmail"]["strength"] == "weak" and "gmail" not in gate["verified"]
    told = closed_told(m, "Gmail")
    assert len(told) == 1
    assert "Harness checked Gmail by itself after installing" in told[0]
    assert "loose ones" in told[0] and "Nothing of yours was written or changed." in told[0]
    assert "Open cards without the check" in m.labels()
    assert not closed_told(m, "Family")
    # Every later tick, and a restart, says nothing more.
    for _ in range(3):
        m.c.tick()
    m.cc.self_check()
    assert len(closed_told(m, "Gmail")) == 1
    # His one tap opens it, as before.
    m.tap("Open cards without the check")
    assert calendar_change.closed_providers(m.ledger) == []


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_a_calendar_that_takes_a_stale_write_stays_closed_and_his_events_are_untouched(m, monkeypatch, calendar):
    seed_haircut(m)
    sent = _gmail_takes_any_if_match(m, monkeypatch) if calendar == "gmail" else _icloud_takes_any_if_match(m)
    opened = run_check(m, monkeypatch)
    assert calendar not in opened and calendar in calendar_change.closed_providers(m.ledger)
    assert sent and "haircut1" not in " ".join(map(str, sent)) and haircut_at(m) == "10:00"
    name = "Gmail" if calendar == "gmail" else "Family"
    told = closed_told(m, name)
    assert len(told) == 1 and "out of date version of the test event" in told[0]
    assert "Nothing of yours was written or changed." in told[0]
    # One message only: not the older "can't change safely" one as well.
    assert not [t for t in m.seen() if t.startswith(f"Harness can't change {name} safely.")]
    m.tap("Open without protection")
    assert calendar not in calendar_change.closed_providers(m.ledger)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_check_that_cannot_finish_stays_closed_with_one_message(m, monkeypatch):
    def broken(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(m.cc, "_conform_gmail", broken)
    assert run_check(m, monkeypatch) == ["family"]
    told = closed_told(m, "Gmail")
    assert len(told) == 1 and "the check couldn't finish on Gmail" in told[0]
    assert "ValueError" not in told[0]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_restart_mid_check_never_posts_a_second_message(m, monkeypatch):
    _gmail_takes_any_if_match(m, monkeypatch)
    real = calendar_change.CalendarChange._conform_record

    def dies(self, run_id, provider):
        raise KeyboardInterrupt                   # the process stops partway through the check
    monkeypatch.setattr(calendar_change.CalendarChange, "_conform_record", dies)
    with pytest.raises(KeyboardInterrupt):
        run_check(m, monkeypatch)
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["started"] and not mine.get("result")
    monkeypatch.setattr(calendar_change.CalendarChange, "_conform_record", real)
    # After the restart the check runs again; its message goes once, and it's kept with the result.
    real_done = calendar_change.CalendarChange._self_check_done
    calls = []

    def done_then_die(self, provider, record):
        got = real_done(self, provider, record)
        calls.append(provider)
        if provider == "gmail" and len(calls) == 1:
            raise KeyboardInterrupt               # stops again right after keeping the result
        return got
    monkeypatch.setattr(calendar_change.CalendarChange, "_self_check_done", done_then_die)
    with pytest.raises(KeyboardInterrupt):
        m.cc.self_check()
    m.cc.self_check()
    m.cc.self_check()
    assert len(closed_told(m, "Gmail")) == 1
    assert calls.count("gmail") == 1


# -- (c) a result from another build is ignored ---------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_passing_result_from_another_build_never_opens_the_gate(m, monkeypatch):
    gate = calendar_change.card_gate(m.ledger)
    old = {"result": "enforced", "strength": "strong", "build": "an-older-build",
           "version": calendar_change.app_version(), "at": "2026-11-01T00:00:00+00:00"}
    gate["self_check"] = {"gmail": dict(old), "family": dict(old)}
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    assert set(calendar_change.closed_providers(m.ledger)) == {"gmail", "family"}
    # A record handed in from another build keeps nothing and opens nothing.
    record = {"result": "enforced", "etag_strength": "strong", "build": "an-older-build",
              "version": calendar_change.app_version(), "kinds": {}}
    assert m.cc._self_check_done("gmail", record) is False
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    # The older passing record isn't taken as done: this build checks again, and Gmail failing keeps it shut.
    _gmail_takes_any_if_match(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["family"]
    assert calendar_change.closed_providers(m.ledger) == ["gmail"]
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["build"] == calendar_change.app_build()


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_older_copy_still_running_after_a_newer_install_checks_and_opens_nothing(m, monkeypatch):
    migrate.install(m.ledger, m.cc, build="a-newer-build")       # a newer build is installed on this ledger
    asked = []
    monkeypatch.setattr(m.cc, "_conform_record", lambda run_id, provider: asked.append(provider))
    assert run_check(m, monkeypatch) == []
    assert asked == [] and set(calendar_change.closed_providers(m.ledger)) == {"gmail", "family"}
    assert not calendar_change.card_gate(m.ledger).get("self_check")


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_newer_install_during_the_check_keeps_its_result_out(m, monkeypatch):
    real = calendar_change.CalendarChange._conform_record

    def then_installed(self, run_id, provider):
        got = real(self, run_id, provider)
        migrate.install(m.ledger, m.cc, build="a-newer-build")
        return got
    monkeypatch.setattr(calendar_change.CalendarChange, "_conform_record", then_installed)
    assert run_check(m, monkeypatch) == []
    gate = calendar_change.card_gate(m.ledger)
    assert gate["build"] == "a-newer-build" and not gate.get("verified") and not gate.get("conformance")


# -- (d) a write from before the install never lands after it -------------------------------------------------------

@pytest.mark.card_only
def test_a_write_started_before_an_install_is_refused_after_it(m, monkeypatch):
    seed_haircut(m)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    real = m.cc._plan_all

    def planned_then_installed(*a, **k):
        got = real(*a, **k)
        migrate.install(m.ledger, m.cc, build="a-newer-build")    # the update lands between plan and write
        return got
    monkeypatch.setattr(m.cc, "_plan_all", planned_then_installed)
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:00"                                # nothing was written
    receipt = next(t for t in m.seen() if t.startswith("Nothing changed."))
    assert "Harness was updated while this was waiting" in receipt


@pytest.mark.card_only
def test_a_plan_kept_by_an_older_build_is_never_written_by_this_one(m, monkeypatch):
    seed_haircut(m)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    real = m.cc._save_plan
    first = []

    def kept_by_older(pid, plan, db=None):
        if not first:
            first.append(pid)
            plan["build"] = "an-older-build"        # as the build before this install recorded it
        return real(pid, plan, db)
    monkeypatch.setattr(m.cc, "_save_plan", kept_by_older)
    sent = []
    chg = m.gmail.change
    monkeypatch.setattr(m.gmail, "change", lambda a, uid, f, etag: sent.append(uid) or chg(a, uid, f, etag))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert sent == [] and haircut_at(m) == "10:00"
    receipt = next(t for t in m.seen() if t.startswith("Nothing changed."))
    assert "Harness was updated after this was started, so it wasn't written" in receipt


@pytest.mark.card_only
def test_a_plan_of_this_build_still_writes(m):
    seed_haircut(m)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30"
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC LIMIT 1").fetchone()
    assert json.loads(row[0])["build"] == calendar_change.app_build()


# -- no cross-version migration of held requests --------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_request_held_before_the_install_is_left_in_the_record_not_carded(m, monkeypatch):
    m.tells("add the dentist at 3 today", ask(DENTIST))
    pid = m.ledger.db.execute("SELECT id FROM proposals ORDER BY created_at DESC LIMIT 1").fetchone()[0]
    m.clock.t += calendar_change.timedelta(minutes=5)
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "x")   # a later install
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "x")
    m.c.outbox.flush()
    cards = len(m.link.cards)
    assert run_check(m, monkeypatch) == ["gmail", "family"]
    assert m.cc.release_held() == 0
    m.c.outbox.flush()
    assert len(m.link.cards) == cards                               # no card made for it by code
    assert not m.ledger.db.execute("SELECT 1 FROM meta WHERE key=?", (calendar_change.HELD + pid,)).fetchone()
    assert m.ledger.db.execute("SELECT 1 FROM proposals WHERE id=?", (pid,)).fetchone()    # still in the record
    ev = m.ledger.db.execute("SELECT detail FROM events WHERE kind='calendar_change_held_left'").fetchall()
    assert ev and pid in ev[-1][0]


def test_the_docs_and_changelog_say_the_calendars_reopen_by_themselves():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1]
    log = (root / "harness" / "CHANGELOG.md").read_text()
    top = log.split("\n## ", 2)[1]
    assert top.startswith(calendar_change.app_version())
    assert "by itself" in top
    docs = (root / "harness" / "DOCS.md").read_text()
    assert "checks each calendar by itself" in docs


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_error_partway_is_kept_as_a_failed_check_and_not_run_again_every_tick(m, monkeypatch):
    calls = []

    def fails(*a, **k):
        calls.append(1)
        raise OSError("network down")
    monkeypatch.setattr(m.cc, "_conform_gmail", fails)
    run_check(m, monkeypatch)
    for _ in range(3):
        m.c.tick()
    assert len(calls) == 1 and "gmail" in calendar_change.closed_providers(m.ledger)
    assert len(closed_told(m, "Gmail")) == 1
