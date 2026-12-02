"""Harness 0.25.0, review round 1 of pull request 135 (Gmail reopens by itself after an update, checked on a hidden
calendar).

1. What a pass covers, stated and bound right: Harness's service account writes to his calendar through his share, as
   the same identity the check uses, through the same one Google writer and credential. A pass is bound to this build,
   version, API base, the service account, the check calendar it ran on, and his calendar's id; while it holds, a
   change he approved before the update replays there with no card. A changed calendar id or account closes it.
2. The unprotected path touches only the check calendar: deletes with no version and the calendar's delete or remake run
   only on the kept check calendar id, owned by the service account in its list, made by this app (the
   calendar.app.created token answers for it), and neither his calendar nor one shared to the account.
3. Cleanup by listing: every event on the check calendar is listed (singleEvents, showDeleted) and deleted; gone means
   the list shows no live event. A late insert and a series-day exception are both removed.
4. Remake without leaks: orphans carrying the mark are deleted before a remake, the pending one kept; at most 2 remakes a
   build, then it fails closed with the one message.
5. One message for any stuck hold: Gmail still closed 6 hours after an install, for any reason, gets one plain message
   naming it, once per build and version, kept across restarts.
All names and ids invented.
"""
import base64
import json
from datetime import datetime, timedelta
from urllib.parse import parse_qs

import pytest

from harness import calendar_change, google_cal, migrate
from harness.net import HttpResponse
from test_calendar_change import WRITER
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import _gmail_takes_any_if_match
from test_reopen_after_update import (SELF_CHECK, _approved_not_written, _gmail_gives_weak_versions, _kept_receipts,
                                      run_check)
from test_reopen_round4 import _check_cal
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange
SHARED = "shared0001family@group.calendar.google.com"        # someone else's calendar, shared to the account
STUCK = "Gmail is still closed after the update."


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _live_on(m, address):
    return [e for e in m.gmail.all_events(address) if e.get("status") != "cancelled"]


def _keep_check(m, value):
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CHECK_CALENDAR, json.dumps({"account": WRITER, **value}), db)


def _deletes(m):
    return [x for x in m.gmail.log if x[0] in ("drop", "delete_calendar")]


def _pending_run(m, run_id, address, ident="cm" + "d" * 32):
    """A run of the check after installing still pending, with one test event noted on `address`."""
    m.cc._note_created(run_id, {"cal": "gmail", "id": ident, "nonce": "n1", "day": "2001-01-02", "address": address})
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.SELF_CHECK_RUNS, json.dumps([run_id]), db)


def _share_forged(m, with_event=True):
    """A calendar someone else owns, shared to Harness's account with owner rights and the check's own mark forged."""
    m.gmail.calendars[SHARED] = {"id": SHARED, "summary": "Harness check", "description":
                                 calendar_change.CHECK_CALENDAR_MARK, "accessRole": "owner", "hidden": True,
                                 "selected": False}
    if with_event:
        m.gmail.events["sharedevent1"] = {"id": "sharedevent1", "summary": "Swim meet", "etag": '"3"',
                                          "status": "confirmed", "start": {"dateTime": "2026-12-05T09:00:00-05:00"},
                                          "end": {"dateTime": "2026-12-05T10:00:00-05:00"}}
        m.gmail.where["sharedevent1"] = SHARED


def _claims(assertion):
    part = assertion.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))


class _Transport:
    """Google, recording each grant's scope and which token each call carried."""
    def __init__(self, answer=None):
        self.grants, self.calls = [], []
        self.answer = answer or (lambda method, url: HttpResponse(200, {}, b"{}"))

    def request(self, method, url, *, headers=None, body=None, timeout=30, **kw):
        if url == google_cal.TOKEN_URL:
            self.grants.append(_claims(parse_qs(body.decode())["assertion"][0])["scope"])
            return HttpResponse(200, {}, json.dumps({"access_token": f"tok-{len(self.grants):08d}",
                                                     "expires_in": 3600}).encode())
        self.calls.append((method, url, (headers or {}).get("Authorization"), (headers or {}).get("If-Match")))
        return self.answer(method, url)


def _client(transport):
    from test_family_gmail import KEY
    clock = lambda: datetime(2026, 11, 11, 12, tzinfo=calendar_change.timezone.utc)  # noqa: E731
    return google_cal.GoogleCalendar(transport, lambda: KEY, clock)


# -- 1. what a pass covers -------------------------------------------------------------------------------------------

def _spy_one_writer(m, monkeypatch):
    """Every Gmail change or removal: whether it went through the one writer, on which client object, to which calendar."""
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
    check = _check_cal(m)
    probe = [x for x in sent if x["address"] == check]
    assert {"change", "drop"} <= {x["how"] for x in probe}
    # Every edit and removal the check proves anything with went through the one writer, on the client his changes use.
    assert all(x["writer"] for x in probe if x["how"] == "change")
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
    check = "c0001harnesscheck@group.calendar.google.com"
    client.change(check, "cm0123456789abcdef", {"description": "x"}, '"5"')
    client.drop(check, "cm0123456789abcdef", '"6"')
    client.change(GMAIL, "cm0123456789abcdef", {"description": "x"}, '"7"')
    client.drop(GMAIL, "cm0123456789abcdef", '"8"')
    assert t.grants == [google_cal.SCOPE]                                  # one events-only token, for both
    assert len({auth for _, _, auth, _ in t.calls}) == 1
    assert [im for _, _, _, im in t.calls] == ['"5"', '"6"', '"7"', '"8"']


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_pass_is_bound_to_build_api_account_check_calendar_and_his_calendar_and_lets_a_change_replay_there(
        m, monkeypatch):
    pid = _approved_not_written(m, monkeypatch)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()                                                     # this build's own check passes, Gmail opens
    m.cc.join_abandoned()
    gate = calendar_change.card_gate(m.ledger)
    mine = gate["self_check"]["gmail"]
    assert mine["kind"] == "passed" and mine["build"] == calendar_change.app_build() == gate["build"]
    assert mine["version"] == calendar_change.app_version()
    assert mine["where"] == {"api": google_cal.API, "account": WRITER, "calendar": GMAIL, "check": _check_cal(m)}
    assert "gmail" not in calendar_change.closed_providers(m.ledger) and m.cc.gmail_check_passed()
    assert haircut_at(m) == "10:30" and len(_kept_receipts(m)) == 1   # replayed with no card, on his calendar
    assert m.ledger.get_meta(f"{calendar_change.APPROVED_KEPT}{pid}")


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("what", ["calendar", "account", "check"])
def test_a_changed_calendar_account_or_check_calendar_closes_the_pass(m, monkeypatch, what):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"] and m.cc.gmail_check_passed()
    if what == "calendar":
        monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    elif what == "account":
        monkeypatch.setattr(m.gmail, "account", lambda: "another-writer@example-project.iam.gserviceaccount.com")
    else:
        saved = json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))
        _keep_check(m, {**saved, "id": "c0099harnesscheck@group.calendar.google.com"})
    assert m.cc.gmail_check_passed() is False
    assert m.cc._reclose_moved() is True
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["kind"] == "moved"


# -- 2. the unprotected path touches only the check calendar -----------------------------------------------------------

def test_making_reading_and_deleting_a_calendar_go_on_the_app_created_token_alone():
    def answer(method, url):
        if url.startswith(google_cal.CALENDAR_LIST):
            return HttpResponse(200, {}, json.dumps({"items": []}).encode())
        if method == "DELETE":
            return HttpResponse(204, {}, b"")
        return HttpResponse(200, {}, json.dumps({"id": "c1harness@group.calendar.google.com"}).encode())
    t = _Transport(answer)
    client = _client(t)
    client.fence = lambda: "c1harness@group.calendar.google.com"          # PR 135 round 2: the fenced check calendar
    assert client.make_calendar("Harness check", calendar_change.CHECK_CALENDAR_MARK)[0] == "ok"
    assert client.calendar_info("c1harness@group.calendar.google.com")[0] == "ok"
    assert client.delete_calendar("c1harness@group.calendar.google.com") == "ok"
    assert t.grants == [google_cal.APP_SCOPE]
    assert google_cal.APP_SCOPE == "https://www.googleapis.com/auth/calendar.app.created"
    client.calendar_entries()
    assert t.grants == [google_cal.APP_SCOPE, google_cal.LIST_SCOPE]
    assert all(" " not in g for g in t.grants)                             # one scope a token, never both


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_forged_mark_on_a_shared_calendar_is_never_adopted_used_or_deleted(m, monkeypatch):
    _share_forged(m)
    _keep_check(m, {"pending": "2026-11-11T12:00:00+00:00"})              # a create whose answer was lost
    ident = m.cc.check_calendar()
    assert ident and ident != SHARED and ident in m.gmail.made            # its own, made by this app
    assert SHARED in m.gmail.calendars and _live_on(m, SHARED)            # the shared one untouched
    assert ("delete_calendar", SHARED) not in m.gmail.log
    assert m.cc._check_refused(SHARED)                                    # and never a check calendar
    # Even kept as the check calendar's id (forged), nothing on it is deleted, and the check doesn't run on it.
    _keep_check(m, {"id": SHARED})
    _pending_run(m, "install-build-gmail-1-0a0b0c0d", SHARED)
    before = len(_deletes(m))
    assert m.cc.sweep_self_check() > 0
    assert m.cc.check_calendar() == ""
    assert _deletes(m)[before:] == [] and _live_on(m, SHARED) and SHARED in m.gmail.calendars
    assert m.cc._self_check_runs() == ["install-build-gmail-1-0a0b0c0d"]   # kept pending, not forgotten


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_corrupted_kept_check_calendar_id_is_refused_with_nothing_deleted(m, monkeypatch):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    real = _check_cal(m)
    _share_forged(m, with_event=True)
    _pending_run(m, "install-build-gmail-1-0a0b0c0e", real)
    _keep_check(m, {"id": SHARED[:-1] + "x"})                             # not a calendar of its own at all
    before = len(_deletes(m))
    assert m.cc.sweep_self_check() > 0
    assert _deletes(m)[before:] == []
    assert m.cc._check_refused(SHARED[:-1] + "x")
    assert m.cc._sweep_one("install-build-gmail-1-0a0b0c0e", {"cal": "gmail", "id": "sharedevent1",
                                                               "address": SHARED}, SHARED) is True   # not its own
    assert _deletes(m)[before:] == [] and _live_on(m, SHARED)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_his_own_calendar_kept_as_the_check_calendar_id_is_refused_with_nothing_deleted(m, monkeypatch):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    real = _check_cal(m)
    _pending_run(m, "install-build-gmail-1-0a0b0c0f", real)
    _keep_check(m, {"id": GMAIL})
    before = len(_deletes(m))
    assert m.cc._check_refused(GMAIL)
    assert m.cc.sweep_self_check() > 0
    assert m.cc.check_calendar() == ""
    # A test-tagged event on his calendar is never deleted without its version as if it were the check calendar's.
    m.gmail.events[HAIRCUT]["extendedProperties"] = {"private": {calendar_change.SMOKE_PROP: "install-x"}}
    assert m.cc._sweep_one("install-x", {"cal": "gmail", "id": HAIRCUT, "address": GMAIL}, GMAIL) is False
    assert _deletes(m)[before:] == [] and m.gmail.events[HAIRCUT].get("status") != "cancelled"
    assert ("delete_calendar", GMAIL) not in m.gmail.log


# -- 3. cleanup by listing -----------------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_probe_insert_that_lands_after_its_answer_timed_out_is_listed_and_removed(m, monkeypatch):
    seed_haircut(m)
    real_insert, real_list = m.gmail.insert, m.gmail.all_events
    late = []

    def insert(address, event):
        if not late and not event.get("recurrence"):
            late.append((address, event))                 # sent, but no answer came; it commits later
            return calendar_change.caldav.Outcome("unknown")
        while late:
            real_insert(*late.pop())                       # the late commit lands before anything else
        return real_insert(address, event)

    def all_events(address, expand=True):
        while late:
            real_insert(*late.pop())
        return real_list(address, expand)
    monkeypatch.setattr(m.gmail, "insert", insert)
    monkeypatch.setattr(m.gmail, "all_events", all_events)
    assert run_check(m, monkeypatch) == []                 # couldn't finish: tried again later
    check = _check_cal(m)
    assert _live_on(m, check) == [] and m.cc._self_check_runs() == []
    assert any(e.get("status") == "cancelled" and not e.get("recurrence") for e in m.gmail.all_events(check))


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_series_day_exception_left_by_teardown_is_listed_and_removed_and_the_run_passes_only_when_empty(
        m, monkeypatch):
    seed_haircut(m)
    real, real_check = m.gmail.drop, m.gmail.drop_check
    fails = {"n": 10 ** 6}

    def drop(address, uid, etag):
        if "_" in uid and fails["n"] > 0:                  # one day of the series: its own delete keeps failing
            fails["n"] -= 1
            return calendar_change.caldav.Outcome("unknown")
        return real(address, uid, etag)

    def drop_check(address, uid):
        if "_" in uid and fails["n"] > 0:                  # and the sweep's, with no If-Match, too
            fails["n"] -= 1
            return calendar_change.caldav.Outcome("unknown")
        return real_check(address, uid)
    monkeypatch.setattr(m.gmail, "drop", drop)
    monkeypatch.setattr(m.gmail, "drop_check", drop_check)
    assert run_check(m, monkeypatch) == []
    check = _check_cal(m)
    left = _live_on(m, check)
    assert len(left) == 1 and left[0].get("recurringEventId")            # the exception, still live
    record = calendar_change.card_gate(m.ledger)["conformance"]["gmail"]
    assert record["cleanup_left"] and record["result"] == "enforced"      # every assertion held: not a pass yet
    assert "gmail" in calendar_change.closed_providers(m.ledger) and not m.cc.gmail_check_passed()
    fails["n"] = 0
    assert m.cc.sweep_self_check() == 0
    assert _live_on(m, check) == [] and m.cc._self_check_runs() == []
    m.clock.t += timedelta(seconds=calendar_change.SELF_CHECK_RETRY_S + 1)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()
    assert m.cc.gmail_check_passed() and _live_on(m, check) == []


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_sweep_deletes_every_event_on_the_check_calendar_and_reads_them_gone_from_a_list(m, monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    check = _check_cal(m)
    run_id = "install-build-gmail-1-0a0b0c10"
    _pending_run(m, run_id, check)
    for ident, more in (("cmstray1", {}), ("cmstray2_20010103T080000Z", {"recurringEventId": "cmstray2"})):
        m.gmail.events[ident] = {"id": ident, "status": "confirmed", "etag": 'W/"1"', **more}
        m.gmail.where[ident] = check
    seen = []
    real = m.gmail.all_events
    monkeypatch.setattr(m.gmail, "all_events", lambda a, expand=True: seen.append(a) or real(a, expand))
    assert m.cc.sweep_self_check() == 0
    assert _live_on(m, check) == [] and seen and set(seen) == {check}
    assert m.cc._self_check_runs() == []


def test_googles_list_asks_for_single_events_and_removed_ones():
    t = _Transport(lambda method, url: HttpResponse(200, {}, json.dumps({"items": [{"id": "a"}]}).encode()))
    client = _client(t)
    assert client.all_events("c1harness@group.calendar.google.com") == [{"id": "a"}]
    q = parse_qs(t.calls[0][1].split("?", 1)[1])
    assert q["singleEvents"] == ["true"] and q["showDeleted"] == ["true"]


# -- 4. remake without leaks -----------------------------------------------------------------------------------------

def _orphan(m):
    kind, ident = m.gmail.make_calendar("Harness check", calendar_change.CHECK_CALENDAR_MARK)
    return ident


def _goes_missing(m):
    m.gmail.calendars.pop(_check_cal(m))


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_remake_leaves_other_marked_calendars_alone_and_stops_after_two_with_the_one_message(m, monkeypatch):
    # PR 135 round 2: one fence, no orphan sweep. Only the stored check calendar id is ever deleted; any other marked
    # calendar is left alone (and logged).
    first = m.cc.check_calendar()
    assert first
    orphans = []
    for n in (1, 2):
        _goes_missing(m)
        orphans.append(_orphan(m))                                        # left by a create whose answer was lost
        ident = m.cc.check_calendar()
        assert ident and ident not in [first] + orphans
        assert all(o in m.gmail.calendars for o in orphans)               # left alone
        assert not [x for x in m.gmail.log if x[0] in ("delete_calendar", "drop_check")]
        assert json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["id"] == ident
        assert json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["remakes"]["n"] == n
        first = ident
    _goes_missing(m)
    makes = len([x for x in m.gmail.log if x[0] == "make_calendar"])
    assert m.cc.check_calendar() == ""                                   # a third remake: fails closed
    assert len([x for x in m.gmail.log if x[0] == "make_calendar"]) == makes
    m.c.outbox.flush()
    told = [t for t in m.seen() if t.startswith(STUCK)]
    assert len(told) == 1 and "went missing more than 2 times" in told[0]
    assert m.cc.check_calendar() == "" and len([t for t in m.seen() if t.startswith(STUCK)]) == 1


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_lost_create_adopts_one_that_passes_the_fence_and_leaves_every_other_alone(m, monkeypatch):
    a, b = _orphan(m), _orphan(m)
    _share_forged(m, with_event=False)                                    # marked, but someone else's: fails the fence
    _keep_check(m, {"pending": "2026-11-11T12:00:00+00:00"})
    makes = len([x for x in m.gmail.log if x[0] == "make_calendar"])
    ident = m.cc.check_calendar()
    assert ident == a                                                     # adopted, and now the stored id
    assert json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["id"] == a
    assert b in m.gmail.calendars and SHARED in m.gmail.calendars         # every other one left alone
    assert not [x for x in m.gmail.log if x[0] in ("delete_calendar", "drop_check")]
    assert len([x for x in m.gmail.log if x[0] == "make_calendar"]) == makes
    assert json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["remakes"]["n"] == 0


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_lost_create_whose_only_marked_calendar_fails_the_fence_is_never_adopted(m, monkeypatch):
    _share_forged(m, with_event=False)
    _keep_check(m, {"pending": "2026-11-11T12:00:00+00:00"})
    ident = m.cc.check_calendar()
    assert ident and ident != SHARED and ident in m.gmail.made            # one of its own made instead
    assert SHARED in m.gmail.calendars and ("delete_calendar", SHARED) not in m.gmail.log


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_stored_calendar_is_remade_only_once_it_reads_gone_on_the_app_token(m, monkeypatch):
    first = m.cc.check_calendar()
    makes = len([x for x in m.gmail.log if x[0] == "make_calendar"])
    real = m.gmail.calendar_info
    monkeypatch.setattr(m.gmail, "calendar_info", lambda ident: ("unknown", None) if ident == first else real(ident))
    assert m.cc.check_calendar() == ""                                    # unknown is not gone: no remake
    assert len([x for x in m.gmail.log if x[0] == "make_calendar"]) == makes
    assert json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["id"] == first
    monkeypatch.setattr(m.gmail, "calendar_info", real)
    _goes_missing(m)                                                      # now it reads gone: remade
    again = m.cc.check_calendar()
    assert again and again != first and len([x for x in m.gmail.log if x[0] == "make_calendar"]) == makes + 1


# -- 5. one message for any stuck hold ---------------------------------------------------------------------------------

def _installed_at(m):
    return datetime.fromisoformat(json.loads(m.ledger.get_meta(calendar_change.INSTALLED))["at"])


def _stuck(m):
    m.c.outbox.flush()
    return [t for t in m.seen() if t.startswith(STUCK)]


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("why, words", [
    ("assertion", "its check failed"),
    ("weak", "loose versions"),
    ("cleanup", "couldn't take all of its test events off its hidden check calendar"),
    ("calendar", "couldn't make or read its own hidden check calendar"),
])
def test_gmail_still_closed_six_hours_after_an_install_gets_one_message_naming_why_once_per_hold(
        m, monkeypatch, why, words):
    seed_haircut(m)
    if why == "assertion":
        _gmail_takes_any_if_match(m, monkeypatch)
    elif why == "weak":
        _gmail_gives_weak_versions(m, monkeypatch)
    elif why == "cleanup":
        real, real_check = m.gmail.drop, m.gmail.drop_check
        monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: calendar_change.caldav.Outcome("unknown")
                            if m.gmail.events.get(uid, {}).get("recurrence") else real(a, uid, etag))
        monkeypatch.setattr(m.gmail, "drop_check", lambda a, uid: calendar_change.caldav.Outcome("unknown")
                            if m.gmail.events.get(uid, {}).get("recurrence") else real_check(a, uid))
    else:
        monkeypatch.setattr(m.gmail, "make_calendar", lambda s, d: ("unknown", ""))
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()
    m.clock.t = _installed_at(m) + timedelta(seconds=calendar_change.STUCK_HOLD_S - 60)
    m.c.tick()
    assert _stuck(m) == []                                               # not yet: six hours aren't up
    m.clock.t = _installed_at(m) + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    m.c.tick()
    told = _stuck(m)
    assert len(told) == 1 and words in told[0]
    assert "Nothing of yours was written or changed" in told[0] and "You won't hear about this hold again" in told[0]
    assert "closed when Harness was installed" in told[0]
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    for _ in range(3):
        m.clock.t += timedelta(hours=7)
        m.c.tick()
    # A restart: a fresh copy reads that it was said from the ledger.
    again = CC(m.ledger, m.client, m.gmail, enabled=lambda: True, address=lambda: GMAIL, tz=TZ)
    assert again._tell_stuck_hold() is False
    assert len(_stuck(m)) == 1
    kept = json.loads(m.ledger.get_meta(calendar_change.STUCK_HOLD))
    assert kept["told"] and kept["episode"] and kept["since"] == calendar_change.iso(_installed_at(m))


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_new_hold_episode_may_say_it_once_more_and_a_pass_says_nothing(m, monkeypatch):
    seed_haircut(m)
    monkeypatch.setattr(m.gmail, "make_calendar", lambda s, d: ("unknown", ""))
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.clock.t = _installed_at(m) + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    m.c.tick()
    assert len(_stuck(m)) == 1
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "y")
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "y")
    monkeypatch.setattr(m.gmail, "make_calendar", type(m.gmail).make_calendar.__get__(m.gmail))   # works again
    m.c.tick()
    assert m.cc.gmail_check_passed()                                      # the new build's check passes
    m.clock.t += timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    m.c.tick()
    assert len(_stuck(m)) == 1                                            # open: nothing more said
    assert m.ledger.get_meta(calendar_change.STUCK_HOLD) is None          # its hold episode is over
    # Closed again (his calendar's id changed): a new hold episode, its clock from now; six hours on, said once more.
    monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    assert m.cc._reclose_moved() is True
    monkeypatch.setattr(CC, "self_check", lambda self: [])
    assert m.cc._tell_stuck_hold() is False and len(_stuck(m)) == 1       # the clock started just now
    m.clock.t += timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    assert m.cc._tell_stuck_hold() is True
    told = _stuck(m)
    assert len(told) == 2 and "closed when Gmail's calendar id changed since its check passed" in told[1]
    assert m.cc._tell_stuck_hold() is False and len(_stuck(m)) == 2


def test_the_docs_say_what_a_pass_covers_and_the_rules_the_code_keeps():
    import pathlib
    docs = (pathlib.Path(__file__).resolve().parents[1] / "harness" / "DOCS.md").read_text()
    part = docs.split("Pull request 135 round 1:", 1)[1].split("\n- **", 1)[0]
    assert "same identity the check uses" in part and "same one writer" in part
    assert "`calendar.app.created`" in part and "At most 2 remakes per build" in part
    assert "6 hours after an install" in part
    assert calendar_change.CHECK_CALENDAR_REMAKES == 2 and calendar_change.STUCK_HOLD_S == 6 * 3600
    assert "—" not in part
