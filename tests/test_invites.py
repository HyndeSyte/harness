"""His Yes, Maybe or No to an invitation, from his site (invites.py), seen from the other side: whoever invited
him gets one mail for one tap, never two, and never one he didn't tap for. Google and the script in his account
(family-calendar/work-holds/Reply.gs) are fakes; the script's keeps its rules line for line. All names are invented."""
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from harness import invites, site_days
from harness.invites import ASK, DONE, MARK, signature, tap_id
from harness.net import HttpResponse, TransportError
from harness.site_days import _name, _span
from test_sync_engine import ADDRESS, TOMORROW, TZ, UTC, FakeGoogle, at, tick, timed, w  # noqa: F401

DEVICE = "a1" * 8
SAM = "sam@example.com"
SECRET = "a made-up secret of enough length"


class Google(FakeGoogle):
    """A patch merges private marks (null takes one off), and a series' unchanged day can be read by its id. `lose`: the
    next patches land or not ("landed", "lost") with no answer. `before`: run right before a patch is looked at."""

    def __init__(self):
        super().__init__()
        self.lose, self.before, self.patches = [], None, 0
        self.alone, self.mails, self.no = False, [], 0                                     # the App's own road: what went, or Google's no

    def _instance(self, eid):
        e = super()._instance(eid)
        if e is not None:
            master = self.events[e["recurringEventId"]]
            e.update({k: json.loads(json.dumps(master[k])) for k in ("attendees", "organizer", "creator") if k in master}, etag='"day"')
        return e

    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        eid = url.split("?")[0].rsplit("/", 1)[-1]
        if method == "GET" and eid != "events" and eid not in self.events and self._instance(eid):
            return HttpResponse(200, {}, json.dumps(self._instance(eid)).encode())
        old = self.events.get(eid) or self._instance(eid)
        if method != "PATCH" or not (old or {}).get("attendees"):       # the sync's own writes too
            return super().request(method, url, headers=headers, body=body, timeout=timeout)
        self.patches += 1
        if self.before:
            go, self.before = self.before, None
            go()
        how = self.lose.pop(0) if self.lose else ""
        if how == "lost":
            raise TransportError("timeout")
        data = json.loads(body)
        if self.alone:
            mine = data["attendees"]                                    # his own entry, whole but for the answer, and no other
            assert set(data) == {"attendees", "attendeesOmitted"} and data["attendeesOmitted"] and url.endswith("?sendUpdates=all")
            assert [{**a, "responseStatus": ""} for a in mine] == [{"email": ADDRESS, "self": True, "responseStatus": ""}]
            if self.no:
                return HttpResponse(self.no, {}, b"{}")
            data = {"attendees": answered(old, mine[0]["responseStatus"])["attendees"]}
            self.mails.append((eid, mine[0]["responseStatus"]))
            url = url.replace("=all", "=none")                          # the one write that mails; the fake below takes silent ones
        else:
            assert set(data) == {"extendedProperties"} and url.endswith("?sendUpdates=none")     # his answer isn't the App's to write
            data = {"extendedProperties": {"private": merged(old, data["extendedProperties"]["private"])}}
        r = super().request(method, url, headers=headers, body=json.dumps(data).encode(), timeout=timeout)
        if how == "landed":
            raise TransportError("timeout")
        return r


def merged(e, new):
    private = {**((e.get("extendedProperties") or {}).get("private") or {}), **new}
    return {k: v for k, v in private.items() if v is not None}


class Script:
    """Reply.gs, each minute: `mails` is what the organizer got. `between`: run after its read."""

    def __init__(self, world):
        self.w, self.g, self.seen, self.mails, self.between, self.wont = world, world.g, {}, [], None, ""

    def run(self):
        for eid in [i for i, e in self.g.live().items() if private(e).get(ASK) == "1"]:
            for _ in range(3):
                e = self.g.events[eid]
                if not private(e).get(MARK):
                    break
                m, now = json.loads(private(e)[MARK]), self.w.clock().timestamp() * 1000
                assert sorted(m) == ["answer", "at", "event", "id", "scope", "sig"] and len(m["id"]) == 32
                if m["event"] != eid or m["sig"] != signature(SECRET, m):
                    break                                               # not signed: left alone
                if self.between:
                    go, self.between = self.between, None
                    go()
                me = next(a for a in e["attendees"] if a.get("self"))
                want = invites.ANSWERS[m["answer"]]
                result = self.seen.get(m["id"]) or self.wont or (
                    "refused: late" if now - m["at"] > 600_000 or m["at"] - now > 120_000 else
                    "refused: series" if bool(e.get("recurrence")) != (m["scope"] == "all") else
                    "same" if me["responseStatus"] == want else "sent")
                if self.g.events[eid]["etag"] != e["etag"]:
                    continue                                            # If-Match: read again
                if result == "sent" and m["id"] not in self.seen:
                    self.mails.append((eid, m["answer"]))
                    e = answered(e, want)
                self.seen[m["id"]] = result
                self.g.edit(eid, attendees=e["attendees"], extendedProperties={"private": merged(
                    e, {ASK: None, MARK: None, DONE: json.dumps({"id": m["id"], "result": result})})})
                break


def private(e):
    return (e.get("extendedProperties") or {}).get("private") or {}


def answered(e, status):
    return {**e, "attendees": [{**a, "responseStatus": status} if a.get("self") else a for a in e["attendees"]]}


def invite(eid, title, start, **more):
    return timed(eid, title, start, start + timedelta(hours=1), organizer={"email": SAM, "displayName": "Sam Lee"}, creator={"email": SAM}, attendees=[
        {"email": SAM, "organizer": True, "responseStatus": "accepted"},
        {"email": ADDRESS, "self": True, "responseStatus": "needsAction"},
        {"email": "kim@example.com", "responseStatus": "tentative"}], **more)


@pytest.fixture
def site(w, monkeypatch):  # noqa: F811
    g = Google()
    w.g = w.gc.transport = g
    w.sent, w.road = [], "script"
    w.e.invites = invites.Invites(w.e, lambda: w.road, lambda: SECRET)
    w.e.site = site_days.SiteDays(w.e, lambda b: w.sent.append(json.loads(json.dumps(b))), spawn=lambda job: job(),
                                  invites=w.e.invites)
    w.script = Script(w)
    g.put(invite("dinner1", "Team dinner", at(TOMORROW, 18)))
    g.put(invite("weekly1", "Weekly", at(TOMORROW, 9), recurrence=["RRULE:FREQ=DAILY;COUNT=3"]))
    tick(w, 60, 4)
    return w


def shown(w, title="Team dinner"):
    return [e for e in w.sent[-1]["events"] if e["t"] == title]


def tapped(w, answer, scope="one", event=None, device=DEVICE):
    e = event or shown(w)[0]
    now = w.clock()
    return SimpleNamespace(bound=True, device=device, at=now, nonce=tap_id(device, now, e["k"], e["s"], scope, answer))


def tap(w, answer, scope="one", event=None):
    return w.e.invites.take(tapped(w, answer, scope, event))


def his(w, eid="dinner1"):
    return next(a["responseStatus"] for a in w.g.events[eid]["attendees"] if a.get("self"))


def st(w, title="Team dinner"):
    return [e["i"].get("st") for e in shown(w, title)]


def test_the_page_is_told_what_he_can_answer_and_no_address(site):
    w = site
    assert shown(w)[0]["i"] == {"a": "none", "o": "Sam Lee"}
    assert [e["i"] for e in shown(w, "Weekly")] == [{"a": "none", "o": "Sam Lee"}] * 3 and shown(w, "Weekly")[0]["r"]
    w.g.put({**invite("mine1", "Mine", at(TOMORROW, 11)), "organizer": {"email": ADDRESS, "self": True}})
    w.g.put({**invite("bare1", "Bare", at(TOMORROW, 12)), "organizer": {"email": SAM, "displayName": SAM}})
    tick(w, 60, 2)
    assert "i" not in shown(w, "Mine")[0] and shown(w, "Bare")[0]["i"] == {"a": "none"}
    assert "@" not in json.dumps(w.sent)
    w.road = ""
    tick(w, 60, 2)
    assert "i" not in shown(w)[0] and tap(w, "yes") is None


def test_the_id_is_the_one_the_page_makes():
    # The vector the page's own test uses too.
    when = datetime(2027, 1, 5, 14, 0, 0, 250000, tzinfo=timezone.utc)
    assert tap_id("0123456789abcdef", when, "ab" * 12, "2027-01-14T23:30:00Z", "one", "yes") == "8da945618a486e47a1ad3da96fc98052"


def test_one_tap_is_one_mail_and_it_went_only_once_it_is_read_back(site):
    w = site
    t = tapped(w, "yes")
    assert w.e.invites.take(t)[0] == "sending"
    mark = json.loads(private(w.g.events["dinner1"])[MARK])
    assert (mark["id"], mark["answer"], mark["scope"], mark["event"]) == (t.nonce, "yes", "one", "dinner1")
    tick(w, 20)
    assert st(w) == ["sending"] and his(w) == "needsAction"
    tick(w, 60, 3)
    assert st(w) == ["checking"]
    w.script.run()
    tick(w, 20)
    assert shown(w)[0]["i"] ["st"] == "sent" and shown(w)[0]["i"]["w"] == "yes"
    assert w.e.invites.take(t)[0] == "sending" and w.g.patches == 1     # the same message again: nothing new
    w.script.run()
    assert w.script.mails == [("dinner1", "yes")]
    assert [a["responseStatus"] for a in w.g.events["dinner1"]["attendees"]] == ["accepted", "accepted", "tentative"]
    tick(w, 3600, 26)
    assert "st" not in shown(w)[0]["i"] and shown(w)[0]["i"]["a"] == "yes"


def test_a_second_tap_is_refused_while_one_is_out_and_stays_refused(site):
    w = site
    tap(w, "yes")
    w.clock.advance(seconds=3)
    second = tapped(w, "no")
    assert w.e.invites.take(second)[0] == "refused"
    w.script.run()
    tick(w, 20)
    assert w.e.invites.take(second)[0] == "refused" and w.g.patches == 1     # he was told it wasn't taken
    assert tap(w, "yes")[0] == "same" and w.g.patches == 1
    w.clock.advance(seconds=3)
    assert tap(w, "no")[0] == "sending"                                 # a new tap: he changed his mind
    w.script.run()
    tick(w, 20)
    assert w.script.mails == [("dinner1", "yes"), ("dinner1", "no")]
    assert st(w) == ["sent"] and shown(w)[0]["i"]["w"] == "no"          # a No stays to say it went
    tick(w, 3600, 26)
    assert shown(w) == []


def test_a_tap_that_comes_after_a_newer_one_is_not_sent(site):
    w = site
    old = tapped(w, "yes")
    w.clock.advance(seconds=5)
    tap(w, "no")
    w.script.run()
    tick(w, 20)
    assert w.e.invites.take(old)[0] == "refused"
    assert w.script.mails == [("dinner1", "no")]


@pytest.mark.parametrize("how", ["landed", "lost"])
def test_no_answer_from_google_never_becomes_a_second_mark(site, how):
    w = site
    w.g.lose = [how]
    assert tap(w, "yes")[0] == "sending"
    w.clock.advance(seconds=1)
    assert tap(w, "yes")[0] == "refused" and w.g.patches == 1
    w.script.run()
    tick(w, 20)
    assert st(w) == ["sent" if how == "landed" else "sending"]
    tick(w, 60, 3)
    assert st(w) == ["sent" if how == "landed" else "checking"]         # not yet
    tick(w, 60, 3)
    assert st(w) == ["sent" if how == "landed" else "failed"]
    assert w.script.mails == ([("dinner1", "yes")] if how == "landed" else [])


def test_no_script_says_so_only_after_the_mark_is_off_and_then_nothing_can_go(site):
    w = site
    tap(w, "yes")
    tick(w, 60, 4)
    assert st(w) == ["checking"] and private(w.g.events["dinner1"]).get(MARK)
    w.g.fail["PATCH"] = 503                                             # the mark can't be taken off
    tick(w, 60, 5)
    assert st(w) == ["checking"]
    w.g.fail.clear()
    tick(w, 60, 2)
    assert not {ASK, MARK} & set(private(w.g.events["dinner1"]))
    assert (shown(w)[0]["i"]["st"], shown(w)[0]["i"]["why"], his(w)) == ("failed", "script", "needsAction")
    w.script.run()                                                      # it comes back: there is nothing for it
    assert w.script.mails == []
    assert tap(w, "yes")[0] == "sending"
    w.script.run()
    tick(w, 20)
    assert w.script.mails == [("dinner1", "yes")] and "why" not in shown(w)[0]["i"]


def test_the_script_and_the_app_at_the_same_moment(site):
    w = site
    # The App takes the mark off between the script's read and its write: the script's write fails, nothing goes.
    tap(w, "yes")
    w.clock.advance(minutes=4, seconds=50)
    w.script.between = lambda: w.g.edit("dinner1", extendedProperties={"private": {}})
    w.script.run()
    assert w.script.mails == []
    tick(w, 60, 5)
    assert st(w) == ["failed"]
    # The script answers right before the App's own write: that one fails, and the answer is read as it stands.
    tap(w, "yes")
    w.clock.advance(minutes=6)
    w.g.before = w.script.run
    tick(w, 20)
    tick(w, 20)
    assert st(w) == ["sent"] and w.script.mails == [("dinner1", "yes")]


def test_it_never_says_how_it_went_without_reading_it(site):
    w = site
    tap(w, "yes")
    w.g.fail["GET"] = 500
    tick(w, 60, 30)
    assert w.e.invites._rows()["dinner1"]["state"] == "out"
    w.g.fail.clear()
    w.g.edit("dinner1", extendedProperties={"private": {}})
    tick(w, 60, 2)
    assert st(w) == ["failed"]


def test_an_answer_that_went_before_the_event_changed_is_not_called_failed(site):
    w = site
    tap(w, "yes")
    w.script.run()
    e = answered(w.g.events["dinner1"], "needsAction")                  # the organizer moved it, and Google asks again
    w.g.edit("dinner1", attendees=e["attendees"])
    tick(w, 60, 14)
    assert st(w) == ["changed"] and len(w.script.mails) == 1


def test_a_restart_in_the_middle_never_marks_twice(site, monkeypatch):
    w = site
    t = tapped(w, "yes")

    def dies(*a, **k):
        raise SystemExit
    monkeypatch.setattr(w.gc, "change", dies)
    with pytest.raises(SystemExit):
        w.e.invites.take(t)
    monkeypatch.undo()
    w.e.invites = w.e.site.invites = invites.Invites(w.e, lambda: "script", lambda: SECRET)
    assert w.e.invites.take(t)[0] == "sending" and w.g.patches == 0
    tick(w, 60, 14)
    assert st(w) == ["failed"] and w.g.patches == 0


def test_only_what_he_was_shown_can_be_answered(site):
    w = site
    e = shown(w)[0]
    good = tapped(w, "yes")
    for other in (SimpleNamespace(bound=True, device="b2" * 8, at=good.at, nonce=good.nonce),
                  SimpleNamespace(bound=True, device=DEVICE, at=good.at + timedelta(seconds=1), nonce=good.nonce),
                  SimpleNamespace(bound=True, device=DEVICE, at=good.at, nonce="0" * 32),
                  tapped(w, "yes", scope="all"), tapped(w, "yes", event={**e, "s": "2026-12-12T01:00:00Z"})):
        assert w.e.invites.take(other) is None
    w.g.edit("dinner1", **{x: timed("x", "x", at(TOMORROW, 20), at(TOMORROW, 21))[x] for x in ("start", "end")})
    assert w.e.invites.take(good)[0] == "refused"                       # moved since, and the sync hasn't seen it yet
    assert w.g.patches == 0


def test_a_device_taken_away_and_a_stopped_app_write_nothing(site):
    w = site
    assert w.e.invites.take(tapped(w, "yes"), lambda: "that device was removed") == (
        "refused", "That answer wasn't sent: that device was removed.")
    w.clock.advance(seconds=1)
    w.ledger.set_meta("paused", "1")
    assert tap(w, "yes")[0] == "refused"
    assert w.g.patches == 0 and w.e.invites._rows() == {}


def test_google_saying_no_is_said_at_once_and_an_edit_in_between_is_read_again(site):
    w = site
    w.g.fail["PATCH"] = 403
    assert tap(w, "yes")[0] == "error"
    tick(w, 20)
    assert (st(w), shown(w)[0]["i"]["why"]) == (["failed"], "calendar")
    w.g.fail.clear()
    w.g.before = lambda: w.g.edit("dinner1", location="12 Elm Street")
    assert tap(w, "yes")[0] == "sending" and w.g.events["dinner1"]["location"] == "12 Elm Street"
    w.script.run()
    assert len(w.script.mails) == 1


def test_a_mark_no_one_has_a_record_of(site):
    w = site
    stray = {"id": "f" * 32, "answer": "no", "at": w.clock().timestamp() * 1000, "scope": "one", "event": "dinner1"}
    w.g.edit("dinner1", extendedProperties={"private": {ASK: "1", MARK: json.dumps({**stray, "sig": "0" * 64})}})
    w.script.run()                                                      # not signed with the secret: left alone
    assert tap(w, "yes")[0] == "refused"
    w.clock.advance(minutes=14)
    assert tap(w, "yes")[0] == "sending"                                # too old to be acted on: written over
    w.script.run()
    assert w.script.mails == [("dinner1", "yes")]


def test_this_one_answers_one_day_and_every_one_the_series(site):
    w = site
    day = shown(w, "Weekly")[1]
    assert tap(w, "yes", event=day)[0] == "sending"
    tick(w, 20)
    assert st(w, "Weekly") == ["wait", "sending", "wait"]
    assert tap(w, "no", "all", event=shown(w, "Weekly")[0])[0] == "refused"
    w.script.run()
    tick(w, 60, 2)
    assert [e["i"]["a"] for e in shown(w, "Weekly")] == ["none", "yes", "none"]
    assert w.script.mails[-1][0].startswith("weekly1_") and his(w, "weekly1") == "needsAction"
    assert tap(w, "maybe", "all", event=shown(w, "Weekly")[2])[0] == "sending"
    w.script.run()
    tick(w, 60, 2)
    assert w.script.mails[1:] == [("weekly1", "maybe")] and his(w, "weekly1") == "tentative"
    assert set(st(w, "Weekly")) == {"sent"}


def test_one_day_of_someones_series_has_only_that_day_to_answer(site):
    w = site
    e = invite("other1_20261212T150000Z", "Guest day", at(TOMORROW + timedelta(days=1), 9))
    w.g.put({**e, "recurringEventId": "other1", "originalStartTime": e["start"]})
    tick(w, 60, 2)
    day = shown(w, "Guest day")[0]
    assert day["i"]["one"] is True
    assert tap(w, "yes", "all", event=day)[0] == "refused"
    w.clock.advance(seconds=1)
    assert tap(w, "yes", event=day)[0] == "sending"


def test_no_title_or_name_in_the_log_or_the_words(site, caplog):
    w = site
    words = [tap(w, "yes")[1], tap(w, "no")[1]]
    tick(w, 60, 15)
    text = " ".join(words) + caplog.text + json.dumps([dict(r) for r in w.ledger.db.execute("SELECT * FROM events")])
    assert "Team dinner" not in text and "Sam" not in text and SAM not in text


def test_an_all_day_invitation_and_one_called_off_while_its_answer_is_out(site):
    w = site
    day = invite("fair1", "Fair", at(TOMORROW, 9))
    day.update(start={"date": TOMORROW.isoformat()}, end={"date": (TOMORROW + timedelta(days=1)).isoformat()})
    w.g.put(day)
    tick(w, 60, 2)
    assert tap(w, "maybe", event=shown(w, "Fair")[0])[0] == "sending"
    w.script.run()
    tick(w, 20)
    assert st(w, "Fair") == ["sent"]
    tap(w, "yes")
    whole = json.loads(json.dumps(w.g.events["dinner1"]))
    w.g.edit("dinner1", status="cancelled")
    tick(w, 60, 2)
    assert shown(w) == [] and w.e.invites._rows()["dinner1"]["state"] == "gone"
    w.g.edit("dinner1", status="confirmed", extendedProperties={"private": {}}, attendees=whole["attendees"])
    tick(w, 60, 2)
    assert "st" not in shown(w)[0]["i"]                                 # it's back: nothing is said of the old tap
    w.script.run()
    assert w.script.mails == [("fair1", "maybe")]


def test_a_tap_taken_while_an_old_one_is_cleared_away_keeps_its_record(site, monkeypatch):
    w = site
    tap(w, "yes")
    w.script.run()
    tick(w, 20)
    w.clock.advance(hours=25)
    rows = w.e.invites._rows()
    w.clock.advance(seconds=1)
    assert tap(w, "no")[0] == "sending"
    with monkeypatch.context() as m:
        m.setattr(w.e.invites, "_rows", lambda: rows)                   # read right before that tap
        w.e.invites._looked = None
        w.e.invites.look(w.clock())
    assert w.e.invites._rows()["dinner1"]["state"] == "out"
    w.clock.advance(seconds=1)
    assert tap(w, "maybe")[0] == "refused"


def test_a_meeting_moved_between_the_read_and_the_mark_is_not_answered(site):
    w = site
    moved = timed("x", "x", at(TOMORROW, 20), at(TOMORROW, 21))
    w.g.before = lambda: w.g.edit("dinner1", start=moved["start"], end=moved["end"])
    assert tap(w, "yes")[0] == "refused"                                # he said yes to six, not to eight
    w.script.run()
    assert w.script.mails == [] and not private(w.g.events["dinner1"]).get(MARK)


def test_what_the_script_would_not_send_is_said_at_once(site):
    w = site
    w.script.wont = "refused: too many today"
    tap(w, "yes")
    w.script.run()
    tick(w, 20)
    assert (st(w), shown(w)[0]["i"]["why"]) == (["failed"], "script")
    w.script.wont = "failed"                                            # Google turned its write down: worth another tap
    tap(w, "yes")
    w.script.run()
    tick(w, 20)
    assert st(w) == ["failed"] and "why" not in shown(w)[0]["i"] and w.script.mails == []


def test_a_wrong_clock_here_never_makes_a_failed_answer_go_later(site):
    w = site
    tap(w, "yes")
    w.clock.advance(minutes=30)                                         # jumps ahead right after the mark
    tick(w, 20, 2)
    w.clock.advance(minutes=-31)
    w.script.run()
    assert st(w) == ["failed"] and w.script.mails == [] and his(w) == "needsAction"


@pytest.mark.parametrize("made", [{"creator": {"email": "app@made-up.iam.gserviceaccount.com"}}, {"creator": {}}, {"privateCopy": True}])
def test_an_invitation_a_program_put_there_has_no_buttons(site, made):
    w = site
    w.g.put({**invite("fake1", "Fake", at(TOMORROW, 11)), **made})
    tick(w, 60, 2)
    assert "i" not in shown(w, "Fake")[0]


def test_the_secret_is_made_once_and_kept_to_itself(tmp_path, caplog):
    one = invites.secret(str(tmp_path))
    assert len(one) == 64 and invites.secret(str(tmp_path)) == one and one not in caplog.text
    assert [p.name for p in tmp_path.iterdir()] == ["invite-secret"]
    (tmp_path / "invite-secret").write_text("half")
    assert len(invites.secret(str(tmp_path))) == 64
    assert invites.secret(str(tmp_path / "no" / "such")) == ""
    off = invites.Invites(SimpleNamespace(ledger=None, google=None), lambda: "script", lambda: "")
    assert not off.on()


def test_the_signature_is_the_one_the_script_makes():
    # The script's own test has the same example (work-holds/reply.test.js).
    mark = {"id": "7".zfill(32), "answer": "yes", "at": 1799074800250, "scope": "one", "event": "dinner1"}
    assert signature("x" * 32, mark) == "271a2212979cd4c735cadeec9332a657c13a0ca94826aecd685b4b601a4b4af3"


@pytest.fixture
def alone(site):
    site.road, site.g.alone = "app", True
    return site


def test_the_app_alone_one_tap_is_one_mail_and_no_mark(alone):
    w = alone
    assert tap(w, "yes")[0] == "sending" and tap(w, "no", "all", shown(w, "Weekly")[1])[0] == "sending"
    tick(w, 20)
    assert (st(w), his(w)) == (["sent"], "accepted") and w.g.mails == [("dinner1", "accepted"), ("weekly1", "declined")]
    assert not any(private(e) for e in w.g.live().values() if e["id"] in ("dinner1", "weekly1"))
    assert tap(w, "yes")[0] == "same" and len(w.g.mails) == 2


@pytest.mark.parametrize("how, mails, says", [("landed", 1, "sent"), ("lost", 0, "failed")])
def test_the_app_alone_never_asks_google_twice(alone, how, mails, says):
    w = alone
    w.g.lose = [how]
    assert tap(w, "yes")[0] == "sending"
    tick(w, 60, 7)
    assert (st(w), len(w.g.mails), w.g.patches) == ([says], mails, 1)


def test_the_app_alone_when_google_says_no(alone):
    w = alone
    w.g.no = 403
    assert tap(w, "yes") == invites.NOT_WRITTEN
    tick(w, 20)
    assert (st(w), his(w), w.g.mails) == (["failed"], "needsAction", [])


def test_no_more_than_a_days_worth(site):
    w = site
    with w.e.ledger.tx() as db:
        for i in range(invites.A_DAY):
            w.e.ledger.set_meta(f"invite_tap:{i:032x}", f"{w.clock().isoformat()} sending x", db)
    assert tap(w, "yes") == invites.FULL and w.g.patches == 0
    w.clock.advance(hours=25)
    tick(w, 60, 2)
    assert tap(w, "yes")[0] == "sending"


def test_who_answers_is_decided_in_one_place(ledger, tmp_path):
    def road(option):
        (tmp_path / "options.json").write_text(json.dumps({"invitations": option}))
        return invites.road(str(tmp_path), ledger)
    assert [road(o) for o in ("auto", "script", "off", None)] == ["", "script", "", ""]
    ledger.set_meta(invites.PROOF, "yes")                                # the live test passed
    assert [road(o) for o in ("auto", "script", "off")] == ["app", "app", ""]
    ledger.set_meta(invites.PROOF, "no")
    assert [road(o) for o in ("auto", "script")] == ["", "script"]


def test_an_invitation_that_names_no_maker_needs_the_apps_own_road(alone):
    w = alone
    w.g.edit("dinner1", creator={})
    tick(w, 60, 4)
    assert "i" in shown(w)[0] and tap(w, "yes")[0] == "sending"
    w.road = "script"
    tick(w, 60, 20)
    assert "i" not in shown(w)[0]
