"""When work is busy, for his site (work_busy.py, 0.29.8): moments only, a token of its own, and never a free day
that Google didn't say was free. Every address here is invented. No network: a fake of Google's two addresses."""
import base64
import json
import logging
from datetime import date, datetime, timedelta, timezone
from urllib.parse import parse_qs
from zoneinfo import ZoneInfo

import pytest

from harness import google_cal, work_busy
from harness.net import HttpResponse, TransportError
from harness.work_busy import WorkBusy
from test_family_gmail import KEY
from test_site_days import NOW, TZ, build

WORK = "Pat.Example@Work.Example"
SETTINGS = f"work: {WORK}\nhours: 08:00-18:00"
BUSY = [{"start": "2027-01-06T15:00:00Z", "end": "2027-01-06T16:00:00Z"},
        {"start": "2027-01-05T10:00:00-05:00", "end": "2027-01-05T11:00:00-05:00"},
        {"start": "2027-01-05T15:30:00Z", "end": "2027-01-05T17:00:00Z"},      # overlaps the one before
        {"start": "2027-01-05T17:00:00Z", "end": "2027-01-05T17:30:00Z"},      # touches it
        {"start": "2027-01-04T22:00:00Z", "end": "2027-01-05T06:00:00Z"},      # began before the days asked
        {"start": "2027-03-01T10:00:00Z", "end": "2027-03-01T11:00:00Z"}]      # after them


class Google:
    def __init__(self, answer=None, status=200):
        self.answer, self.status, self.calls, self.down = answer, status, [], False

    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=20):
        self.calls.append((method, url, headers or {}, body))
        if self.down:
            raise TransportError("timeout", f"while asking about {WORK}")
        if url == google_cal.TOKEN_URL:
            return HttpResponse(200, body=json.dumps({"access_token": "tok-busy", "expires_in": 3600}).encode())
        asked = json.loads(body)["items"][0]["id"]
        answer = self.answer if self.answer is not None else {"busy": BUSY}
        return HttpResponse(self.status, body=json.dumps({"calendars": {asked: answer}} if isinstance(answer, dict) else answer).encode())

    def queries(self):
        return [c for c in self.calls if c[1] == work_busy.URL]


def reader(google, settings=SETTINGS):
    return WorkBusy(google, lambda: KEY, lambda: settings, spawn=lambda job: job())


def test_moments_only_cut_joined_and_sorted(caplog):
    caplog.set_level(logging.DEBUG)
    g = Google()
    w = reader(g)
    w.latest(NOW, TZ, 42)                                   # asks; the answer is there for the next look
    read, found = w.latest(NOW + timedelta(minutes=1), TZ, 42)
    assert read == "2027-01-05T14:00:09Z"
    assert found == [["2027-01-05T05:00:00Z", "2027-01-05T06:00:00Z"], ["2027-01-05T15:00:00Z", "2027-01-05T17:30:00Z"],
                     ["2027-01-06T15:00:00Z", "2027-01-06T16:00:00Z"]]
    asked = json.loads(g.queries()[0][3])
    assert asked == {"timeMin": "2027-01-05T05:00:00Z", "timeMax": "2027-02-17T05:00:00Z", "items": [{"id": WORK.lower()}]}
    assert len(g.queries()) == 1 and "work's busy times are read: 3 stretches" in caplog.text


def test_a_token_of_its_own_with_the_read_only_scope_and_the_events_scope_as_it_was():
    g = Google()
    reader(g).latest(NOW, TZ, 42)
    token_call = [c for c in g.calls if c[1] == google_cal.TOKEN_URL][0]
    claims = parse_qs(token_call[3].decode())["assertion"][0].split(".")[1]
    scope = json.loads(base64.urlsafe_b64decode(claims + "=" * (-len(claims) % 4)))["scope"]
    assert scope == work_busy.SCOPE == "https://www.googleapis.com/auth/calendar.freebusy"
    assert google_cal.SCOPE == "https://www.googleapis.com/auth/calendar.events"
    mine = google_cal.assertion("a@b.example", json.loads(KEY)["private_key"], NOW).split(".")[1]
    assert json.loads(base64.urlsafe_b64decode(mine + "=" * (-len(mine) % 4)))["scope"] == google_cal.SCOPE
    assert g.queries()[0][2]["Authorization"] == "Bearer tok-busy" and g.queries()[0][0] == "POST"


@pytest.mark.parametrize("answer,status,kind,words", [
    ({"errors": [{"domain": "global", "reason": "notFound"}], "busy": []}, 200, "refused", "not shared with it"),
    ({"busy": []}, 200, "empty", "no busy time in all the days asked"),
    ({"errors": [{"domain": "global", "reason": "internalError"}], "busy": BUSY}, 200, "failed", "couldn't be read"),
    ({"busy": BUSY}, 503, "failed", "couldn't be read"),
    ({"busy": BUSY}, 403, "failed", "couldn't be read"),
    ({"busy": [{"start": "2027-01-05T15:00:00Z", "end": "soon"}]}, 200, "failed", "couldn't be read"),
    ({"busy": [{"start": "2027-01-05T15:00:00", "end": "2027-01-05T16:00:00"}]}, 200, "failed", "couldn't be read"),
    ({"busy": None}, 200, "failed", "couldn't be read"),
    (["not", "an", "answer"], 200, "failed", "couldn't be read"),
])
def test_never_a_free_day_google_did_not_give(answer, status, kind, words, caplog):
    g = Google(answer, status)
    w = reader(g)
    w.latest(NOW, TZ, 42)
    assert w.latest(NOW + timedelta(minutes=1), TZ, 42) == (None, [])
    assert w._kind == kind and words in caplog.text
    assert len([r for r in caplog.records if r.name == "harness.work_busy"]) == 1
    body, _ = build([], work=w.latest(NOW + timedelta(minutes=2), TZ, 42))
    assert body["read"]["work"] is None and body["work"] == []


def test_refused_and_empty_are_asked_again_daily_never_often_with_one_line_for_each_kind(caplog):
    g = Google({"errors": [{"reason": "notFound"}]})
    w = reader(g)
    for minutes in range(0, 24 * 60, 15):
        w.latest(NOW + timedelta(minutes=minutes), TZ, 42)
    assert len(g.queries()) == 1
    g.answer = {"busy": []}
    w.latest(NOW + timedelta(hours=24, minutes=1), TZ, 42)
    w.latest(NOW + timedelta(hours=30), TZ, 42)
    assert len(g.queries()) == 2
    said = [r.getMessage() for r in caplog.records if r.name == "harness.work_busy"]
    assert len(said) == 2 and "not shared" in said[0] and "no busy time" in said[1]
    g.answer = {"busy": [{"start": "2027-01-08T15:00:00Z", "end": "2027-01-08T16:00:00Z"}]}    # shared at last
    w.latest(NOW + timedelta(hours=49), TZ, 42)
    assert w.latest(NOW + timedelta(hours=49, minutes=1), TZ, 42)[0] == "2027-01-07T15:00:09Z"


def test_a_failure_keeps_the_last_whole_answer_two_hours_then_nothing():
    g = Google()
    w = reader(g)
    w.latest(NOW, TZ, 42)
    g.down = True
    read, found = w.latest(NOW + timedelta(minutes=16), TZ, 42)
    assert read == "2027-01-05T14:00:09Z" and len(found) == 3 and w._kind == "failed"
    assert w.latest(NOW + timedelta(minutes=119), TZ, 42)[0] == read
    assert w.latest(NOW + timedelta(minutes=121), TZ, 42) == (None, [])
    w.latest(NOW + timedelta(minutes=122), TZ, 42)
    assert len(g.calls) == 4                                 # asked again 15 minutes after a failure, not at each look


def test_an_answer_that_turns_to_refused_takes_the_old_times_away_at_once():
    g = Google()
    w = reader(g)
    w.latest(NOW, TZ, 42)
    g.answer = {"errors": [{"reason": "notFound"}]}
    w.latest(NOW + timedelta(minutes=16), TZ, 42)
    assert w.latest(NOW + timedelta(minutes=17), TZ, 42) == (None, [])


def test_the_address_is_never_logged_and_no_address_asks_nothing(caplog):
    caplog.set_level(logging.DEBUG)
    g = Google()
    g.down = True
    reader(g).latest(NOW, TZ, 42)
    quiet = Google()
    for settings in ("", "hours: 08:00-18:00", "work: two@work.example, more@work.example\nenabled: yes", "nonsense"):
        w = reader(quiet, settings)
        w.latest(NOW, TZ, 42)
        assert w._kind == "none" and w.latest(NOW + timedelta(hours=1), TZ, 42) == (None, [])
    assert quiet.calls == []
    for text in (caplog.text, json.dumps(work_busy.SAID)):
        assert "work.example" not in text.lower() and "pat.example" not in text.lower()


def test_it_never_waits_or_raises_and_asks_once_at_a_time():
    jobs = []
    w = WorkBusy(Google(), lambda: KEY, lambda: SETTINGS, spawn=jobs.append)
    assert w.latest(NOW, TZ, 42) == (None, []) and w.latest(NOW, TZ, 42) == (None, [])
    assert len(jobs) == 1
    jobs.pop()()
    assert w.latest(NOW + timedelta(minutes=1), TZ, 42)[0] and not jobs

    def boom(job):
        raise RuntimeError("no threads")
    broken = WorkBusy(Google(), lambda: KEY, lambda: SETTINGS, spawn=boom)
    assert broken.latest(NOW, TZ, 42) == (None, []) and not broken._going
    assert WorkBusy(Google(), lambda: "not a key", lambda: SETTINGS, spawn=lambda j: j()).latest(NOW, TZ, 42) == (None, [])


def test_his_days_carry_work_and_days_cut_for_size_cut_work_too():
    work = ("2027-01-05T14:00:09Z", [["2027-01-05T15:00:00Z", "2027-01-05T16:00:00Z"], ["2027-02-10T15:00:00Z", "2027-02-10T16:00:00Z"]])
    body, _ = build([], work=work)
    assert body["read"]["work"] == work[0] and body["work"] == work[1]
    import harness.site_days as site_days
    short, _ = site_days.build({}, {}, lambda nowhere: {}, tz=TZ, now=NOW, mine=lambda s: False, test=lambda k: False, days=7, work=work)
    assert short["to"] == "2027-01-11" and short["work"] == work[1][:1]


# --- His own events, copied onto the work calendar as Busy, are left out: each thing once. ---

def z(day, hour, minute=0, second=0):
    return datetime(2027, 1, day, hour, minute, second, tzinfo=timezone.utc)


def w(*pairs):
    return [[a.strftime("%Y-%m-%dT%H:%M:%SZ"), b.strftime("%Y-%m-%dT%H:%M:%SZ")] for a, b in pairs]


def test_a_work_stretch_with_exactly_his_own_hours_is_his_copy_and_goes():
    own = [(z(6, 15), z(6, 16))]
    assert work_busy.not_his(w((z(6, 15), z(6, 16)), (z(7, 15), z(7, 16))), own) == w((z(7, 15), z(7, 16)))


def test_seconds_apart_is_the_same_minute():
    own = [(z(6, 15, 0, 20), z(6, 16, 0, 40))]              # rounds to 15:00 and 16:01
    assert work_busy.not_his(w((z(6, 15), z(6, 16, 1))), own) == []
    assert work_busy.not_his(w((z(6, 15), z(6, 16, 2))), own) == w((z(6, 15), z(6, 16, 2)))


def test_several_of_his_that_touch_or_overlap_joined_by_google_into_one_go_as_one():
    own = [(z(6, 14), z(6, 15)), (z(6, 15), z(6, 16)), (z(6, 15, 30), z(6, 17)), (z(6, 19), z(6, 20))]
    assert work_busy.not_his(w((z(6, 14), z(6, 17))), own) == []
    assert work_busy.not_his(w((z(6, 15), z(6, 17))), own) == []          # the first wasn't copied: still only his
    assert work_busy.not_his(w((z(6, 14), z(6, 16))), own) == []


@pytest.mark.parametrize("stretch", [
    (z(6, 14), z(6, 17, 30)),          # a meeting ran on after his: one joined stretch, longer than his
    (z(6, 13, 30), z(6, 15)),          # one began before
    (z(6, 14), z(6, 20)),              # his two with a gap between: something of work's filled it
    (z(6, 14, 15), z(6, 14, 45)),      # inside one of his, not his hours
    (z(6, 17), z(6, 18)),              # nothing of his
])
def test_anything_that_isnt_exactly_his_stays_whole(stretch):
    own = [(z(6, 14), z(6, 15)), (z(6, 15), z(6, 17)), (z(6, 19), z(6, 20))]
    assert work_busy.not_his(w(stretch), own) == w(stretch)


def test_no_events_of_his_and_nothing_is_dropped_and_a_stretch_that_cant_be_read_stays():
    assert work_busy.not_his(w((z(6, 14), z(6, 15))), []) == w((z(6, 14), z(6, 15)))
    assert work_busy.not_his([["soon", "later"]], [(z(6, 14), z(6, 15))]) == [["soon", "later"]]


def test_the_message_leaves_out_his_copies_and_keeps_works_own():
    from test_site_days import src, u, want
    from harness.sync_model import DRIVE_THERE
    dentist = src("d", "Dentist", u(6, 15), u(6, 16))
    drive = want(DRIVE_THERE, dentist, u(6, 14, 30), u(6, 15))
    said_no = src("n", "Team lunch", u(7, 17), u(7, 18), partstat="DECLINED")
    free = src("f", "Flight tracker", u(8, 17), u(8, 18), transparent=True)
    all_day = src("a", "Trip", datetime(2027, 1, 9).date(), datetime(2027, 1, 10).date())
    work = w((z(6, 14, 30), z(6, 16)),       # his drive and his dentist, joined: his
             (z(6, 18), z(6, 19)),           # work's own
             (z(7, 17), z(7, 18)),           # the hours of something he declined: the script copies none of those
             (z(8, 17), z(8, 18)),           # the hours of something marked free: not copied either
             (z(9, 5), z(10, 5)))            # a day he has an all-day event: all-day events are never the match
    body, _ = build([dentist, said_no, free, all_day], [drive], work=("2027-01-05T14:00:00Z", work))
    assert body["work"] == work[1:]
    assert body["read"]["work"] == "2027-01-05T14:00:00Z" and body["read"]["work_same"] == 1


# --- After the first review: only what is both copied to work and shown on the page can be his copy. ---

from harness import site_days, sync_engine                                  # noqa: E402
from harness.sync_model import DRIVE_THERE, FAMILY                          # noqa: E402
from test_site_days import ADDRESS, src, u, want                            # noqa: E402
from test_sync_engine import TOMORROW, activate, at, store, tick, timed     # noqa: E402
from test_sync_engine import w as world                                     # noqa: E402,F401

READ = "2027-01-05T14:00:00Z"


def days(srcs, wants=(), work=(), **more):
    return build(srcs, wants, work=(READ, w(*work)), **more)[0]


def test_a_stretch_with_the_hours_of_something_the_page_never_shows_stays():
    probe = src("t", "Sync test", u(6, 15), u(6, 16))
    visit = src("v", "Visit", u(7, 15), u(7, 16))
    drive = want(DRIVE_THERE, visit, u(7, 14, 30), u(7, 15))
    work = [(z(6, 15), z(6, 16)),            # the hours of the sync's own test event, which the page never shows
            (z(7, 14, 30), z(7, 16))]        # a drive that is only planned, then the visit: the drive isn't shown
    body = days([probe, visit], [drive], work, test=lambda key: key == probe.key, on=lambda key: False)
    assert body["work"] == w(*work) and "work_same" not in body["read"]
    assert days([probe, visit], [drive], work)["work"] == []                  # shown, and the same stretches are his


def test_a_stretch_with_the_hours_of_an_event_cut_for_size_stays():
    crowd = [src(f"c{i:04}", "Standup", u(5, 15) + timedelta(seconds=i), u(5, 16) + timedelta(minutes=i)) for i in range(900)]
    first, last = (z(5, 15), z(5, 16)), (z(5, 15, 15), z(5, 16) + timedelta(minutes=899))
    body = days(crowd, work=[first, last])
    assert body["from"] == body["to"] == "2027-01-05" and len(body["events"]) < 900
    assert body["work"] == w(last) and body["read"]["work_same"] == 1
    assert len(json.dumps(body)) <= site_days.BYTES_MAX


def test_only_what_the_script_copies_can_be_the_match():
    both = src("b", "Review", u(6, 15), u(6, 16), attendees=(ADDRESS, WORK.lower()), organizer="lee@example.com")
    family = src("f", "Recital", u(7, 18), u(7, 19), cal=FAMILY)             # on Family only: nothing copies it to work
    game = src("g", "Game", u(8, 18), u(8, 19), cal=FAMILY)
    block = src("gb", "Busy", u(8, 18), u(8, 19))                             # the App's block for it, which the script copies
    work = [(z(6, 15), z(6, 16)), (z(7, 18), z(7, 19)), (z(8, 18), z(8, 19))]
    body = days([both, family, game, block], work=work, guest=WORK.lower(), mine=lambda s: s.uid == "gb")
    assert body["work"] == w(*work[:2]) and body["read"]["work_same"] == 1
    assert [e["t"] for e in body["events"]] == ["Review", "Recital", "Game"]


def test_work_is_cut_to_the_days_sent_at_both_ends_by_the_day_at_home():
    work = [(z(4, 22), z(5, 4)),             # ended at 11 PM yesterday at home: out
            (z(5, 3), z(5, 6)),              # began at 10 PM yesterday, ran to 1 AM today: in
            (z(12, 3), z(12, 4)),            # 10 PM on the last day at home, the day after by the UTC date: in
            (z(12, 6), z(12, 7))]            # 1 AM on the day after the last: out
    body = days([], work=work, days=7)
    assert (body["from"], body["to"]) == ("2027-01-05", "2027-01-11") and body["work"] == w(*work[1:3])


def test_a_stretch_that_cant_be_read_and_work_isnt_said_to_be_read():
    body, _ = build([], work=(READ, [["soon", "later"]]))
    assert body["read"]["work"] is None and body["work"] == []


def test_a_failure_or_refusal_that_lasts_is_named_and_a_whole_answer_ends_it():
    g = Google()
    r = reader(g)
    r.latest(NOW, TZ, 42)
    assert r.trouble(NOW) is None
    g.down, t = True, NOW
    while t < NOW + timedelta(hours=1, minutes=50):
        t += timedelta(minutes=16)
        r.latest(t, TZ, 42)
    assert r.trouble(t) is None                                               # under two hours of it: not yet
    assert r.trouble(NOW + timedelta(hours=2, minutes=20)) == "failed"
    g.down = False
    r.latest(NOW + timedelta(hours=2, minutes=30), TZ, 42)
    assert r.trouble(NOW + timedelta(hours=9)) is None
    g.answer, t = {"errors": [{"domain": "global", "reason": "notFound"}]}, NOW + timedelta(hours=3)
    r.latest(t, TZ, 42)
    assert r.trouble(t + timedelta(hours=23)) is None and r.trouble(t + timedelta(hours=25)) == "refused"
    for quiet in ({"busy": []}, None):                                        # empty, and no address: no fault of the App's
        r = reader(Google(answer=quiet), SETTINGS if quiet is not None else "hours: 08:00-18:00")
        r.latest(NOW, TZ, 42)
        assert r.trouble(NOW + timedelta(days=3)) is None


def test_an_ask_that_never_came_back_is_given_up_and_its_late_answer_is_dropped():
    jobs, g = [], Google()
    r = WorkBusy(g, lambda: KEY, lambda: SETTINGS, spawn=jobs.append)
    r.latest(NOW, TZ, 42)
    r.latest(NOW + timedelta(seconds=30), TZ, 42)
    assert len(jobs) == 1                                                     # one at a time while it may still answer
    gave_up = NOW + work_busy.DEAD
    r.latest(gave_up, TZ, 42)
    assert len(jobs) == 1 and r._kind == "failed"                             # given up on: a failure like any other
    assert r._since == ("failed", NOW)                                        # going on since the ask began, not since now
    later = gave_up + work_busy.AGAIN
    r.latest(later, TZ, 42)
    assert len(jobs) == 2                                                     # and asked again after a failure's wait
    jobs[1]()
    held = r.latest(later + timedelta(seconds=1), TZ, 42)
    assert held[0] and held[1]
    g.answer = {"errors": [{"reason": "notFound"}]}
    jobs[0]()                                                                 # the old one answers at last: not heard
    assert r.latest(later + timedelta(seconds=2), TZ, 42) == held and len(jobs) == 2


def test_a_401_drops_the_token_so_the_next_ask_signs_in_again():
    g = Google()
    r = reader(g)
    r.latest(NOW, TZ, 42)
    g.status = 401
    r.latest(NOW + timedelta(minutes=16), TZ, 42)
    g.status = 200
    r.latest(NOW + timedelta(minutes=32), TZ, 42)
    assert len([c for c in g.calls if c[1] == google_cal.TOKEN_URL]) == 2
    assert r.latest(NOW + timedelta(minutes=33), TZ, 42)[1]


def moment(t):
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def test_in_the_sync_a_change_in_work_alone_sends_and_times_too_old_go_and_a_long_failure_is_a_health_item(world, monkeypatch):
    world.sent = []
    world.e.site = site_days.SiteDays(world.e, lambda body: world.sent.append(json.loads(json.dumps(body))), spawn=lambda job: job())
    monkeypatch.setattr(site_days, "EVERY", timedelta(hours=9))               # only a change sends here
    g = Google(answer={"busy": [{"start": moment(at(TOMORROW, 10)), "end": moment(at(TOMORROW, 11))}]})
    world.e.site.work = reader(g)
    activate(world)
    tick(world, 20, 6)
    assert world.sent[-1]["read"]["work"] and world.sent[-1]["work"] == [[moment(at(TOMORROW, 10)), moment(at(TOMORROW, 11))]]
    n = len(world.sent)
    g.answer = {"busy": [{"start": moment(at(TOMORROW, 13)), "end": moment(at(TOMORROW, 14))}]}
    tick(world, 20, 16 * 3)
    assert len(world.sent) == n + 1 and world.sent[-1]["work"] == [[moment(at(TOMORROW, 13)), moment(at(TOMORROW, 14))]]
    g.down = True
    tick(world, 20, 100 * 3)
    assert len(world.sent) == n + 1 and store(world).health(site_days.WORK_HEALTH) is None    # the last times still stand
    tick(world, 20, 45 * 3)
    assert len(world.sent) == n + 2 and world.sent[-1]["read"]["work"] is None and world.sent[-1]["work"] == []
    item = store(world).health(site_days.WORK_HEALTH)
    assert item is not None and not item.cleared_at and item.kind == "site" and WORK.lower() not in item.detail.lower()
    g.down = False
    tick(world, 20, 16 * 3)
    after = store(world).health(site_days.WORK_HEALTH)
    assert world.sent[-1]["read"]["work"] and (after is None or after.cleared_at)


# --- After the second review: an answer stands only for the days it was asked for. ---

def asked(g):
    """(timeMin, timeMax) of each question put to Google."""
    return [(json.loads(c[3])["timeMin"], json.loads(c[3])["timeMax"]) for c in g.queries()]


def test_a_held_answer_covers_the_new_day_after_midnight_and_one_that_doesnt_is_unread_and_asked_again_at_once():
    late = datetime(2027, 1, 6, 4, 50, tzinfo=timezone.utc)                   # 11:50 PM on Jan 5 at home
    g = Google(answer={"busy": [{"start": "2027-01-06T15:00:00Z", "end": "2027-01-06T16:00:00Z"},
                                {"start": "2027-02-16T15:00:00Z", "end": "2027-02-16T16:00:00Z"}]})   # the day after the last
    r = reader(g)
    at, held = r.latest(late, TZ, 42)
    assert asked(g) == [("2027-01-05T05:00:00Z", "2027-02-17T05:00:00Z")]     # Jan 5 to Feb 15, and a day more
    # Four minutes past midnight the page's days are Jan 6 to Feb 16. No new ask is due, and the answer held covers them.
    after = late + timedelta(minutes=14)
    assert r.latest(after, TZ, 42) == (at, held) and len(asked(g)) == 1
    body, _ = build([], now=after, work=(at, held))
    assert (body["from"], body["to"]) == ("2027-01-06", "2027-02-16") and body["work"] == held and body["read"]["work"] == at
    # An answer that was asked for fewer days (the days sent grew, or the clock jumped): unread, and asked again at once.
    short = reader(Google())
    short.latest(NOW, TZ, 7)
    n = len(short.transport.queries())
    assert short.latest(NOW + timedelta(minutes=1), TZ, 7)[0] and len(short.transport.queries()) == n
    got = short.latest(NOW + timedelta(minutes=2), TZ, 42)
    assert len(short.transport.queries()) == n + 1 and got[0]                 # asked at once, not at the next quarter hour
    # While Google can't be reached, the old answer never stands for days it wasn't asked for.
    down = reader(Google())
    down.latest(NOW, TZ, 7)
    down.transport.down = True
    assert down.latest(NOW + timedelta(minutes=1), TZ, 42) == (None, [])
    n = len(down.transport.calls)
    assert down.latest(NOW + timedelta(minutes=2), TZ, 42) == (None, []) and len(down.transport.calls) == n   # not hammered
    assert down.latest(NOW + timedelta(minutes=3), TZ, 7)[0]                  # for the days it does cover it still stands


def test_two_days_on_with_no_answer_between_the_held_one_no_longer_covers(monkeypatch):
    monkeypatch.setattr(work_busy, "STALE", timedelta(days=5))                # so only the days asked decide
    g = Google()
    r = reader(g)
    r.latest(NOW, TZ, 42)
    g.down = True
    assert r.latest(NOW + timedelta(days=1), TZ, 42)[0]                       # the day more that was asked
    assert r.latest(NOW + timedelta(days=2), TZ, 42) == (None, [])


def test_through_the_night_the_clocks_change_the_days_asked_are_whole_days_at_home():
    # March 13 2027, 11:50 PM at home; the clocks go forward at 2 AM on March 14.
    late = datetime(2027, 3, 14, 4, 50, tzinfo=timezone.utc)
    g = Google(answer={"busy": [{"start": "2027-03-14T15:00:00Z", "end": "2027-03-14T16:00:00Z"}]})
    r = reader(g)
    at, held = r.latest(late, TZ, 3)
    assert asked(g) == [("2027-03-13T05:00:00Z", "2027-03-17T04:00:00Z")]     # midnight to midnight at home, an hour short
    for minutes in (20, 60 * 3, 60 * 23):                                     # past midnight, past the change, the next night
        g.down = True
        assert r.latest(late + timedelta(minutes=minutes), TZ, 3) == ((at, held) if minutes < 120 else (None, []))
    g.down = False
    g.answer = {"busy": [{"start": "2027-03-15T15:00:00Z", "end": "2027-03-15T16:00:00Z"}]}
    again = r.latest(late + timedelta(hours=24), TZ, 3)                       # 12:50 AM on the 15th, summer time
    assert again[0] and asked(g)[-1] == ("2027-03-15T04:00:00Z", "2027-03-19T04:00:00Z")
    # And in November, the night they go back.
    fall = datetime(2027, 11, 7, 3, 50, tzinfo=timezone.utc)                  # 11:50 PM on Nov 6
    g2 = Google(answer={"busy": [{"start": "2027-11-07T15:00:00Z", "end": "2027-11-07T16:00:00Z"}]})
    r2 = reader(g2)
    first = r2.latest(fall, TZ, 3)
    assert asked(g2) == [("2027-11-06T04:00:00Z", "2027-11-10T05:00:00Z")]
    assert r2.latest(fall + timedelta(minutes=14), TZ, 3) == first and first[0]


def test_the_days_an_answer_stands_for_are_days_at_home_through_the_23_hour_day():
    # Asked at 11:50 PM on March 13 for three days and one more: March 13 to 16. Nothing here is old enough to be stale.
    late, jobs = datetime(2027, 3, 14, 4, 50, tzinfo=timezone.utc), []
    r = WorkBusy(Google(answer={"busy": [{"start": "2027-03-14T15:00:00Z", "end": "2027-03-14T16:00:00Z"}]}),
                 lambda: KEY, lambda: SETTINGS, spawn=jobs.append)
    r.latest(late, TZ, 3)
    jobs.pop()()
    held = r.latest(late + timedelta(seconds=1), TZ, 3)
    assert held[0] and r._held[2] == (date(2027, 3, 13), date(2027, 3, 16))
    for minutes in (10, 12):                              # 12:00 and 12:02 AM on the 14th: its three days are 14 to 16
        assert r.latest(late + timedelta(minutes=minutes), TZ, 3) == held and jobs == []
    # Four days from the 14th end on the 17th, a day it wasn't asked for: unread at once, and asked at once.
    assert r.latest(late + timedelta(minutes=13), TZ, 4) == (None, []) and len(jobs) == 1
    jobs.pop()()
    assert r._held[2] == (date(2027, 3, 14), date(2027, 3, 18))
    assert asked(r.transport)[-1] == ("2027-03-14T05:00:00Z", "2027-03-19T04:00:00Z")     # five days, one of 23 hours


def test_in_the_sync_work_counts_as_read_only_when_the_answer_covers_the_pages_own_first_and_last_days(world):
    """A night passes between the answer and the message: the answer was asked for yesterday's days, the page lists
    today's. The sender asks the reader with the same now and day count it builds the page from, so the reader's own
    check is against the page's window; this pins that from the message's `from` and `to`."""
    world.sent = []
    world.e.site = site_days.SiteDays(world.e, lambda body: world.sent.append(json.loads(json.dumps(body))), spawn=lambda job: job())
    home = ZoneInfo(world.e.tz)
    night = (world.clock().astimezone(home) + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    g = Google(answer={"busy": [{"start": moment(night + timedelta(hours=34)), "end": moment(night + timedelta(hours=35))}]})
    r = world.e.site.work = reader(g)
    activate(world)
    while world.clock() < night - timedelta(minutes=10):                      # answers through the evening
        tick(world, 300)
    before, g.down = world.sent[-1], True
    while world.clock() < night + timedelta(minutes=10):                      # and none over midnight
        tick(world, 60)
    after = world.sent[-1]
    days = lambda b: (date.fromisoformat(b["from"]), date.fromisoformat(b["to"]))   # noqa: E731
    assert days(after)[0] == days(before)[0] + timedelta(days=1) and after["read"]["work"] and after["work"]
    first, last = r._held[2]
    assert first <= days(after)[0] and days(after)[1] <= last                 # yesterday's answer covers today's page
    # The same answer, had it been asked for a day less: the page's last day is outside it, so work isn't read.
    r._held, r._asked = (*r._held[:2], (first, days(after)[1] - timedelta(days=1))), None
    world.clock.advance(seconds=60)
    world.e.tick()
    assert world.sent[-1] is not after and world.sent[-1]["read"]["work"] is None and world.sent[-1]["work"] == []
    assert days(world.sent[-1]) == days(after)


def test_a_clock_set_back_while_an_ask_is_out_never_gives_it_up():
    jobs = []
    r = WorkBusy(Google(), lambda: KEY, lambda: SETTINGS, spawn=jobs.append)
    r.latest(NOW, TZ, 42)
    back = NOW - timedelta(minutes=10)
    r.latest(back, TZ, 42)
    assert len(jobs) == 1 and r._kind != "failed"                             # still out: not a failure, not asked twice
    r.latest(back + work_busy.DEAD - timedelta(seconds=1), TZ, 42)
    assert len(jobs) == 1 and r._kind != "failed"
    r.latest(back + work_busy.DEAD, TZ, 42)                                   # given up DEAD after the clock it has now
    assert r._kind == "failed"


def test_asks_that_never_come_back_are_failures_and_open_the_health_item():
    r = WorkBusy(Google(), lambda: KEY, lambda: SETTINGS, spawn=lambda job: None)     # every ask hangs
    t = NOW
    while t < NOW + timedelta(hours=2, minutes=30):
        r.latest(t, TZ, 42)
        t += timedelta(seconds=40)
    assert r.trouble(NOW + timedelta(hours=1)) is None and r.trouble(t) == "failed"


def test_a_failures_time_starts_again_when_its_kind_changes():
    g = Google(answer={"errors": [{"reason": "notFound"}]})
    r = reader(g)
    r.latest(NOW, TZ, 42)
    day = NOW + timedelta(hours=25)
    assert r.trouble(day) == "refused"
    g.down = True
    r.latest(day, TZ, 42)
    assert r.trouble(day + timedelta(minutes=5)) is None                      # five minutes of failing, not two hours
    assert r.trouble(day + timedelta(hours=2, minutes=1)) == "failed"


def test_a_stretch_that_cant_be_read_is_logged_once_for_its_kind(caplog, monkeypatch):
    monkeypatch.setattr(work_busy, "_unread", set())
    with caplog.at_level(logging.WARNING, logger="harness.work_busy"):
        for _ in range(3):
            build([], work=(READ, [["soon", "later"]]))
    said = [r.message for r in caplog.records if "couldn't be read" in r.message]
    assert len(said) == 1 and "soon" not in said[0]
    with caplog.at_level(logging.WARNING, logger="harness.work_busy"):
        build([], work=(READ, [["2027-01-06T15:00:00Z", "2027-01-06T16:00:00Z"]]))     # read whole once
        build([], work=(READ, [["soon", "later"]]))                                   # and it comes back: said again
    assert len([r for r in caplog.records if "couldn't be read" in r.message]) == 2


def test_in_the_sync_an_event_with_work_as_a_guest_is_not_the_match_whatever_the_case_and_the_health_words_follow_the_kind(world):
    world.sent = []
    world.e.site = site_days.SiteDays(world.e, lambda body: world.sent.append(json.loads(json.dumps(body))), spawn=lambda job: job())
    hours = [{"start": moment(at(TOMORROW, 10)), "end": moment(at(TOMORROW, 11))}]
    g = Google(answer={"busy": hours})
    world.e.site.work = reader(g, "work: Pat.Example@WORK.example\nhours: 08:00-18:00")
    # As Google gives it: guests are objects, and the address is written another way than in his settings.
    world.g.put(timed("review1", "Review", at(TOMORROW, 10), at(TOMORROW, 11),
                      attendees=[{"email": ADDRESS, "self": True}, {"email": "PAT.example@work.EXAMPLE"}]))
    activate(world)
    tick(world, 20, 6)
    assert [e["t"] for e in world.sent[-1]["events"]] == ["Review"]
    assert world.sent[-1]["work"] == [[moment(at(TOMORROW, 10)), moment(at(TOMORROW, 11))]] and "work_same" not in world.sent[-1]["read"]
    # A day refused, then failing: the item's words are the kind's that is going on.
    g.answer = {"errors": [{"reason": "notFound"}]}
    tick(world, 20, 16 * 3)
    world.clock.advance(hours=25)
    tick(world, 20, 3)
    first = store(world).health(site_days.WORK_HEALTH)
    assert first.detail == site_days.WORK_SAID["refused"]
    store(world).told(site_days.WORK_HEALTH)
    told = store(world).health(site_days.WORK_HEALTH).told_at
    g.down = True
    world.clock.advance(hours=24)
    tick(world, 20, 3)
    world.clock.advance(hours=3)
    tick(world, 20, 3)
    item = store(world).health(site_days.WORK_HEALTH)
    assert not item.cleared_at and item.detail == site_days.WORK_SAID["failed"]
    assert item.first_at == first.first_at                           # the same item, its words changed in place,
    assert item.told_at and item.told_at > told                      # and he was told again, for the new reason
    world.clock.advance(hours=3)
    tick(world, 20, 3)
    assert store(world).health(site_days.WORK_HEALTH).told_at == item.told_at    # once: the same reason is never told again
    # After a restart nothing is known of work yet: the item stays as it is, neither closed nor told again.
    world.e.site = site_days.SiteDays(world.e, lambda body: None, spawn=lambda job: job())
    world.e.site.work = reader(g, "work: Pat.Example@WORK.example\nhours: 08:00-18:00")
    assert world.e.site.work.going() is None
    tick(world, 20, 3)
    again = store(world).health(site_days.WORK_HEALTH)
    assert not again.cleared_at and again.told_at == item.told_at and again.first_at == first.first_at and again.detail == item.detail
    # With no work reader at all there is nothing to be ill: the item closes, and nothing breaks.
    world.e.site.work = None
    tick(world, 20, 3)
    gone = store(world).health(site_days.WORK_HEALTH)
    assert gone is None or gone.cleared_at                          # closed; forgotten once he was told it closed
