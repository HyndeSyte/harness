"""Harness 0.25.0, the disposable design of the check after installing (replaces pull requests 135, 126, 113, 100).

1. Each try makes a brand new check calendar on the calendar.app.created sign-in, holds its id only for that try, runs
   its probes there and deletes that whole calendar by that id. Nothing lists, adopts, sweeps, remakes or deletes a
   calendar the try didn't make; no id is stored.
2. Gmail opens only when every step had a definite answer. A timed-out insert, an unclear delete, a refused create or a
   restart mid-run each leave Gmail closed and touch no calendar the try didn't make.
3. One hard deadline per try, judged by the tick loop from the start kept in the ledger, not by the worker. At most
   three tries a build; after the last failed one, one plain message, once per build, never again after a restart.
4. Kept from 135: what a pass is bound to, the one writer and its credential, replays pinned to the stored version, no
   delete without If-Match on the events token, no calendar list scope, no subject on any token.
All names and ids invented.
"""
import base64
import json
import logging
import threading
from datetime import datetime, timedelta
from urllib.parse import parse_qs

import pytest

from harness import calendar_change, google_cal
from harness.net import HttpResponse
from test_calendar_change import OWNER_CAL, WRITER
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import labels_of, last_card
from test_reopen_after_update import SELF_CHECK, _approved_not_written, _kept_receipts, closed_told, run_check
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange
CHECK = "c1harness@group.calendar.google.com"
OTHER = "c2someoneelse@group.calendar.google.com"


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _claims(assertion):
    part = assertion.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


class _Transport:
    """Google, recording each grant's claims and which token and If-Match each call carried."""
    def __init__(self, answer=None):
        self.grants, self.claims, self.calls = [], [], []
        self.answer = answer or (lambda method, url: HttpResponse(200, {}, b"{}"))

    def request(self, method, url, *, headers=None, body=None, timeout=30, **kw):
        if url == google_cal.TOKEN_URL:
            claims = _claims(parse_qs(body.decode())["assertion"][0])
            self.claims.append(claims)
            self.grants.append(claims["scope"])
            return HttpResponse(200, {}, json.dumps({"access_token": f"tok-{len(self.grants):08d}",
                                                     "expires_in": 3600}).encode())
        self.calls.append((method, url, (headers or {}).get("Authorization"), (headers or {}).get("If-Match")))
        return self.answer(method, url)


def _client(transport):
    from test_family_gmail import KEY
    clock = lambda: datetime(2026, 11, 11, 12, tzinfo=calendar_change.timezone.utc)  # noqa: E731
    return google_cal.GoogleCalendar(transport, lambda: KEY, clock)


def _made(answer_id=CHECK):
    def answer(method, url):
        if method == "DELETE":
            return HttpResponse(204, {}, b"")
        if method == "POST" and url == google_cal.API:
            return HttpResponse(200, {}, json.dumps({"id": answer_id, "summary": "Harness check"}).encode())
        return HttpResponse(200, {}, b"{}")
    return answer


def _gmail_calls(m, monkeypatch):
    """Every call the check makes on Gmail, with the calendar it names."""
    calls = []
    for name in ("insert", "change", "drop", "look", "make_calendar", "delete_calendar"):
        real = getattr(m.gmail, name)
        monkeypatch.setattr(m.gmail, name, lambda *a, _r=real, _n=name: calls.append((_n, a[0])) or _r(*a))
    return calls


def _mine(m):
    return calendar_change.card_gate(m.ledger)["self_check"]["gmail"]


def _next_try(m):
    m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
    return m.cc.self_check()


# -- 1. a pass opens Gmail and leaves nothing behind ---------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_run_that_passes_opens_gmail_and_leaves_nothing_behind(m, monkeypatch):
    seed_haircut(m)
    calls = _gmail_calls(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    assert m.cc.gmail_check_passed() and "gmail" not in calendar_change.closed_providers(m.ledger)
    made = list(m.gmail.made)
    assert len(made) == 1 and made[0] not in (GMAIL, OWNER_CAL, WRITER)
    assert ("delete_calendar", made[0]) in m.gmail.log and m.gmail.calendars == {}
    assert not [uid for uid, where in m.gmail.where.items() if where == made[0] and uid in m.gmail.events]
    # Every call of the try names the calendar it made: none of his, not even a read.
    assert calls and {c for _, c in calls if not c.startswith("Harness check")} == {made[0]}
    assert [c[1].split(" install-")[0] for c in calls if c[0] == "make_calendar"] == ["Harness check"]
    assert _mine(m)["run"] in [c for c in calls if c[0] == "make_calendar"][0][1]      # named for its try
    # Nothing of it is kept: no calendar id, no test event id, no run left to sweep.
    rows = m.ledger.db.execute("SELECT key, value FROM meta").fetchall()
    assert not [k for k, v in rows if made[0] in str(v) or made[0] in k]
    assert not [k for k, _ in rows if k.startswith(calendar_change.SMOKE_CREATED + "install-")]
    assert _mine(m)["kind"] == "passed" and _mine(m)["tries"] == 1
    assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["deleted"] == "ok"
    assert haircut_at(m) == "10:00" and not closed_told(m, "Gmail")


# -- 2. anything unclear fails the try; nothing but its own calendar is touched -------------------------------------

def _only_its_own(m, calls, made_before=()):
    made = [x for x in m.gmail.made if x not in made_before]
    assert {c for _, c in calls if not c.startswith("Harness check")} <= set(made)
    return made


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_timed_out_insert_fails_the_try_and_a_late_landing_can_only_be_on_its_own_calendar(m, monkeypatch):
    seed_haircut(m)
    calls = _gmail_calls(m, monkeypatch)
    real = m.gmail.insert
    landed = []

    def times_out(address, event):
        if not landed:
            landed.append((address, event["id"]))
            real(address, event)                                   # it lands, but its answer never comes
            return calendar_change.caldav.Outcome("unknown")
        return real(address, event)
    monkeypatch.setattr(m.gmail, "insert", times_out)
    assert run_check(m, monkeypatch) == []
    assert "gmail" in calendar_change.closed_providers(m.ledger) and not m.cc.gmail_check_passed()
    made = _only_its_own(m, calls)
    assert landed[0][0] == made[0]                                 # the late write could only land there
    assert [c for c in calls if c[0] == "insert"] == [("insert", made[0])]      # never sent again
    assert _mine(m)["kind"] == "unfinished" and _mine(m)["retry_at"]
    assert haircut_at(m) == "10:00"
    # The next try makes a brand new calendar: the first is never used again.
    before = len(calls)
    assert _next_try(m) == ["gmail"]
    assert len(m.gmail.made) == 2 and made[0] not in {c for _, c in calls[before:]}


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_unclear_delete_fails_the_try_and_the_calendar_is_abandoned_and_logged(m, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger="harness.calendar_change")
    calls = _gmail_calls(m, monkeypatch)
    real = m.gmail.delete_calendar
    monkeypatch.setattr(m.gmail, "delete_calendar", lambda ident: calls.append(("delete_calendar", ident))
                        or "unknown")
    assert run_check(m, monkeypatch) == []
    first = list(m.gmail.made)
    assert len(first) == 1 and "gmail" in calendar_change.closed_providers(m.ledger)
    rec = calendar_change.card_gate(m.ledger)["conformance"]["gmail"]
    assert rec["result"] == "enforced" and rec["deleted"] == "unknown" and _mine(m)["kind"] == "unfinished"
    assert f"calendar {first[0]} couldn't be deleted for sure" in caplog.text and "abandoned" in caplog.text
    _only_its_own(m, calls)
    # The next try makes its own and deletes only that one: the abandoned one is never asked for again.
    monkeypatch.setattr(m.gmail, "delete_calendar", real)
    before = len(calls)
    assert _next_try(m) == ["gmail"]
    later = calls[before:]
    assert first[0] not in {c for _, c in later} and len(m.gmail.made) == 2
    assert m.gmail.calendars == {first[0]: m.gmail.calendars[first[0]]}       # only the abandoned one stands


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_refused_create_fails_the_try_with_nothing_else_sent(m, monkeypatch):
    calls = _gmail_calls(m, monkeypatch)
    monkeypatch.setattr(m.gmail, "make_calendar", lambda s, d: calls.append(("make_calendar", s)) or ("unknown", ""))
    assert run_check(m, monkeypatch) == []
    assert [c[0] for c in calls] == ["make_calendar"]              # no probe, no delete, no read anywhere
    assert "gmail" in calendar_change.closed_providers(m.ledger) and _mine(m)["kind"] == "unfinished"
    assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["why"] == \
        "its own check calendar couldn't be made"


class _Stall:
    """A Gmail read that hangs until released, on a worker thread of the check's own."""
    def __init__(self, m, monkeypatch, where="look"):
        self.go, self.threads, self.entered = threading.Event(), [], threading.Event()
        real = getattr(m.gmail, where)

        def stuck(*a):
            self.entered.set()
            self.go.wait(10)
            raise ValueError("released")                         # what the worker does after the restart: nothing
        monkeypatch.setattr(m.gmail, where, stuck)
        self.real = real

        def spawn(work):
            t = threading.Thread(target=work, daemon=True)
            self.threads.append(t)
            t.start()
            self.entered.wait(5)
            self.entered.clear()
        monkeypatch.setattr(CC, "_spawn", staticmethod(spawn))

    def release(self):
        self.go.set()
        for t in self.threads:
            t.join(10)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_restart_mid_run_fails_that_try_and_touches_no_calendar(m, monkeypatch):
    seed_haircut(m)
    calls = _gmail_calls(m, monkeypatch)
    stall = _Stall(m, monkeypatch)
    try:
        assert run_check(m, monkeypatch) == []                     # made its calendar, inserted, and hangs on a read
        made = list(m.gmail.made)
        assert len(made) == 1 and _mine(m)["run"] and not _mine(m).get("ended")
        n = len(calls)
        m.cc._check_box = None                                     # the restart: no worker of this process holds it
        assert m.cc.self_check() == []
        assert _mine(m)["ended"] and _mine(m)["kind"] == "unfinished" and _mine(m)["tries"] == 1
        assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["why"] == \
            "Harness restarted during the check"
        assert calls[n:] == [] and "gmail" in calendar_change.closed_providers(m.ledger)
        assert made[0] in m.gmail.calendars                        # nothing deletes a calendar it didn't make
    finally:
        stall.release()
    _only_its_own(m, calls)
    assert haircut_at(m) == "10:00"


# -- 3. one deadline, judged by the loop; three tries; one message ------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_stalled_check_is_failed_by_the_loop_and_the_message_goes_once(m, monkeypatch):
    stall = _Stall(m, monkeypatch, where="make_calendar")
    try:
        monkeypatch.setattr(CC, "self_check", SELF_CHECK)
        m.c.tick()                                                 # the try starts and its worker hangs
        assert _mine(m)["tries"] == 1 and not _mine(m).get("ended")
        m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_DEADLINE_S - 60)
        m.c.tick()
        assert not _mine(m).get("ended")                           # still inside its deadline
        m.clock.t += timedelta(seconds=60)
        m.c.tick()                                                 # the loop fails it; the worker is still stuck
        assert _mine(m)["ended"] and _mine(m)["kind"] == "unfinished"
        assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["why"] == "the check ran past its time limit"
        assert not closed_told(m, "Gmail")
        # PR 143 round 2: that worker never finishes. No new try starts beside it, and each try that falls due
        # meanwhile is spent as failed with nothing sent, so the last one still brings the one message.
        for attempt in range(2, calendar_change.SELF_CHECK_TRIES + 1):
            m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
            m.c.tick()
            assert _mine(m)["tries"] == attempt and _mine(m)["ended"] and len(stall.threads) == 1
            assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["why"] == \
                "an earlier try was still stuck past its time limit"
        told = closed_told(m, "Gmail")
        assert len(told) == 1 and "the check couldn't finish" in told[0]
        for _ in range(3):
            m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
            m.c.tick()
        assert len(closed_told(m, "Gmail")) == 1 and _mine(m)["tries"] == calendar_change.SELF_CHECK_TRIES
        assert len(stall.threads) == 1
    finally:
        stall.release()
    # A stalled worker finishing late keeps nothing: its try is already over.
    box = m.cc._check_box
    assert box[1].get("done")
    assert m.cc._end_run(box[0], {"result": "enforced", "etag_strength": "strong", "deleted": "ok"},
                         m.cc._gmail_where()) == []
    assert "gmail" in calendar_change.closed_providers(m.ledger)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_third_failure_sends_one_message_and_a_restart_does_not_send_it_again(m, monkeypatch):
    def broken(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(CC, "_conform_gmail", broken)
    assert run_check(m, monkeypatch) == []
    assert _next_try(m) == [] and not closed_told(m, "Gmail")
    assert _next_try(m) == []
    told = closed_told(m, "Gmail")
    assert len(told) == 1
    assert told[0] == ("Gmail stays closed after the update. Harness checked Gmail by itself 3 times, and the check "
                       "couldn't finish. Nothing of yours was written or changed. Your Gmail changes stay held, with "
                       "no Approve. To let them through, ask Cain to open Gmail cards without the check; that's kept "
                       "in the log.")
    assert not [lab for lab in m.labels() if lab.startswith("Open")]          # plain: no tap
    key = calendar_change.SELF_CHECK_TOLD + calendar_change.app_build()
    assert m.ledger.get_meta(key)
    # A restart: a new process, its worker box gone. Nothing is tried again, nothing said again.
    m.cc._check_box = None
    for _ in range(3):
        m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S)
        assert m.cc.self_check() == []
        m.c.tick()
    with m.ledger.tx() as db:
        assert m.cc._tell_still_closed(db, {}) is False
    assert len(closed_told(m, "Gmail")) == 1 and _mine(m)["tries"] == calendar_change.SELF_CHECK_TRIES
    assert m.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='calendar_self_check_told'").fetchone()[0] == 1


# -- 4. the one unversioned delete ---------------------------------------------------------------------------------------

def test_the_unversioned_calendar_delete_is_refused_for_any_other_id():
    t = _Transport(_made())
    client = _client(t)
    client.mine = lambda: OWNER_CAL
    for ident in (OTHER, OWNER_CAL, client.account(), GMAIL, ""):
        assert client.delete_calendar(ident) == "refused"
    assert t.calls == []                                           # nothing sent for any of them
    assert client.make_calendar("Harness check", "") == ("ok", CHECK)
    assert client.delete_calendar(OTHER) == "refused"
    assert client.delete_calendar(CHECK) == "ok"                   # the one its own create answered with, once
    assert client.delete_calendar(CHECK) == "refused"
    deletes = [c for c in t.calls if c[0] == "DELETE"]
    assert len(deletes) == 1 and deletes[0][1] == f"{google_cal.API}/{CHECK.replace('@', '%40')}"
    assert deletes[0][3] is None                                   # the one request without If-Match
    assert t.grants == [google_cal.APP_SCOPE]                      # made and deleted on the calendar.app.created token


def test_a_create_answered_with_his_calendar_or_the_accounts_primary_is_never_deletable():
    for ident in (OWNER_CAL, json.loads(__import__("test_family_gmail").KEY)["client_email"]):
        t = _Transport(_made(ident))
        client = _client(t)
        client.mine = lambda: OWNER_CAL
        assert client.make_calendar("Harness check", "") == ("unknown", "")
        assert client.delete_calendar(ident) == "refused"
        assert not [c for c in t.calls if c[0] == "DELETE"]


def test_an_unclear_delete_is_never_sent_again():
    answers = iter([HttpResponse(503, {}, b""), HttpResponse(204, {}, b"")])

    def answer(method, url):
        return next(answers) if method == "DELETE" else _made()(method, url)
    t = _Transport(answer)
    client = _client(t)
    assert client.make_calendar("Harness check", "") == ("ok", CHECK)
    assert client.delete_calendar(CHECK) == "unknown"
    assert client.delete_calendar(CHECK) == "refused"              # abandoned: never asked for again
    assert len([c for c in t.calls if c[0] == "DELETE"]) == 1


def test_the_events_only_client_never_sends_a_delete_without_if_match():
    def answer(method, url):
        if method == "DELETE":
            return HttpResponse(204, {}, b"")
        if "/events/" in url and method == "GET":                 # remove_note's read: a note of ours, with no etag
            return HttpResponse(200, {}, json.dumps({"id": "hb" + "0" * 32, "status": "confirmed"}).encode())
        return HttpResponse(200, {}, b"{}")
    t = _Transport(answer)
    client = _client(t)
    for address in (GMAIL, CHECK):
        assert client.drop(address, "cm0123456789abcdef", None).kind == "failed"
        assert client.drop(address, "cm0123456789abcdef", "").kind == "failed"
    client.remove_note(GMAIL, "hb" + "0" * 32, "Dentist", calendar_change.date(2026, 12, 3))
    client.drop(GMAIL, "cm0123456789abcdef", '"9"')                # with its version: sent
    deletes = [c for c in t.calls if c[0] == "DELETE"]
    assert deletes and all(im for _, _, _, im in deletes)          # never one without If-Match
    assert t.grants == [google_cal.SCOPE]                          # all of it on the events token


def test_no_granted_sign_in_holds_any_calendar_list_scope_and_none_has_a_subject():
    t = _Transport(_made())
    client = _client(t)
    client.make_calendar("Harness check", "")
    client.look(CHECK, "x1")
    client.change(CHECK, "x1", {"description": "x"}, '"1"')
    client.drop(CHECK, "x1", '"2"')
    client.delete_calendar(CHECK)
    assert set(t.grants) == {google_cal.SCOPE, google_cal.APP_SCOPE}
    assert google_cal.APP_SCOPE == "https://www.googleapis.com/auth/calendar.app.created"
    assert not [g for g in t.grants if "calendarlist" in g or g == "https://www.googleapis.com/auth/calendar"]
    assert all(" " not in g for g in t.grants)                     # one scope a token
    assert not hasattr(google_cal, "LIST_SCOPE") and not hasattr(google_cal, "CALENDAR_LIST")
    from test_family_gmail import KEY
    for claims in t.claims:
        assert "sub" not in claims and "subject" not in claims    # no impersonation of any user
        assert claims["iss"] == json.loads(KEY)["client_email"]


# -- 5. kept from 135: one writer, what a pass is bound to, pinned replays ----------------------------------------------

def _spy_one_writer(m, monkeypatch):
    """Every Gmail change or removal: whether it went through the one writer, on which client, to which calendar."""
    sent, inside = [], [0]
    real = CC._gmail_write

    def writer(self, how, address, ident, fields, version, before=None):
        inside[0] += 1
        try:
            return real(self, how, address, ident, fields, version, before)
        finally:
            inside[0] -= 1
    monkeypatch.setattr(CC, "_gmail_write", writer)
    for name in ("change", "drop"):
        orig = getattr(m.gmail, name)

        def wrapped(*a, _o=orig, _n=name):
            sent.append({"how": _n, "address": a[0], "id": a[1], "writer": bool(inside[0]), "client": id(m.cc.google)})
            return _o(*a)
        monkeypatch.setattr(m.gmail, name, wrapped)
    return sent


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_probes_edits_and_removals_and_his_own_change_go_through_one_writer_on_one_client(m, monkeypatch):
    seed_haircut(m)
    sent = _spy_one_writer(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    check = next(iter(m.gmail.made))
    probe = [x for x in sent if x["address"] == check]
    assert {"change", "drop"} <= {x["how"] for x in probe} and len(probe) == len(sent)
    assert all(x["writer"] for x in probe)
    assert all(x["client"] == id(m.cc.google) for x in sent)
    sent.clear()
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30"
    mine = [x for x in sent if x["id"] == HAIRCUT]
    assert mine and all(x["writer"] and x["address"] == GMAIL and x["client"] == id(m.cc.google) for x in mine)


def test_a_test_write_on_the_check_calendar_and_a_write_to_his_calendar_carry_the_same_credential():
    t = _Transport()
    client = _client(t)
    client.change(CHECK, "cm0123456789abcdef", {"description": "x"}, '"5"')
    client.drop(CHECK, "cm0123456789abcdef", '"6"')
    client.change(GMAIL, "cm0123456789abcdef", {"description": "x"}, '"7"')
    client.drop(GMAIL, "cm0123456789abcdef", '"8"')
    assert t.grants == [google_cal.SCOPE]                          # one events-only token, for both
    assert len({auth for _, _, auth, _ in t.calls}) == 1
    assert [im for _, _, _, im in t.calls] == ['"5"', '"6"', '"7"', '"8"']


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_pass_is_bound_to_build_api_account_and_his_calendar_and_lets_a_change_replay_there(m, monkeypatch):
    pid = _approved_not_written(m, monkeypatch)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()                                                     # this build's own check passes, Gmail opens
    m.cc.join_abandoned()
    gate = calendar_change.card_gate(m.ledger)
    mine = gate["self_check"]["gmail"]
    assert mine["kind"] == "passed" and mine["build"] == calendar_change.app_build() == gate["build"]
    assert mine["version"] == calendar_change.app_version()
    assert mine["where"] == {"api": google_cal.API, "account": WRITER, "calendar": GMAIL}
    assert "gmail" not in calendar_change.closed_providers(m.ledger) and m.cc.gmail_check_passed()
    assert haircut_at(m) == "10:30" and len(_kept_receipts(m)) == 1   # replayed with no card, on his calendar
    assert m.ledger.get_meta(f"{calendar_change.APPROVED_KEPT}{pid}")


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("what", ["calendar", "account"])
def test_a_changed_calendar_or_account_closes_the_pass(m, monkeypatch, what):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"] and m.cc.gmail_check_passed()
    if what == "calendar":
        monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    else:
        monkeypatch.setattr(m.gmail, "account", lambda: "another-writer@example-project.iam.gserviceaccount.com")
    assert m.cc.gmail_check_passed() is False
    assert m.cc._reclose_moved() is True
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["kind"] == "moved"
    # The check runs again for the new one, with fresh tries, and only then does Gmail open.
    assert m.cc.self_check() == ["gmail"] and m.cc.gmail_check_passed()


def _then_he_edits(m, monkeypatch, when):
    """His approval from before the update still holds, then he changes the haircut himself: `when` "before_read" (so
    the read just before the write already shows it) or "before_write" (between that read and the write)."""
    real_holds, real_change = CC.approval_holds, m.gmail.change
    sent = []

    def edit():
        m.gmail.events[HAIRCUT].update(location="Salon on Main")
        m.gmail._bump(HAIRCUT)

    def holds(self, p, approved):
        ok = real_holds(self, p, approved)
        if ok and when == "before_read" and not sent:
            edit()
        return ok

    def change(address, uid, fields, etag):
        if uid == HAIRCUT:
            sent.append(etag)
            if when == "before_write":
                edit()
        return real_change(address, uid, fields, etag)
    monkeypatch.setattr(CC, "approval_holds", holds)
    monkeypatch.setattr(m.gmail, "change", change)
    return sent


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("when", ["before_read", "before_write"])
def test_an_event_he_changed_after_approving_comes_back_on_a_card_unwritten(m, monkeypatch, when):
    pid = _approved_not_written(m, monkeypatch)
    stored = [b["etag"] for b in m.cc.bound_of(pid)["bound"] if b["id"] == HAIRCUT][0]
    sent = _then_he_edits(m, monkeypatch, when)
    cards = set(m.link.cards)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()
    m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert haircut_at(m) == "10:00" and m.gmail.events[HAIRCUT]["location"] == "Salon on Main"   # unwritten
    assert all(etag == stored for etag in sent)                    # only ever the version stored at his approval
    assert len(sent) == (1 if when == "before_write" else 0)       # a 412 is never retried
    new = [c for cid, c in m.link.cards.items() if cid not in cards and "Approve" in labels_of(c)]
    assert len(new) == 1                                           # back on one card
    assert "Approve" in labels_of(last_card(m)) and not _kept_receipts(m)[1:]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_an_unchanged_replay_sends_the_stored_etag_and_is_written(m, monkeypatch):
    pid = _approved_not_written(m, monkeypatch)
    stored = [b["etag"] for b in m.cc.bound_of(pid)["bound"] if b["id"] == HAIRCUT][0]
    sent = _then_he_edits(m, monkeypatch, "never")
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30" and sent == [stored] and len(_kept_receipts(m)) == 1


def test_a_replay_never_sends_a_fresh_reads_version_even_where_a_new_card_would(m):
    # A day of a series whose version moved on with every field his card showed the same: a write from a card sends
    # the version just read; a card-free replay of an approval from before the update never does.
    bound = {"bound": [{"calendar": "gmail", "id": "e1", "etag": '"a"', "print": {"title": "Swim"}}]}
    m.cc.bound_of = lambda pid: bound
    m.cc._recording = ("p-replay", {}, {}, None)
    same = lambda b: True                                           # noqa: E731
    assert m.cc._card_etag("gmail", "e1", '"b"', same, shared=True) == '"b"'
    with m.ledger.tx() as db:
        m.ledger.set_meta(f"{calendar_change.APPROVED_KEPT}p-replay", "2026-11-11T12:00:00+00:00", db)
    with pytest.raises(calendar_change.Stopped) as e:
        m.cc._card_etag("gmail", "e1", '"b"', same, shared=True)
    assert e.value.kind == "stale" and e.value.unsent                # nothing sent: a fresh card instead
    assert m.cc._card_etag("gmail", "e1", '"a"', same, shared=True) == '"a"'   # unchanged: the stored version
    m.cc._recording = None


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_family_write_on_the_main_thread_during_a_probe_keeps_both_records_intact(m, monkeypatch):
    # PR 143 round 1: the probes run on a probe object of their own, with no ledger, on the worker. His Family write
    # made on the main thread while a probe is in the middle of its writes keeps its own attempt record, and the
    # probe's writes are judged on their own, never against his change.
    m.cc.open_gate("family", by="dane")
    assert "family" not in calendar_change.closed_providers(m.ledger)
    inside, go, threads = threading.Event(), threading.Event(), []
    real = m.gmail.change

    def probe_change(address, uid, fields, etag):
        if address != GMAIL and not inside.is_set():
            inside.set()                                           # the probe is mid-write: hold it here
            go.wait(10)
        return real(address, uid, fields, etag)
    monkeypatch.setattr(m.gmail, "change", probe_change)
    monkeypatch.setattr(CC, "_spawn", staticmethod(lambda work: threads.append(threading.Thread(target=work))
                                                   or threads[-1].start()))
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    assert m.cc.self_check() == [] and inside.wait(5)
    try:
        m.tells("add piano at 1 today to family", ask(calendar_change_change("family")))
        m.tap("Approve")
        m.cc.join_abandoned()
        pid = m.ledger.db.execute("SELECT proposal_id FROM calendar_changes ORDER BY updated_at DESC").fetchone()[0]
        plan = json.loads(m.ledger.db.execute("SELECT settle_json FROM calendar_changes WHERE proposal_id=?",
                                              (pid,)).fetchone()[0])
        assert m.ledger.get_meta(f"calendar_change_fence:{pid}") == f"{pid}#1"
        assert [s["entry"]["fence"] for s in plan["parts"][0]["steps"] if s.get("entry")] == [f"{pid}#1"]
        assert m.cc._recording is None and not go.is_set()       # written while the probe still waits
        assert [b for _, (_, b) in m.icloud.events.items() if "SUMMARY:Piano" in b]
    finally:
        go.set()
        for t in threads:
            t.join(10)
    assert m.cc.self_check() == ["gmail"]                          # the probe's own record: a clean pass
    rec = calendar_change.card_gate(m.ledger)["conformance"]["gmail"]
    assert rec["result"] == "enforced" and set(rec["proof"]) == {"edit", "remove", "instance"}
    assert not [k for k, _ in m.ledger.db.execute("SELECT key, value FROM meta").fetchall()
                if k.startswith("calendar_change_fence:install-")]   # nothing of the probe in his records


def calendar_change_change(calendar):
    from test_plain_commands import at, change
    return change(calendar, "add", "Piano", dates="", start=at(13).isoformat(), end=at(14).isoformat())


# -- PR 143 round 1: a pass proves all of it ------------------------------------------------------------------------------

def _answers_gmail(m, monkeypatch, *, fresh, stale):
    """Gmail's answer to each probe edit and removal: `fresh` to one sent with the version just read, `stale` to one
    sent with an out of date one (None: as the stand-in answers)."""
    out = calendar_change.caldav.Outcome
    for name in ("change", "drop"):
        real = getattr(m.gmail, name)

        def answer(address, uid, *a, _r=real, **k):
            if address == GMAIL:
                return _r(address, uid, *a, **k)
            got = stale if m.gmail._stale(uid, a[-1]) else fresh
            return _r(address, uid, *a, **k) if got is None else out(*got)
        monkeypatch.setattr(m.gmail, name, answer)


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["every_write_403", "fresh_403_stale_412", "fresh_412_stale_412"])
def test_a_pass_needs_every_fresh_control_through_and_every_stale_write_refused_with_412(m, monkeypatch, how):
    seed_haircut(m)
    fresh, stale = {"every_write_403": (("failed", 403), ("failed", 403)),
                    "fresh_403_stale_412": (("failed", 403), None),
                    "fresh_412_stale_412": (("changed", 412), None)}[how]
    _answers_gmail(m, monkeypatch, fresh=fresh, stale=stale)
    assert run_check(m, monkeypatch) == []
    assert "gmail" in calendar_change.closed_providers(m.ledger) and _mine(m)["kind"] != "passed"
    assert haircut_at(m) == "10:00"


def test_a_pass_is_judged_from_each_probes_own_proof():
    good = {"result": "enforced", "etag_strength": "strong", "deleted": "ok", "fresh_failed": False,
            "kinds": {k: "enforced" for k in calendar_change.CONFORMANCE_KINDS},
            "proof": {k: {"fresh": "ok", "stale": 412} for k in calendar_change.CONFORMANCE_KINDS}}
    assert CC._self_check_kind(good) == "passed"
    for k in calendar_change.CONFORMANCE_KINDS:
        assert CC._self_check_kind({**good, "proof": {x: v for x, v in good["proof"].items() if x != k}}) != "passed"
        for bad in ({"fresh": "failed", "stale": 412}, {"fresh": "ok", "stale": 409}, {"fresh": "ok"}):
            assert CC._self_check_kind({**good, "proof": {**good["proof"], k: bad}}) != "passed"
    assert CC._self_check_kind({**good, "fresh_failed": True}) != "passed"


# -- PR 143 round 1: probe writes reach only this try's calendar -----------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_probe_path_that_falls_back_to_his_calendar_raises_and_writes_nothing(m, monkeypatch):
    seed_haircut(m)
    client = calendar_change._TryClient(m.gmail, lambda: False)
    assert client.make_calendar("Harness check install-x")[0] == "ok"
    probe = m.cc._probe_for(client, False)
    probe.address = lambda: GMAIL                                  # his calendar, where a fallback would go
    before = len(m.gmail.log)
    with pytest.raises(calendar_change.ProbeRefused):
        probe._conform_record("install-x", "gmail", address="")    # no calendar of its own: the fallback path
    assert m.gmail.log[before:] == [] and haircut_at(m) == "10:00"
    for call in (lambda: client.look(GMAIL, HAIRCUT), lambda: client.drop(GMAIL, HAIRCUT, '"1"'),
                 lambda: client.change(OTHER, HAIRCUT, {}, '"1"'), lambda: client.insert(GMAIL, {"id": "x"})):
        with pytest.raises(calendar_change.ProbeRefused):
            call()
    assert m.gmail.log[before:] == []


@pytest.mark.parametrize("answer", [{"id": CHECK}, {"id": CHECK, "summary": "Harness check else"},
                                    {"id": [CHECK], "summary": "Harness check"}, {"summary": "Harness check"},
                                    {"id": CHECK.upper(), "summary": "Harness check", "x": 1}])
def test_the_create_answer_is_taken_strictly(answer):
    def answers(method, url):
        if method == "POST" and url == google_cal.API:
            return HttpResponse(200, {}, json.dumps(answer).encode())
        return HttpResponse(204, {}, b"")
    t = _Transport(answers)
    client = _client(t)
    got = client.make_calendar("Harness check", "")
    if answer.get("id") == CHECK.upper() and answer.get("summary") == "Harness check":
        assert got == ("ok", CHECK.upper())                        # its id exactly as Google gave it
        assert client.delete_calendar(CHECK) == "refused"          # never another spelling of it
    else:
        assert got == ("unknown", "") and client.delete_calendar(CHECK) == "refused"
    assert not [c for c in t.calls if c[0] == "DELETE"]


# -- PR 143 round 1: the deadline reaches the worker -----------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_try_past_its_deadline_sends_nothing_more_deletes_nothing_and_never_opens_gmail(m, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger="harness.calendar_change")
    seed_haircut(m)
    calls = _gmail_calls(m, monkeypatch)
    real = m.gmail.insert

    def late(address, event):
        m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_DEADLINE_S)   # it answers at the deadline
        return real(address, event)
    monkeypatch.setattr(m.gmail, "insert", late)
    assert run_check(m, monkeypatch) == []
    made = list(m.gmail.made)
    assert [c[0] for c in calls if c[0] != "make_calendar"] == ["insert"]      # nothing after it, not the delete
    assert made[0] in m.gmail.calendars and "couldn't be deleted for sure (expired)" in caplog.text
    assert "gmail" in calendar_change.closed_providers(m.ledger) and _mine(m)["kind"] == "unfinished"
    assert calendar_change.card_gate(m.ledger)["conformance"]["gmail"]["why"] == "the check ran past its time limit"


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_passing_result_finished_at_the_deadline_never_opens_gmail(m, monkeypatch):
    stall = _Stall(m, monkeypatch, where="make_calendar")
    try:
        monkeypatch.setattr(CC, "self_check", SELF_CHECK)
        assert m.cc.self_check() == []
        run_id = _mine(m)["run"]
        started = calendar_change.datetime.fromisoformat(_mine(m)["started"])
        passing = {"result": "enforced", "etag_strength": "strong", "deleted": "ok",
                   "kinds": {k: "enforced" for k in calendar_change.CONFORMANCE_KINDS},
                   "proof": {k: {"fresh": "ok", "stale": 412} for k in calendar_change.CONFORMANCE_KINDS},
                   "stamp": _mine(m)["stamp"]}
        m.cc._check_box = (run_id, {"done": True, "record": passing,
                                    "finished": started + timedelta(seconds=calendar_change.SELF_CHECK_DEADLINE_S)})
        assert m.cc.self_check() == []
        assert "gmail" in calendar_change.closed_providers(m.ledger) and _mine(m)["kind"] == "unfinished"
    finally:
        stall.release()


# -- PR 143 round 1: one credential and endpoint a try ---------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_try_whose_sign_in_changed_meanwhile_never_opens_gmail(m, monkeypatch):
    seed_haircut(m)
    real = m.gmail.insert

    def rotated(address, event):
        m.gmail.key_name = "k2"                                    # the stored key changes mid-try
        return real(address, event)
    monkeypatch.setattr(m.gmail, "insert", rotated)
    assert run_check(m, monkeypatch) == []
    rec = calendar_change.card_gate(m.ledger)["conformance"]["gmail"]
    assert rec["stamp"] == {"api": "fake", "key": "k1"} == _mine(m)["stamp"]
    assert rec["why"] == "Harness's Google sign-in changed during the check" and _mine(m)["kind"] == "unfinished"
    assert "gmail" in calendar_change.closed_providers(m.ledger)


def test_one_tries_client_keeps_the_key_and_his_calendar_it_began_with():
    from test_family_gmail import KEY
    held = {"key": KEY, "mine": OWNER_CAL}
    t = _Transport(_made())
    client = google_cal.GoogleCalendar(t, lambda: held["key"], _client(t).clock)
    client.mine = lambda: held["mine"]
    one = client.for_one_try()
    first = client.stamp()
    assert one.stamp() == first and first["api"] == google_cal.API and len(first["key"]) == 16
    assert KEY not in json.dumps(first)                            # a fingerprint, never the key
    held.update(key=KEY.replace("}", ', "x": 1}'), mine="someone@example.com")
    assert client.stamp() != first and one.stamp() == first and one.mine() == OWNER_CAL
    assert one.make_calendar("Harness check", "") == ("ok", CHECK) and one.delete_calendar(CHECK) == "ok"
    assert client.delete_calendar(CHECK) == "refused"              # its made calendars are its own


# -- PR 143 round 1: tries are per build and version; an unreadable place judges nothing -------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("what", ["account", "calendar", "raises"])
def test_an_unreadable_account_or_calendar_judges_nothing_that_tick(m, monkeypatch, what):
    calls = _gmail_calls(m, monkeypatch)
    if what == "account":
        monkeypatch.setattr(m.gmail, "account", lambda: "")
    elif what == "calendar":
        monkeypatch.setattr(m.cc, "address", lambda: None)
    else:
        def broken():
            raise OSError("unreadable")
        monkeypatch.setattr(m.cc, "address", broken)
    assert run_check(m, monkeypatch) == [] and calls == []
    assert not (calendar_change.card_gate(m.ledger).get("self_check") or {}).get("gmail")
    monkeypatch.setattr(m.gmail, "account", lambda: WRITER)
    monkeypatch.setattr(m.cc, "address", lambda: GMAIL)
    assert m.cc.self_check() == ["gmail"] and _mine(m)["tries"] == 1


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_new_calendar_brings_no_fresh_tries(m, monkeypatch):
    def broken(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(CC, "_conform_gmail", broken)
    assert run_check(m, monkeypatch) == [] and _mine(m)["tries"] == 1
    monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    assert _next_try(m) == [] and _mine(m)["tries"] == 2           # counted on, not started again at 1
    assert _next_try(m) == [] and _mine(m)["tries"] == 3 and len(closed_told(m, "Gmail")) == 1
    assert _next_try(m) == [] and _mine(m)["tries"] == 3


# -- PR 143 round 1: a removal on Gmail he opened without protection ------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_removal_on_gmail_opened_without_protection_goes_by_the_named_unversioned_flag(m, monkeypatch):
    from test_handover_round5 import DROP_HAIRCUT
    seed_haircut(m)
    gate = calendar_change.card_gate(m.ledger)
    gate.setdefault("override", {})["gmail"] = {"by": "dane", "at": "2026-11-11T12:00:00+00:00", "unprotected": True}
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    assert "gmail" not in calendar_change.closed_providers(m.ledger)
    m.tells("no haircut today", ask(DROP_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert ("drop_unversioned", HAIRCUT) in m.gmail.log and ("drop_unversioned_refused", HAIRCUT) not in m.gmail.log
    assert m.gmail.events[HAIRCUT]["status"] == "cancelled"
    assert "Unprotected: Gmail was changed without the calendar's version check" in m.seen()[-1]


def test_the_client_sends_a_removal_without_if_match_only_when_its_caller_names_the_flag():
    t = _Transport(lambda method, url: HttpResponse(204, {}, b""))
    client = _client(t)
    assert client.drop(GMAIL, "cm0123456789abcdef", None).kind == "failed"
    assert client.drop(GMAIL, "cm0123456789abcdef", None, unversioned=True).kind == "ok"
    deletes = [c for c in t.calls if c[0] == "DELETE"]
    assert len(deletes) == 1 and deletes[0][3] is None


# -- PR 143 round 1: the replacement card and the supersede commit together ------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_crash_making_the_replacement_card_leaves_it_approved_and_the_next_tick_does_it_whole(m, monkeypatch):
    from test_reopen_after_update import _approved_before
    from test_handover_round4 import DENTIST
    pid = _approved_before(m, monkeypatch, "add the dentist at 3 today", DENTIST)
    real = m.ledger.enqueue
    crash = [True]

    def enqueue(*a, **k):
        if crash[0] and k.get("kind") == "card":
            crash[0] = False
            raise OSError("power cut")                             # inside the card's own transaction
        return real(*a, **k)
    monkeypatch.setattr(m.ledger, "enqueue", enqueue)
    p = m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    with pytest.raises(OSError):
        m.cc.back_on_card_approved_before(p)
    assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] == "approved"
    assert not m.ledger.db.execute("SELECT 1 FROM events WHERE kind='calendar_change_approved_before_update'"
                                   ).fetchone()
    assert not [k for (k,) in m.ledger.db.execute("SELECT key FROM meta").fetchall()
                if k.startswith(calendar_change.APPROVED_BEFORE)]
    m.c.tick()                                                     # the next tick: superseded and carded together
    assert m.ledger.db.execute("SELECT state FROM proposals WHERE id=?", (pid,)).fetchone()[0] == "superseded"
    links = [json.loads(v) for k, v in m.ledger.db.execute("SELECT key, value FROM meta").fetchall()
             if k.startswith(calendar_change.APPROVED_BEFORE)]
    assert [x["pid"] for x in links] == [pid]
    new = m.ledger.db.execute("SELECT job_id FROM proposals WHERE state IN ('proposed') ORDER BY rowid DESC"
                              ).fetchone()[0]
    assert m.ledger.get_meta(f"{calendar_change.APPROVED_BEFORE}{new}")


# -- PR 143 round 1: what the held message says after the last failed try ------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_after_the_last_failed_try_the_held_message_points_to_no_tap(m, monkeypatch):
    def broken(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(CC, "_conform_gmail", broken)
    assert run_check(m, monkeypatch) == []
    _next_try(m)
    _next_try(m)
    assert _mine(m).get("told")
    why, unblock = m.cc._held_why("gmail")
    assert "your Gmail changes stay held" in why
    assert "tap" not in why + unblock and unblock.startswith("you asking Cain to open Gmail cards without the check")


# -- 6. the docs ----------------------------------------------------------------------------------------------------------

def test_the_docs_and_changelog_say_what_the_check_does_and_what_isnt_verified():
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1] / "harness"
    docs, log = (root / "DOCS.md").read_text(), (root / "CHANGELOG.md").read_text()
    top = log.split("\n## ", 2)[1]
    part = docs.split("**Not verified about the check after installing**", 1)[1].split("\n- **", 1)[0]
    assert "not yet run against live" in part and "Google" in part
    assert "brand new" in docs and "the whole calendar is deleted" in docs and "three tries" in docs
    check = docs.split("- **After every install, Harness checks your Gmail calendar by itself", 1)[1].split("\n- **", 1)[0]
    assert "6 hours" not in check + top and "hidden check calendar" not in docs
    for text in (docs, log):
        assert "—" not in text.split("\n## 0.24.7", 1)[0]
