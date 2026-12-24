"""When work is busy, for his site (work_busy.py, 0.29.8): moments only, a token of its own, and never a free day
that Google didn't say was free. Every address here is invented. No network: a fake of Google's two addresses."""
import base64
import json
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs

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
    assert asked == {"timeMin": "2027-01-05T05:00:00Z", "timeMax": "2027-02-16T05:00:00Z", "items": [{"id": WORK.lower()}]}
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
    assert broken.latest(NOW, TZ, 42) == (None, []) and broken._going is False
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
    assert body["read"]["work"] == "2027-01-05T14:00:00Z"
