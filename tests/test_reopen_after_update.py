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
def test_an_install_on_a_strong_gmail_reopens_it_by_itself_and_says_nothing(m):
    # The fixture's own start and first tick are all it takes: no smoke run, no Open, no tap.
    # Cut 2: Family isn't checked by Harness itself and stays closed, as before 0.25.0.
    assert calendar_change.closed_providers(m.ledger) == ["family"]
    gate = calendar_change.card_gate(m.ledger)
    mine = gate["self_check"]["gmail"]
    assert mine["result"] == "enforced" and mine["strength"] == "strong"
    assert mine["build"] == calendar_change.app_build() == gate["build"]
    assert gate["conformance"]["gmail"]["build"] == calendar_change.app_build()
    assert gate["verified"]["gmail"] and not gate["override"].get("gmail")
    assert "family" not in gate["self_check"] and "family" not in gate.get("conformance", {})
    assert not gate["verified"].get("family")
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
    assert run_check(m, monkeypatch) == ["gmail"]
    m.c.tick()
    card = last_card(m)
    assert "Approve" in labels_of(card) and "for the check after installing" in card["text"]


# -- (b) a weak or failed check stays closed, with one message ------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_weak_versions_keep_that_calendar_closed_with_one_plain_message(m, monkeypatch):
    _gmail_gives_weak_versions(m, monkeypatch)
    assert run_check(m, monkeypatch) == []
    assert calendar_change.closed_providers(m.ledger) == ["gmail", "family"]
    gate = calendar_change.card_gate(m.ledger)
    assert gate["self_check"]["gmail"]["strength"] == "weak" and "gmail" not in gate["verified"]
    told = closed_told(m, "Gmail")
    assert len(told) == 1
    assert "Harness checked Gmail by itself after installing" in told[0]
    assert "loose ones" in told[0] and "Nothing of yours was written or changed." in told[0]
    # Round 1: weak versions are a dangerous failure: told at once, with the open-without-protection path.
    assert "If you open it, changes on Gmail go without the safety check" in told[0]
    assert "Open without protection" in m.labels() and "Open cards without the check" not in m.labels()
    assert not closed_told(m, "Family")
    # Every later tick, and a restart, says nothing more.
    for _ in range(3):
        m.c.tick()
    m.cc.self_check()
    assert len(closed_told(m, "Gmail")) == 1
    # His one tap opens it, as before.
    m.tap("Open without protection")
    assert calendar_change.closed_providers(m.ledger) == ["family"]


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("calendar", ["gmail"])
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
    assert f"If you open it, changes on {name} go without the safety check" in told[0]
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
    assert run_check(m, monkeypatch) == []
    assert not closed_told(m, "Gmail")                   # round 1: tried again first, nothing said yet
    for _ in range(calendar_change.SELF_CHECK_RETRIES):
        m.clock.t += calendar_change.timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
        m.cc.self_check()
    told = closed_told(m, "Gmail")
    assert len(told) == 1 and "the check couldn't finish on Gmail" in told[0]
    assert "ValueError" not in told[0]
    assert "Open cards without the check" in m.labels() and "without the safety check" not in told[0]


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
    assert run_check(m, monkeypatch) == []
    assert calendar_change.closed_providers(m.ledger) == ["gmail", "family"]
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
    # Round 1: nothing from the old plan is written; the change comes back on one card, read anew, saying so.
    m.c.outbox.flush()
    card = last_card(m)
    assert "Approve" in labels_of(card) and "approved this before Harness was updated" in card["text"]
    assert not [t for t in m.seen() if t.startswith("Nothing changed.")]
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30"                                 # written by this build's own plan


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
def test_a_request_held_before_the_install_comes_back_on_a_fresh_card_replanned(m, monkeypatch):
    # Round 1: held under the build before, it isn't left for re-asking: once this build's check opens the
    # calendar it comes back like any held request, read again from the event as it is now, with no other ask.
    m.tells("add the dentist at 3 today", ask(DENTIST))
    pid = m.ledger.db.execute("SELECT id FROM proposals ORDER BY created_at DESC LIMIT 1").fetchone()[0]
    m.clock.t += calendar_change.timedelta(minutes=5)
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "x")   # a later install
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "x")
    m.c.outbox.flush()
    cards = len(m.link.cards)
    assert run_check(m, monkeypatch) == ["gmail"]
    assert m.cc.release_held() == 1
    m.c.outbox.flush()
    assert len(m.link.cards) == cards + 1
    card = last_card(m)
    assert "Approve" in labels_of(card) and "for the check after installing" in card["text"]
    assert "read again just now" in card["text"]
    assert not m.ledger.db.execute("SELECT 1 FROM meta WHERE key=?", (calendar_change.HELD + pid,)).fetchone()
    assert not m.ledger.db.execute("SELECT 1 FROM events WHERE kind='calendar_change_held_left'").fetchone()
    assert not [lab for lab in m.labels() if lab == "Propose again"]      # no separate ask


def test_the_docs_and_changelog_say_the_calendars_reopen_by_themselves():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1]
    log = (root / "harness" / "CHANGELOG.md").read_text()
    top = log.split("\n## ", 2)[1]
    assert top.startswith(calendar_change.app_version())
    assert "by itself" in top
    docs = (root / "harness" / "DOCS.md").read_text()
    assert "checks your Gmail calendar by itself" in docs
    assert "Family is not checked by Harness itself" in docs and "never written to for this check" in top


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
    assert not closed_told(m, "Gmail")
    # Round 1: tried again about every 20 minutes, 3 more times, then told once; never again after.
    for _ in range(8):
        m.clock.t += calendar_change.timedelta(minutes=10)
        m.c.tick()
    assert len(calls) == 1 + calendar_change.SELF_CHECK_RETRIES
    assert len(closed_told(m, "Gmail")) == 1


# -- round 1 -----------------------------------------------------------------------------------------------------

from harness import caldav  # noqa: E402


def _gmail_answers(m, monkeypatch, *, on, when, answer):
    """The fake Gmail answers a write of kind `on` ("change" or "drop") with `answer` when when(uid, fields, etag)."""
    real = getattr(m.gmail, on)

    def write(address, uid, *rest):
        if when(uid, rest[0] if len(rest) > 1 else None, rest[-1]):
            return answer
        return real(address, uid, *rest)
    monkeypatch.setattr(m.gmail, on, write)


def _record(m, provider="gmail"):
    return calendar_change.card_gate(m.ledger)["conformance"][provider]


# 1. Proof, not just refusal.

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("answer", [caldav.Outcome("exists", 409), caldav.Outcome("auth", 403),
                                    caldav.Outcome("failed", 400)])
def test_a_stale_write_refused_other_than_by_412_is_couldnt_finish_never_a_pass(m, monkeypatch, answer):
    _gmail_answers(m, monkeypatch, on="change", answer=answer,
                   when=lambda uid, f, etag: m.gmail._stale(uid, etag))
    assert run_check(m, monkeypatch) == []
    rec = _record(m)
    assert rec["kinds"]["edit"] == "unknown" and rec["result"] == "unknown" and not rec["fresh_failed"]
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["kind"] == "unfinished"
    assert "gmail" in calendar_change.closed_providers(m.ledger)


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("op", ["edit", "remove", "instance"])
def test_each_operation_needs_its_fresh_version_control_to_go_through(m, monkeypatch, op):
    # The stale write is refused with 412 as it should be, but the same operation sent with the version just
    # read is turned down for a permission reason: not a pass, and not called incompatible either.
    no = caldav.Outcome("auth", 403)
    if op == "remove":
        _gmail_answers(m, monkeypatch, on="drop", answer=no,
                       when=lambda uid, f, etag: not m.gmail._stale(uid, etag) and m.gmail.events[uid]
                       .get("status") != "cancelled" and "check" in str(m.gmail.events[uid].get("description")))
    else:
        _gmail_answers(m, monkeypatch, on="change", answer=no,
                       when=lambda uid, f, etag: ("_" in uid) == (op == "instance") and not m.gmail._stale(uid, etag)
                       and "check" in str((f or {}).get("description")))
    assert run_check(m, monkeypatch) == []
    rec = _record(m)
    assert rec["kinds"][op] == "unknown" and rec["result"] == "unknown"
    assert "fresh" in rec["answers"][op]
    assert "gmail" in calendar_change.closed_providers(m.ledger)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_fresh_control_refused_with_412_is_incompatible(m, monkeypatch):
    _gmail_answers(m, monkeypatch, on="change", answer=caldav.Outcome("changed", 412),
                   when=lambda uid, f, etag: "_" not in uid and "check 1" in str((f or {}).get("description")))
    run_check(m, monkeypatch)
    rec = _record(m)
    assert rec["kinds"]["edit"] == "incompatible" and rec["fresh_failed"]
    assert len(closed_told(m, "Gmail")) == 1                       # a clear failure: told at once


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_passing_check_sent_every_fresh_control_and_each_went_through(m, monkeypatch):
    drops = []
    real = m.gmail.drop
    monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: drops.append(
        (uid, m.gmail._stale(uid, etag))) or real(a, uid, etag))
    assert run_check(m, monkeypatch) == ["gmail"]
    rec = _record(m)
    assert rec["kinds"] == {"edit": "enforced", "remove": "enforced", "instance": "enforced"}
    uid = rec["id"]
    assert [s for u, s in drops if u == uid][:2] == [True, False]   # the stale removal, then the fresh one


# 2. No tap for a blip.

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_blip_is_tried_again_and_a_later_pass_opens_with_no_message(m, monkeypatch):
    real = calendar_change.CalendarChange._conform_gmail
    tries = []

    def flaky(self, *a):
        tries.append(1)
        if len(tries) < 3:
            raise OSError("no answer")
        return real(self, *a)
    monkeypatch.setattr(calendar_change.CalendarChange, "_conform_gmail", flaky)
    assert run_check(m, monkeypatch) == []
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["tries"] == 1 and mine["retry_at"]
    m.c.tick()
    assert len(tries) == 1                                         # not before its time
    m.clock.t += calendar_change.timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
    m.c.tick()
    assert len(tries) == 2 and "gmail" in calendar_change.closed_providers(m.ledger)
    m.clock.t += calendar_change.timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
    m.c.tick()
    assert len(tries) == 3 and "gmail" not in calendar_change.closed_providers(m.ledger)
    assert not closed_told(m, "Gmail")


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_clear_failure_is_told_at_once_with_no_retry(m, monkeypatch):
    _gmail_takes_any_if_match(m, monkeypatch)
    run_check(m, monkeypatch)
    assert len(closed_told(m, "Gmail")) == 1
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["tries"] == 1 and not mine.get("retry_at")


# 3. Held requests and changes approved before the install.

def _approved_not_written(m, monkeypatch):
    """He approves the haircut move under the build before; the update lands before it's written."""
    assert run_check(m, monkeypatch) == ["gmail"]       # that build's calendars were open
    seed_haircut(m)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.cc._execute = lambda p, paused: None
    m.tap("Approve")
    del m.cc._execute
    pid = m.ledger.db.execute("SELECT id FROM proposals WHERE state='approved'").fetchone()[0]
    m.clock.t += calendar_change.timedelta(minutes=5)
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "x")
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "x")
    m.c.outbox.flush()
    return pid


# 4. Dangerous failures say so, and receipts there say Unprotected.

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["stale_write", "stale_removal", "weak"])
def test_a_dangerous_failure_opens_only_without_protection_and_receipts_say_unprotected(m, monkeypatch, how):
    seed_haircut(m)
    if how == "stale_write":
        _gmail_takes_any_if_match(m, monkeypatch)
    elif how == "stale_removal":
        real = m.gmail.drop
        # A removal taken whatever its If-Match says (as if it matched the event's version now).
        monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: real(a, uid, (m.gmail.events.get(uid) or {})
                                                                      .get("etag") or etag))
    else:
        _gmail_gives_weak_versions(m, monkeypatch)
    run_check(m, monkeypatch)
    told = closed_told(m, "Gmail")
    assert len(told) == 1
    assert "If you open it, changes on Gmail go without the safety check" in told[0]
    assert "Open without protection" in m.labels() and "Open cards without the check" not in m.labels()
    # Cain's gate-open doesn't open it: it's his tap alone.
    m.cc.open_gate("gmail", by="cain")
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    m.tap("Open without protection")
    assert "gmail" not in calendar_change.closed_providers(m.ledger)
    assert calendar_change.card_gate(m.ledger)["override"]["gmail"].get("unprotected") is True
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert haircut_at(m) == "10:30"
    assert "Unprotected: Gmail was changed without the calendar's version check" in m.seen()[-1]


# 5. Test events are quiet, and swept.

@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_checks_test_events_are_quiet_private_and_at_3_am(m, monkeypatch):
    inserted, put = [], []
    ins = m.gmail.insert
    monkeypatch.setattr(m.gmail, "insert", lambda a, ev: inserted.append(ev) or ins(a, ev))
    real = m.icloud.request

    def request(method, url, *, headers=None, **kw):
        if method == "PUT" and "If-None-Match" in (headers or {}):
            put.append(kw.get("body") or kw.get("data") or "")
        return real(method, url, headers=headers, **kw)
    m.icloud.request = request
    run_check(m, monkeypatch)
    assert len(inserted) == 2 and put == []             # cut 2: nothing is made on Family
    for ev in inserted:
        assert ev["visibility"] == "private" and ev["reminders"] == {"useDefault": False, "overrides": []}
        assert not ev.get("attendees")
        assert calendar_change.datetime.fromisoformat(ev["start"]["dateTime"]).astimezone(
            calendar_change.ZoneInfo(TZ)).hour == 3
    for body in put:
        text = body.decode() if isinstance(body, bytes) else str(body)
        assert "CLASS:PRIVATE" in text and "VALARM" not in text and "ATTENDEE" not in text
        line = next(x for x in text.split("BEGIN:VEVENT", 1)[1].split("\r\n") if x.startswith("DTSTART"))
        value = line.split(":", 1)[1]
        when = calendar_change.datetime.strptime(value.rstrip("Z"), "%Y%m%dT%H%M%S")
        if value.endswith("Z"):
            when = when.replace(tzinfo=calendar_change.timezone.utc).astimezone(calendar_change.ZoneInfo(TZ))
        assert when.hour == 3


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("calendar", ["gmail"])
@pytest.mark.parametrize("after", ["start", "restart_mid_check"])
def test_leftovers_of_a_check_cut_short_are_swept(m, monkeypatch, calendar, after):
    # The process dies partway, after the calendar's test events were made and before its own cleanup.

    def dead(*a, **k):
        raise KeyboardInterrupt
    target, name = (m.gmail, "drop") if calendar == "gmail" else (m.client, "remove_at")
    setattr(target, name, dead)
    if calendar == "gmail":
        m.gmail.drop_check = dead                                  # PR 135 round 2: the sweep's own delete too
    other = "client" if calendar == "gmail" else "google"
    kept = getattr(m.cc, other)
    setattr(m.cc, other, None)                                     # only this calendar is checked this time
    with pytest.raises(KeyboardInterrupt):
        run_check(m, monkeypatch)
    setattr(m.cc, other, kept)
    delattr(target, name)
    if calendar == "gmail":
        del m.gmail.drop_check
    assert len(m.cc._self_check_runs()) == 1

    def left():
        g = [e for e in m.gmail.events.values() if "Smoke test" in str(e.get("summary"))
             and e.get("status") != "cancelled"]
        f = [p for p, (_, body) in m.icloud.events.items() if "X-HARNESS-SMOKE:install-" in body]
        return g, f
    assert left()[0 if calendar == "gmail" else 1]
    if after == "start":
        m.cc.sweep_test_events()                                   # every start
    else:
        assert run_check(m, monkeypatch) == ["gmail"]   # the check run again after the restart
    assert left() == ([], [])
    assert m.cc._self_check_runs() == []


# -- round 2 -----------------------------------------------------------------------------------------------------

from test_handover_round3 import _swim  # noqa: E402
from test_handover_round5 import (DROP_HAIRCUT, HAIRCUT, MOVE_SWIM, SWIM_PATH, swim_at,  # noqa: E402
                                  swim_ics)


def _writes(m, monkeypatch):
    """Every write either calendar is sent: Gmail's insert, change and drop, and iCloud's PUT and DELETE."""
    sent = []
    for name in ("insert", "change", "drop"):
        real = getattr(m.gmail, name)
        monkeypatch.setattr(m.gmail, name, lambda *a, _r=real, _n=name: sent.append((_n, a[1] if _n != "insert"
                                                                                      else a[1].get("id"))) or _r(*a))
    req = m.icloud.request

    def request(method, url, **kw):
        if method in ("PUT", "DELETE"):
            sent.append((method, url))
        return req(method, url, **kw)
    m.icloud.request = request
    return sent


# 1. Both calendars or neither.

MOVE_HAIRCUT_AND_SWIM = [MOVE_HAIRCUT, MOVE_SWIM]


def _both(m):
    seed_haircut(m)
    m.icloud.seed(SWIM_PATH, swim_ics("20261111T210000Z", "20261111T220000Z"))


def _open(m, provider):
    gate = calendar_change.card_gate(m.ledger)
    gate.setdefault("verified", {})[provider] = "2026-11-11T12:00:00+00:00"
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_request_on_both_calendars_stays_held_until_both_are_open(m, monkeypatch):
    _both(m)
    sent = _writes(m, monkeypatch)
    m.tells("haircut to 10:30 and swim to 5", ask(*MOVE_HAIRCUT_AND_SWIM))
    assert last_card(m)["text"].startswith("**Waiting for the check after installing on Gmail and Family.**")
    _open(m, "gmail")                                              # Gmail's check passed first
    assert m.cc.release_held() == 0
    m.c.tick()
    assert sent == [] and haircut_at(m) == "10:00" and swim_at(m) == "20261111T210000Z"
    assert "Approve" not in labels_of(last_card(m))
    _open(m, "family")
    assert m.cc.release_held() == 1
    m.c.outbox.flush()
    assert "Approve" in labels_of(last_card(m))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30" and swim_at(m) != "20261111T210000Z"


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_held_request_whose_other_calendar_closed_again_is_not_released_half(m, monkeypatch):
    # Held for Family alone while Gmail was open; a newer install then closes Gmail again. Family opening isn't
    # enough: it touches Gmail too.
    _both(m)
    _open(m, "gmail")
    m.tells("haircut to 10:30 and swim to 5", ask(*MOVE_HAIRCUT_AND_SWIM))
    text = last_card(m)["text"]
    assert text.startswith("**Waiting for the check after installing on Family.**")
    assert "Move Haircut" in text and "(Gmail" in text            # the card shows its Gmail half too
    gate = calendar_change.card_gate(m.ledger)
    gate["verified"] = {"family": "2026-11-11T12:00:00+00:00"}       # Gmail closed again, Family open
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    sent = _writes(m, monkeypatch)
    assert m.cc.release_held() == 0
    assert sent == [] and haircut_at(m) == "10:00"


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_approved_request_on_both_calendars_writes_neither_while_one_is_closed(m, monkeypatch):
    _both(m)
    _open(m, "gmail")
    _open(m, "family")
    m.tells("haircut to 10:30 and swim to 5", ask(*MOVE_HAIRCUT_AND_SWIM))
    m.cc._execute = lambda p, paused: None
    m.tap("Approve")
    del m.cc._execute
    gate = calendar_change.card_gate(m.ledger)
    gate["verified"].pop("family")                                 # Family closes before it's written
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    sent = _writes(m, monkeypatch)
    m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert sent == [] and haircut_at(m) == "10:00" and swim_at(m) == "20261111T210000Z"
    text = last_card(m)["text"]
    assert text.startswith("**Waiting for the check after installing on Family.**")
    assert "Move Haircut" in text and "(Gmail" in text


# 2. No needless tap for an approval he already gave.

def _kept_receipts(m):
    m.c.outbox.flush()
    return [t for t in m.seen() if "You approved this before Harness was updated. It was read again" in t]


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("found_by", ["restart", "tick"])
def test_an_approval_from_before_the_update_still_exact_is_written_with_no_new_card(m, monkeypatch, found_by):
    pid = _approved_not_written(m, monkeypatch)
    cards = set(m.link.cards)
    if found_by == "restart":
        m.cc.reconcile_after_restart()                             # held: the calendars are closed after installing
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    m.c.tick()                                                     # this build's check opens both; it's re-planned
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert haircut_at(m) == "10:30"
    receipts = _kept_receipts(m)
    assert len(receipts) == 1 and receipts[0].startswith("Done.")
    assert not [c for cid, c in m.link.cards.items() if cid not in cards and "Approve" in labels_of(c)]
    assert not [t for t in m.seen() if "approved this before Harness was updated, and it wasn't written" in t
                and "Approve" in t]
    row = m.ledger.db.execute("SELECT settle_json FROM calendar_changes ORDER BY rowid DESC LIMIT 1").fetchone()
    assert json.loads(row[0])["build"] == calendar_change.app_build()      # this build's own plan
    assert m.ledger.db.execute("SELECT 1 FROM events WHERE kind='calendar_change_approved_before_kept'").fetchone()
    assert pid


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("why", ["event_changed", "writes_differ", "no_record"])
@pytest.mark.parametrize("found_by", ["restart", "tick"])
def test_an_approval_from_before_the_update_comes_back_on_one_card_when_anything_differs(m, monkeypatch, why,
                                                                                         found_by):
    # Round 1's rule where anything differs: nothing of the old plan is written, and one card, read anew, says so.
    pid = _approved_not_written(m, monkeypatch)
    sent = _writes(m, monkeypatch)
    if why == "event_changed":
        m.gmail.events[HAIRCUT].update(location="Salon", etag='"h2"')    # edited elsewhere since his approval
    else:
        kept = m.cc.bound_of(pid)
        if why == "writes_differ":
            kept["writes"] = "0" * 64                              # the build before planned other fields or values
        else:
            kept.pop("writes")                                     # a card kept with no record of its writes
        with m.ledger.tx() as db:
            m.ledger.set_meta(f"calendar_change_bound:{pid}", json.dumps(kept), db)
    if found_by == "restart":
        m.cc.reconcile_after_restart()                             # the restart that the install is
        assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] == "superseded"
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    m.c.tick()
    m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert HAIRCUT not in [x[1] for x in sent] and haircut_at(m) == "10:00" and not _kept_receipts(m)
    card = last_card(m)
    assert "Approve" in labels_of(card) and "approved this before Harness was updated" in card["text"]
    assert len([c for c in m.seen() if "approved this before Harness was updated" in c]) == 1
    assert not [t for t in m.seen() if t.startswith("Nothing changed.")]
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30"                                # on his new tap, by this build's own plan


# 3. An older process is fenced at the write, for every mutation, whoever made the plan.

def _older_process(m, monkeypatch, *, plan_by, at):
    """This process becomes the older copy still running: a newer build is installed on its ledger after its plan
    (`plan_by`: "this" build's plan, or one kept by "another" build) and just before the write (`at`: before its
    attempt is recorded, _attempt, or after that, just before it goes, _bounded)."""
    newer = calendar_change.app_build() + "-newer"
    if plan_by == "another" and at == "attempt":
        real_save = m.cc._save_plan

        def kept_by_another(pid, plan, db=None):
            plan["build"] = newer
            return real_save(pid, plan, db)
        monkeypatch.setattr(m.cc, "_save_plan", kept_by_another)
    if at == "attempt":
        real_plan = m.cc._plan_all

        def planned_then_installed(*a, **k):
            got = real_plan(*a, **k)
            if k.get("run"):
                migrate.install(m.ledger, m.cc, build=newer)
            return got
        monkeypatch.setattr(m.cc, "_plan_all", planned_then_installed)
    else:
        real_attempt = m.cc._attempt

        def attempted_then_installed(entry):
            real_attempt(entry)                                    # passed: this was still the installed build
            migrate.install(m.ledger, m.cc, build=newer)
            if plan_by == "another":
                m.cc._recording[1]["build"] = newer               # and the plan it's writing is another build's
        monkeypatch.setattr(m.cc, "_attempt", attempted_then_installed)
    return newer


MUTATIONS = {
    "insert": ("add the dentist at 3 today", DENTIST),
    "edit": ("haircut moved to 10:30 today", MOVE_HAIRCUT),
    "removal": ("no haircut today", DROP_HAIRCUT),
    "series_day": ("no swim today", change("gmail", "remove", "Swim")),
    "family_edit": ("swim to 5 today", MOVE_SWIM),
}


@pytest.mark.card_only
@pytest.mark.parametrize("kind", list(MUTATIONS))
@pytest.mark.parametrize("plan_by", ["this", "another"])
@pytest.mark.parametrize("at", ["attempt", "bounded"])
def test_an_older_process_after_a_newer_install_sends_nothing_for_any_mutation(m, monkeypatch, kind, plan_by, at):
    seed_haircut(m)
    day = _swim(m)
    m.icloud.seed(SWIM_PATH, swim_ics("20261111T210000Z", "20261111T220000Z"))
    words, what = MUTATIONS[kind]
    m.tells(words, ask(what))
    before = {k: dict(v) for k, v in m.gmail.events.items()}
    family = swim_at(m)
    _older_process(m, monkeypatch, plan_by=plan_by, at=at)
    sent = _writes(m, monkeypatch)
    m.tap("Approve")
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert sent == []                                              # nothing reached either calendar
    assert m.gmail.events == before and swim_at(m) == family and m.gmail.events[day]["status"] == "confirmed"
    receipt = next(t for t in m.seen() if t.startswith("Nothing changed."))
    assert "Harness was updated" in receipt
    assert not m.ledger.db.execute("SELECT 1 FROM calendar_changes WHERE state IN ('done','unverified')").fetchone()


# -- the smaller follow-up ----------------------------------------------------------------------------------------
# Cut 1: only edits and removals bound to an event id and version replay with no card; an add never does.

def _approved_before(m, monkeypatch, words, what):
    """He approves `what` under the build before; the update lands before it's written."""
    assert run_check(m, monkeypatch) == ["gmail"]                 # that build's Gmail was open
    m.tells(words, ask(what))
    m.cc._execute = lambda p, paused: None
    m.tap("Approve")
    del m.cc._execute
    pid = m.ledger.db.execute("SELECT id FROM proposals WHERE state='approved'").fetchone()[0]
    m.clock.t += calendar_change.timedelta(minutes=5)
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "x")
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "x")
    m.c.outbox.flush()
    return pid


def _dentists(m):
    return [e for e in m.gmail.events.values() if e.get("summary") == "Dentist" and e.get("status") != "cancelled"]


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("found_by", ["restart", "tick"])
def test_an_add_approved_before_the_update_whose_first_try_went_unheard_is_never_sent_again_without_a_card(
        m, monkeypatch, found_by):
    pid = _approved_before(m, monkeypatch, "add the dentist at 3 today", DENTIST)
    # Its first try's outcome is unknown: the build before sent it, and its answer was lost. The event is there.
    first = dict(DENTIST)
    m.gmail.events["dentist-first-try"] = {"id": "dentist-first-try", "summary": "Dentist", "status": "confirmed",
                                           "etag": '"d1"', "start": {"dateTime": first["start"]},
                                           "end": {"dateTime": first["end"]}}
    # Even with the plan's writes digest just as on his card, an add is never written with no card.
    monkeypatch.setattr(calendar_change, "_writes_digest", lambda parts: "same")
    kept = m.cc.bound_of(pid) or {}
    kept["writes"] = "same"
    with m.ledger.tx() as db:
        m.ledger.set_meta(f"calendar_change_bound:{pid}", json.dumps(kept), db)
    sent = _writes(m, monkeypatch)
    cards = set(m.link.cards)
    p = m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    _open(m, "gmail")
    assert m.cc.approval_holds(p, pid) is False
    if found_by == "restart":
        m.cc.reconcile_after_restart()
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    for _ in range(3):
        m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert [x for x in sent if x[0] == "insert"] == []            # never sent again without a card
    assert len(_dentists(m)) == 1 and not _kept_receipts(m)
    assert not m.ledger.db.execute("SELECT 1 FROM events WHERE kind='calendar_change_approved_before_kept'").fetchone()
    new = [c for cid, c in m.link.cards.items() if cid not in cards]
    assert len([c for c in new if "approved this before Harness was updated" in c["text"]]) == 1


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_add_approved_before_the_update_is_refused_not_written_when_no_card_can_come(m, monkeypatch):
    pid = _approved_before(m, monkeypatch, "add the dentist at 3 today", DENTIST)
    m.cc.recard = None                                             # its card can't be offered again
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    m.c.tick()                                                     # this build's check opens Gmail first
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert _dentists(m) == []                                      # nothing of it was sent
    assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] == "refused"
    assert any("Harness was updated after you approved this, so nothing changed." in t for t in m.seen())


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("kind", ["edit", "removal"])
@pytest.mark.parametrize("found_by", ["restart", "tick"])
def test_an_edit_or_removal_approved_before_the_update_still_replays_with_no_card(m, monkeypatch, kind, found_by):
    seed_haircut(m)
    words, what = ("haircut moved to 10:30 today", MOVE_HAIRCUT) if kind == "edit" else ("no haircut today",
                                                                                         DROP_HAIRCUT)
    pid = _approved_before(m, monkeypatch, words, what)
    kept = m.cc.bound_of(pid) or {}
    assert kept.get("writes") and all(b.get("id") and b.get("etag") for b in kept.get("bound") or [])
    cards = set(m.link.cards)
    if found_by == "restart":
        m.cc.reconcile_after_restart()
    monkeypatch.setattr(calendar_change.CalendarChange, "self_check", SELF_CHECK)
    m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    if kind == "edit":
        assert haircut_at(m) == "10:30"
    else:
        assert m.gmail.events[HAIRCUT].get("status") == "cancelled" or HAIRCUT not in m.gmail.events
    receipts = _kept_receipts(m)
    assert len(receipts) == 1 and receipts[0].startswith("Done.")
    assert not [c for cid, c in m.link.cards.items() if cid not in cards and "Approve" in labels_of(c)]


def test_only_bound_edits_and_removals_are_replayable():
    assert calendar_change.REPLAYABLE_STEPS.isdisjoint({"gmail_add", "family_add", "rule"})
    assert {"gmail_move", "gmail_remove", "family_move", "family_remove_one"} <= calendar_change.REPLAYABLE_STEPS


# Cut 2: Harness's own check never writes on the shared Family calendar.

@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_check_after_installing_never_writes_on_family_and_family_stays_closed(m, monkeypatch):
    sent = _writes(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    for _ in range(3):
        assert run_check(m, monkeypatch) == []
        m.clock.t += calendar_change.timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
        m.c.tick()
    assert not [x for x in sent if x[0] in ("PUT", "DELETE")]      # nothing at all made or removed on Family
    assert not [p for p, (_, body) in m.icloud.events.items() if "X-HARNESS-SMOKE" in body]
    assert calendar_change.closed_providers(m.ledger) == ["family"]
    assert "family" not in (calendar_change.card_gate(m.ledger).get("self_check") or {})
    assert m.cc._self_check_done("family", {"result": "enforced", "etag_strength": "strong", "kinds": {},
                                            "build": calendar_change.app_build(),
                                            "version": calendar_change.app_version()}) is False
    assert calendar_change.closed_providers(m.ledger) == ["family"]
    # A Family request is held with the one existing message, which names what still opens Family.
    m.tells("add piano at 1 today to family", ask(change("family", "add", "Piano", dates="",
                                                         start=at(13).isoformat(), end=at(14).isoformat())))
    m.c.outbox.flush()
    told = [t for t in m.seen() if t.startswith("Calendar changes on Family are held for now.")]
    assert len(told) == 1
    assert "Cain finishing the check after installing for Family" in told[0]
    assert "Harness finishing its own check of Family" not in told[0]
    assert not closed_told(m, "Family")
    # The existing ways still open it: Cain's check after installing, or his tap.
    m.cc.open_gate("family", by="cain")
    assert calendar_change.closed_providers(m.ledger) == []
