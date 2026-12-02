"""Harness 0.25.0, review round 3 of the check after installing (pull request 126).

1. A change approved before the update replays with no card through the same gate as a fresh write, and on Gmail
   only after this build's own Gmail check has passed: never before it, never after it failed, never against a
   closed Family.
2. One approval is never split across calendars.
3. The check proves this build's own writer: every test write goes through the one Gmail writer real changes use.
4. Its test events have ids derived from the saved run id and its private tag; they're swept by that id alone.
5. Its test events are invisible: private, free, no guests, no updates sent, no alerts, far in the past.
6. A pass is bound to the build, API, Google account and calendar; a change to either closes Gmail again.
All names and ids invented.
"""
import json

import pytest

from harness import calendar_change, google_cal
from harness.net import HttpResponse
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import (HAIRCUT, MOVE_HAIRCUT, MOVE_SWIM, SWIM_PATH, haircut_at, seed_haircut, swim_at,
                                  swim_ics)
from test_handover_round9 import _gmail_takes_any_if_match, labels_of, last_card
from test_reopen_after_update import (MOVE_HAIRCUT_AND_SWIM, SELF_CHECK, _approved_before, _kept_receipts, _open,
                                      _writes, closed_told, run_check)
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _no_check(monkeypatch):
    """This build's own check hasn't run yet (it runs on the first tick after the install)."""
    monkeypatch.setattr(CC, "self_check", lambda self: [])


def _proposal(m, pid):
    return m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()


def _test_events(m):
    return [e for e in m.gmail.events.values()
            if (e.get("extendedProperties") or {}).get("private", {}).get(calendar_change.SMOKE_PROP, "")
            .startswith("install-") and e.get("status") != "cancelled" and not e["id"].startswith("owner")]


def _approved_before_all(m, monkeypatch, words, *changes):
    """He approves one request of several changes under the build before; the update lands before it's written."""
    assert run_check(m, monkeypatch) == ["gmail"]
    m.tells(words, ask(*changes))
    m.cc._execute = lambda p, paused: None
    m.tap("Approve")
    del m.cc._execute
    pid = m.ledger.db.execute("SELECT id FROM proposals WHERE state='approved'").fetchone()[0]
    m.clock.t += calendar_change.timedelta(minutes=5)
    calendar_change_install(m, monkeypatch)
    return pid


def calendar_change_install(m, monkeypatch):
    from harness import migrate
    migrate.install(m.ledger, m.cc, build=calendar_change.app_build() + "x")
    monkeypatch.setattr(calendar_change, "app_build", lambda: calendar_change._BUILD + "x")
    m.c.outbox.flush()


def _new_cards(m, before, words):
    return [c for cid, c in m.link.cards.items() if cid not in before and words in c["text"]]


def _haircut_writes(sent):
    return [x for x in sent if x[1] == HAIRCUT or str(x[1]).startswith(HAIRCUT + "_")]


# -- 1. replay goes through the same gate, and on Gmail only after this build's check passed ---------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_pre_update_approval_never_replays_before_this_builds_gmail_check_has_passed(m, monkeypatch):
    seed_haircut(m)
    pid = _approved_before(m, monkeypatch, "haircut moved to 10:30 today", MOVE_HAIRCUT)
    _no_check(monkeypatch)                                         # this build's check hasn't run yet
    sent = _writes(m, monkeypatch)
    p = _proposal(m, pid)
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    assert m.cc.gmail_check_passed() is False and m.cc.approval_holds(p, pid) is False
    # Even with Gmail opened another way (not this build's own check), it never replays with no card.
    _open(m, "gmail")
    assert m.cc.approval_holds(p, pid) is False
    m.cc.reconcile_after_restart()
    for _ in range(2):
        m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert _haircut_writes(sent) == [] and haircut_at(m) == "10:00" and not _kept_receipts(m)
    card = last_card(m)
    assert "approved this before Harness was updated" in card["text"]      # back on one card for his tap


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_pre_update_approval_never_replays_after_this_builds_gmail_check_failed(m, monkeypatch):
    seed_haircut(m)
    pid = _approved_before(m, monkeypatch, "haircut moved to 10:30 today", MOVE_HAIRCUT)
    _gmail_takes_any_if_match(m, monkeypatch)                      # this build's check fails on Gmail
    assert run_check(m, monkeypatch) == []
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["kind"] == "dangerous"
    sent = _writes(m, monkeypatch)
    p = _proposal(m, pid)
    assert m.cc.approval_holds(p, pid) is False
    m.cc.reconcile_after_restart()
    m.c.tick()
    m.cc.join_abandoned()
    assert _haircut_writes(sent) == [] and haircut_at(m) == "10:00"
    # His Open without protection opens Gmail, but a failed check never lets the old approval through: one card.
    cards = set(m.link.cards)
    m.tap("Open without protection")
    assert "gmail" not in calendar_change.closed_providers(m.ledger)
    for _ in range(2):
        m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert _haircut_writes(sent) == [] and haircut_at(m) == "10:00" and not _kept_receipts(m)
    back = _new_cards(m, cards, "Move Haircut to 10:30")              # one fresh card for his tap, read anew
    assert len(back) == 1 and "Approve" in labels_of(back[0])


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_pre_update_family_approval_stays_held_while_family_is_closed(m, monkeypatch):
    m.icloud.seed(SWIM_PATH, swim_ics("20261111T210000Z", "20261111T220000Z"))
    _open(m, "family")                                             # Family was open under the build before
    pid = _approved_before(m, monkeypatch, "swim to 5 today", MOVE_SWIM)
    sent = _writes(m, monkeypatch)
    m.cc.reconcile_after_restart()
    for _ in range(3):
        m.c.tick()                                                 # this build's check opens Gmail, never Family
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert calendar_change.closed_providers(m.ledger) == ["family"]
    assert [x for x in sent if x[0] in ("PUT", "DELETE")] == [] and swim_at(m) == "20261111T210000Z"
    assert m.cc.approval_holds(_proposal(m, pid), pid) is False and not _kept_receipts(m)
    assert "Approve" not in labels_of(last_card(m))                # held, waiting for Family


# -- 2. one approval is never split -------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_mixed_gmail_and_family_approval_with_family_closed_is_held_whole(m, monkeypatch):
    seed_haircut(m)
    m.icloud.seed(SWIM_PATH, swim_ics("20261111T210000Z", "20261111T220000Z"))
    _open(m, "family")
    pid = _approved_before_all(m, monkeypatch, "haircut to 10:30 and swim to 5", *MOVE_HAIRCUT_AND_SWIM)
    sent = _writes(m, monkeypatch)
    m.cc.reconcile_after_restart()
    for _ in range(3):
        m.c.tick()                                                 # Gmail passes this build's check; Family closed
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert m.cc.gmail_check_passed() and calendar_change.closed_providers(m.ledger) == ["family"]
    assert m.cc.approval_holds(_proposal(m, pid), pid) is False
    # Nothing written on either calendar: not the Gmail half because Gmail opened first.
    assert _haircut_writes(sent) == [] and [x for x in sent if x[0] in ("PUT", "DELETE")] == []
    assert haircut_at(m) == "10:00" and swim_at(m) == "20261111T210000Z" and not _kept_receipts(m)
    # The whole approval waits on one card that shows both halves.
    card = last_card(m)
    assert card["text"].startswith("**Waiting for the check after installing on") and "Family.**" in card["text"]
    assert "Move Haircut" in card["text"] and "(Gmail" in card["text"] and "Approve" not in labels_of(card)
    # Once Family opens, both halves go together, or neither.
    _open(m, "family")
    m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert (haircut_at(m) == "10:30") == (swim_at(m) != "20261111T210000Z")


# -- 3. the check proves this build's own writer -------------------------------------------------------------------

def _spy_writer(m, monkeypatch):
    """Every call of the one Gmail writer, and every Gmail change or removal sent outside it."""
    calls, outside = [], []
    inside = [0]
    real = CC._gmail_write

    def writer(self, how, address, ident, fields, version, before=None):
        calls.append((how, ident, version))
        inside[0] += 1
        try:
            return real(self, how, address, ident, fields, version, before)
        finally:
            inside[0] -= 1
    monkeypatch.setattr(CC, "_gmail_write", writer)
    for name in ("change", "drop"):
        orig = getattr(m.gmail, name)

        def wrapped(*a, _o=orig, _n=name):
            if not inside[0]:
                outside.append((_n, a[1]))
            return _o(*a)
        monkeypatch.setattr(m.gmail, name, wrapped)
    return calls, outside


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_check_and_real_changes_share_one_gmail_writer(m, monkeypatch):
    seed_haircut(m)
    calls, outside = _spy_writer(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    probe = list(calls)
    assert outside == []                                           # no test write went around the writer
    # Edits, removals and one day of a series, each by the version its read gave (strong: sent as If-Match).
    assert {"change", "drop"} <= {h for h, _, _ in probe}
    assert all(v and not v.startswith("W/") for _, _, v in probe)
    run = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["run"]
    uid, sid = calendar_change.self_check_ids(run)
    days = [i for _, i, _ in probe if i.startswith(sid + "_")]
    assert days and all(m.gmail.events[i]["recurringEventId"] == sid for i in days)   # that day's own instance id
    assert any(i == uid for _, i, _ in probe)
    # His own change goes through the very same writer.
    calls.clear()
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30"
    assert [c for c in calls if c[1] == HAIRCUT and c[0] == "change"] and outside == []


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_writer_that_drops_if_match_fails_the_check_and_gmail_stays_closed(m, monkeypatch):
    real = CC._send_guard
    monkeypatch.setattr(CC, "_send_guard", lambda self, cal, guard: None if cal == "gmail" else real(self, cal, guard))
    assert run_check(m, monkeypatch) == []
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["kind"] == "dangerous" and mine["result"] == "ignored"
    assert len(closed_told(m, "Gmail")) == 1
    assert m.cc.gmail_check_passed() is False


# -- 4. leftovers: ids from the saved run id, swept by id and tag alone --------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_crash_between_an_insert_and_recording_its_id_is_cleaned_up_at_the_next_start(m, monkeypatch):
    m.cc._note_created = lambda *a, **k: None                      # no id is ever recorded

    def dead(*a, **k):
        raise KeyboardInterrupt
    real_insert = m.gmail.insert

    def insert_then_crash(address, event):
        real_insert(address, event)
        raise KeyboardInterrupt                                    # the process dies right after the insert
    m.gmail.insert = insert_then_crash
    m.gmail.drop = m.gmail.drop_check = dead                       # and nothing of its teardown or sweep runs
    with pytest.raises(KeyboardInterrupt):
        run_check(m, monkeypatch)
    del m.gmail.insert, m.gmail.drop, m.gmail.drop_check, m.cc._note_created   # the restart
    run = m.cc._self_check_runs()
    assert len(run) == 1 and m.cc.created_by(run[0]) == []
    left = _test_events(m)
    assert [e["id"] for e in left] == [calendar_change.self_check_ids(run[0])[0]]
    m.cc.sweep_test_events()                                       # the next start
    assert _test_events(m) == [] and m.cc._self_check_runs() == []


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["pass", "fail", "exception"])
def test_teardown_runs_on_a_pass_a_failure_or_an_exception_and_his_same_titled_event_survives(m, monkeypatch, how):
    start = calendar_change.datetime.combine(calendar_change.CONFORM_DAY,
                                             calendar_change.datetime.min.time().replace(hour=3),
                                             calendar_change.ZoneInfo(TZ))
    end = start + calendar_change.timedelta(minutes=15)
    title = calendar_change.SMOKE_PREFIX + "safety check"
    for key in ("owner-same-title", "owner-same-title-tagged-other"):
        m.gmail.events[key] = {"id": key, "summary": title, "status": "confirmed", "etag": '"o1"',
                               "start": {"dateTime": start.isoformat(), "timeZone": TZ},
                               "end": {"dateTime": end.isoformat(), "timeZone": TZ}}
    m.gmail.events["owner-same-title-tagged-other"]["extendedProperties"] = {
        "private": {calendar_change.SMOKE_PROP: "install-someone-else"}}
    dropped = []
    real_drop = m.gmail.drop
    monkeypatch.setattr(m.gmail, "drop", lambda a, uid, etag: dropped.append(uid) or real_drop(a, uid, etag))
    if how == "fail":
        _gmail_takes_any_if_match(m, monkeypatch)
    elif how == "exception":
        def boom(*a, **k):
            raise ValueError("the series couldn't be read")
        real_look = m.gmail.look
        monkeypatch.setattr(m.gmail, "look", lambda a, uid: boom() if "_" in uid and not dropped else real_look(a, uid))
    run_check(m, monkeypatch)
    assert _test_events(m) == []                                   # torn down by the check itself
    m.cc.sweep_test_events()
    for key in ("owner-same-title", "owner-same-title-tagged-other"):
        assert m.gmail.events[key]["status"] == "confirmed" and key not in dropped


# -- 5. invisible to him ------------------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_every_probe_write_is_private_free_silent_and_far_in_the_past(m, monkeypatch):
    inserted, changed = [], []
    ins, chg = m.gmail.insert, m.gmail.change
    monkeypatch.setattr(m.gmail, "insert", lambda a, ev: inserted.append(ev) or ins(a, ev))
    monkeypatch.setattr(m.gmail, "change", lambda a, uid, f, etag: changed.append(f) or chg(a, uid, f, etag))
    assert run_check(m, monkeypatch) == ["gmail"]
    assert len(inserted) == 2 and changed
    now = m.clock()
    for ev in inserted:
        assert ev["visibility"] == "private" and ev["transparency"] == "transparent"
        assert ev["reminders"] == {"useDefault": False, "overrides": []}
        assert "attendees" not in ev and "guestsCanInviteOthers" not in ev
        when = calendar_change.datetime.fromisoformat(ev["start"]["dateTime"])
        assert when.year <= 2001 and (now - when).days > 365 * 20
        assert when.astimezone(calendar_change.ZoneInfo(TZ)).hour == 3
        assert ev["extendedProperties"]["private"][calendar_change.SMOKE_PROP].startswith("install-")
        # Round 4: its one series is bounded: three days, every one inside January 2001.
        assert ev.get("recurrence", ["RRULE:FREQ=DAILY;COUNT=3"]) == ["RRULE:FREQ=DAILY;COUNT=3"]
        assert when.year == 2001 and when.month == 1 and (when + calendar_change.timedelta(days=2)).month == 1
    assert sum(1 for ev in inserted if ev.get("recurrence")) == 1
    for fields in changed:
        assert "attendees" not in fields
        assert fields.get("visibility", "private") == "private"
        assert fields.get("transparency", "transparent") == "transparent"
        assert fields.get("reminders", {"useDefault": False, "overrides": []}) == {"useDefault": False,
                                                                                    "overrides": []}
        if "start" in fields:
            assert calendar_change.datetime.fromisoformat(fields["start"]["dateTime"]).year <= 2001


def test_googles_client_sends_every_write_with_send_updates_none_and_if_match_as_given():
    sent = []

    class Transport:
        def request(self, method, url, *, headers=None, body=None, timeout=30, **kw):
            if url == google_cal.TOKEN_URL:
                return HttpResponse(200, {}, json.dumps({"access_token": "tok-abcdefgh", "expires_in": 3600}).encode())
            sent.append((method, url, dict(headers or {})))
            return HttpResponse(200, {}, b"{}")
    from test_family_gmail import KEY
    clock = lambda: calendar_change.datetime(2026, 11, 11, 12, tzinfo=calendar_change.timezone.utc)  # noqa: E731
    client = google_cal.GoogleCalendar(Transport(), lambda: KEY, clock)
    client.insert(GMAIL, {"id": "cm0123456789abcdef", "summary": "x"})
    client.change(GMAIL, "cm0123456789abcdef", {"description": "y"}, '"5"')
    client.drop(GMAIL, "cm0123456789abcdef", '"6"')
    assert [s[0] for s in sent] == ["POST", "PATCH", "DELETE"]
    assert all("sendUpdates=none" in url for _, url, _ in sent)
    assert sent[1][2].get("If-Match") == '"5"' and sent[2][2].get("If-Match") == '"6"'


# -- 6. a pass is bound to this account and calendar ------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("what", ["calendar", "account"])
def test_a_changed_calendar_or_account_after_a_pass_keeps_gmail_closed_until_the_check_runs_again(m, monkeypatch,
                                                                                                 what):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["where"] == {"api": google_cal.API, "account": m.gmail.account(), "calendar": GMAIL,
                             "check": json.loads(m.ledger.get_meta(calendar_change.CHECK_CALENDAR))["id"]}
    assert m.cc.gmail_check_passed()
    if what == "calendar":
        monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")
    else:
        monkeypatch.setattr(m.gmail, "account", lambda: "another-writer@example-project.iam.gserviceaccount.com",
                            raising=False)
    assert m.cc.gmail_check_passed() is False
    # A change asked now is not written on the old pass.
    _no_check(monkeypatch)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    if "Approve" in labels_of(last_card(m)):
        m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:00"
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    m.c.tick()
    assert "gmail" in calendar_change.closed_providers(m.ledger)    # still closed: no check has run since
    # The check runs again for the new one, and only then does Gmail open.
    assert run_check(m, monkeypatch) == ["gmail"]
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["where"] == m.cc._gmail_where()
    assert m.cc.gmail_check_passed()


@pytest.mark.card_only
@pytest.mark.install_gate
def test_a_changed_calendar_closes_gmail_at_the_next_tick_and_a_check_that_cant_finish_keeps_it_closed(m,
                                                                                                    monkeypatch):
    assert run_check(m, monkeypatch) == ["gmail"]
    monkeypatch.setattr(m.cc, "address", lambda: "someone.else.entirely@gmail.com")

    def cant(*a, **k):
        raise ValueError("no answer")
    monkeypatch.setattr(m.cc, "_conform_gmail", cant)
    m.c.tick()
    assert "gmail" in calendar_change.closed_providers(m.ledger)
    mine = calendar_change.card_gate(m.ledger)["self_check"]["gmail"]
    assert mine["where"]["calendar"] == "someone.else.entirely@gmail.com" and mine["kind"] == "unfinished"
    assert m.ledger.db.execute("SELECT 1 FROM events WHERE kind='calendar_self_check_moved'").fetchone()
    assert m.cc.gmail_check_passed() is False


# -- 7. the docs say what isn't verified ----------------------------------------------------------------------------

def test_the_docs_say_what_the_check_accepts_and_that_it_has_not_run_against_live_google():
    import pathlib
    docs = (pathlib.Path(__file__).resolve().parents[1] / "harness" / "DOCS.md").read_text()
    part = docs.split("**Not verified about the check after installing**", 1)[1].split("\n- **", 1)[0]
    assert "not yet run against live" in part and "Google" in part
    assert "412" in part and "409" in part and 'W/"..."' in part and "strong form" in part
    assert "fails closed" in part and "the one message" in part
    assert calendar_change.STALE_CODES["gmail"] == (412,)                # what the docs say is what the code does
    for text in (docs, (pathlib.Path(__file__).resolve().parents[1] / "harness" / "CHANGELOG.md").read_text()):
        assert "—" not in text.split("\n## 0.24.7", 1)[0]
