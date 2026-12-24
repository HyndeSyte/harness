"""Harness 0.28.1: follow-ups for the one calendar sync, on the fakes of test_sync_engine.py and
test_sync_write.py.

A. An event a read can't place never costs its blocks: each block it owns on the other calendar stays as it
   is through full cycles, and the warning is logged once per change, not every cycle.
B. The store and the writer: earliest deadlines, confirmed writes read back not resent, no unused hash,
   mark_sent checks the row's own fence, every page of an iCalUID lookup.
C. The planner and the self-test (the planner's own tests are in test_sync_plan.py): exact cleanup ids,
   read-back checks, cleanup kept until read gone, per-attempt ids and fixed fixture times.
No network. All names and addresses are invented."""
import json
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo

from harness import google_cal, sync_engine, sync_proof, sync_read
from harness.net import HttpResponse
from harness.sync_model import Issue, Plan, Want
from harness.sync_store import SyncStore
from harness.sync_write import CREATE, Block, google_id, reconcile, want_hash

from harness import sync_store as ss
from harness.sync_model import FAMILY, PERSONAL
from fake_caldav import FAMILY_PATH
from test_sync_engine import (CT, TOMORROW, activate, at, classify, copies, fam_ics, settle, store, tick,  # noqa: F401
                              timed, w)
from test_sync_write import g, owned_for, want  # noqa: F401


def _count_plans(w):
    n = {"plans": 0}
    real = w.e.plan_now

    def counted(now):
        n["plans"] += 1
        return real(now)
    w.e.plan_now = counted
    return n


def _unreadable_ics(uid, title):
    """A Family event whose start names a time zone no one knows: ical.window counts it unreadable."""
    return "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//example//test//EN", "BEGIN:VEVENT",
                        f"UID:{uid}", "DTSTAMP:20261201T000000Z",
                        f"DTSTART;TZID=Nowhere/Atlantis:{TOMORROW:%Y%m%d}T100000",
                        f"DTEND;TZID=Nowhere/Atlantis:{TOMORROW:%Y%m%d}T110000",
                        f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR"]) + "\r\n"


def _full_read(w):
    """The nightly full read comes round on the next cycle (only a full read clears the blind clock)."""
    with w.ledger.tx() as db:
        w.ledger.set_meta(sync_engine.NIGHTLY, "", db)


def _warnings(caplog, needle):
    return [r for r in caplog.records if r.levelno == logging.WARNING and needle in r.getMessage()]


def test_an_unreadable_family_event_keeps_its_personal_block_and_is_logged_once(w, monkeypatch, caplog):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    path = FAMILY_PATH + "doc1.ics"
    w.ic.seed(path, fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    settle(w)
    [(bid, block)] = w.g.ours().items()
    assert block["summary"] == "Busy (watching kids)"
    row = store(w).owned_by_ext(bid)
    assert row.live and row.source == "family|doc1|"
    writes = len(w.g.writes)

    # The event changes on iCloud into something the window can't place.
    caplog.set_level(logging.INFO, logger="harness.sync")
    w.ic.seed(path, _unreadable_ics("doc1", "Doctor visit"))
    plans = _count_plans(w)
    settle(w, 40)                                  # forty minutes: well over two plans
    assert plans["plans"] >= 2
    assert w.g.ours() == {bid: w.g.events[bid]}, "the block it owns stays on Gmail"
    assert w.g.events[bid]["status"] == "confirmed"
    assert store(w).owned(row.key).live
    assert len(w.g.writes) == writes, "nothing is written for it: no delete, no move, no create"
    said = _warnings(caplog, path)
    assert len(said) == 1, [r.getMessage() for r in said]
    assert "Nowhere/Atlantis" in said[0].getMessage()  # its Unreadable reason

    # Readable again: followed as before, and the block moves with it.
    w.ic.seed(path, fam_ics("doc1", "Doctor visit", at(TOMORROW, 13), at(TOMORROW, 14)))
    settle(w, 20)
    [(bid2, block2)] = w.g.ours().items()
    assert bid2 == bid and block2["start"]["dateTime"].startswith(f"{TOMORROW.isoformat()}T13:00")
    assert len(_warnings(caplog, path)) == 1


def test_an_unreadable_personal_event_keeps_its_family_copy_and_is_logged_once(w, monkeypatch, caplog):
    activate(w)
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    settle(w)
    [(path, (title, s, e))] = copies(w.ic).items()
    assert (title, s, e) == ("Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))
    [row] = [r for r in store(w).owned_in(FAMILY, live_only=True).values() if r.source.startswith("personal|dentist1")]
    puts = [x for x in w.ic.log if x[0] in ("PUT", "DELETE")]

    caplog.set_level(logging.INFO, logger="harness.sync")
    w.g.edit("dentist1", start={"dateTime": "the afternoon", "timeZone": "America/Chicago"})
    plans = _count_plans(w)
    settle(w, 40)
    assert plans["plans"] >= 2
    assert copies(w.ic) == {path: ("Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))}, "the copy stays"
    assert store(w).owned(row.key).live
    assert [x for x in w.ic.log if x[0] in ("PUT", "DELETE")] == puts, "nothing is written for it"
    said = _warnings(caplog, "dentist1")
    assert len(said) == 1, [r.getMessage() for r in said]
    assert "times" in said[0].getMessage()
    assert store(w).mode() == ss.ACTIVE


def test_a_held_block_is_never_offered_for_removal(w, monkeypatch):
    """The delete path itself honours it: _may_delete says no for a block whose source is held."""
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    path = FAMILY_PATH + "doc1.ics"
    w.ic.seed(path, fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    settle(w)
    [bid] = w.g.ours()
    row = store(w).owned_by_ext(bid)
    w.ic.seed(path, _unreadable_ics("doc1", "Doctor visit"))
    settle(w, 20)
    assert w.e.last_plan.holds(row.source)
    assert not w.e._may_delete(row, w.e.last_sources)
    assert row.key not in w.e.last_plan.wants
    tick(w, 60 * 16)
    assert store(w).owned(row.key).live and bid in w.g.ours()
    assert row.cal == PERSONAL


def test_reconcile_leaves_every_block_of_a_held_source_alone():
    w_ = want()
    row = owned_for(w_, "hs1", '"1"')
    held = Plan(held=frozenset({"family|uid-1@example.com"})).holds
    edited = Block("Lunch", w_.start, w_.end, False, '"7"')
    assert reconcile(PERSONAL, {}, {w_.key: row}, {"hs1": edited}, lambda r: True, held=held) == []
    assert reconcile(PERSONAL, {w_.key: w_}, {}, {}, lambda r: True, held=held) == []
    assert reconcile(PERSONAL, {}, {w_.key: row}, {}, lambda r: True) != []      # unheld: it would go


def test_source_uids_and_reasons_of_unreadable_resources():
    start = datetime(2026, 12, 10, tzinfo=timezone.utc)
    view = {"/f/bad.ics": _unreadable_ics("uid:with:colons", "Doctor visit")}
    unread, why = set(), {}
    assert sync_read.expand_family(view, start, start + timedelta(days=5), "America/Chicago",
                                   unreadable=unread, reasons=why) == []
    assert unread == {"/f/bad.ics"} and "Nowhere/Atlantis" in why["/f/bad.ics"]
    assert sync_read.source_uids(FAMILY, view, unread) == {"uid:with:colons"}
    gview = {"ev1": json.dumps({"id": "ev1", "iCalUID": "ev1@google.com", "start": {"dateTime": "noon"},
                                "end": {"dateTime": "later"}}),
             "ev1_20261211T180000Z": json.dumps({"id": "ev1_20261211T180000Z", "recurringEventId": "ev1",
                                                 "iCalUID": "ev1@google.com"})}
    assert sync_read.source_uids(PERSONAL, gview, {"ev1"}) == {"ev1@google.com"}


# -- B. the store and the writer ----------------------------------------------------------------------

def test_raise_health_keeps_the_earliest_deadline_of_an_open_issue(ledger):
    s = SyncStore(ledger)
    t = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
    s.raise_health(Issue("read|family", "read", "first", t + timedelta(minutes=15)))
    s.raise_health(Issue("read|family", "read", "again", t + timedelta(minutes=45)))
    h = s.health("read|family")
    assert datetime.fromisoformat(h.due) == t + timedelta(minutes=15) and h.detail == "again"
    s.raise_health(Issue("read|family", "read", "sooner", t + timedelta(minutes=5)))
    assert datetime.fromisoformat(s.health("read|family").due) == t + timedelta(minutes=5)
    # Cleared, then raised again: it starts over with the new deadline.
    s.clear_health("read|family")
    s.raise_health(Issue("read|family", "read", "new", t + timedelta(hours=2)))
    assert datetime.fromisoformat(s.health("read|family").due) == t + timedelta(hours=2)


def test_a_confirmed_write_is_read_back_at_the_next_start_not_written_again(g):
    w_ = want()
    ext = google_id(w_.key, 0)
    after = {"title": w_.title, "start": w_.start.isoformat(), "end": w_.end.isoformat(), "all_day": False,
             "role": w_.role, "source": w_.source, "day": w_.day, "hash": want_hash(w_)}
    jid = g.store.plan(w_.key, PERSONAL, CREATE, ext, 0, None, after, g.fence)
    assert g.store.mark_sent(jid, g.fence)
    g.fake.events[ext] = {**g.w._body(ext, w_.key, after), "etag": '"9"'}     # it landed
    g.store.mark(jid, ss.CONFIRMED)                                          # then the crash, before the read back
    assert [j.id for j in g.store.unresolved()] == [jid]
    # The next start (SyncEngine._recover, before any plan): it is read by its id, and nothing is sent.
    [got] = g.w.recover()
    assert got.state == ss.READBACK and g.fake.writes() == []
    assert g.store.journal(jid).state == ss.READBACK and g.store.owned(w_.key).etag == '"9"'
    assert g.store.unresolved() == []
    # Owned now, so the plan that follows has nothing to make.
    row = g.store.owned(w_.key)
    block = Block(w_.title, w_.start, w_.end, False, '"9"')
    assert reconcile(PERSONAL, {w_.key: w_}, {w_.key: row}, {ext: block}, lambda r: False) == []


def test_want_has_no_unused_content_hash():
    assert not hasattr(Want, "content_hash")


def test_mark_sent_compares_the_rows_own_fence(ledger):
    s = SyncStore(ledger)
    old = s.set_mode(ss.SHADOW)
    jid = s.plan("k1", PERSONAL, CREATE, "hs1", 0, None, {"title": "x"}, old)
    new = s.set_mode(ss.ACTIVE)
    assert not s.mark_sent(jid, new), "planned under the old fence: never sent under the new one"
    assert s.journal(jid).state == ss.PLANNED
    ok = s.plan("k2", PERSONAL, CREATE, "hs2", 0, None, {"title": "y"}, new)
    assert s.mark_sent(ok, new)


class _PagedGoogle:
    """Answers an iCalUID lookup in pages of one."""

    def __init__(self, items, fail_page=None):
        self.items, self.fail_page, self.asked = items, fail_page, []

    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        self.asked.append(q)
        n = int(q.get("pageToken", "0"))
        if n == self.fail_page:
            return HttpResponse(500, {}, b"{}")
        page = {"items": self.items[n:n + 1]}
        if n + 1 < len(self.items):
            page["nextPageToken"] = str(n + 1)
        return HttpResponse(200, {}, json.dumps(page).encode())


def _client(fake):
    now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
    c = google_cal.GoogleCalendar(fake, lambda: "k", lambda: now)
    c._token = ("k", "tok", now + timedelta(days=1))
    return c


def test_by_ical_uid_follows_every_page():
    items = [{"id": f"e{i}", "iCalUID": "u@example.com"} for i in range(3)]
    fake = _PagedGoogle(items)
    assert _client(fake).by_ical_uid("owner@example.com", "u@example.com") == items
    assert [q.get("pageToken") for q in fake.asked] == [None, "1", "2"]
    assert all(q["iCalUID"] == "u@example.com" for q in fake.asked)
    # A page that fails: nothing can be said (a partial list isn't trusted).
    assert _client(_PagedGoogle(items, fail_page=2)).by_ical_uid("owner@example.com", "u@example.com") is None


# -- C. the self-test ----------------------------------------------------------------------------------

def _state(w):
    return json.loads(w.ledger.get_meta(sync_proof.STATE) or "{}")


def _until_step(w, n, limit=200):
    for _ in range(limit):
        if _state(w).get("step", 0) >= n:
            return _state(w)
        tick(w)
    raise AssertionError(f"never reached step {n}: {_state(w)}")


def test_self_test_exception_cleanup_takes_only_its_own_run_ids(w):
    st = _until_step(w, 6)
    run_uid = st["ids"]["family"]
    other = "family|hq-someone-elses-uid|"           # starts like a test id, but isn't this run's
    lookalike = f"family|{run_uid}x|"                # this run's id with more after it
    s = store(w)
    s.add_exception("kids", "2026-12-11", other)
    s.add_exception("kids", "2026-12-11", lookalike)
    s.add_exception("kids", "2026-12-11", f"family|{run_uid}|")
    w.e.proof._drop_exceptions(st)
    assert s.exceptions() == frozenset({("kids", "2026-12-11", other), ("kids", "2026-12-11", lookalike)})


def test_self_test_checks_read_back_events_not_stored_rows(w):
    st = _until_step(w, 2)                           # its copy appeared at 20:00 and the event moved to 21:00
    gid = st["ids"]["one"]
    p = w.e.proof
    eight, nine = (datetime.combine(TOMORROW, datetime.min.time(), CT).replace(hour=h) for h in (20, 21))
    [row] = [r for r in store(w).owned_in(FAMILY, live_only=True).values() if gid in r.source]
    # The stored row is made to say 21:00 while the calendar still reads 20:00: the read decides.
    store(w).upsert_owned(row.__class__(**{**row.__dict__, "start": nine, "end": nine + timedelta(minutes=30)}))
    w.e._next[FAMILY] = w.clock() + timedelta(hours=1)          # no Family read: the view still says 20:00
    assert p._copy_at(gid, eight) and not p._copy_at(gid, nine)
    # And a copy the sync still records but the calendar no longer has doesn't count.
    path = sync_read.caldav.href_path(row.href or row.ext_id)
    w.e.store.remove_source(FAMILY, path)
    assert p._copies_of(gid) == [] and store(w).owned(row.key).live


def test_self_test_cleanup_is_kept_until_a_read_shows_it_gone_across_a_new_build(w):
    st = _until_step(w, 1)
    gid = st["ids"]["one"]
    w.g.fail["DELETE"] = 500                         # its removal doesn't land
    w.e.proof._finish(st, w.clock(), False, "made to fail")
    assert gid in w.e.proof.owed()
    settle(w, 2)
    assert gid in w.g.live() and gid in w.e.proof.owed()
    h = store(w).health(sync_proof.CLEANUP_HEALTH)
    assert h is not None and h.cleared_at is None
    # A new build: the list is kept, and the new run's ids are its own.
    w.opt["build"] = "b2"
    w.e = w.make()
    settle(w, 2)
    assert gid in w.e.proof.owed()
    assert _state(w).get("ids", {}).get("one") not in (None, gid)
    # The removal lands at last: off the list once a read shows it gone, and the health item clears.
    del w.g.fail["DELETE"]
    settle(w, 3)
    assert gid not in w.g.live()
    assert gid not in w.e.proof.owed()
    h = store(w).health(sync_proof.CLEANUP_HEALTH)
    assert h is None or h.cleared_at is not None


def test_a_retry_on_the_same_build_uses_new_ids(w, monkeypatch):
    monkeypatch.setattr(sync_proof, "RETRY_AFTER", timedelta(minutes=5))
    first = _until_step(w, 1)
    w.e.proof._finish(first, w.clock(), False, "made to fail")
    tick(w, 60 * 6)
    second = _until_step(w, 1)
    assert second["attempt"] == first["attempt"] + 1
    assert second["ids"]["one"] != first["ids"]["one"]
    assert second["build"] == first["build"]


def test_self_test_fixes_tomorrow_once_so_midnight_doesnt_shift_it(w):
    # Started a minute before midnight in Chicago: "tomorrow" stays the day after the start.
    w.clock.t = datetime.combine(TOMORROW, datetime.min.time(), CT).replace(hour=23, minute=59).astimezone(timezone.utc)
    st = _until_step(w, 1)
    day = TOMORROW + timedelta(days=1)
    assert st["day"] == day.isoformat()
    st = _until_step(w, 3)                           # copy appeared and moved, past midnight
    assert w.clock().astimezone(CT).date() > TOMORROW
    ev = w.g.events[st["ids"]["one"]]
    assert ev["start"]["dateTime"].startswith(f"{day.isoformat()}T21:00")
    assert st["day"] == day.isoformat()


def test_a_passing_self_test_leaves_nothing_owed_and_no_health_item(w):
    for _ in range(400):
        tick(w)
        p = store(w).proof()
        if p and (p.get("passed") or p.get("failed")):
            break
    assert store(w).proof()["passed"]
    settle(w, 3)
    assert w.e.proof.owed() == {}
    assert store(w).health(sync_proof.CLEANUP_HEALTH) is None


def test_the_read_window_compares_in_utc_in_the_repeated_hour():
    ny = ZoneInfo("America/New_York")
    start = datetime(2026, 11, 1, 0, 0, tzinfo=ny)
    end = datetime(2026, 11, 1, 1, 30, tzinfo=ny)            # 1:30 EDT, 5:30 UTC
    ev = {"id": "e1", "iCalUID": "e1@example.com", "summary": "Late",
          "start": {"dateTime": "2026-11-01T01:15:00-05:00"},  # 1:15 EST, 6:15 UTC: after the window
          "end": {"dateTime": "2026-11-01T01:45:00-05:00"}}
    assert sync_read.expand_personal({"e1": json.dumps(ev)}, "owner@example.com", start, end,
                                     "America/New_York") == []


# -- D. review round 1 -----------------------------------------------------------------------------------

def _kept_for(w, uid):
    return [r for r in store(w).exceptions() if r[0] == "kids" and sync_proof._uid_of(r[2]) == uid]


def test_a_failed_runs_exception_stays_until_its_family_test_event_is_read_gone(w):
    st = _until_step(w, 8)                           # its block was deleted by hand and kept off
    fid = st["ids"]["family"]
    assert _kept_for(w, fid)
    ours = set(w.g.ours())
    w.ic.fail_deletes = True                         # the Family test event's removal doesn't land
    w.e.proof._finish(_state(w), w.clock(), False, "made to fail")
    assert _kept_for(w, fid), "the exception stays while the Family test event may still be read"
    plans = _count_plans(w)
    settle(w, 35)                                    # over two plans (one every 15 minutes at least)
    assert plans["plans"] >= 2
    assert any(fid in p for p in w.ic.events), "the fixture is still on Family"
    assert _kept_for(w, fid) and fid in w.e.proof.owed()
    assert w.e.proof._block_read(fid) is None and set(w.g.ours()) == ours, "no new personal block"
    # The removal lands: once an exact read shows the fixture gone, the entry and the exception go together.
    w.ic.fail_deletes = False
    for _ in range(60):
        tick(w)
        if fid not in w.e.proof.owed():
            break
    assert not any(fid in p for p in w.ic.events)
    assert fid not in w.e.proof.owed() and not _kept_for(w, fid)
    settle(w, 2)
    assert w.e.proof._block_read(fid) is None and set(w.g.ours()) == ours


def test_an_unparseable_copy_at_an_owned_copys_href_keeps_step_5_from_passing(w):
    st = _until_step(w, 5)                           # both test events deleted on Gmail
    gid = st["ids"]["one"]
    [row] = [r for r in store(w).owned_in(FAMILY, live_only=True).values() if gid in r.source]
    path = sync_read.caldav.href_path(row.href or row.ext_id)
    w.ic.seed(path, "BEGIN:VCALENDAR\r\nthis is not a calendar\r\n")
    settle(w, 4)                                     # inside the step's ten minutes
    assert not w.e.proof._copies_of(st["ids"]["series"]), "the series' copies are gone"
    assert _state(w)["step"] == 5 and "copies removed" not in _state(w)["times"]
    assert w.e.proof._copies_of(gid) == [] and not w.e.proof._all_gone(gid)


def test_an_unreadable_override_without_ical_uid_resolves_through_its_series():
    view = {"ser1": json.dumps({"id": "ser1", "iCalUID": "ser1@google.com", "recurrence": ["RRULE:FREQ=DAILY"]}),
            "ser1_20261212T210000Z": json.dumps({"id": "ser1_20261212T210000Z", "recurringEventId": "ser1",
                                                 "start": {"dateTime": "the afternoon"}}),
            "lost_20261212T210000Z": json.dumps({"id": "lost_20261212T210000Z", "recurringEventId": "lost"}),
            "junk": "not json"}
    uids, unmapped = sync_read.resolve_uids(PERSONAL, view, {"ser1_20261212T210000Z", "lost_20261212T210000Z",
                                                             "junk"})
    assert uids == {"ser1@google.com"}
    assert unmapped == {"lost_20261212T210000Z", "junk"}
    fam = {"/f/a.ics": _unreadable_ics("a1", "X"), "/f/b.ics": "BEGIN:VCALENDAR\r\nnothing\r\n"}
    assert sync_read.resolve_uids(FAMILY, fam, {"/f/a.ics", "/f/b.ics"}) == ({"a1"}, {"/f/b.ics"})


def test_an_unreadable_changed_day_without_ical_uid_keeps_its_copy(w, monkeypatch):
    activate(w)
    first = datetime.combine(TOMORROW, datetime.min.time(), CT).replace(hour=15)
    w.g.put(timed("dent1", "Dentist", first, first + timedelta(hours=1), recurrence=["RRULE:FREQ=DAILY;COUNT=3"]))
    settle(w)
    assert len(copies(w.ic)) == 3
    second = first + timedelta(days=1)
    oid = f"dent1_{second.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}"
    w.g.put({"id": oid, "recurringEventId": "dent1", "summary": "Dentist",
             "originalStartTime": {"dateTime": second.isoformat(), "timeZone": "America/Chicago"},
             "start": {"dateTime": "the afternoon", "timeZone": "America/Chicago"},
             "end": {"dateTime": "later", "timeZone": "America/Chicago"}})
    del w.g.events[oid]["iCalUID"]                   # Google left it out of the changed day
    deletes = [x for x in w.ic.log if x[0] == "DELETE"]
    settle(w, 20)
    assert len(copies(w.ic)) == 3, "the changed day's copy stays while it can't be read"
    assert [x for x in w.ic.log if x[0] == "DELETE"] == deletes


def test_an_unmappable_unreadable_resource_stops_removals_on_the_other_calendar(w, monkeypatch, caplog):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    path = FAMILY_PATH + "doc1.ics"
    w.ic.seed(path, fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    settle(w)
    [bid] = w.g.ours()
    caplog.set_level(logging.INFO, logger="harness.sync")
    # The event goes, and beside it a resource that can't be read and names no UID.
    w.ic.remove(path)
    w.ic.seed(FAMILY_PATH + "junk.ics", _unreadable_ics("x", "Junk").replace("UID:x\r\n", ""))
    plans = _count_plans(w)
    settle(w, 20)
    assert plans["plans"] >= 2
    assert bid in w.g.ours(), "its block isn't removed while the unreadable one can't be tied to a source"
    assert store(w).owned_by_ext(bid).live
    said = _warnings(caplog, "tied to their blocks")
    assert len(said) == 1, [r.getMessage() for r in said]
    # Once it reads (or goes), the removal goes ahead.
    w.ic.remove(FAMILY_PATH + "junk.ics")
    settle(w, 20)
    assert bid not in w.g.ours()


def test_cleanup_keeps_an_event_the_view_doesnt_show_while_an_exact_read_finds_it(w):
    activate(w)
    gid = sync_proof._id("elsewhere", "one")
    far = datetime.combine(TOMORROW, datetime.min.time(), CT).replace(hour=20) + timedelta(days=200)
    w.g.put(timed(gid, "Sync test PT", far, far + timedelta(minutes=30),
                  extendedProperties={"private": {sync_proof.RUN_PROP: "run-elsewhere"}}))
    settle(w)
    w.e.store.remove_source(PERSONAL, gid)           # out of the view, still on the calendar
    w.g.fail["DELETE"] = 500
    w.e.proof._owe(PERSONAL, gid, w.clock(), "run-elsewhere")
    settle(w, 20)                                    # past a plan, so the sweep runs
    assert gid in w.g.live()
    assert gid in w.e.proof.owed(), "absence from the view never retires it"
    del w.g.fail["DELETE"]
    for _ in range(60):
        tick(w)
        if gid not in w.e.proof.owed():
            break
    assert gid not in w.g.live() and gid not in w.e.proof.owed()


# -- review round 2 ------------------------------------------------------------------------------------

def _blind_ics():
    return _unreadable_ics("x", "Junk").replace("UID:x\r\n", "")


def _kids_sources(w):
    return sorted(r.source for r in store(w).owned_in(PERSONAL, live_only=True).values())


def test_a_blind_calendar_sends_nothing_on_the_other_one_until_it_reads_clean(w, monkeypatch, caplog):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    w.ic.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    settle(w)
    assert len(w.g.ours()) == 1 and _kids_sources(w) == ["family|doc1|"]
    caplog.set_level(logging.INFO, logger="harness.sync")
    # Family goes blind, and meanwhile the event is replaced under a new uid (a new key for its block).
    w.ic.seed(FAMILY_PATH + "junk.ics", _blind_ics())
    w.ic.remove(FAMILY_PATH + "doc1.ics")
    w.ic.seed(FAMILY_PATH + "doc2.ics", fam_ics("doc2", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    plans = _count_plans(w)
    start = w.clock()
    while w.clock() - start < timedelta(hours=1, minutes=50):
        tick(w, 60)
        assert len(w.g.ours()) == 1, "never both the old block and its replacement"
        assert _kids_sources(w) == ["family|doc1|"]
    assert plans["plans"] >= 2
    assert len(_warnings(caplog, "tied to their blocks")) == 1
    assert store(w).health("blind|family") is None, "not before two hours"
    while w.clock() - start < timedelta(hours=2, minutes=20):
        tick(w, 60)
        assert len(w.g.ours()) == 1
    h = store(w).health("blind|family")
    assert h is not None and h.cleared_at is None and "can't be read" in h.detail
    assert store(w).mode() == ss.ACTIVE
    # It reads clean: the first plan after makes the replacement, and the health item clears.
    w.ic.remove(FAMILY_PATH + "junk.ics")
    before = plans["plans"]
    for _ in range(120):
        tick(w)
        assert len(w.g.ours()) == 1
        if plans["plans"] > before:
            break
    assert plans["plans"] > before
    assert _kids_sources(w) == ["family|doc2|"]
    assert "blind|family" in {x.key for x in store(w).open_health()}, "kept until a full read"
    _full_read(w)
    settle(w)
    assert "blind|family" not in {x.key for x in store(w).open_health()}, "cleared (told, then forgotten)"


def test_an_unusable_first_sync_key_with_a_later_one_naming_the_test_keeps_step_5_from_passing(w):
    st = _until_step(w, 5)
    gid = st["ids"]["one"]
    ics = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//example//test//EN", "BEGIN:VEVENT",
                       "UID:stray1", "DTSTAMP:20261201T000000Z",
                       f"DTSTART:{TOMORROW:%Y%m%d}T160000Z", f"DTEND:{TOMORROW:%Y%m%d}T170000Z",
                       "SUMMARY:Dane - Sync test", f"{sync_read.caldav.MARKER}:onesync",
                       f"{sync_read.caldav.SYNC_KEY}:nonsense", f"{sync_read.caldav.SYNC_KEY}:copy|personal|{gid}|",
                       "END:VEVENT", "END:VCALENDAR"]) + "\r\n"
    w.ic.seed(FAMILY_PATH + "stray1.ics", ics)       # no ownership row for it
    assert not any("stray1" in (r.href or r.ext_id) for r in store(w).owned_in(FAMILY).values())
    settle(w, 4)
    assert _state(w)["step"] == 5 and "copies removed" not in _state(w)["times"]
    assert not w.e.proof._all_gone(gid)


# -- follow-ups from pull request 226 ------------------------------------------------------------------

def test_a_test_event_made_just_before_a_crash_is_cleaned_up_by_the_next_build(w, monkeypatch):
    # The create lands, then the App stops before the run's state is saved past it.
    real = sync_proof.Proof._go
    monkeypatch.setattr(sync_proof.Proof, "_go", lambda self, s, now, step: (_ for _ in ()).throw(SystemExit))
    try:
        tick(w)
    except SystemExit:
        pass
    monkeypatch.setattr(sync_proof.Proof, "_go", real)
    made = json.loads(w.ledger.get_meta(sync_proof.MADE) or "{}")
    [gid] = [k for k, v in made.items() if v["cal"] == PERSONAL]
    assert gid in w.g.live(), "the create landed"
    # A new build starts: the old run is gone, and its test event is put on the cleanup list and taken off.
    w.opt["build"] = "b2"
    w.e = w.make()
    settle(w, 3)
    assert gid not in w.g.live()
    assert gid not in w.e.proof.owed()
    assert gid not in json.loads(w.ledger.get_meta(sync_proof.MADE) or "{}")


def test_a_restart_on_the_same_build_picks_up_the_same_test_event(w):
    st = _until_step(w, 1)
    gid = st["ids"]["one"]
    w.e = w.make()                                   # a restart mid-run
    st = _until_step(w, 3)
    assert st["ids"]["one"] == gid and gid not in w.e.proof.owed()
    assert gid in json.loads(w.ledger.get_meta(sync_proof.MADE) or "{}"), "still this run's own"


def test_a_finished_run_leaves_nothing_on_the_made_list(w):
    for _ in range(400):
        if (w.e.store.proof() or {}).get("passed"):
            break
        tick(w)
    assert (w.e.store.proof() or {}).get("passed")
    assert json.loads(w.ledger.get_meta(sync_proof.MADE) or "{}") == {}


def test_the_blind_notice_clock_survives_a_restart(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    settle(w)
    w.ic.seed(FAMILY_PATH + "junk.ics", _blind_ics())
    start = w.clock()
    while w.clock() - start < timedelta(hours=1, minutes=30):
        tick(w, 60)
    w.e = w.make()                                   # a restart after 1.5 hours blind
    while w.clock() - start < timedelta(hours=2, minutes=20):
        tick(w, 60)
    h = store(w).health("blind|family")
    assert h is not None and h.cleared_at is None, "two hours from when it first went blind, not from the restart"
    w.ic.remove(FAMILY_PATH + "junk.ics")
    _full_read(w)
    settle(w)
    assert store(w).blind_since(FAMILY) is None


# -- review round 1 of pull request 227 ----------------------------------------------------------------

def test_pr227_r1_3_a_failed_read_after_a_restart_keeps_the_blind_clock(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    settle(w)
    w.ic.seed(FAMILY_PATH + "junk.ics", _blind_ics())
    start = w.clock()
    while w.clock() - start < timedelta(hours=1, minutes=30):
        tick(w, 60)
    first = store(w).blind_since(FAMILY)
    assert first is not None
    # A restart, and Family can't be read: the stored view isn't trusted to say it is clean.
    w.e = w.make()
    real = sync_read.read_family
    monkeypatch.setattr(sync_read, "read_family",
                        lambda client, cursor, full=False: sync_read._failed(FAMILY, full, cursor, "no answer"))
    w.e.store.remove_source(FAMILY, FAMILY_PATH + "junk.ics")   # the view no longer shows it, but no read said so
    while w.clock() - start < timedelta(hours=2, minutes=20):
        tick(w, 60)
        assert store(w).blind_since(FAMILY) == first, "kept: no clean read of Family since the restart"
    h = store(w).health("blind|family")
    assert h is not None and h.cleared_at is None, "opened at the original two hours"
    # It reads again and the junk is really gone: a clean read clears both.
    monkeypatch.setattr(sync_read, "read_family", real)
    w.ic.remove(FAMILY_PATH + "junk.ics")
    _full_read(w)
    settle(w, 5)
    assert store(w).blind_since(FAMILY) is None
    assert "blind|family" not in {x.key for x in store(w).open_health()}


def _made(w):
    return json.loads(w.ledger.get_meta(sync_proof.MADE) or "{}")


def test_pr227_r1_1_a_foreign_event_at_the_runs_id_answers_exists_and_is_left_alone(w, caplog):
    caplog.set_level(logging.INFO, logger="harness.sync")
    gid = sync_proof._id("b1", "one", 1)             # the id the first run will make its Gmail test event at
    w.g.put(timed(gid, "Dentist", at(TOMORROW, 9), at(TOMORROW, 10)))
    for _ in range(200):
        tick(w)
        if (store(w).proof() or {}).get("failed"):
            break
    assert store(w).proof()["failed"]
    settle(w, 5)
    assert gid in w.g.live() and w.g.events[gid]["summary"] == "Dentist", "never deleted"
    assert gid not in w.e.proof.owed() and gid not in _made(w)
    assert len(_warnings(caplog, gid)) == 1


def test_pr227_r1_1_recovery_and_cleanup_take_off_only_events_marked_with_their_run(w, caplog):
    activate(w)
    caplog.set_level(logging.INFO, logger="harness.sync")
    far = at(TOMORROW, 20) + timedelta(days=3)
    foreign, mine = sync_proof._id("b0", "one", 7), sync_proof._id("b0", "series", 7)
    w.g.put(timed(foreign, "Dentist", far, far + timedelta(minutes=30)))
    w.g.put(timed(mine, "Sync test PT", far, far + timedelta(minutes=30),
                  extendedProperties={"private": {sync_proof.RUN_PROP: "r-old"}}))
    fam_foreign, fam_mine = "hq-someone-elses", "hq-left-by-a-crash"
    w.ic.seed(FAMILY_PATH + f"{fam_foreign}.ics", fam_ics(fam_foreign, "Pickup", far, far + timedelta(minutes=30)))
    w.ic.seed(FAMILY_PATH + f"{fam_mine}.ics",
              sync_proof._ics(fam_mine, "Sync test pickup", far, far + timedelta(minutes=30), w.clock(), "r-old"))
    # A run left by a restart: two ids on the made list; two more on the cleanup list.
    with w.ledger.tx() as db:
        w.ledger.set_meta(sync_proof.MADE, json.dumps({foreign: {"cal": PERSONAL, "run": "r-old"},
                                                       mine: {"cal": PERSONAL, "run": "r-old"}}), db)
    w.e.proof._owe(FAMILY, fam_foreign, w.clock(), "r-old")
    w.e.proof._owe(FAMILY, fam_mine, w.clock(), "r-old")
    w.opt["build"] = "b2"
    w.e = w.make()
    settle(w, 5)
    assert foreign in w.g.live() and mine not in w.g.live()
    fam = {p.rsplit("/", 1)[-1] for p in w.ic.family()}
    assert f"{fam_foreign}.ics" in fam and f"{fam_mine}.ics" not in fam
    assert w.e.proof.owed() == {} and _made(w) == {}
    assert len(_warnings(caplog, foreign)) == 1 and len(_warnings(caplog, fam_foreign)) == 1


def test_pr227_r1_4_a_crash_between_the_create_and_the_step_resumes_on_the_same_build(w, monkeypatch):
    real = sync_proof.Proof._go
    monkeypatch.setattr(sync_proof.Proof, "_go", lambda self, s, now, step: (_ for _ in ()).throw(SystemExit))
    try:
        tick(w)
    except SystemExit:
        pass
    monkeypatch.setattr(sync_proof.Proof, "_go", real)
    st = _state(w)
    gid = st["ids"]["one"]
    assert st["step"] == 0 and gid in w.g.live(), "the create landed, the step didn't advance"
    w.e = w.make()                                   # a restart, same build
    st = _until_step(w, 1)
    assert st["ids"]["one"] == gid and st["run"] == _state(w)["run"]
    assert [m for m, i in w.g.writes if m == "POST" and i == gid] == ["POST", "POST"], "asked again, answered exists"
    assert gid in w.g.live() and not w.e.proof.owed()
    for _ in range(400):
        tick(w)
        assert len([1 for e in w.g.live().values() if e["summary"].startswith("Sync test")]) <= 2
        assert len(w.e.proof._copies_of(gid)) <= 1, "never a second copy"
        if (store(w).proof() or {}).get("passed") or (store(w).proof() or {}).get("failed"):
            break
    assert store(w).proof()["passed"]
    settle(w, 3)
    assert gid not in w.g.live() and w.e.proof.owed() == {} and _made(w) == {}
    assert len(copies(w.ic)) == 0


def test_pr227_r1_1_a_family_test_create_answered_taken_is_resumed_only_when_it_carries_the_run(w, monkeypatch, caplog):
    w.opt["name"] = ""                               # no copies: the run starts with its Family test event
    real = sync_proof.Proof._go
    monkeypatch.setattr(sync_proof.Proof, "_go", lambda self, s, now, step: (_ for _ in ()).throw(SystemExit))
    try:
        tick(w)
    except SystemExit:
        pass
    monkeypatch.setattr(sync_proof.Proof, "_go", real)
    uid = _state(w)["ids"]["family"]
    w.e = w.make()                                   # a restart: the create is answered "taken", and it is its own
    st = _until_step(w, 6)
    assert st["ids"]["family"] == uid and not (store(w).proof() or {}).get("failed")
    # Someone else's event at the next run's id: left alone, and that run fails.
    caplog.set_level(logging.INFO, logger="harness.sync")
    w.opt["build"] = "b2"
    nxt = f"{sync_proof.PREFIX}-" + sync_proof._id("b2", "family", 2)[len(sync_proof.PREFIX):]
    path = FAMILY_PATH + f"{nxt}.ics"
    w.ic.seed(path, fam_ics(nxt, "Pickup", at(TOMORROW, 9), at(TOMORROW, 10)))
    w.e = w.make()
    settle(w, 5)
    assert (store(w).proof() or {}).get("failed") and path in w.ic.family()
    assert nxt not in w.e.proof.owed() and nxt not in _made(w)
    assert len(_warnings(caplog, nxt)) == 1


# -- review round 2 of pull request 227 ----------------------------------------------------------------

def test_pr227_r2_2_an_unchanged_incremental_read_after_a_restart_keeps_the_blind_clock(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    settle(w)
    w.ic.seed(FAMILY_PATH + "junk.ics", _blind_ics())
    start = w.clock()
    while w.clock() - start < timedelta(hours=1, minutes=30):
        tick(w, 60)
    first = store(w).blind_since(FAMILY)
    assert first is not None
    # A restart; Family answers "nothing changed" (not full) over a stored view that lost the junk.
    w.e = w.make()
    monkeypatch.setattr(sync_read, "read_family", lambda client, cursor, full=False:
                        sync_read.Read(FAMILY, True, False, cursor=dict(cursor or {}), unchanged=True))
    w.e.store.remove_source(FAMILY, FAMILY_PATH + "junk.ics")
    opened = None
    while w.clock() - start < timedelta(hours=2, minutes=20):
        tick(w, 60)
        assert store(w).blind_since(FAMILY) == first, "kept: no full read of Family since the restart"
        h = store(w).health("blind|family")
        if opened is None and h is not None:
            opened = w.clock()
    assert opened is not None and opened - first < sync_engine.BLIND_DUE + timedelta(minutes=5), \
        "the notice opens at the original deadline"
    h = store(w).health("blind|family")
    assert h is not None and h.cleared_at is None


def test_pr227_r2_1_entries_from_before_the_run_id_are_kept_until_read_gone(w, caplog):
    activate(w)
    caplog.set_level(logging.INFO, logger="harness.sync")
    far = at(TOMORROW, 20) + timedelta(days=3)
    gid = sync_proof._id("b0", "one", 3)             # made by an older build: no run id on it
    w.g.put(timed(gid, "Sync test PT", far, far + timedelta(minutes=30)))
    uid = "hq-from-an-older-build"
    path = FAMILY_PATH + f"{uid}.ics"
    w.ic.seed(path, fam_ics(uid, "Sync test pickup", far, far + timedelta(minutes=30)))
    # Both lists in their old shapes: the made list id -> calendar, the cleanup list without a run.
    with w.ledger.tx() as db:
        w.ledger.set_meta(sync_proof.MADE, json.dumps({gid: PERSONAL}), db)
        w.ledger.set_meta(sync_proof.CLEANUP, json.dumps({uid: {"cal": FAMILY, "asked": w.clock().isoformat()}}), db)
    w.opt["build"] = "b2"
    w.e = w.make()                                   # the upgrade
    settle(w, 5)
    assert gid in w.g.live() and path in w.ic.family(), "never deleted"
    assert set(w.e.proof.owed()) == {gid, uid}, "never dropped"
    h = store(w).health(sync_proof.CLEANUP_HEALTH)
    assert h is not None and h.cleared_at is None
    assert not _warnings(caplog, gid) and not _warnings(caplog, uid)
    # Each one goes (by hand, say): an exact read shows it gone, and it is retired.
    w.g.cancel(gid)
    w.ic.remove(path)
    settle(w, 5)
    assert w.e.proof.owed() == {} and _made(w) == {}
    assert sync_proof.CLEANUP_HEALTH not in {x.key for x in store(w).open_health()}


# -- a yearly event that names a day of the month and no month -------------------------------------

def _yearly_ics(start, title="Car <papers> example.com", rule="FREQ=YEARLY;BYMONTHDAY="):
    return fam_ics("y1", title, start, start + timedelta(hours=1)).replace(
        "SUMMARY:", f"RRULE:{rule}{start.day}\r\nSUMMARY:")


def test_a_yearly_family_event_with_no_month_is_followed_and_named_once(w, monkeypatch):
    title = "Car <papers> example.com"
    classify(w, monkeypatch, {title: "kids"})
    activate(w)
    path = FAMILY_PATH + "y1.ics"
    w.ic.seed(path, _yearly_ics(at(TOMORROW, 10)))
    settle(w)
    [block] = w.g.ours().values()                            # one day, not one in every month
    assert block["start"]["dateTime"].startswith(f"{TOMORROW.isoformat()}T10:00")
    line = w.e.digest_line()
    assert line == ("“Car <papers> example[.]com” on Family repeats every year on a day of the month, but doesn't say "
                    "which month. I read it as once a year, in December, and follow no other month. I didn't change "
                    "the event.")
    # A change to it is followed, his event is never written, and it isn't named again after that summary.
    w.clock.advance(seconds=60)
    with w.ledger.tx() as db:
        w.ledger.set_meta("last_digest_at", w.clock().isoformat(), db)
    changed = _yearly_ics(at(TOMORROW, 13))
    w.ic.seed(path, changed)
    settle(w, 40)
    [block] = w.g.ours().values()
    assert block["start"]["dateTime"].startswith(f"{TOMORROW.isoformat()}T13:00")
    assert w.e.digest_line() == "" and w.ic.events[path][1] == changed


def test_each_such_event_in_one_file_is_named(w):
    path, day = FAMILY_PATH + "y1.ics", at(TOMORROW, 10)
    first, second = _yearly_ics(day, "Car papers"), _yearly_ics(day, "Boiler check").replace("UID:y1", "UID:y2")
    event = second[second.index("BEGIN:VEVENT"):second.index("END:VCALENDAR")]
    w.ic.seed(path, first)
    settle(w)
    assert "Car papers" in w.e.digest_line() and "Boiler check" not in w.e.digest_line()
    w.ic.seed(path, first.replace("END:VCALENDAR", event + "END:VCALENDAR"))
    settle(w)
    assert [w.e.digest_line().count(x) for x in ("Car papers", "Boiler check")] == [1, 1]


def test_the_daily_summary_carries_the_syncs_line(ledger, tmp_path, clock, monkeypatch):
    from types import SimpleNamespace
    from harness import daily
    from test_plain_commands import Morning
    m = Morning(ledger, tmp_path, clock)
    m.c.sync = SimpleNamespace(digest_line=lambda: "Its line.")
    seen = {}
    monkeypatch.setattr(daily, "gather", lambda *a, **kw: seen.update(kw))
    m.c._compose_digest(paused=False)
    assert "Its line." in seen["family_add_line"]
