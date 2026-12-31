"""His Yes, Maybe or No to an invitation, from his site (invites.py), seen from the other side: whoever invited
him gets one mail for one tap, never two, and never one he didn't tap for. Google is a fake that mails whoever invited
him when his answer changes. All names are invented."""
import hashlib
import json
import re
import secrets
import sys
from datetime import timedelta, timezone
from types import SimpleNamespace
from urllib.parse import quote

import pytest

from harness import caldav, google_cal, handover, invites, site_days, site_taps
from harness.net import HttpResponse, TransportError
from harness.sync_model import PERSONAL
from harness.vault import Vault
from test_site_words import Device
from test_sync_engine import (ADDRESS, APP_PASSWORD, APPLE_ID, FAMILY_URL, KEY, START, TOKEN, TOMORROW, TZ, UTC,  # noqa: F401
                              FakeGoogle, FlakyICloud, at, tick, timed, w)

SAM, DEV = "sam@example.com", Device(0x1D0C5)


class Google(FakeGoogle):
    """A series' unchanged day can be read by its id. `mails`: what whoever invited him got. `lose`: the next patches land
    or not ("landed", "lost") with no answer. `before`: run right before a patch is looked at. `no`: Google's refusal."""

    def __init__(self):
        super().__init__()
        self.lose, self.before, self.patches = [], None, 0
        self.mails, self.no = [], 0

    def _instance(self, eid):
        e = super()._instance(eid)
        if e is not None:
            master = self.events[e["recurringEventId"]]
            e.update({k: json.loads(json.dumps(master[k])) for k in ("attendees", "organizer", "creator", "location") if k in master}, etag='"day"')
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
        mine = data["attendees"]                                        # his own entry, whole but for the answer, and no other
        assert set(data) == {"attendees", "attendeesOmitted"} and data["attendeesOmitted"] and url.endswith("?sendUpdates=all")
        assert [{**a, "responseStatus": ""} for a in mine] == [{"email": ADDRESS, "self": True, "responseStatus": ""}]
        if self.no:
            return HttpResponse(self.no, {}, b"{}")
        data = {"attendees": answered(old, mine[0]["responseStatus"])["attendees"]}
        url = url.replace("=all", "=none")                              # the one write that mails; the fake below takes silent ones
        r = super().request(method, url, headers=headers, body=json.dumps(data).encode(), timeout=timeout)
        if r.status == 200:
            self.mails.append((eid, mine[0]["responseStatus"]))
        if how == "landed":
            raise TransportError("timeout")
        return r


def answered(e, status):
    return {**e, "attendees": [{**a, "responseStatus": status} if a.get("self") else a for a in e["attendees"]]}


def invite(eid, title, start, **more):
    return timed(eid, title, start, start + timedelta(hours=1), organizer={"email": SAM, "displayName": "Sam Lee"}, creator={"email": SAM}, attendees=[
        {"email": SAM, "organizer": True, "responseStatus": "accepted"},
        {"email": ADDRESS, "self": True, "responseStatus": "needsAction"},
        {"email": "kim@example.com", "responseStatus": "tentative"}], **more)


class Door:
    """The App's side of a tap (site_taps.py) with his device added and cleared: `counts` is whether it still is right
    before the write. `into`: the invitations it leads to."""

    def __init__(self, w, into):
        self.w, self.counts, self.n = w, True, 0
        devices = SimpleNamespace(cleared=lambda tap, changes: not changes, is_off=lambda device: False,
                                  stands=lambda device, key, changes: not changes and self.counts)
        self.taps = site_taps.Taps(w.ledger, lambda: devices)
        self.taps.kinds["invitation"] = into

    def take(self, proof):
        self.n += 1
        got = self.taps.handle(f"{id(self)}{self.n}", lambda copy: proof)
        return got.word, got.him


def words(got):
    return got.word, got.him


def anew(w):
    """The App started again."""
    w.e.invites = w.e.site.invites = invites.Invites(w.e, lambda: w.on, w.vault.mark)
    w.door = Door(w, w.e.invites)


@pytest.fixture
def site(w, monkeypatch, tmp_path):  # noqa: F811
    g = Google()
    w.g = w.gc.transport = g
    w.sent, w.on, w.vault = [], True, Vault(str(tmp_path / "secrets.json"))
    w.e.invites = invites.Invites(w.e, lambda: w.on, w.vault.mark)
    w.door = Door(w, w.e.invites)
    w.e.site = site_days.SiteDays(w.e, lambda b: w.sent.append(json.loads(json.dumps(b))), spawn=lambda job: job(),
                                  invites=w.e.invites)
    g.put(invite("dinner1", "Team dinner", at(TOMORROW, 18)))
    g.put(invite("weekly1", "Weekly", at(TOMORROW, 9), recurrence=["RRULE:FREQ=DAILY;COUNT=3"]))
    tick(w, 60, 4)
    return w


def shown(w, title="Team dinner"):
    return [e for e in w.sent[-1]["events"] if e["t"] == title]


def page(e, scope="one"):
    """What the page puts together from an event of the days it holds (surface/shared/invite.ts): the id and the strings."""
    whole = bool(e.get("r")) and not e["i"].get("one")
    return f"{e['k']}-{scope}", [e["t"], e["s"], e["e"], e.get("p", ""), e["i"].get("o", ""),
                                 *([{"one": "This one", "all": "Every one"}[scope]] if whole else []), "Answers: Yes / Maybe / No",
                                 e["i"]["f"], *([e["i"].get("q", "")] if scope == "all" else [])]


def told(e):
    """What the page is told of an invitation, but its two marks, which nobody reads."""
    marks = {k: v for k, v in e["i"].items() if k in ("f", "q")}
    assert marks and all(re.fullmatch("[0-9a-f]{24}", v) for v in marks.values()) and ("q" in marks) == (bool(e.get("r")) and "one" not in e["i"])
    return {k: v for k, v in e["i"].items() if k not in marks}


def tapped(w, answer, scope="one", event=None, dev=DEV, **over):
    """A tap as his device signs it, now."""
    ident, strings = page(event or shown(w)[0], scope)
    t = {"v": 1, "purpose": "heycain-tap", "device": dev.id, "nonce": secrets.token_hex(16), "kind": "invitation", "id": ident,
         "at": w.clock().astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "000Z", "answer": answer,
         "shown": site_taps.digest(strings), **over}
    return {"tap": t, "sig": dev.sign(json.dumps(t, sort_keys=True, separators=(",", ":")).encode()), "key": dev.key,
            "label": "Chrome on Windows", "added": True}


def tap(w, answer, scope="one", event=None):
    return w.door.take(tapped(w, answer, scope, event))


def his(w, eid="dinner1"):
    return next(a["responseStatus"] for a in w.g.events[eid]["attendees"] if a.get("self"))


def st(w, title="Team dinner"):
    return [e["i"].get("st") for e in shown(w, title)]


def test_the_page_is_told_what_he_can_answer_and_no_address(site):
    w = site
    old = shown(w)[0]
    assert told(old) == {"a": "none", "o": "Sam Lee"}
    assert [told(e) for e in shown(w, "Weekly")] == [{"a": "none", "o": "Sam Lee"}] * 3 and shown(w, "Weekly")[0]["r"]
    w.g.put({**invite("mine1", "Mine", at(TOMORROW, 11)), "organizer": {"email": ADDRESS, "self": True}})
    w.g.put({**invite("bare1", "Bare", at(TOMORROW, 12)), "organizer": {"email": SAM, "displayName": SAM}})
    tick(w, 60, 2)
    assert "i" not in shown(w, "Mine")[0] and told(shown(w, "Bare")[0]) == {"a": "none"}
    assert "@" not in json.dumps(w.sent)
    w.on = False
    tick(w, 60, 2)
    assert "i" not in shown(w)[0] and tap(w, "yes", event=old) == ("nothing", site_taps.NO_THING)


def test_the_strings_are_the_ones_the_page_makes(site):
    # The example the page's own test uses too (surface/shared/invite.test.ts).
    got = invites.strings("Team dinner", "2027-01-14T23:30:00Z", "2027-01-15T01:00:00Z", "", "Sam Lee", "a" * 24, "b" * 24, "all", True)
    assert got == ("Team dinner", "2027-01-14T23:30:00Z", "2027-01-15T01:00:00Z", "", "Sam Lee", "Every one", "Answers: Yes / Maybe / No", "a" * 24, "b" * 24)
    assert site_taps.digest(got) == "13c0cb64b68f7cc2f7a6496af11fd17141c5b0d8010ab9c897907e73e6018e41"
    w = site
    w.g.edit("dinner1", location="12 Elm Street")
    tick(w, 60, 2)
    for e in w.sent[-1]["events"]:                                      # and for each invitation his page has
        for scope in ("one", "all") if e.get("r") else ("one",):
            ident, strings = page(e, scope)
            assert w.e.invites.find(ident) == site_taps.Offer(tuple(strings), frozenset({"yes", "maybe", "no"}))


def test_one_tap_is_one_mail_and_it_went_only_once_it_is_read_back(site):
    w = site
    t = tapped(w, "yes")
    w.g.before = lambda: w.g.fail.update(GET=500)
    assert w.door.take(t) == words(invites.GOING) and his(w) == "accepted"
    tick(w, 20)
    assert w.e.invites._rows()["dinner1"]["state"] == "out"             # not read yet: nothing is said of it
    w.g.fail.clear()
    tick(w, 60, 2)
    assert told(shown(w)[0]) == {"a": "yes", "o": "Sam Lee", "st": "sent", "w": "yes"}
    assert w.door.take(t)[0] == "sending" and w.g.patches == 1          # the same tap again: nothing new
    assert w.g.mails == [("dinner1", "accepted")]
    assert [a["responseStatus"] for a in w.g.events["dinner1"]["attendees"]] == ["accepted", "accepted", "tentative"]
    tick(w, 3600, 26)
    assert "st" not in shown(w)[0]["i"] and shown(w)[0]["i"]["a"] == "yes"


def test_a_second_tap_is_refused_while_one_is_out_and_stays_refused(site):
    w = site
    tap(w, "yes")
    w.clock.advance(seconds=3)
    second = tapped(w, "no")
    assert w.door.take(second) == words(invites.BUSY)
    tick(w, 20)
    assert w.door.take(second) == words(invites.BUSY) and w.g.patches == 1       # he was told it wasn't taken
    assert tap(w, "yes") == words(invites.ALREADY) and w.g.patches == 1
    w.clock.advance(seconds=3)
    assert tap(w, "no")[0] == "sending"                                 # a new tap: he changed his mind
    tick(w, 20)
    assert w.g.mails == [("dinner1", "accepted"), ("dinner1", "declined")]
    assert st(w) == ["sent"] and shown(w)[0]["i"]["w"] == "no"          # a No stays to say it went
    tick(w, 3600, 26)
    assert shown(w) == []


def test_a_tap_that_comes_after_a_newer_one_is_not_sent(site):
    w = site
    old = tapped(w, "yes")
    w.clock.advance(seconds=5)
    tap(w, "no")
    tick(w, 20)
    assert w.door.take(old) == words(invites.OLDER) and w.g.mails == [("dinner1", "declined")]


@pytest.mark.parametrize("how, mails, says", [("landed", 1, "sent"), ("lost", 0, "unsure")])
def test_no_answer_from_google_never_becomes_a_second_write(site, how, mails, says):
    w = site
    w.g.lose = [how]
    assert tap(w, "yes")[0] == "sending"
    w.clock.advance(seconds=1)
    assert tap(w, "yes") == words(invites.BUSY)
    tick(w, 60, 3)
    assert st(w) == ["sent" if how == "landed" else "checking"]
    tick(w, 60, 4)
    assert (st(w), len(w.g.mails), w.g.patches) == ([says], mails, 1)


def test_it_never_says_how_it_went_without_reading_it(site):
    w = site
    w.g.lose = ["lost"]
    tap(w, "yes")
    w.g.fail["GET"] = 500
    tick(w, 60, 30)
    assert w.e.invites._rows()["dinner1"]["state"] == "out"
    w.g.fail.clear()
    tick(w, 60, 2)
    assert st(w) == ["unsure"]


def test_one_never_read_back_isnt_confirmed_after_an_hour_and_stops_no_other_tap(site):
    w = site
    tap(w, "yes")
    look, w.gc.look = w.gc.look, lambda *a: ("unknown", None)
    tick(w, 60, 58)
    assert st(w) == ["checking"]
    tick(w, 60, 4)
    assert st(w) == ["unsure"]
    w.gc.look = look
    assert tap(w, "no")[0] == "sending"


def test_one_row_that_cant_be_looked_at_stops_no_other(site):
    w = site
    w.ledger.set_meta("invite:aaa", json.dumps({"id": "x", "k": "x", "scope": "one", "answer": "yes", "at": "never", "state": "out"}))
    tap(w, "yes")
    w.e.invites._looked = None
    w.e.invites.look(w.clock())
    assert w.e.invites._rows()["dinner1"]["state"] == "sent"


def test_a_restart_in_the_middle_never_writes_twice(site, monkeypatch):
    w = site
    t = tapped(w, "yes")

    def dies(*a, **k):
        raise SystemExit
    monkeypatch.setattr(w.gc, "answer", dies)
    with pytest.raises(SystemExit):
        w.door.take(t)
    monkeypatch.undo()
    anew(w)
    assert w.door.take(t)[0] == "sending" and w.g.patches == 0
    tick(w, 60, 7)
    assert st(w) == ["unsure"] and w.g.patches == 0


def test_only_what_he_was_shown_can_be_answered(site):
    w = site
    e = shown(w)[0]
    good = tapped(w, "yes")
    for other in (tapped(w, "yes", event={**e, "k": "0" * 24}), tapped(w, "yes", scope="all"), tapped(w, "yes", id=e["k"]),
                  tapped(w, "yes", event={**e, "s": "2026-12-12T01:00:00Z"}), tapped(w, "yes", event={**e, "t": "Another title"}),
                  tapped(w, "yes", event={**e, "i": {**e["i"], "o": "Kim"}}), tapped(w, "accepted")):
        assert w.door.take(other) == ("nothing", site_taps.NO_THING)
    w.g.edit("dinner1", **{x: timed("x", "x", at(TOMORROW, 20), at(TOMORROW, 21))[x] for x in ("start", "end")})
    assert w.door.take(good) == words(invites.CHANGED)                  # moved since, and the sync hasn't seen it yet
    assert w.g.patches == 0


def test_a_device_taken_away_and_a_stopped_app_write_nothing(site):
    w = site
    w.door.counts = False
    assert tap(w, "yes") == ("refused", "That answer wasn't sent: the device it came from no longer counts.")
    w.door.counts = True
    w.ledger.set_meta("paused", "1")
    assert tap(w, "yes") == words(invites.STOPPED)
    assert w.g.patches == 0 and w.e.invites._rows() == {}


def test_google_saying_no_is_said_at_once_and_an_edit_in_between_is_read_again(site):
    w = site
    w.g.no = 403
    assert tap(w, "yes") == words(invites.NOT_WRITTEN)
    tick(w, 20)
    assert (st(w), shown(w)[0]["i"]["why"], his(w), w.g.mails) == (["failed"], "calendar", "needsAction", [])
    w.g.no = 0
    w.g.before = lambda: w.g.edit("dinner1", description="Bring a chair")     # nothing his page shows
    assert tap(w, "yes")[0] == "sending" and w.g.events["dinner1"]["description"] == "Bring a chair"
    assert len(w.g.mails) == 1


CHANGES = {"start": lambda: {"start": timed("x", "x", at(TOMORROW, 17), at(TOMORROW, 18))["start"]},
           "end": lambda: {"end": timed("x", "x", at(TOMORROW, 17), at(TOMORROW, 22))["end"]},
           "title": lambda: {"summary": "Something else"}, "place": lambda: {"location": "12 Elm Street"},
           "sender": lambda: {"organizer": {"email": "kim@example.com", "displayName": "Kim Park"}},
           "sender of the same name": lambda: {"organizer": {"email": "other@example.com", "displayName": "Sam Lee"}}}


@pytest.mark.parametrize("when", ["before his tap", "between the read and the write"])
@pytest.mark.parametrize("what", CHANGES)
def test_an_event_changed_since_his_page_was_made_is_not_answered(site, what, when):
    w = site
    t, change = tapped(w, "yes"), lambda: w.g.edit("dinner1", **CHANGES[what]())
    if when.startswith("before"):
        change()                                                        # the sync hasn't read it yet
    else:
        w.g.before = change
    assert w.door.take(t) == words(invites.CHANGED)
    assert w.g.mails == [] and his(w) == "needsAction" and w.e.invites._rows() == {}
    tick(w, 60, 2)
    now = shown(w, "Something else" if what == "title" else "Team dinner")[0]
    assert tap(w, "yes", event=now)[0] == "sending"                     # his page has it as it is now
    tick(w, 60, 2)
    assert w.g.mails == [("dinner1", "accepted")] and w.g.patches == (1 if when.startswith("before") else 2)


def test_nothing_is_written_when_google_gives_no_version_to_hold_it_to(site):
    w = site
    look = w.gc.look
    w.gc.look = lambda *a: (lambda kind, e: (kind, {**(e or {}), "etag": ""}))(*look(*a))
    assert tap(w, "yes") == words(invites.CHANGED) and w.g.patches == 0


def test_a_sender_changed_before_the_tap_is_not_answered_whatever_his_name(site):
    """The sync has read it by then, but his page hasn't: only what he signed can say so."""
    w = site
    for name in ({"displayName": "Sam Lee"}, {}):
        w.g.edit("dinner1", organizer={"email": SAM, **name})
        tick(w, 60, 2)
        t = tapped(w, "yes")
        w.g.edit("dinner1", organizer={"email": "other@example.com", **name})
        tick(w, 60, 2)
        assert w.door.take(t) == ("nothing", site_taps.NO_THING)
        w.clock.advance(seconds=1)
    assert w.g.mails == [] and w.g.patches == 0 and "example.com" not in json.dumps(w.sent)


RULES = {"daily instead": ["RRULE:FREQ=DAILY;COUNT=3", "EXDATE:20270101T000000Z"], "longer": ["RRULE:FREQ=DAILY;COUNT=30"],
         "every other day": ["RRULE:FREQ=DAILY;INTERVAL=2;COUNT=3"], "one day more": ["RRULE:FREQ=DAILY;COUNT=3", "RDATE:20270101T000000Z"]}


@pytest.mark.parametrize("when", ["the sync has read it", "the sync hasn't", "between the read and the write"])
@pytest.mark.parametrize("rule", RULES)
def test_every_one_is_never_the_answer_to_days_he_wasnt_shown(site, rule, when):
    w = site
    day, change = shown(w, "Weekly")[0], lambda: w.g.edit("weekly1", recurrence=RULES[rule])
    every, one = tapped(w, "yes", "all", event=day), tapped(w, "maybe", "one", event=day)
    if when.startswith("between"):
        w.g.before = change
    else:
        change()
        if when == "the sync has read it":
            tick(w, 60, 2)
    assert w.door.take(every)[0] in ("nothing", "refused") and w.g.mails == [] and his(w, "weekly1") == "needsAction"
    assert w.door.take(one)[0] == "sending" and [m[1] for m in w.g.mails] == ["tentative"]      # that one day is as he saw it


def test_a_series_written_another_way_is_still_the_same(site):
    w = site
    t = tapped(w, "yes", "all", event=shown(w, "Weekly")[0])
    e = w.g.events["weekly1"]
    utc = {x: {**e[x], "dateTime": site_days._moment(google_cal._when(e[x]))} for x in ("start", "end")}
    w.g.edit("weekly1", **utc)                                          # the same moments, said in another zone's hours
    assert w.door.take(t)[0] == "sending" and w.g.mails == [("weekly1", "accepted")]


def test_a_mark_gives_no_address_away_and_a_new_secret_makes_new_ones(site):
    """An address that someone guesses can't be tried against what his site holds."""
    w = site
    f, q = (shown(w, "Weekly")[0]["i"][x] for x in ("f", "q"))
    guesses = [SAM, "sender\n" + SAM, "site-days\nsender\n" + SAM]
    assert f not in [hashlib.sha256(g.encode()).hexdigest()[:24] for g in guesses] + [site_days._name(g) for g in guesses]
    old = tapped(w, "yes", "all", event=shown(w, "Weekly")[0])
    w.vault.reset()
    assert w.door.take(old) == ("nothing", site_taps.NO_THING) and w.g.mails == []     # a tap from before isn't sent
    w.g.edit("dinner1", description="x")
    tick(w, 60, 2)
    day = shown(w, "Weekly")[0]
    assert len({f, q, day["i"]["f"], day["i"]["q"]}) == 4 and tap(w, "yes", "all", event=day)[0] == "sending"


def test_the_marks_are_the_same_from_the_store_and_from_the_read_before_the_write(site):
    w = site
    w.g.edit("weekly1", recurrence=[
        "RRULE:FREQ=DAILY;COUNT=3;BYDAY=MO,TU,WE,TH,FR,SA,SU", "EXDATE;TZID=America/New_York:20270101T090000,20270102T090000"])
    tick(w, 60, 2)
    rows, day, marks_of = w.e.store.source(PERSONAL), shown(w, "Weekly")[0], lambda e: w.e.invites._marks(e, "recurrence" in e)
    for eid, title in (("dinner1", "Team dinner"), ("weekly1", "Weekly")):
        kind, read = w.gc.look(ADDRESS, eid)
        marks = marks_of(json.loads(rows[eid].raw))
        assert kind == "ok" and marks_of(read) == marks == tuple(shown(w, title)[0]["i"].get(k, "") for k in ("f", "q"))
        other = {**read, "organizer": {"email": " " + SAM.upper()}, **({"recurrence": [
            "EXDATE;TZID=America/New_York:20270102T090000,20270101T090000", "RRULE:COUNT=3; BYDAY=SU,sa,MO,WE,TU,FR,TH; FREQ=daily"]} if "recurrence" in read else {})}
        assert marks_of(other) == marks                     # written another way, and still the same
    base = w.g.events["weekly1"]
    assert len({marks_of({**base, "recurrence": [r]})[1] for r in (          # a list's own days still count, and whose they are
        "RRULE:BYDAY=MO,TU", "RRULE:BYDAY=MO", "RRULE:BYDAY=MO,WE", "RRULE:WKST=MO,TU", "RRULE:BYDAY=MO;WKST=TU")}) == 5
    _, one = w.gc.look(ADDRESS, "weekly1_" + next(s.inst for s in w.e.last_sources.values() if s.ext_id == "weekly1"))
    assert marks_of(one)[0] == day["i"]["f"]                # a day's sender is its series'
    assert len({marks_of({**base, x: {**base[x], "timeZone": "Europe/Paris"}})[1] for x in ("start", "end")} | {day["i"]["q"]}) == 3


@pytest.mark.parametrize("what", ["its hours", "its sender"])
@pytest.mark.parametrize("when", ["the sync has read it", "the sync hasn't"])
def test_every_one_is_never_taken_from_a_day_changed_on_its_own(site, when, what):
    """The page offers only "This one" there. A tap for all of them, made up with its series' mark or its own, goes nowhere."""
    w = site
    first, second = shown(w, "Weekly")[:2]
    inst = next(s.inst for s in sorted(w.e.last_sources.values(), key=lambda s: str(s.start)) if s.ext_id == "weekly1")
    _, day = w.gc.look(ADDRESS, f"weekly1_{inst}")
    day = {**day, "end": {**day["end"], "dateTime": (google_cal._when(day["end"]) + timedelta(hours=1)).isoformat()}} \
        if what == "its hours" else {**day, "organizer": {"email": "other@example.com", "displayName": "Sam Lee"}}
    w.g.put({**day, "originalStartTime": day["start"]})
    if when == "the sync has read it":
        tick(w, 60, 2)
        own = next(e for e in shown(w, "Weekly") if e["s"] == first["s"])
        assert own["i"]["one"] and "q" not in own["i"]
        first = {**own, "r": True, "i": {**{k: v for k, v in own["i"].items() if k != "one"}, "q": second["i"]["q"]}}
        assert w.e.invites.find(page(first, "all")[0]) is None           # so no signature over anything can stand for it
    for q, word in ((second["i"]["q"], "refused" if when == "the sync hasn't" else "nothing"), (w.e.invites._marks(day, True)[1], "nothing")):
        first["i"]["q"] = q
        assert tap(w, "yes", "all", event=first)[0] == word and w.g.mails == [] and w.g.patches == 0
        w.clock.advance(seconds=1)
    assert tap(w, "yes", "all", event=second)[0] == "sending"


@pytest.mark.parametrize("what", ["his other addresses", "this calendar's"])
def test_what_cant_be_read_after_the_claim_is_answered_at_once(site, monkeypatch, what):
    w = site
    claim = w.e.invites.claim

    def then(tap, db):
        got = claim(tap, db)
        if what == "this calendar's":
            monkeypatch.setattr(w.e, "address_fn", lambda: 1 / 0)
        else:
            w.e.invites.me = lambda: 1 / 0
        return got
    monkeypatch.setattr(w.e.invites, "claim", then)
    assert tap(w, "yes") == words(invites.NOT_WRITTEN)
    assert w.e.invites._rows() == {} and w.g.patches == 0               # so nothing stands in the way of his next tap


def test_a_secret_that_cant_be_read_sends_nothing(site, monkeypatch, caplog):
    w = site
    t, claim = tapped(w, "yes"), w.e.invites.claim
    monkeypatch.setattr(w.e.invites, "claim", lambda *a: (claim(*a), setattr(w.e.invites, "mark", lambda *x: open("/none/such")))[0])
    assert w.door.take(t) == words(invites.CHANGED) and w.e.invites._rows() == {} and w.g.patches == 0
    assert caplog.text.count("couldn't be compared (FileNotFoundError)") == 1 and "/none" not in caplog.text   # its type, no text


@pytest.mark.parametrize("zone", ["Not/A_Zone", "", 7])
def test_a_time_zone_that_doesnt_read_stops_no_answer_half_way(site, zone, caplog):
    w = site
    t = tapped(w, "yes", "all", event=shown(w, "Weekly")[0])
    w.g.edit("weekly1", start={**w.g.events["weekly1"]["start"], "timeZone": zone})
    look, w.gc.look = w.gc.look, lambda a, i: ("ok", w.g.events[i]) if i in w.g.events else ("ok", day)
    day = {**w.g.events["weekly1"], "id": "x", "recurringEventId": "weekly1"}
    day.pop("recurrence")
    assert w.door.take(t) == words(invites.CHANGED) and w.e.invites._rows() == {} and w.g.patches == 0
    w.g.events["weekly1"].pop("start")                                  # an event with no time is expected: no line for it
    assert w.e.invites._as_shown({"scope": "all"}, "", day, w.g.events["weekly1"], set()) is False
    assert "couldn't be compared" not in caplog.text


def test_an_event_that_didnt_change_is_answered_once_whatever_it_holds(site):
    w = site
    w.g.put(invite("long1", "  Dinner   at https://example.com/x with  everyone " + "very " * 60, at(TOMORROW, 12), location=" Hall 2,  12 Elm Street "))
    w.g.put({**invite("bare1", "", at(TOMORROW, 14)), "organizer": {"email": SAM}})
    tick(w, 60, 2)
    for eid, title in (("long1", next(e["t"] for e in w.sent[-1]["events"] if e["t"].startswith("Dinner"))), ("bare1", "(no title)")):
        t = tapped(w, "yes", event=shown(w, title)[0])
        assert w.door.take(t)[0] == w.door.take(t)[0] == "sending"
        tick(w, 60, 2)
        assert w.g.mails.count((eid, "accepted")) == 1 and his(w, eid) == "accepted"
    assert w.g.patches == 2


@pytest.mark.parametrize("what", [k for k in CHANGES if k != "start"] + ["time of day"])
@pytest.mark.parametrize("scope", ["one", "all"])
def test_a_series_changed_since_his_page_was_made_is_not_answered(site, what, scope):
    w = site
    day = shown(w, "Weekly")[1]
    old = json.loads(json.dumps(w.g._instance("weekly1_" + day["s"].replace("-", "").replace(":", ""))))
    change = {"start": timed("x", "x", at(TOMORROW, 10), at(TOMORROW, 11))["start"], "end": timed("x", "x", at(TOMORROW, 10), at(TOMORROW, 11))["end"]} \
        if what == "time of day" else CHANGES[what]()
    w.g.edit("weekly1", **change)
    if what == "time of day" or scope == "all":
        w.g.put(old)                                                    # that day stands alone now, and still is as his page has it
    got = tap(w, "yes", scope, event=day)
    if scope == "one" and what == "time of day":
        assert got[0] == "sending" and [m[0] for m in w.g.mails] == [old["id"]]     # the one day he answered didn't change
    else:
        assert got == words(invites.CHANGED) and w.g.mails == []


def test_this_one_answers_one_day_and_every_one_the_series(site):
    w = site
    day = shown(w, "Weekly")[1]
    w.g.lose = ["lost"]
    assert tap(w, "yes", event=day)[0] == "sending"
    tick(w, 20)
    assert st(w, "Weekly") == ["wait", "sending", "wait"]
    assert tap(w, "no", "all", event=shown(w, "Weekly")[0]) == words(invites.BUSY)
    tick(w, 60, 6)
    assert st(w, "Weekly") == [None, "unsure", None] and tap(w, "yes", event=shown(w, "Weekly")[1])[0] == "sending"
    tick(w, 60, 2)
    assert [e["i"]["a"] for e in shown(w, "Weekly")] == ["none", "yes", "none"]
    assert w.g.mails[-1][0].startswith("weekly1_") and his(w, "weekly1") == "needsAction"
    assert tap(w, "maybe", "all", event=shown(w, "Weekly")[2])[0] == "sending"
    tick(w, 60, 2)
    assert w.g.mails[1:] == [("weekly1", "tentative")] and his(w, "weekly1") == "tentative"
    assert st(w, "Weekly") == ["sent", None, "sent"]                    # the day he answered alone keeps its own Yes


def test_a_day_changed_on_its_own_never_speaks_for_its_series(site):
    w = site
    day = shown(w, "Weekly")[1]
    eid = "weekly1_" + day["s"].replace("-", "").replace(":", "")
    w.g.put({**w.g._instance(eid), "location": "12 Elm Street"})
    tick(w, 60, 2)
    first, moved, _ = shown(w, "Weekly")
    assert moved["p"] and moved["i"]["one"] is True and "one" not in first["i"]
    assert tap(w, "yes", "all", event=moved)[0] == "nothing"                    # its own answer would stay as it was
    assert tap(w, "yes", "all", event=first)[0] == "sending"
    tick(w, 60, 2)
    assert [e["i"].get("st") for e in shown(w, "Weekly")] == ["sent", None, "sent"]
    assert shown(w, "Weekly")[1]["i"]["a"] == "none"


def test_one_day_of_someones_series_has_only_that_day_to_answer(site):
    w = site
    e = invite("other1_20261212T150000Z", "Guest day", at(TOMORROW + timedelta(days=1), 9))
    w.g.put({**e, "recurringEventId": "other1", "originalStartTime": e["start"]})
    tick(w, 60, 2)
    day = shown(w, "Guest day")[0]
    assert day["i"]["one"] is True
    assert tap(w, "yes", "all", event=day)[0] == "nothing"
    w.clock.advance(seconds=1)
    assert tap(w, "yes", event=day)[0] == "sending"


def test_no_title_or_name_in_the_log_or_the_words(site, caplog):
    w = site
    said = [tap(w, "yes")[1], tap(w, "no")[1]]
    tick(w, 60, 15)
    text = " ".join(said) + caplog.text + json.dumps([dict(r) for r in w.ledger.db.execute("SELECT * FROM events")])
    assert "Team dinner" not in text and "Sam" not in text and SAM not in text


def test_an_all_day_invitation_and_one_called_off_while_its_answer_is_out(site):
    w = site
    day = invite("fair1", "Fair", at(TOMORROW, 9))
    day.update(start={"date": TOMORROW.isoformat()}, end={"date": (TOMORROW + timedelta(days=1)).isoformat()})
    w.g.put(day)
    tick(w, 60, 2)
    assert tap(w, "maybe", event=shown(w, "Fair")[0])[0] == "sending"
    tick(w, 20)
    assert st(w, "Fair") == ["sent"]
    w.g.lose = ["lost"]
    tap(w, "yes")
    w.g.edit("dinner1", status="cancelled")
    tick(w, 60, 2)
    assert shown(w) == [] and w.e.invites._rows()["dinner1"]["state"] == "gone"
    w.g.edit("dinner1", status="confirmed")
    tick(w, 60, 2)
    assert "st" not in shown(w)[0]["i"]                                 # it's back: nothing is said of the old tap
    assert w.g.mails == [("fair1", "tentative")]


def test_a_tap_taken_while_an_old_one_is_cleared_away_keeps_its_record(site, monkeypatch):
    w = site
    tap(w, "yes")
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


def test_a_meeting_moved_between_the_read_and_the_write_is_not_answered(site):
    w = site
    moved = timed("x", "x", at(TOMORROW, 20), at(TOMORROW, 21))
    w.g.before = lambda: w.g.edit("dinner1", start=moved["start"], end=moved["end"])
    assert tap(w, "yes") == words(invites.CHANGED)                      # he said yes to six, not to eight
    assert w.g.mails == [] and his(w) == "needsAction" and w.e.invites._rows() == {}


@pytest.mark.parametrize("made", [{"creator": {"email": "app@made-up.iam.gserviceaccount.com"}}, {"creator": {}}, {"privateCopy": True},
                                  {"eventType": "fromGmail"},
                                  *({"organizer": {"email": a, "displayName": "Someone"}} for a in (
                                      "app@made-up.iam.gserviceaccount.com", "unknownorganizer@calendar.google.com",
                                      "team@group.calendar.google.com", "feed@import.calendar.google.com",
                                      "room@resource.calendar.google.com", "Id@Example.net", ADDRESS.upper(), "")),
                                  {"creator": {"email": "Id@Example.net"}}, {"creator": {"email": ADDRESS}}])
def test_only_another_persons_invitation_has_buttons(site, made):
    w = site
    w.e.invites.me = lambda: {"", None, " MAILTO:Id@example.net "}
    w.g.put({**invite("fake1", "Fake", at(TOMORROW, 11)), **made})
    tick(w, 60, 2)
    assert "i" in shown(w)[0] and all("i" not in e for e in shown(w, "Fake")) and (shown(w, "Fake") or "eventType" in made)


# -- two at once ------------------------------------------------------------------------------------------------

def beside(w, then):
    """`then`, right after the App first read the event for a tap: another tap or another delivery, at that very moment,
    in an App of its own over the same ledger, so nothing but the ledger can keep them apart."""
    other, look, got = Door(w, invites.Invites(w.e, lambda: w.on, w.vault.mark)), w.gc.look, []

    def first(*a):
        w.gc.look = look
        read = look(*a)
        got.append(then(other))
        return read
    w.gc.look = first
    return got


@pytest.mark.parametrize("one, two", [("yes", "no"), ("no", "yes")])
@pytest.mark.parametrize("newer", ["first", "second"])
def test_two_taps_at_once_are_one_mail(site, one, two, newer):
    w = site
    a = tapped(w, one)
    w.clock.advance(seconds=1)
    b = tapped(w, two)
    if newer == "first":
        a, b, one, two = b, a, two, one
    got = beside(w, lambda other: other.take(b))
    assert w.door.take(a)[0] == "sending" and got == [words(invites.BUSY)]
    tick(w, 20)
    assert w.g.mails == [("dinner1", invites.ANSWERS[one])]
    assert st(w) == ["sent"] and shown(w)[0]["i"]["w"] == one and w.door.take(b) == words(invites.BUSY)


def test_one_tap_delivered_twice_at_once_is_never_two_mails(site):
    w = site
    t = tapped(w, "yes")
    got = beside(w, lambda other: other.take(t))
    mine = w.door.take(t)
    # The second took the first for one that stopped half way, and says it went nowhere: then the first writes nothing.
    assert got == [words(invites.NOT_WRITTEN)] and mine == words(invites.NOT_WRITTEN) == w.door.take(t)
    assert w.g.patches == 0 and w.g.mails == []
    w.clock.advance(seconds=1)
    assert tap(w, "yes")[0] == "sending"


def test_a_stop_between_the_claim_and_the_write_sends_nothing_and_says_so(site, monkeypatch):
    w = site

    def dies(*a, **k):
        raise SystemExit

    def half():
        t = tapped(w, "yes")
        with monkeypatch.context() as m, pytest.raises(SystemExit):
            m.setattr(w.gc, "look", dies)
            w.door.take(t)
        anew(w)
        return t
    t = half()
    assert w.door.take(t) == words(invites.NOT_WRITTEN)
    w.clock.advance(seconds=1)
    half()
    tick(w, 60, 7)                                                      # nobody asks about this one
    assert st(w) == ["failed"] and w.g.patches == 0 and tap(w, "yes")[0] == "sending"


@pytest.mark.parametrize("stands, says", [("out", "GOING"), ("sent", "GOING"), ("unsure", "GOING"), ("failed", "NOT_WRITTEN"),
                                          ("gone", "NOT_KNOWN"), (None, "NOT_KNOWN")])
def test_a_tap_found_half_done_is_told_how_its_row_stands(site, stands, says):
    w = site
    t = tapped(w, "yes")
    w.door.take(t)
    row = w.e.invites._rows()["dinner1"]
    key = f"site_tap:{DEV.id}:{t['tap']['nonce']}"
    w.ledger.set_meta(key, w.ledger.get_meta(key).replace('"word": "sending"', '"word": "claimed"'))
    w.ledger.set_meta("invite:dinner1", json.dumps({**row, **({"state": stands} if stands else {"id": "0" * 32})}))
    assert w.door.take(t) == words(getattr(invites, says))


# -- how it went, late ------------------------------------------------------------------------------------------

def test_an_answer_his_calendar_already_has_is_never_shown_as_sent(site):
    w = site
    w.g.edit("dinner1", attendees=answered(w.g.events["dinner1"], "accepted")["attendees"])
    w.clock.advance(seconds=1)
    assert tap(w, "yes") == words(invites.ALREADY)
    tick(w, 60, 2)
    assert told(shown(w)[0]) == {"a": "yes", "o": "Sam Lee"} and w.e.invites._rows() == {}


@pytest.mark.parametrize("how", ["landed", "lost"])
@pytest.mark.parametrize("when", ["before", "after"])
def test_another_answer_after_a_timeout_is_not_confirmed(site, how, when):
    """Google never said whether it took his Yes, and a No stands: there before the tap, or given somewhere else since."""
    w = site

    def no():
        w.g.edit("dinner1", attendees=answered(w.g.events["dinner1"], "declined")["attendees"])
    if when == "before":
        no()
    w.g.lose = [how]
    assert tap(w, "yes") == words(invites.GOING)
    if when == "after" or how == "landed":
        no()
    tick(w, 60, 3)
    assert st(w) == ["checking"]
    tick(w, 60, 12)
    assert st(w) == ["unsure"] and "why" not in shown(w)[0]["i"]
    w.g.edit("dinner1", attendees=answered(w.g.events["dinner1"], "accepted")["attendees"])
    tick(w, 60, 2)
    assert st(w) == ["sent"]


# -- the App as it is built ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("option", ["proven", "auto", "off", "broken"])
def test_the_built_app_sends_his_days_whatever_invitations_do(tmp_path, clock, monkeypatch, option):
    """The App's own build(), real turns of the sync, and what went to his site: a name that isn't there shows only here."""
    if sys.platform == "win32":
        monkeypatch.setitem(sys.modules, "fcntl", SimpleNamespace(LOCK_EX=2, LOCK_NB=4, LOCK_UN=8, flock=lambda *a: None))
        monkeypatch.setattr(handover, "check_local", lambda path: None)      # it knows Linux file systems only
    from harness import __main__ as program
    from test_mail_judge_page import _shut
    clock.t = START
    (tmp_path / "options.json").write_text(json.dumps({"invitations": "off" if option == "off" else "auto"}))
    controller, _, _ = program.build(str(tmp_path), port=0, family_port=0)
    try:
        sync, g, sent = controller.sync, Google(), []
        sync.ledger.clock = clock
        sync.google = google_cal.GoogleCalendar(g, lambda: KEY, clock)
        sync.google._token = (KEY, TOKEN, START + timedelta(days=400))
        sync.client = caldav.FamilyCalDav(FlakyICloud(), lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL))
        sync.address_fn = lambda: ADDRESS
        if option != "auto":
            sync.ledger.set_meta(invites.PROOF, invites.proven(sync.google, ADDRESS))       # the live test passed
        sync.site.send, sync.site.spawn = lambda b: sent.append(json.loads(json.dumps(b))), lambda job: job()
        assert ADDRESS in sync.invites.me() and controller.site_taps.kinds["invitation"] is sync.invites
        if option == "broken":
            monkeypatch.setattr(invites, "allowed", lambda *a: 1 / 0)
        g.put(invite("dinner1", "Team dinner", at(TOMORROW, 18)))
        for _ in range(4):
            clock.advance(seconds=60)
            sync.tick()
        event = next(e for e in sent[-1]["events"] if e["t"] == "Team dinner")
        assert ("i" in event) == (option == "proven") and (option != "proven" or told(event) == {"a": "none", "o": "Sam Lee"})
        assert sync.site._since is None                                 # nothing about his days is failing
    finally:
        _shut(controller)


def test_no_more_than_a_days_worth(site):
    w = site
    with w.e.ledger.tx() as db:
        for i in range(invites.A_DAY):
            kept = {"word": "sending" if i % 2 else "claimed", "him": "", "tap": {"kind": "invitation"}}
            w.e.ledger.set_meta(f"site_tap:{i:032x}", f"{w.clock().isoformat()} {json.dumps(kept)}", db)
            w.e.ledger.set_meta(f"site_tap:x{i}", f"{w.clock().isoformat()} {json.dumps({**kept, 'tap': {'kind': 'other'}})}", db)
        gone = f"{w.clock().isoformat()} {json.dumps({**kept, 'word': 'refused'})}"
        w.e.ledger.set_meta("site_tap:" + "0" * 32, gone, db)
    assert tap(w, "yes")[0] == "sending"                                # 19 went; another kind's and one not taken don't count
    w.clock.advance(seconds=1)
    assert tap(w, "no", event=shown(w, "Weekly")[0]) == words(invites.FULL) and w.g.patches == 1
    w.clock.advance(hours=25)
    tick(w, 60, 2)
    assert tap(w, "yes", event=shown(w, "Weekly")[-1])[0] == "sending"


def test_a_full_day_of_answers_is_over_a_day_later(site):
    w = site
    with w.e.ledger.tx() as db:
        for i in range(invites.A_DAY):
            kept = {"word": "sending", "him": "", "tap": {"kind": "invitation"}}
            w.e.ledger.set_meta(f"site_tap:{i:032x}", f"{w.clock().isoformat()} {json.dumps(kept)}", db)
    assert tap(w, "yes") == words(invites.FULL)
    w.clock.advance(hours=24, seconds=1)
    assert tap(w, "yes")[0] == "sending"                                # the 20 are still kept, and don't count any more
    assert w.ledger.db.execute("SELECT count(*) FROM meta WHERE key LIKE 'site_tap:000000%'").fetchone()[0] == invites.A_DAY


def test_an_error_leaves_the_buttons_out_for_one_turn_only(site, monkeypatch, caplog):
    w = site
    for ask in ("shown", "stamp"):
        with monkeypatch.context() as m:
            m.setattr(w.e.invites, ask, lambda: 1 / 0)
            w.g.edit("dinner1", description=ask)
            tick(w, 60, 3)
            assert ("i" in shown(w)[0]) == (ask == "stamp")
        tick(w, 60, 2)
        assert told(shown(w)[0]) == {"a": "none", "o": "Sam Lee"}
    assert caplog.text.count("his invitations are left off") == 2       # each time it breaks, once


def test_buttons_only_once_proven_and_not_when_off(ledger, tmp_path):
    google = SimpleNamespace(key=lambda: KEY)

    def allowed(option, google=google, address=ADDRESS):
        (tmp_path / "options.json").write_text(json.dumps({"invitations": option}))
        return invites.allowed(str(tmp_path), ledger, google, address)
    assert [allowed(o) for o in ("auto", "off", None)] == [False] * 3
    ledger.set_meta(invites.PROOF, invites.proven(google, ADDRESS))      # the live test passed
    assert [allowed(o) for o in ("auto", "off", None)] == [True, False, True] and allowed("auto", address=ADDRESS.upper())
    assert not allowed("auto", SimpleNamespace(key=lambda: "another key")) and not allowed("auto", SimpleNamespace(key=lambda: ""))
    assert not allowed("auto", address="other@example.com") and not allowed("auto", address="")
    (tmp_path / "options.json").write_text("not json")
    assert not invites.allowed(str(tmp_path), ledger, google, ADDRESS)
    for other in ("no", "yes", ""):
        ledger.set_meta(invites.PROOF, other)
        assert not allowed("auto")
    assert not allowed("auto", SimpleNamespace(key=lambda: 1 / 0))       # nor when the key can't be read


def test_another_way_of_answering_needs_a_new_live_test(monkeypatch, clock):
    """What the proof stands for: the whole request. When it has to change, raise WAY with it: a live test must show the new
    way too."""
    me, asked = {"email": ADDRESS, "self": True, "responseStatus": "needsAction", "comment": "x"}, []
    gc = google_cal.GoogleCalendar(SimpleNamespace(request=lambda *a, **k: asked.append((*a, k)) or HttpResponse(200)), lambda: KEY, clock)
    gc._access = lambda: ("token", None)
    gc.answer(ADDRESS, "dinner1", invites.answer_body({"attendees": [{"email": SAM}, me]}, "accepted"), '"7"')
    (method, url, more), = asked
    assert (invites.WAY, method, url, more["headers"], json.loads(more["body"])) == (
        1, "PATCH", f"https://www.googleapis.com/calendar/v3/calendars/{quote(ADDRESS, safe='')}/events/dinner1?sendUpdates=all",
        {"Authorization": "Bearer token", "If-Match": '"7"', "Content-Type": "application/json"},
        {"attendees": [{**me, "responseStatus": "accepted"}], "attendeesOmitted": True})
    old = invites.proven(SimpleNamespace(key=lambda: KEY), ADDRESS)
    monkeypatch.setattr(invites, "WAY", 2)
    assert invites.proven(SimpleNamespace(key=lambda: KEY), ADDRESS) != old and KEY not in old and ADDRESS not in old
