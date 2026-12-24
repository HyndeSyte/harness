"""0.29.10: "undo that" with the one sync on (sync_engine.py), for real: his change through Cain's handover, the sync
writing the copy or block that follows it, then the undo. One fake Gmail and one fake Family calendar are shared by both.
A write of the sync's is never a change he can mean, and what follows his change comes back with it.

All names are invented."""
import json
from dataclasses import replace
from datetime import datetime, timedelta
from urllib.parse import parse_qs, urlsplit

import pytest

from harness import google_cal, sync_classes, sync_engine, sync_proof, sync_store
from harness.ledger import Ledger
from harness.net import HttpResponse
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fake_google_sync import KEY, TOKEN
from test_plain_commands import GMAIL, NY, TZ, Morning, ask, at, change, plain_prompt  # noqa: F401
from test_sync_engine import FakeGoogle, copies, fam_ics, family_events
from test_sync_plan import DEC_14, run, two_schools
from test_undo_words import numbers, undo

pytestmark = pytest.mark.cain_builds
CLASSES = {"Doctor visit": "kids", "Swim lesson": "kids"}


def hour(when):
    return when.astimezone(NY).hour


class Google(FakeGoogle):
    """Also the plain window calendar_change reads."""
    def request(self, method, url, **kw):
        q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        if method != "GET" or q.get("singleEvents") != "true":
            return super().request(method, url, **kw)
        since, until = (datetime.fromisoformat(q[k].replace("Z", "+00:00")) for k in ("timeMin", "timeMax"))
        items = [e for e in self.live().values() if since <= datetime.fromisoformat(e["start"]["dateTime"]) < until]
        return HttpResponse(200, {}, json.dumps({"items": items}).encode())


class Both(Morning):
    """Morning, over calendars the sync reads and writes too."""
    before = None

    def seed(self):
        if self.before is None:
            self.g = Google()
            self.g.address = GMAIL
            self.g.put({"id": "dentist1", "summary": "Dentist", "organizer": {"email": GMAIL, "self": True},
                        "start": {"dateTime": at(15, day=12).isoformat(), "timeZone": TZ},
                        "end": {"dateTime": at(16, day=12).isoformat(), "timeZone": TZ}})
            self.icloud.seed(FAMILY_PATH + "swim1.ics", fam_ics("swim1", "Swim lesson", at(9, day=12), at(10, day=12)))
        else:                                        # the App started again: the calendars and Discord as they were
            self.clock.t = self.before.pop("now")
            for name, was in self.before.items():
                getattr(self, name).__dict__.update(was)
        self.gmail = self.cc.google = google_cal.GoogleCalendar(self.g, lambda: KEY, self.clock)
        self.gmail._token = (KEY, TOKEN, self.clock() + timedelta(days=400))
        self.engine = self.c.sync = sync_engine.SyncEngine(
            self.ledger, self.gmail, self.client, tz=TZ, address_fn=lambda: GMAIL, name_fn=lambda: "Alex",
            home_fn=lambda: "", school_fn=lambda: "", work_fn=lambda: None, option_fn=lambda: "shadow",
            notify=lambda text: self.c.sync_notice(text), build_fn=lambda: "b1")
        self.engine.proof = sync_proof.Proof(self.engine, build_fn=lambda: "b1")

    def restart(self, tmp_path):
        self.before = {"now": self.clock(), **{n: dict(getattr(self, n).__dict__) for n in ("icloud", "d", "link")}}
        self.__init__(Ledger(str(tmp_path / "harness.sqlite"), clock=self.clock), tmp_path, self.clock)

    def goes_by(self, **gone):
        """The App's own ticks, with the sync's in them."""
        self.clock.t += timedelta(**gone)
        for _ in range(12):
            self.clock.t += timedelta(seconds=20)
            self.days_done()
            self.c.tick()

    def copy(self):
        [(title, start, end)] = [v for v in copies(self.icloud).values() if "Dentist" in v[0]]
        return title, hour(start)

    def blocks_at(self):
        return sorted(hour(datetime.fromisoformat(e["start"]["dateTime"])) for e in self.g.ours().values())

    def on_gmail(self):
        return hour(datetime.fromisoformat(self.g.events["dentist1"]["start"]["dateTime"]))

    def on_family(self):
        [start] = [v[1] for v in family_events(self.icloud).values() if v[0] == "Swim lesson"]
        return hour(start)

    def run_left_off(self):
        """The one line the sync sends about a block of its own, in its real words, sent to him the real way."""
        a, b, classes = two_schools()
        [issue] = run([], [a, b], classes, now=DEC_14).issues.values()
        self.engine.store.raise_health(replace(issue, due=self.clock()))
        self.engine._run_off_lines(self.clock())
        self.c.tick()
        assert self.seen()[-1].startswith("I left one school run off your calendar: the drop-off for Preschool")


@pytest.fixture
def m(ledger, tmp_path, clock, monkeypatch):
    monkeypatch.setattr(sync_classes, "classes", lambda ledger, family, raw, tz, name="":
                        {s.key: CLASSES.get(s.title, "none") for s in family})
    m = Both(ledger, tmp_path, clock)
    m.engine.store.set_proof({"build": "b1", "at": clock().isoformat(), "passed": True, "failed": False, "why": "",
                              "times": {}})
    for _ in range(10):
        m.goes_by()
    assert m.engine.store.mode() == sync_store.ACTIVE
    assert m.copy() == ("Alex - Dentist", 15) and m.blocks_at() == [9]           # both made by the sync
    return m


def dentist_moves(m):
    m.tells("the dentist moved to 5 tomorrow", ask(change("gmail", "move", "Dentist", dates="2026-11-12",
            start=at(17, day=12).isoformat(), end=at(18, day=12).isoformat())))
    return lambda: (m.on_gmail(), m.copy()[1]), 15, 17


def swim_moves(m):
    m.tells("swim moved to 11 tomorrow", ask(change("family", "move", "Swim lesson", dates="2026-11-12",
            start=at(11, day=12).isoformat(), end=at(12, day=12).isoformat())))
    return lambda: (m.on_family(), m.blocks_at()[0]), 9, 11


MOVES = pytest.mark.parametrize("moves", [dentist_moves, swim_moves], ids=["family copy", "busy block"])


@MOVES
@pytest.mark.parametrize("late", [False, True], ids=["at once", "two hours later"])
def test_what_the_sync_wrote_for_his_change_comes_back_with_it(m, moves, late):
    if late:
        m.c.sync = None                              # the sync doesn't get to it for two hours
    now, was, is_ = moves(m)
    if late:
        m.goes_by(hours=2)
        assert now() == (is_, was)
        m.c.sync = m.engine
    m.goes_by()
    assert now() == (is_, is_)
    out = undo(m)
    assert out["status"] == "undone", out
    m.goes_by()
    assert now() == (was, was)


@MOVES
@pytest.mark.parametrize("ref", ["last", "message"])
def test_someone_elses_event_synced_since_neither_blocks_the_undo_nor_goes_with_it(m, moves, ref):
    said = m.he_says("ok")                           # a message with no request of its own
    now, was, _ = moves(m)
    m.goes_by(minutes=20)
    m.icloud.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(13, day=12), at(14, day=12)))
    m.goes_by()
    assert 13 in m.blocks_at()                       # her event's block, made since
    out = undo(m, "last" if ref == "last" else said)
    assert out["status"] == "undone", out
    m.goes_by()
    assert now() == (was, was) and 13 in m.blocks_at()


@MOVES
def test_after_a_restart_too(m, tmp_path, moves):
    moves(m)
    m.goes_by(hours=2)
    m.restart(tmp_path)
    m.icloud.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(13, day=12), at(14, day=12)))
    m.goes_by()
    assert m.engine.store.mode() == sync_store.ACTIVE and 13 in m.blocks_at()
    assert undo(m)["status"] == "undone"
    m.goes_by()
    assert m.copy()[1] == 15 and 9 in m.blocks_at()


def test_undo_that_after_the_line_about_a_school_run_asks_first(m):
    now = dentist_moves(m)[0]
    m.goes_by(minutes=5)
    m.run_left_off()
    m.clock.t += timedelta(minutes=1)
    mid = m.he_says("undo that")
    out = undo(m, "last", mid)
    assert out["status"] == "nothing" and "drop-off for Preschool" in out["said"] and "Moved Dentist" in out["said"], out
    assert now() == (17, 17)
    assert undo(m, numbers(out)[0], mid)["status"] == "undone"                     # his answer: he meant the dentist


def test_that_line_is_not_in_the_way_when_it_came_after_he_asked_or_before_his_change(m):
    dentist_moves(m)
    m.goes_by(minutes=5)
    mid = m.he_says("undo that")
    m.clock.t += timedelta(minutes=1)
    m.run_left_off()
    assert undo(m, "last", mid)["status"] == "undone"
    m.goes_by(minutes=5)
    dentist_moves(m)
    m.goes_by(minutes=5)
    assert undo(m)["status"] == "undone"
