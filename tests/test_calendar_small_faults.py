"""A refusal in Apple's own trouble, one event said twice, and a yearly event
with no month. All names invented."""
import json
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from harness import daily, digest, inputs
from harness.ical import Occurrence
from harness.net import HttpResponse
from harness.sync_model import COPY, FAMILY, KIDS, PERSONAL
from harness.sync_store import LIVE, OwnedRow, SyncStore
from conftest import OWNER
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_ical import cal, day, titles
from test_input_alerts import last_good, refused, sent, watch
from test_sync_engine import activate, classify, store, tick, w  # noqa: F401

WORDS = "iCloud refused the app-specific password"


class Page:
    events, body, status, asked = [], None, 200, 0

    def trouble(self, start, end=None, status="ongoing"):
        start, end = (t and int(t.timestamp() * 1000) for t in (start, end))
        self.events = [{"epochStartDate": start, "epochEndDate": end, "eventStatus": status}]

    def request(self, method, url, *, headers=None, timeout=30):
        assert (method, url) == ("GET", inputs.APPLE_STATUS)
        self.asked += 1
        return HttpResponse(self.status, {}, self.body or json.dumps({"services": [
            {"serviceName": "Weather", "events": [{"epochStartDate": 1, "eventStatus": "ongoing"}]},
            {"serviceName": "iCloud Account & Sign In", "events": self.events}]}).encode())


@pytest.fixture
def apple(ledger, clock):
    last_good(ledger, clock, "family")
    page = Page()
    page.w = watch(ledger)
    page.w.trouble = {inputs.FAMILY: inputs.AppleStatus(page)}
    return page


def refusing(ledger, clock, page, minutes):
    told = 0
    for _ in range(minutes // 5):
        refused(ledger, clock, 1, "family", WORDS)
        told += page.w.tell(OWNER)
    return told


def test_no_outage_a_refusal_is_told_once_with_the_steps(ledger, clock, apple):
    assert refusing(ledger, clock, apple, 90) == apple.asked == 0
    assert refusing(ledger, clock, apple, 5) == 1 and apple.asked == 1
    assert refusing(ledger, clock, apple, 600) == 0
    [row], ([line], _) = sent(ledger), apple.w.digest_lines()
    assert all(WORDS in x and "since 4:53 PM" in x for x in (row["text"], line))  # one start time


def test_an_outage_posted_an_hour_late_sends_nothing(ledger, clock, apple):
    began = clock()
    assert refusing(ledger, clock, apple, 60) == 0
    ledger.input_ok("family")
    apple.trouble(began)
    assert refusing(ledger, clock, apple, 300) == 0 and sent(ledger) == []
    [line], _ = apple.w.digest_lines()
    assert line.endswith(inputs.APPLE_REASON) and "refused" not in line


def test_after_the_outage_a_password_still_refused_is_told(ledger, clock, apple):
    began = clock()
    apple.trouble(began)
    refusing(ledger, clock, apple, 180)
    apple.trouble(began, clock(), "resolved")
    assert refusing(ledger, clock, apple, 80) == 0
    apple.events = []
    assert refusing(ledger, clock, apple, 30) == 1


def test_a_refusal_days_after_an_outage_is_told_as_if_there_was_none(ledger, clock, apple):
    began = clock()
    apple.trouble(began)
    refusing(ledger, clock, apple, 60)
    apple.trouble(began, clock(), "resolved")
    ledger.input_ok("family")
    clock.advance(days=2)
    ledger.input_ok("family")
    assert refusing(ledger, clock, apple, 90) == 0
    assert refusing(ledger, clock, apple, 5) == 1


def test_the_watch_holds_a_refusal_held_or_told_while_family_is_watched_and_reads_no_page(ledger, clock, apple):
    assert not apple.w.holds(inputs.FAMILY)
    refusing(ledger, clock, apple, 5)
    assert apple.w.holds(inputs.FAMILY)
    assert refusing(ledger, clock, apple, 90) == 1 and apple.w.holds(inputs.FAMILY)          # told: still the watch's
    asked = apple.asked
    apple.w.active[inputs.FAMILY] = lambda: False
    assert not apple.w.holds(inputs.FAMILY) and apple.asked == asked                       # not watched: the sync's


@pytest.mark.parametrize("body, status", [
    (b"<html>", 200), (b'{"services": []}', 200), (None, 503),
    (b'{"services": [{"serviceName": "iCloud Calendar", "events": [{}, 1]}]}', 200)])
def test_an_unreadable_status_page_never_keeps_a_refusal_from_him(ledger, clock, apple, body, status):
    apple.body, apple.status = body, status
    assert refusing(ledger, clock, apple, 100) == 1


def test_the_sync_leaves_a_refused_password_to_the_watch_while_it_holds_it(w, monkeypatch):  # noqa: F811
    classify(w, monkeypatch, {})
    activate(w)
    w.e.held = lambda: True
    before = list(w.told)
    real = w.ic.request
    w.ic.request = lambda method, url, **kw: HttpResponse(401)
    tick(w, 60, 40)
    assert w.told == before and WORDS in store(w).health("read|family").detail
    w.ic.request = lambda method, url, **kw: HttpResponse(500)
    tick(w, 60, 40)
    assert len(w.told) == len(before) + 1                                      # another cause is still told
    w.ic.request = real
    tick(w, 60, 5)
    assert w.told[-1] == "Calendar sync is working again." and store(w).health("read|family") is None


def test_a_refusal_the_sync_never_told_clears_without_a_word(w, monkeypatch):  # noqa: F811
    classify(w, monkeypatch, {})
    activate(w)
    w.e.held = lambda: True
    before, real = list(w.told), w.ic.request
    w.ic.request = lambda method, url, **kw: HttpResponse(401)
    tick(w, 60, 40)
    w.ic.request = real
    tick(w, 60, 12)
    assert w.told == before and store(w).health("read|family") is None


NY = ZoneInfo("America/New_York")
NOW = datetime(2026, 10, 21, 11, 0, tzinfo=timezone.utc)


def occ(h, title, where, uid="", *, free=False, hours=1):
    start = datetime(2026, 10, 21, h, 0, tzinfo=NY)
    return Occurrence(start, start + timedelta(hours=hours), False, title, where, free, uid)


def lines(*events):
    return digest.agenda_lines(digest.Agenda(sorted(events, key=daily._order), 0, 2, 2, labels=True), now=NOW, local=NY)


def test_a_two_calendar_day_says_the_duplicate_once_and_keeps_the_look_alike():
    whole = [Occurrence(date(2026, 10, 21), date(2026, 10, 22), True, t, c, True, u)
             for t, c, u in (("Hay day", "Mine", "h"), ("Hay day", "Family", "h"), ("Fair", "Family", ""))]
    assert lines(*whole, occ(9, "Vet", "Mine", "u1"), occ(9, "vet ", "Family", "u1", free=True),
                 occ(14, "Swim", "Mine", "u2"), occ(14, "Swim lesson", "Family", free=True),
                 occ(16, "Swim", "Family", free=True)) == [
        "<b>Today</b>",
        "All day · Fair (Family) · Hay day (Mine, Family)",
        "<b>9:00 AM–10:00 AM</b> Vet · Mine, Family",
        "<b>2:00 PM–3:00 PM</b> Swim · Mine",
        "<b>2:00 PM–3:00 PM</b> Swim lesson · Family",
        "<b>4:00 PM–5:00 PM</b> Swim · Family"]


def test_an_invitation_on_two_calendars_is_one_line_and_a_moved_copy_still_overlaps():
    got = lines(occ(9, "Busy", "Work", "u1"), occ(9, "Vet", "Mine", "u1"))
    assert got[1:] == ["<b>9:00 AM–10:00 AM</b> Vet · Mine, Work"]
    moved = lines(occ(9, "Vet", "Work", "u1", hours=2), occ(9, "Vet", "Mine", "u1"))
    assert len(moved) == 3 and all("overlaps" in x for x in moved[1:])           # not proven one occurrence


@pytest.mark.parametrize("flip", [False, True])
def test_a_copy_that_could_join_either_of_two_joins_neither(flip):
    may = [occ(9, "Vet", "Mine", "u1"), occ(9, "Vet again", "Mine", "u1"), occ(9, "Busy", "Work", "u1")]
    got = lines(*(may[::-1] if flip else may))
    assert len(got) == 4 and not any("overlaps" in x for x in got)              # copies all the same


def test_with_no_id_nothing_is_joined_and_a_moved_instance_stays_apart():
    assert len(lines(occ(9, "Vet", "Mine"), occ(9, "Vet", "Family"))) == 3
    assert len(lines(occ(9, "", "Mine"), occ(9, "", "Family"))) == 3
    moved = [replace(occ(h, "Swim", c, "s1", hours=2), instance="I1") for h, c in ((9, "Mine"), (10, "Family"))]
    assert lines(*moved)[1:] == ["<b>9:00 AM–11:00 AM</b> Swim · Mine ⚠ overlaps",
                                 "<b>10:00 AM–12:00 PM</b> Swim · Family ⚠ overlaps"]


def test_a_moved_copy_like_one_instance_and_timed_like_another_joins_neither():
    mine, family = (replace(occ(9, "Swim", c, "s1"), instance=i) for c, i in (("Mine", "I1"), ("Family", "I2")))
    work = replace(occ(10, "Swim", "Work", "s1"), instance="I1")
    assert len(lines(mine, family, work)) == 4


def test_two_of_a_series_or_two_with_no_id_still_overlap():
    a, b = (replace(occ(h, "Swim", "Mine", "s1", hours=2), instance=str(h)) for h in (9, 10))
    for pair in ((a, b), (occ(9, "Vet", "Mine"), occ(9, "Vet", "Family"))):
        assert all("⚠ overlaps" in x for x in lines(*pair)[1:])


@pytest.mark.parametrize("a, b", [
    (occ(9, "Checkup", "Mine", "u1"), occ(9, "Checkup", "Hers", "u2")),
    (occ(9, "Checkup", "Mine", "u1"), occ(9, "Checkup", "Family", hours=2)),
    (occ(9, "Checkup", "Mine", "u1"), occ(9, "Pat - Checkup", "Family")),
    (occ(9, "(work item, title not kept)", "Mine", "u1"), occ(9, "(work item, title not kept)", "Family"))])
def test_two_different_events_are_never_one_line(a, b):
    got = lines(a, b)
    assert len(got) == 3 and all("⚠ overlaps" in x for x in got[1:])


def test_a_free_copy_with_the_title_never_hides_that_he_is_busy():
    """The title is said from the free copy; the work copy, with no title, still takes his time."""
    pair = [occ(9, "Vet", "Family", "u1", free=True), occ(9, "Busy", "Work", "u1")]
    call = occ(9, "Call", "Mine", "u2")
    assert lines(*pair, call)[1:] == ["<b>9:00 AM–10:00 AM</b> Vet · Family, Work ⚠ overlaps",
                                      "<b>9:00 AM–10:00 AM</b> Call · Mine ⚠ overlaps"]
    free = [occ(9, "Vet", "Family", "u1", free=True), occ(9, "Vet", "Mine", "u1", free=True)]
    assert not any("overlaps" in x for x in lines(*free, call))                # nobody's copy takes his time


BACK = datetime(2026, 11, 1, tzinfo=NY)                                        # clocks go back at 2:00 AM


def night(title, where, start, end, uid="", *, second=(False, False)):
    """From one (hour, minute) to another that night, each the first or the second time the clock says it."""
    a, b = (BACK.replace(hour=h, minute=m, fold=int(f)) for (h, m), f in zip((start, end), second))
    return Occurrence(a, b, False, title, where, False, uid)


def night_lines(*events):
    return digest.agenda_lines(digest.Agenda(sorted(events, key=daily._order), 0, 2, 2, labels=True),
                               now=BACK.astimezone(timezone.utc) + timedelta(hours=1), local=NY)[1:]


def test_the_hour_that_comes_twice_is_two_times():
    first = night("Feed", "Mine", (1, 15), (1, 45), "u1")
    again = night("Feed", "Family", (1, 15), (1, 45), "u1", second=(True, True))
    assert night_lines(first, again) == ["<b>1:15 AM–1:45 AM</b> Feed · Mine",
                                         "<b>1:15 AM–1:45 AM</b> Feed · Family"]
    assert night_lines(night("Feed", "Mine", (1, 15), (1, 45), "u1", second=(True, True)), again) == [
        "<b>1:15 AM–1:45 AM</b> Feed · Mine, Family"]
    across = night("Watch", "Mine", (1, 45), (1, 15), "u2", second=(False, True))      # half an hour
    call = night("Call", "Mine", (1, 50), (1, 55), "u3")
    assert all("overlaps" in x for x in night_lines(across, call))


def test_the_syncs_copy_is_known_in_the_hour_that_comes_twice(ledger):
    his = night("Feed", "Mine", (1, 15), (1, 45), "u1", second=(True, True))
    SyncStore(ledger).upsert_owned(OwnedRow(
        "k", FAMILY, "k", "", "", 0, COPY, "Sam - Feed", his.start.astimezone(timezone.utc),
        his.end.astimezone(timezone.utc), False, f"{PERSONAL}|u1|", "2026-11-01", LIVE, "", ""))
    copy = night("Sam - Feed", "Family", (1, 15), (1, 45), second=(True, True))
    early = night("Sam - Feed", "Family", (1, 15), (1, 45))
    assert [o.uid for o in daily._with_source(ledger, [copy, early])] == ["u1", ""]


def test_the_syncs_own_copy_on_family_is_said_with_his_event(ledger):
    def owned(key, title, source, role=COPY):
        SyncStore(ledger).upsert_owned(OwnedRow(
            key, FAMILY, key, "", "", 0, role, title, his.start.astimezone(timezone.utc),
            his.end.astimezone(timezone.utc), False, source, "2026-10-21", LIVE, "", ""))
    his = occ(9, "Dentist, Oak office", "Mine", "u1|x")
    owned("k1", "Sam - Dentist", f"{PERSONAL}|u1|x|")
    owned("k2", "Sam - Vet", f"{PERSONAL}|u1|x|", KIDS)
    family = [occ(9, t, "Family", free=True) for t in ("Sam - Dentist", "Sam - Vet", "Pat - Dentist")]
    assert [x[24:] for x in lines(his, *daily._with_source(ledger, family))[1:]] == [
        "Dentist, Oak office · Mine, Family", "Pat - Dentist · Family", "Sam - Vet · Family"]


@pytest.mark.parametrize("rule, read", [
    ("FREQ=YEARLY", True), ("FREQ=YEARLY;BYMONTH=10;BYMONTHDAY=5", True), ("FREQ=YEARLY;BYMONTHDAY=5", False)])
def test_a_yearly_event_needs_its_month_or_no_day_at_all(rule, read):
    """The standard reads the last as the 5th of every month: the event is what's mended."""
    got = day(2026, 10, 5, cal(f"DTSTART;VALUE=DATE:20251005\nDTEND;VALUE=DATE:20251006\nRRULE:{rule}\nSUMMARY:Party"))
    assert (titles(got), got.unreadable) == ((["Party"], 0) if read else ([], 1))


@pytest.mark.parametrize("watch_first", [False, True])
def test_through_build_a_family_401_is_told_once_after_the_apple_wait(tmp_path, monkeypatch, clock, watch_first):
    from harness import __main__ as main
    from harness import sync_read
    from fake_caldav import APP_PASSWORD, APPLE_ID, FAMILY_URL
    monkeypatch.setattr(main, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.family, "serve", lambda *a, **k: None)
    c, _, _ = main.build(str(tmp_path))
    try:
        c.ledger.clock, told, start = clock, [], clock()
        for k, v in (("family_apple_id", APPLE_ID), ("family_app_password", APP_PASSWORD),
                     ("family_calendar_url", FAMILY_URL)):
            c.vault.set_key(k, v, by="Owner")
        c.inputs.trouble[inputs.FAMILY] = inputs.AppleStatus(Page())             # Apple: no trouble
        c.sync.client.transport.request = lambda method, url, **kw: HttpResponse(401)
        c.sync.notify = lambda text: told.append((clock() - start, text))
        for _ in range(24):                                                     # two hours, every five minutes
            clock.advance(minutes=5)
            c.sync._take(FAMILY, sync_read.read_family(c.sync.client, {}, full=True), clock())
            c.inputs.drain()
            steps = [lambda: c.sync._health_lines(clock()),
                     lambda: told.extend([(clock() - start, "watch")] * c.inputs.tell(OWNER))]
            for step in steps[::-1] if watch_first else steps:
                step()
        assert told == [(timedelta(minutes=5) + inputs.APPLE_WAIT, "watch")]     # from the first refusal
    finally:
        c.executor.shutdown(wait=False)
