"""Harness 0.25.0, review round 2 of pull request 135 (Gmail reopens by itself after an update, checked on a hidden
calendar).

1. Unversioned deletes ride the token Google fences: every delete with no If-Match goes on the calendar.app.created
   token, by one function that refuses any calendar id but the fenced check calendar's; the events-only token never
   sends a delete without If-Match.
2. One fence, no orphan sweep (tests in test_reopen_pr135.py, section 4): only the stored check calendar id is ever
   deleted; a lost create is adopted only through the fence; a remake only once the stored one reads gone.
3. Probes with client ids: each probe id is saved before its insert; a timed-out insert is sent again, and a 409 or a
   success is deleted by that id; a run stays pending until every saved id reads gone on a get and the lists are clean.
4. Listing done right: unexpanded (every page) and delete every live event, masters included; clean only when an
   unexpanded and an expanded list both show no live event.
5. Replay is pinned: a card-free replay sends the ETag stored at approval; a 412 is never retried and comes back on one
   card.
6. Read-only list scope: no granted token holds a writable calendarlist scope.
7. One stuck message per hold episode, its clock from when Gmail entered the hold for any reason, kept across restarts
   and installs, sent through the outbox exactly once.
All names and ids invented.
"""
import json
from datetime import timedelta
from urllib.parse import parse_qs

import pytest

from harness import calendar_change, google_cal, migrate
from harness.net import HttpResponse
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import labels_of, last_card
from test_reopen_after_update import SELF_CHECK, _approved_not_written, _kept_receipts, run_check
from test_reopen_pr135 import STUCK, _client, _keep_check, _live_on, _pending_run, _Transport
from test_reopen_round4 import _check_cal
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange
CHECK = "c1harness@group.calendar.google.com"


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _ok(method, url):
    if method == "DELETE":
        return HttpResponse(204, {}, b"")
    if "/events/" in url and method == "GET":                     # remove_note's read: a note of ours, with no etag
        return HttpResponse(200, {}, json.dumps({"id": "hb" + "0" * 32, "status": "confirmed"}).encode())
    return HttpResponse(200, {}, b"{}")


# -- 1. unversioned deletes ride the fenced token -------------------------------------------------------------------

def test_the_events_only_client_never_sends_a_delete_without_if_match():
    t = _Transport(_ok)
    client = _client(t)
    client.fence = lambda: CHECK                                   # even with the check calendar fenced
    for address in (GMAIL, CHECK):
        assert client.drop(address, "cm0123456789abcdef", None).kind == "failed"
        assert client.drop(address, "cm0123456789abcdef", "").kind == "failed"
    client.remove_note(GMAIL, "hb" + "0" * 32, "Dentist", calendar_change.date(2026, 12, 3))
    client.drop(GMAIL, "cm0123456789abcdef", '"9"')                # with its version: sent
    deletes = [c for c in t.calls if c[0] == "DELETE"]
    assert deletes and all(im for _, _, _, im in deletes)          # never one without If-Match
    assert t.grants == [google_cal.SCOPE]                          # all of it on the events token


def test_an_unversioned_delete_aimed_at_his_calendar_is_refused_before_any_request():
    t = _Transport(_ok)
    client = _client(t)
    client.mine = lambda: GMAIL
    client.fence = lambda: CHECK
    assert client.drop_check(GMAIL, "cm0123456789abcdef").kind == "failed"
    assert client.delete_calendar(GMAIL) == "unknown"
    client.fence = lambda: GMAIL                                   # a fence somehow set to his calendar: still refused
    assert client.drop_check(GMAIL, "cm0123456789abcdef").kind == "failed"
    client.fence = lambda: ""                                      # no fence: nothing at all
    assert client.drop_check(CHECK, "cm0123456789abcdef").kind == "failed"
    assert t.calls == [] and t.grants == []                        # refused before any request, no token asked for
    client.fence = lambda: CHECK
    assert client.drop_check(CHECK, "cm0123456789abcdef").kind == "ok"
    assert [(c[0], c[3]) for c in t.calls] == [("DELETE", None)] and CHECK.replace("@", "%40") in t.calls[0][1]
    assert t.grants == [google_cal.APP_SCOPE]                      # on the calendar.app.created token alone


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_fence_is_only_ever_the_stored_check_calendar_never_his_own(m, monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    check = _check_cal(m)
    assert m.cc._check_fence() == check and m.gmail.fence() == check
    _keep_check(m, {"id": GMAIL})                                  # his calendar's id kept as the check calendar's
    assert m.cc._check_fence() == "" and m.gmail.fence() == ""
    _keep_check(m, {"id": check})
    monkeypatch.setattr(m.gmail, "account", lambda: "another-writer@example-project.iam.gserviceaccount.com")
    assert m.cc._check_fence() == ""                               # kept for another account: no fence


@pytest.mark.card_only
@pytest.mark.install_gate
def test_every_delete_without_if_match_in_a_check_goes_to_the_check_calendar_by_the_fenced_delete(m, monkeypatch):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    check = _check_cal(m)
    assert not [x for x in m.gmail.log if x[0] in ("drop_unversioned_refused", "drop_check_refused")]
    assert all(x[1] != HAIRCUT for x in m.gmail.log if x[0] == "drop_check")
    assert _live_on(m, check) == []


# -- 3. probes with client ids ----------------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_each_probe_id_is_saved_before_its_insert(m, monkeypatch):
    real = m.gmail.insert
    seen = []

    def insert(address, event):
        run = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["run"]
        seen.append(event["id"] in [x["id"] for x in m.cc.created_by(run)])
        return real(address, event)
    m.cc._bounded = lambda calendar, call, *a: call(*a)            # on this thread, so the ledger can be read
    monkeypatch.setattr(m.gmail, "insert", insert)
    assert run_check(m, monkeypatch) == ["gmail"]
    assert seen and all(seen)


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("landed", [True, False])
def test_a_timed_out_probe_insert_is_sent_again_and_then_deleted_by_its_id(m, monkeypatch, landed):
    real = m.gmail.insert
    sent = []

    def insert(address, event):
        sent.append(event["id"])
        if len(sent) == 1:
            if landed:
                real(address, event)                               # it landed, but its answer timed out
            return calendar_change.caldav.Outcome("unknown")
        return real(address, event)                                # the same insert again: 409, or a success
    monkeypatch.setattr(m.gmail, "insert", insert)
    assert run_check(m, monkeypatch) == []                         # this try doesn't go on
    assert sent[:2] == [sent[0], sent[0]]                          # the very same id, sent again
    assert ("drop_check", sent[0]) in m.gmail.log                  # deleted by that id
    assert _live_on(m, _check_cal(m)) == [] and m.cc._self_check_runs() == []
    assert "gmail" in calendar_change.closed_providers(m.ledger)


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_run_stays_pending_until_every_saved_id_reads_gone_on_a_get(m, monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    check = _check_cal(m)
    run_id = "install-build-gmail-1-0a0b0c20"
    ident = "cm" + "e" * 32
    _pending_run(m, run_id, check, ident)
    real = m.gmail.look
    live = {"on": True}
    # The lists show nothing live, but a get by that saved id still finds it there.
    monkeypatch.setattr(m.gmail, "look", lambda a, uid: ("ok", {"id": uid, "status": "confirmed", "etag": '"1"'})
                        if uid == ident and live["on"] else real(a, uid))
    assert m.cc.sweep_self_check() > 0 and m.cc._self_check_runs() == [run_id]
    live["on"] = False                                             # now a get answers 404
    assert m.cc.sweep_self_check() == 0 and m.cc._self_check_runs() == []


# -- 4. listing done right ----------------------------------------------------------------------------------------------

def test_the_list_is_read_unexpanded_or_expanded_with_removed_ones_on_every_page():
    pages = iter([{"items": [{"id": "a"}], "nextPageToken": "p2"}, {"items": [{"id": "b"}]}] * 2)
    t = _Transport(lambda method, url: HttpResponse(200, {}, json.dumps(next(pages)).encode()))
    client = _client(t)
    assert client.all_events(CHECK, expand=False) == [{"id": "a"}, {"id": "b"}]
    assert client.all_events(CHECK, expand=True) == [{"id": "a"}, {"id": "b"}]
    qs = [parse_qs(c[1].split("?", 1)[1]) for c in t.calls]
    assert [q["singleEvents"] for q in qs] == [["false"], ["false"], ["true"], ["true"]]
    assert all(q["showDeleted"] == ["true"] for q in qs) and qs[1]["pageToken"] == ["p2"]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_sweep_deletes_masters_from_an_unexpanded_list_and_is_clean_only_when_both_lists_are(m, monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    check = _check_cal(m)
    run_id = "install-build-gmail-1-0a0b0c21"
    _pending_run(m, run_id, check)
    m.gmail.events["cmseries1"] = {"id": "cmseries1", "status": "confirmed", "etag": '"1"',
                                   "recurrence": ["RRULE:FREQ=DAILY;COUNT=3"]}
    m.gmail.events["cmseries1_20010103T080000Z"] = {"id": "cmseries1_20010103T080000Z", "status": "confirmed",
                                                    "etag": '"2"', "recurringEventId": "cmseries1"}
    m.gmail.where.update({"cmseries1": check, "cmseries1_20010103T080000Z": check})
    real = m.gmail.all_events
    ghost = {"on": True}
    asked = []

    def all_events(address, expand=True):
        asked.append(expand)
        got = real(address, expand)
        if expand and ghost["on"]:                                 # one day of a series only the expanded list shows
            got.append({"id": "cmghost_20010104T080000Z", "status": "confirmed", "recurringEventId": "cmghost"})
        return got
    monkeypatch.setattr(m.gmail, "all_events", all_events)
    assert m.cc.sweep_self_check() > 0                             # the expanded list isn't clean: still pending
    deleted = [x[1] for x in m.gmail.log if x[0] == "drop_check"]
    assert deleted[0] == "cmseries1" and "cmseries1_20010103T080000Z" in deleted     # the master first
    assert asked[0] is False and {False, True} <= set(asked)
    assert m.cc._self_check_runs() == [run_id]
    ghost["on"] = False
    assert m.cc.sweep_self_check() == 0 and m.cc._self_check_runs() == []


# -- 5. replay is pinned ------------------------------------------------------------------------------------------------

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


# -- 6. read-only list scope ----------------------------------------------------------------------------------------------

def test_no_granted_token_holds_a_writable_calendarlist_scope():
    def answer(method, url):
        if url.startswith(google_cal.CALENDAR_LIST):
            return HttpResponse(200, {}, json.dumps({"id": CHECK, "accessRole": "owner", "hidden": True,
                                                     "selected": False, "items": []}).encode())
        if method == "DELETE":
            return HttpResponse(204, {}, b"")
        return HttpResponse(200, {}, json.dumps({"id": CHECK, "items": []}).encode())
    t = _Transport(answer)
    client = _client(t)
    client.fence = lambda: CHECK
    client.make_calendar("Harness check", calendar_change.CHECK_CALENDAR_MARK)
    client.calendar_info(CHECK)
    client.calendar_entries()
    client.calendar_entry(CHECK)
    client.hide_calendar(CHECK)
    client.all_events(CHECK, expand=False)
    client.look(CHECK, "x1")
    client.change(CHECK, "x1", {"description": "x"}, '"1"')
    client.drop(CHECK, "x1", '"2"')
    client.drop_check(CHECK, "x1")
    client.delete_calendar(CHECK)
    assert google_cal.LIST_SCOPE == "https://www.googleapis.com/auth/calendar.calendarlist.readonly"
    writable = {"https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/calendar.calendarlist"}
    assert set(t.grants) == {google_cal.SCOPE, google_cal.APP_SCOPE, google_cal.LIST_SCOPE}
    assert not set(" ".join(t.grants).split()) & writable
    token = {g: f"Bearer tok-{i + 1:08d}" for i, g in enumerate(t.grants)}
    on_list = [c for c in t.calls if c[1].startswith(google_cal.CALENDAR_LIST)]
    assert all(c[2] == token[google_cal.LIST_SCOPE] for c in on_list if c[0] == "GET")
    assert all(c[2] == token[google_cal.APP_SCOPE] for c in on_list if c[0] != "GET")   # the hide: app.created


# -- 7. one stuck message per hold episode, through the outbox ------------------------------------------------------------

def _stuck(m):
    m.c.outbox.flush()
    return [t for t in m.seen() if STUCK in t]          # a late send leads with "Delayed: written ..."


def _reclosed_by_account(m, monkeypatch):
    """Gmail open on a pass, then Harness's account changes: Gmail enters the hold now."""
    assert run_check(m, monkeypatch) == ["gmail"]
    monkeypatch.setattr(m.gmail, "account", lambda: "another-writer@example-project.iam.gserviceaccount.com")
    monkeypatch.setattr(m.gmail, "make_calendar", lambda s, d: ("unknown", ""))     # and its check can't pass again
    assert m.cc._reclose_moved() is True
    return m.clock()


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_clock_starts_when_gmail_enters_the_hold_and_survives_a_restart_and_an_install(m, monkeypatch):
    began = _reclosed_by_account(m, monkeypatch)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()
    kept = json.loads(m.ledger.get_meta(calendar_change.STUCK_HOLD))
    assert kept["since"] == calendar_change.iso(began) and not kept.get("told")
    # Three hours in: a restart, then an install of another build while Gmail is still held.
    m.clock.t = began + timedelta(hours=3)
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "z")
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "z")
    again = CC(m.ledger, m.client, m.gmail, enabled=lambda: True, address=lambda: GMAIL, tz=TZ)
    m.cc = m.c.calendar_change = again
    m.c.config = None
    m.c.tick()
    assert json.loads(m.ledger.get_meta(calendar_change.STUCK_HOLD))["since"] == calendar_change.iso(began)
    m.clock.t = began + timedelta(seconds=calendar_change.STUCK_HOLD_S - 60)
    m.c.tick()
    assert _stuck(m) == []                                          # not yet, though the install was only 3 hours ago
    m.clock.t = began + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    m.c.tick()
    told = _stuck(m)
    assert len(told) == 1 and "closed when Gmail's account and check calendar changed since its check passed" in told[0]
    assert "couldn't make or read its own hidden check calendar" in told[0]
    for _ in range(3):
        m.clock.t += timedelta(hours=7)
        m.c.tick()
    assert len(_stuck(m)) == 1                                      # one message per hold episode


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_probe_noted_on_another_calendar_is_named_in_the_message(m, monkeypatch):
    began = _reclosed_by_account(m, monkeypatch)
    other = "someone-else@group.calendar.google.com"
    _pending_run(m, "install-build-gmail-1-0a0b0c22", other)
    m.clock.t = began + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    assert m.cc._tell_stuck_hold() is True
    told = _stuck(m)
    assert len(told) == 1 and other in told[0] and "Smoke test: safety check" in told[0]
    assert "2001-01-02 at 3 AM" in told[0]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_crash_between_the_commit_and_the_send_sends_it_exactly_once(m, monkeypatch):
    began = _reclosed_by_account(m, monkeypatch)
    m.clock.t = began + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    assert m.cc._tell_stuck_hold() is True                          # the row is committed; the process dies here
    assert [r["state"] for r in m.ledger.outbox_in("queued")]
    again = CC(m.ledger, m.client, m.gmail, enabled=lambda: True, address=lambda: GMAIL, tz=TZ)   # the restart
    assert again._tell_stuck_hold() is False and m.cc._tell_stuck_hold() is False
    assert len(_stuck(m)) == 1
    m.c.outbox.flush()
    assert len(_stuck(m)) == 1


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_failed_send_is_retried_with_the_same_row(m, monkeypatch):
    began = _reclosed_by_account(m, monkeypatch)
    m.clock.t = began + timedelta(seconds=calendar_change.STUCK_HOLD_S + 60)
    m.link.up = False
    assert m.cc._tell_stuck_hold() is True
    assert _stuck(m) == []                                          # the send failed: not marked sent
    rows = m.ledger.outbox_in("queued")
    assert len(rows) == 1 and rows[0]["attempts"] >= 1
    m.link.up = True
    m.clock.t += timedelta(hours=1)
    assert m.cc._tell_stuck_hold() is False                         # never committed twice
    assert len(_stuck(m)) == 1
    assert m.ledger.outbox_row(rows[0]["id"])["state"] == "sent"
