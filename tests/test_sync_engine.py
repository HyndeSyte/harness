"""The one sync end to end (sync_engine.py, sync_proof.py): SyncEngine.tick on a moving clock, against a
fake Google (reads by sync token, writes by id) and a fake iCloud (ctag, sync-collection, multiget).
No network. All names and addresses are invented."""
import json
import traceback
from datetime import datetime, time, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import unquote, urlsplit
from zoneinfo import ZoneInfo

import pytest

from harness import caldav, family_copy, google_cal, sync_classes, sync_engine, sync_proof
from harness import sync_store as ss
from harness.net import HttpResponse
from harness.sync_model import FAMILY, PERSONAL, Issue
from harness.sync_proof import Proof
from harness.sync_write import _after, caldav_uid, google_id
from fake_caldav import APP_PASSWORD, APPLE_ID, FAMILY_PATH, FAMILY_URL, FakeICloud, no_network, props  # noqa: F401
from fake_google_sync import ADDRESS, KEY, TOKEN, FakeGoogleSync
from test_sync_write import _merged

TZ = "America/Chicago"
CT = ZoneInfo(TZ)
UTC = timezone.utc
START = datetime(2026, 12, 10, 18, 0, tzinfo=UTC)          # Thursday, noon in Chicago
TOMORROW = datetime(2026, 12, 11, tzinfo=CT).date()        # a Friday: a work day
ON_LINE = "The new calendar sync is on. Changes on either calendar now follow within a few minutes."


def at(day, hour, minute=0):
    return datetime.combine(day, time(hour, minute), CT)


# -- fakes -----------------------------------------------------------------------------------------

class FakeGoogle(FakeGoogleSync):
    """FakeGoogleSync's reads, plus Google's writes by id as the sync and its self-test send them:
    POST with a fixed id (409 when taken, a deleted one too), GET, PUT and PATCH (If-Match when given,
    412 when stale), DELETE (410 when already deleted), and a PATCH to one day of a series making that
    day's changed event."""

    def __init__(self):
        super().__init__(page_size=50)
        self.writes: list[tuple[str, str]] = []
        self.fail: dict[str, int] = {}          # method -> status, for every such write until cleared

    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        parts = urlsplit(url)
        base = f"/calendar/v3/calendars/{self.address}/events"
        path = unquote(parts.path)
        if method == "GET" and path == base:
            return super().request(method, url, headers=headers, body=body, timeout=timeout)
        assert headers["Authorization"] == "Bearer " + TOKEN
        assert path.startswith(base), path
        eid = path[len(base):].strip("/")
        data = json.loads(body) if body else None
        if method != "GET":
            assert "sendUpdates=none" in parts.query
            self.writes.append((method, eid or data["id"]))
        if method in self.fail:
            return HttpResponse(self.fail[method], {}, b"{}")
        if method == "POST":
            if data["id"] in self.events:
                return HttpResponse(409, {}, b"{}")
            return HttpResponse(200, {}, json.dumps(self.put(data)).encode())
        e = self.events.get(eid)
        if method == "PATCH" and e is None:
            e = self._instance(eid)
        if e is None:
            return HttpResponse(404, {}, b"{}")
        if method == "GET":
            return HttpResponse(200, {}, json.dumps(e).encode())
        guard = headers.get("If-Match")
        if guard and guard != e["etag"]:
            return HttpResponse(412, {}, b"{}")
        if method == "DELETE":
            if e["status"] == "cancelled":
                return HttpResponse(410, {}, b"{}")
            self.cancel(eid)
            return HttpResponse(204, {}, b"")
        new = _merged(e, data) if method == "PATCH" else dict(data)     # as Google merges a PATCH
        new.pop("etag", None)
        return HttpResponse(200, {}, json.dumps(self.put(new)).encode())

    def _instance(self, eid: str) -> dict | None:
        master, _, stamp = eid.rpartition("_")
        m = self.events.get(master)
        if m is None or not m.get("recurrence"):
            return None
        orig = datetime.strptime(stamp, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
        s = datetime.fromisoformat(m["start"]["dateTime"])
        dur = datetime.fromisoformat(m["end"]["dateTime"]) - s
        zone = m["start"].get("timeZone", TZ)
        return {"id": eid, "recurringEventId": master, "iCalUID": m["iCalUID"], "summary": m["summary"],
                "status": "confirmed", "etag": "", "originalStartTime": {"dateTime": orig.isoformat(), "timeZone": zone},
                "start": {"dateTime": orig.isoformat(), "timeZone": zone},
                "end": {"dateTime": (orig + dur).isoformat(), "timeZone": zone}}

    # what a test does
    def live(self) -> dict[str, dict]:
        return {i: e for i, e in self.events.items() if e.get("status") != "cancelled"}

    def edit(self, eid: str, **fields) -> None:
        self.put({**self.events[eid], **fields})

    def ours(self) -> dict[str, dict]:
        return {i: e for i, e in self.live().items() if i.startswith("hs")}


class FlakyICloud(FakeICloud):
    """FakeICloud whose reports (sync-collection, multiget, the full listing) fail while fail_reports is set,
    and whose deletes fail while fail_deletes is set."""
    fail_reports = False
    fail_deletes = False

    def request(self, method, url, **kw):
        if self.fail_reports and method == "REPORT":
            return HttpResponse(500)
        if self.fail_deletes and method == "DELETE":
            return HttpResponse(500)
        return super().request(method, url, **kw)


def timed(eid, title, start, end, **more):
    return {"id": eid, "summary": title, "start": {"dateTime": start.isoformat(), "timeZone": TZ},
            "end": {"dateTime": end.isoformat(), "timeZone": TZ}, **more}


def fam_ics(uid, title, start, end):
    def u(v):
        return v.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")
    return "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//example//test//EN", "BEGIN:VEVENT",
                        f"UID:{uid}", "DTSTAMP:20261201T000000Z", f"DTSTART:{u(start)}", f"DTEND:{u(end)}",
                        f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR"]) + "\r\n"


def _when(text: str):
    if "T" not in text:
        return datetime.strptime(text, "%Y%m%d").date()      # an all-day block (a trip)
    return datetime.strptime(text, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)


def family_events(ic: FakeICloud) -> dict[str, tuple[str, datetime, datetime]]:
    """Each event on Family: path -> (title, start, end)."""
    out = {}
    for path, (_, ics) in ic.family().items():
        p = props(ics)
        title = p["SUMMARY"][0].split(":", 1)[1]
        s, e = (_when(p[n][0].split(":", 1)[1]) for n in ("DTSTART", "DTEND"))
        out[path] = (title, s, e)
    return out


def copies(ic: FakeICloud, title=None) -> dict[str, tuple[str, datetime, datetime]]:
    return {p: v for p, v in family_events(ic).items()
            if p.rsplit("/", 1)[-1].startswith("hs-") and (title is None or v[0] == title)}


# -- the world -------------------------------------------------------------------------------------

@pytest.fixture
def w(ledger, clock, monkeypatch):
    clock.t = START
    errors = []
    monkeypatch.setattr(sync_engine.log, "exception", lambda *a, **k: errors.append(traceback.format_exc()))
    monkeypatch.setattr(sync_proof.log, "exception", lambda *a, **k: errors.append(traceback.format_exc()))
    g = FakeGoogle()
    gc = google_cal.GoogleCalendar(g, lambda: KEY, clock)
    gc._token = (KEY, TOKEN, START + timedelta(days=400))
    ic = FlakyICloud()
    cc = caldav.FamilyCalDav(ic, lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL))
    told: list[str] = []
    opt = {"mode": "shadow", "build": "b1", "name": "Dane"}
    world = SimpleNamespace(g=g, ic=ic, gc=gc, cc=cc, told=told, opt=opt, clock=clock, ledger=ledger,
                            errors=errors, cls=None)

    def make():
        e = sync_engine.SyncEngine(ledger, gc, cc, tz=TZ, address_fn=lambda: ADDRESS,
                                   name_fn=lambda: opt["name"], home_fn=lambda: "", school_fn=lambda: "",
                                   work_fn=lambda: None, option_fn=lambda: opt["mode"], notify=told.append,
                                   build_fn=lambda: opt["build"])
        e.proof = Proof(e, build_fn=lambda: opt["build"])
        return e
    world.make = make
    world.e = make()
    yield world
    assert errors == [], errors
    for line in told:
        assert chr(0x2014) not in line


def classify(w, monkeypatch, by_title: dict[str, str]):
    """Family classes by title (anything else: none), in place of the stored judgments."""
    monkeypatch.setattr(sync_classes, "classes",
                        lambda ledger, family, raw, tz, name="": {s.key: by_title.get(s.title, "none") for s in family})


def tick(w, seconds=20, n=1):
    for _ in range(n):
        w.clock.advance(seconds=seconds)
        w.e.tick()


def settle(w, minutes=3):
    tick(w, 20, minutes * 3)


def store(w) -> ss.SyncStore:
    return w.e.store


def proof_passed(w):
    store(w).set_proof({"build": w.opt["build"], "at": w.clock().isoformat(), "passed": True, "failed": False,
                        "why": "", "times": {}})


def activate(w):
    """Past the self-test (recorded as passed on this build), on to the switch-over."""
    proof_passed(w)
    tick(w)
    for _ in range(40):
        if store(w).mode() == ss.ACTIVE:
            break
        tick(w, 60)
    assert store(w).mode() == ss.ACTIVE
    settle(w)


# -- 1. shadow ------------------------------------------------------------------------------------------

def test_shadow_reads_both_plans_and_writes_only_its_test(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.ic.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    tick(w)
    s = store(w)
    assert s.mode() == ss.SHADOW
    assert set(s.source(PERSONAL)) >= {"dentist1"} and FAMILY_PATH + "doc1.ics" in s.source(FAMILY)
    assert s.cursor(PERSONAL).complete and s.cursor(FAMILY).complete
    assert "syncToken" not in w.g.queries[0]
    report = json.loads(w.ledger.get_meta(sync_engine.SHADOW_REPORT))
    assert report["ops"].get("create:copy") == 1 and report["ops"].get("create:kids") == 1
    settle(w, 2)
    # Nothing for the real events: only the self-test's own events and its blocks.
    assert not copies(w.ic, "Dane - Dentist")
    assert all(i.startswith(("hq", "hs")) for _, i in w.g.writes), w.g.writes
    for _, i in w.g.writes:
        if i.startswith("hs"):
            assert "|hq" in w.g.events[i]["extendedProperties"]["private"]["sync_key"]
    assert not any(e.get("summary") == "Watching kids (Doctor visit)" and "doc1" in
                   e.get("extendedProperties", {}).get("private", {}).get("sync_key", "")
                   for e in w.g.events.values())
    for path, (title, _, _) in family_events(w.ic).items():
        assert path == FAMILY_PATH + "doc1.ics" or title.startswith(("Sync test", "Dane - PT"))


# -- 2. the self-test -------------------------------------------------------------------------------

def test_self_test_runs_to_passed_cleans_up_then_switches_over(w):
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW + timedelta(days=2), 15), at(TOMORROW + timedelta(days=2), 16)))
    seen_steps = []
    checks = {}

    def state():
        return json.loads(w.ledger.get_meta(sync_proof.STATE) or "{}")

    def test_copies(gid_part):
        return {p: v for p, v in copies(w.ic, "Dane - PT").items()}

    for _ in range(300):
        before = state().get("step", 0)
        tick(w)
        st = state()
        step = st.get("step", 0)
        if step != before:
            seen_steps.append(step)
            ids = st["ids"]
            if step == 1:
                ev = w.g.events[ids["one"]]
                checks[1] = ev["summary"] == "Sync test PT" and ev["start"]["dateTime"].startswith("2026-12-11T20:00")
            elif step == 2:
                checks[2] = ([v[1] for v in copies(w.ic, "Dane - PT").values()] == [at(TOMORROW, 20).astimezone(UTC)]
                             and w.g.events[ids["one"]]["start"]["dateTime"].startswith("2026-12-11T21:00"))
            elif step == 3:
                checks[3] = ([v[1] for v in copies(w.ic, "Dane - PT").values()] == [at(TOMORROW, 21).astimezone(UTC)]
                             and ids["series"] in w.g.live())
            elif step == 4:
                checks[4] = len(copies(w.ic, "Dane - PT")) == 4       # the one, and the series' three
            elif step == 5:
                checks[5] = (len(copies(w.ic, "Dane - PT")) == 3
                             and ids["one"] not in w.g.live() and ids["series"] not in w.g.live())
            elif step == 6:
                checks[6] = (not copies(w.ic) and
                             any(t == "Sync test pickup" for t, _, _ in family_events(w.ic).values()))
            elif step == 7:
                block = w.g.events[ids["block"]]
                checks[7] = block["status"] == "cancelled"
            elif step == 8:
                checks[8] = (any(r[0] == "kids" and ids["family"] in r[2] for r in store(w).exceptions())
                             and not w.g.ours())
            elif step == 9:
                checks[9] = not any(t.startswith("Sync test") for t, _, _ in family_events(w.ic).values())
        p = store(w).proof()
        if p and (p.get("passed") or p.get("failed")):
            break
    p = store(w).proof()
    assert p["passed"], (p["why"], seen_steps)
    assert seen_steps == [1, 2, 3, 4, 5, 6, 7, 8, 9], seen_steps
    assert checks == {k: True for k in range(1, 10)}, checks
    # Clean: no test event left on either calendar, no block of ours, no test exception.
    assert not any(e.get("summary", "").startswith("Sync test") for e in w.g.live().values())
    assert not any(i.startswith(("hs", "hq")) for i in w.g.live())
    assert not family_events(w.ic)
    assert not store(w).exceptions()
    assert set(p["times"]) >= {"copy appears", "copy moves", "kids block appears", "cleaned up"}
    assert not copies(w.ic, "Dane - Dentist")              # still in shadow: nothing real written
    # Two plans in a row agree, then it takes over: one line, and the real copy is made.
    for _ in range(40):
        if store(w).mode() == ss.ACTIVE:
            break
        tick(w, 60)
    assert store(w).mode() == ss.ACTIVE
    settle(w)
    assert w.told == [ON_LINE]
    assert len(copies(w.ic, "Dane - Dentist")) == 1
    assert "on," in w.e.status_line()


# -- 3. active ---------------------------------------------------------------------------------------

def puts_to(ic, path):
    return sum(1 for m, p, *_ in ic.log if m == "PUT" and p == path)


def test_active_copies_follow_and_blocks_are_kept(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    assert w.told == [ON_LINE]
    # A Personal event with a copy word gets a Family copy, once.
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    for _ in range(9):
        tick(w)
        if copies(w.ic):
            break
    [(path, (title, s, e))] = copies(w.ic).items()
    assert (title, s, e) == ("Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))
    # Another Personal change plans again before the Family read has seen the copy.
    w.e._next[FAMILY] = w.clock() + timedelta(minutes=5)
    w.g.put(timed("lunch1", "Lunch", at(TOMORROW, 12), at(TOMORROW, 13)))
    tick(w, 60)
    assert puts_to(w.ic, path) == 1, "a copy already made isn't sent again while the Family read catches up"
    settle(w, 6)
    assert puts_to(w.ic, path) == 1, "a copy already made isn't sent again while the Family read catches up"
    # Moved: the copy moves, in place.
    w.g.edit("dentist1", start={"dateTime": at(TOMORROW, 17).isoformat(), "timeZone": TZ},
             end={"dateTime": at(TOMORROW, 18).isoformat(), "timeZone": TZ})
    tick(w, 60)
    w.e._next[FAMILY] = w.clock() + timedelta(minutes=5)       # moved; Family not read again yet
    w.g.put(timed("lunch2", "Lunch", at(TOMORROW, 12), at(TOMORROW, 13)))
    tick(w, 60)
    assert puts_to(w.ic, path) == 2
    settle(w, 6)
    assert copies(w.ic) == {path: ("Dane - Dentist", at(TOMORROW, 17), at(TOMORROW, 18))}
    # Cancelled: the copy goes.
    w.g.cancel("dentist1")
    settle(w)
    assert copies(w.ic) == {}
    # A copy he deleted on his phone comes back.
    w.g.put(timed("dentist2", "Dentist", at(TOMORROW, 13), at(TOMORROW, 14)))
    settle(w)
    [path2] = copies(w.ic)
    w.ic.remove(path2)
    settle(w)
    assert copies(w.ic) == {path2: ("Dane - Dentist", at(TOMORROW, 13), at(TOMORROW, 14))}
    # A kids event in work hours: a Personal block over it.
    w.ic.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    settle(w)
    [(bid, block)] = w.g.ours().items()
    assert block["summary"] == "Watching kids (Doctor visit)"
    assert datetime.fromisoformat(block["start"]["dateTime"]) == at(TOMORROW, 10)
    assert datetime.fromisoformat(block["end"]["dateTime"]) == at(TOMORROW, 11)
    # Edited by hand: put back.
    w.g.edit(bid, summary="Lunch")
    settle(w)
    assert w.g.events[bid]["summary"] == "Watching kids (Doctor visit)"
    # Deleted by hand: recorded, and not made again.
    w.g.cancel(bid)
    settle(w, 5)
    key = store(w).owned_by_ext(bid).key
    assert ("kids", TOMORROW.isoformat(), f"family|doc1|") in store(w).exceptions()
    assert not store(w).owned(key).live
    assert w.g.ours() == {}
    assert [m for m, i in w.g.writes if i.startswith("hs")].count("POST") == 1
    assert store(w).mode() == ss.ACTIVE and w.told == [ON_LINE]
    assert not w.ledger.db.execute("SELECT * FROM sync_journal WHERE state NOT IN ('readback')").fetchall()


# -- 4. adoption -------------------------------------------------------------------------------------

def old_copy(w, n, title, start, end, key=None, state="live"):
    """A copy the old copier made itself, recorded as it records one (family_copy._insert(key, want, uid,
    "", hand=0)): href "", the event at its uid's href (put_copy)."""
    uid = f"hx-{n:032d}"
    w.ic.seed(FAMILY_PATH + uid + ".ics", caldav.build_copy_ics(uid, title, start, end, START))
    with w.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                   " created_at, updated_at) VALUES(?,?,'',0,'','',?,?,?,?,0,'','')",
                   (key or f"old{n}", uid, title, start.isoformat(), end.isoformat(), state))
    return FAMILY_PATH + uid + ".ics"


def copy_key(w, title):
    """The old copier's key for the Personal event with this title (family_copy._key), as the engine reads it."""
    _, sources = w.e.plan_now(w.clock())
    src = next(s for s in sources.values() if s.cal == PERSONAL and s.title == title)
    return family_copy._key(src.occurrence())


def uid_at(w, path):
    return props(w.ic.events[path][1])["UID"][0].split(":", 1)[1]


def old_copier_adds(w, name="Dane"):
    """The old copier's adding step (family_copy._add_new), over what Gmail and Family hold now."""
    _, sources = w.e.plan_now(w.clock())
    occ = [s.occurrence() for s in sources.values() if s.cal == PERSONAL]
    copier = family_copy.FamilyCopy(w.ledger, SimpleNamespace(client=w.cc), None, name_fn=lambda: name, tz=TZ)
    copier.writes = 0
    copier.deleted = set()
    wants = family_copy.plan(occ, name, TZ)
    family = w.cc.items_between(w.clock() - timedelta(days=1), w.clock() + timedelta(days=30), TZ)
    assert copier._add_new(wants, {family_copy._key(o): o.summary for o in occ}, family.items, name) == ""


def old_block(w, n, title, start, end, table=True):
    eid = "hb" + f"{n:032x}"
    w.g.put(timed(eid, title, start, end, extendedProperties={"private": {"harness": "family_gmail"}}))
    if table:
        with w.ledger.tx() as db:
            db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state,"
                       " missing, created_at, updated_at) VALUES(?,?,0,'',?,?,?,'live',0,'','')",
                       (f"oldg{n}", eid, title, start.isoformat(), end.isoformat()))
    return eid


def test_switch_over_adopts_matching_old_blocks_and_takes_the_rest_off(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.ic.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    kept_copy = old_copy(w, 1, "Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))
    stale_copy = old_copy(w, 2, "Dane - Doctor", at(TOMORROW, 8), at(TOMORROW, 9))
    kept_block = old_block(w, 1, "Busy (watching kids)", at(TOMORROW, 10), at(TOMORROW, 11))
    stale_block = old_block(w, 2, "Busy (drive there)", at(TOMORROW, 7), at(TOMORROW, 8))
    stranger = old_block(w, 3, "Busy (family)", at(TOMORROW, 12), at(TOMORROW, 13), table=False)
    etag = w.ic.events[kept_copy][0]
    activate(w)
    assert w.ic.events[kept_copy][0] == etag      # not rewritten
    assert kept_copy in w.ic.events and stale_copy not in w.ic.events
    assert kept_block in w.g.live() and stale_block not in w.g.live() and stranger in w.g.live()
    assert copies(w.ic) == {} and w.g.ours() == {}                                    # nothing made twice
    owned = {r.role: r for c in (PERSONAL, FAMILY) for r in store(w).owned_in(c, live_only=True).values()}
    assert set(owned) == {"copy", "kids"}
    assert owned["kids"].ext_id == kept_block and caldav.href_path(owned["copy"].ext_id) == kept_copy
    # Named for its event, once, in place.
    assert [m for m, i in w.g.writes if i == kept_block] == ["PATCH"]
    assert w.g.events[kept_block]["summary"] == "Watching kids (Doctor visit)"


def test_too_many_old_blocks_to_take_off_holds_the_switch_over(w, monkeypatch):
    classify(w, monkeypatch, {})
    for n in range(21):
        old_copy(w, n + 10, "Dane - Doctor", at(TOMORROW, 8) + timedelta(days=n), at(TOMORROW, 9) + timedelta(days=n))
    proof_passed(w)
    tick(w)
    tick(w, 16 * 60)
    tick(w, 16 * 60)
    assert store(w).mode() == ss.SHADOW
    h = store(w).health("switch|legacy")
    assert h is not None and "21 old blocks" in h.detail
    assert len(family_events(w.ic)) == 21
    # Fewer later (the old copier took some off), well past that item's deadline: it takes over and stays on.
    for path in sorted(family_events(w.ic))[:5]:
        w.ic.remove(path)
    tick(w, 2 * 3600)
    for _ in range(40):
        if store(w).mode() == ss.ACTIVE:
            break
        tick(w, 60)
    settle(w)
    assert store(w).mode() == ss.ACTIVE and store(w).health("switch|legacy") is None
    assert family_events(w.ic) == {}


# -- 5. a calendar that can't be read ------------------------------------------------------------------

def test_failing_family_read_deletes_nothing_tells_once_and_says_when_it_works_again(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    settle(w)
    [path] = copies(w.ic)
    tick(w, 3600, 25)                                   # past the first day, where a problem rolls back
    assert store(w).mode() == ss.ACTIVE
    w.ic.fail_reports = True
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim", at(TOMORROW, 18), at(TOMORROW, 19)))
    for _ in range(9):
        tick(w)
        if store(w).health("read|family"):
            break
    w.g.cancel("dentist1")                              # its copy would come off, if Family could be read
    tick(w, 60, 3)
    assert path in w.ic.events, "nothing comes off a calendar that can't be read"
    h = store(w).health("read|family")
    assert h is not None and h.cleared_at is None
    assert w.told == [ON_LINE]
    tick(w, 60, 14)                                     # past 15 minutes: one line
    assert w.told[1:] == ["Calendar sync couldn't read the Family calendar: Family couldn't be read."]
    tick(w, 60, 20)
    assert len(w.told) == 2
    assert path in w.ic.events
    w.ic.fail_reports = False
    settle(w)
    assert w.told[2:] == ["Calendar sync is working again."]
    assert path not in w.ic.events                      # read again, the copy of the cancelled event goes
    settle(w)
    assert len(w.told) == 3 and store(w).health("read|family") is None


GMAIL_DOWN = "Calendar sync couldn't read your Gmail calendar: Google couldn't be read."
FAMILY_DOWN = "Calendar sync couldn't read the Family calendar: Family couldn't be read."
OVER = "Calendar sync is working again."


def lose(w, monkeypatch):
    """Calendars in `down` can't be read. Active, with nothing said yet but that it is on."""
    down = set()
    for cal, name, why in ((PERSONAL, "read_personal", "Google"), (FAMILY, "read_family", "Family")):
        def read(*a, _real=getattr(sync_engine.sync_read, name), _cal=cal, _why=why, **k):
            if _cal in down:
                return sync_engine.sync_read.Read(_cal, False, False, why=f"{_why} couldn't be read")
            return _real(*a, **k)
        monkeypatch.setattr(sync_engine.sync_read, name, read)
    classify(w, monkeypatch, {})
    activate(w)
    w.told.clear()
    return down


def test_a_lost_network_is_one_line_and_one_when_both_calendars_are_back(w, monkeypatch):
    down = lose(w, monkeypatch)
    down |= {PERSONAL, FAMILY}
    tick(w, 60, 120)
    assert w.told == [FAMILY_DOWN + "\n\n" + GMAIL_DOWN]
    down.clear()
    tick(w, 60, 10)
    assert w.told[1:] == [OVER]


def test_working_again_is_not_said_while_one_calendar_is_still_down(w, monkeypatch):
    down = lose(w, monkeypatch)
    down.add(FAMILY)
    tick(w, 60, 20)
    down.add(PERSONAL)                                  # a new problem, later: said on its own
    tick(w, 60, 50)
    assert w.told == [FAMILY_DOWN, GMAIL_DOWN]
    down.remove(FAMILY)
    tick(w, 60, 5)
    down.add(FAMILY)                                    # back before he was told it was over: he knows
    tick(w, 60, 30)
    down.remove(FAMILY)
    tick(w, 60, 5)
    assert w.told == [FAMILY_DOWN, GMAIL_DOWN]
    down.clear()
    tick(w, 60, 5)
    assert w.told[2:] == [OVER]


def test_at_night_a_line_waits_for_the_morning_and_what_is_over_by_then_is_not_said(w, monkeypatch):
    down = lose(w, monkeypatch)
    w.clock.t = at(TOMORROW, 22, 30)
    down.add(FAMILY)
    tick(w, 600, 12)
    assert store(w).due_untold(w.clock())
    down.clear()
    tick(w, 600, 3)
    assert w.told == [] and store(w).health("read|family") is None
    down.add(FAMILY)
    while w.clock() < at(TOMORROW + timedelta(days=1), 6, 50):
        tick(w, 600)
    assert w.told == []
    tick(w, 600, 2)
    assert w.told == [FAMILY_DOWN]


def test_a_problem_back_at_night_in_other_words_still_gets_its_working_again(w, monkeypatch):
    down = lose(w, monkeypatch)
    w.clock.t = at(TOMORROW, 21)
    down.add(FAMILY)
    tick(w, 60, 20)
    assert w.told == [FAMILY_DOWN]
    w.clock.t = at(TOMORROW, 23)
    down.clear()
    tick(w, 60, 3)
    store(w).raise_health(Issue("read|family", "read", "Another reason.", w.clock() + timedelta(minutes=15)))
    tick(w, 60, 10)                                     # read again: over, and its row is gone as never told
    assert store(w).health("read|family") is None and w.told == [FAMILY_DOWN]
    w.clock.t = at(TOMORROW + timedelta(days=1), 7, 5)
    tick(w, 60, 3)
    assert w.told == [FAMILY_DOWN, OVER]


def test_a_read_problem_over_by_seven_is_never_said(w, monkeypatch):
    down = lose(w, monkeypatch)
    w.clock.t = at(TOMORROW, 23)
    down.add(FAMILY)
    while w.clock() < at(TOMORROW + timedelta(days=1), 6, 55):
        tick(w, 300)
    down.clear()
    tick(w, 60, 30)
    assert w.told == [] and not store(w).open_health()


@pytest.mark.parametrize("hour,at_once", [(6, True), (9, False)])
def test_a_write_failure_at_night_is_said_at_once_only_for_something_before_seven(w, monkeypatch, hour, at_once):
    """Past the first day (no roll back), a block that can't be written. For a 6 AM event he hears at once, at
    night; for a 9 AM one, in the morning."""
    classify(w, monkeypatch, {"Swim meet": "attend"})
    activate(w)
    w.told.clear()
    w.clock.t = at(TOMORROW, 23)
    settle(w)
    w.g.fail = {"POST": 400, "PUT": 400}
    sat = TOMORROW + timedelta(days=1)
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim meet", at(sat, hour), at(sat, hour + 1)))
    while w.clock() < at(sat, 6, 50):
        tick(w, 120)
    said = ["Calendar sync couldn't make some changes: Google refused the change; it keeps trying."]
    assert store(w).mode() == ss.ACTIVE and w.told == (said if at_once else [])
    tick(w, 120, 10)
    assert w.told == said


def test_one_outage_seen_minutes_apart_on_each_calendar_is_one_line(w, monkeypatch):
    """Family fails first; Gmail's failure is seen 8 minutes later (within one polling skew): one line, at
    Family's deadline, and nothing more when Gmail's own deadline passes."""
    down = lose(w, monkeypatch)
    down.add(FAMILY)
    tick(w, 60, 8)
    down.add(PERSONAL)
    tick(w, 60, 60)
    assert w.told == [FAMILY_DOWN + "\n\n" + GMAIL_DOWN]
    down.clear()
    tick(w, 60, 5)
    assert w.told[1:] == [OVER]


def test_a_restart_right_after_working_again_is_sent_may_say_it_again_but_never_loses_it(w, monkeypatch):
    down = lose(w, monkeypatch)
    down.add(FAMILY)
    tick(w, 60, 20)
    assert w.told == [FAMILY_DOWN]
    down.clear()

    def dies(text):
        w.told.append(text)
        if text == OVER:
            raise KeyboardInterrupt            # the App stops the moment the line is out
    w.e.notify = dies
    with pytest.raises(KeyboardInterrupt):
        tick(w, 60, 10)
    w.e = w.make()                             # restarted: not recorded as said, so said again, once
    tick(w, 60, 30)
    assert w.told == [FAMILY_DOWN, OVER, OVER] and not store(w).cleared_told()


WRITE_DOWN = "Calendar sync couldn't make some changes: Google refused the change; it keeps trying."


def flaky(w, part: str) -> None:
    """The first line containing `part` fails to send; everything else goes out."""
    failed = []

    def send(text):
        if part in text and not failed:
            failed.append(text)
            raise OSError("Discord didn't answer")
        w.told.append(text)
    w.e.notify = send


def test_working_again_that_failed_to_send_goes_out_next_cycle_once(w, monkeypatch):
    down = lose(w, monkeypatch)
    down.add(FAMILY)
    tick(w, 60, 20)
    down.clear()
    flaky(w, OVER)
    tick(w, 60, 30)
    assert w.told == [FAMILY_DOWN, OVER] and not store(w).cleared_told()


def swim_at_night(w, monkeypatch, hour: int, minute: int = 0):
    """Active, past the first day, 11 PM: a Swim meet the next morning at `hour`, written to Google."""
    classify(w, monkeypatch, {"Swim meet": "attend"})
    activate(w)
    w.told.clear()
    w.clock.t = at(TOMORROW, 23)
    settle(w)
    sat = TOMORROW + timedelta(days=1)
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim meet", at(sat, hour, minute), at(sat, hour + 1)))
    return sat


def test_an_urgent_write_failure_at_night_that_failed_to_send_goes_out_next_cycle_once(w, monkeypatch):
    w.g.fail = {"POST": 400, "PUT": 400}
    swim_at_night(w, monkeypatch, 6)
    flaky(w, WRITE_DOWN)
    settle(w, 30)
    assert w.told == [WRITE_DOWN]


def test_a_write_failure_at_6_15_for_6_45_is_said_at_once(w, monkeypatch):
    classify(w, monkeypatch, {"Swim meet": "attend"})
    activate(w)
    w.told.clear()
    sat = TOMORROW + timedelta(days=1)
    w.clock.t = at(sat, 6, 10)
    settle(w)
    w.g.fail = {"POST": 400, "PUT": 400}
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim meet", at(sat, 6, 45), at(sat, 8)))
    settle(w, 5)
    assert w.told == [WRITE_DOWN]


@pytest.mark.parametrize("old,new", [(6, 9), (9, 6)])
def test_a_failed_move_at_night_from_or_to_before_seven_is_said_at_once(w, monkeypatch, old, new):
    sat = swim_at_night(w, monkeypatch, old)
    settle(w, 10)
    assert w.told == [] and w.g.ours()
    w.g.fail = {"POST": 400, "PUT": 400, "PATCH": 400, "DELETE": 400}
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim meet", at(sat, new), at(sat, new + 1)))
    settle(w, 10)
    assert w.told == [WRITE_DOWN]


def test_a_restart_at_night_with_a_write_failure_open_says_it(w, monkeypatch):
    """After a restart the time of the block is unknown: it can't be weighed as able to wait."""
    classify(w, monkeypatch, {})
    activate(w)
    w.told.clear()
    w.clock.t = at(TOMORROW, 23)
    store(w).raise_health(Issue("write|any", "write", WRITE_DOWN, w.clock() - timedelta(minutes=1)))
    w.e = w.make()
    w.e._health_lines(w.clock())
    assert w.told == [WRITE_DOWN]


def test_a_departure_exactly_at_the_morning_cutoff_is_not_held(w):
    w.clock.t = at(TOMORROW, 23)
    cutoff = at(TOMORROW + timedelta(days=1), 7) + sync_engine.SKEW
    for when, held in ((cutoff, False), (cutoff + timedelta(minutes=1), True)):
        w.e._when["k"] = when
        assert w.e._can_wait(SimpleNamespace(key="k", kind="write"), w.clock()) is held


def test_a_write_failure_beside_a_told_read_failure_is_told_when_the_read_is_over(w):
    """Both begin together; the read is told and recovers; the writes go on failing: told too."""
    t0 = w.clock()
    store(w).raise_health(Issue("read|family", "read", FAMILY_DOWN, t0 + timedelta(minutes=15)))
    store(w).raise_health(Issue("write|any", "write", WRITE_DOWN, t0 + timedelta(hours=1)))
    w.clock.advance(minutes=16)
    w.e._health_lines(w.clock())
    store(w).clear_health("read|family")
    w.clock.advance(minutes=45)
    w.e._health_lines(w.clock())
    assert w.told == [FAMILY_DOWN, WRITE_DOWN]


def test_a_read_failure_fifteen_minutes_after_a_told_one_gets_its_own_line(w):
    t0 = w.clock()
    store(w).raise_health(Issue("read|family", "read", FAMILY_DOWN, t0 + timedelta(minutes=15)))
    w.clock.advance(minutes=15)
    w.e._health_lines(w.clock())
    store(w).raise_health(Issue("read|personal", "read", GMAIL_DOWN, w.clock() + timedelta(minutes=45)))
    w.clock.advance(minutes=46)
    w.e._health_lines(w.clock())
    assert w.told == [FAMILY_DOWN, GMAIL_DOWN]


def run_off(inst: str, day: str, minute: int) -> Issue:
    key = f"{sync_engine.RUN_OFF}|{FAMILY}|uid-maple|{inst}|drop"
    return Issue(key, sync_engine.RUN_OFF, f"I left one school run off your calendar: the drop-off for Maple on "
                 f"Tue Dec {day} at 8:{minute} AM. It's too close to the drop-off for Oak at 8:35 AM.", START)


def test_a_run_whose_words_go_a_b_a_in_one_batch_is_told_each_change_and_ends_on_a(w):
    store(w).set_mode(ss.ACTIVE)
    batch = [run_off("20261215", "15", 30), run_off("20261222", "22", 28), run_off("20261229", "29", 30)]
    for issue in batch:
        store(w).raise_health(issue)
    w.e._run_off_lines(w.clock())
    [said] = w.told
    assert said.split("\n\n")[:3] == [i.detail for i in batch]
    [kept] = json.loads(w.ledger.get_meta(sync_engine.RUN_OFF_SAID)).values()
    assert "8:30 AM" in kept["text"] and all(store(w).health(i.key).told_at for i in batch)


def test_a_kept_run_with_no_time_is_as_if_never_said(w):
    store(w).set_mode(ss.ACTIVE)
    w.ledger.set_meta(sync_engine.RUN_OFF_SAID, json.dumps({"x": {"text": "y"}, "old words": ""}))
    store(w).raise_health(run_off("20261215", "15", 30))
    w.e._run_off_lines(w.clock())
    assert len(w.told) == 1


# -- 6. many removals at once ---------------------------------------------------------------------------

def test_many_sources_gone_in_one_delta_wait_for_a_full_read(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    for n in range(12):
        day = TOMORROW + timedelta(days=n)
        w.g.put(timed(f"dentist{n}", "Dentist", at(day, 15), at(day, 16)))
    settle(w)
    assert len(copies(w.ic)) == 12
    for n in range(12):
        w.g.cancel(f"dentist{n}")
    asked = len(w.g.queries)
    tick(w, 60)
    assert len(copies(w.ic)) == 12, "held for a full read"
    full_reads = [q for q in w.g.queries[asked:] if "syncToken" not in q]
    assert not full_reads
    tick(w)
    assert [q for q in w.g.queries[asked:] if "syncToken" not in q], "a full read of Gmail was asked for"
    settle(w)
    assert copies(w.ic) == {}


# -- 7 and 8. rolling back -----------------------------------------------------------------------------

def test_failed_writes_in_the_first_day_roll_back_then_a_new_build_starts_over(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor A": "kids", "Doctor B": "kids", "Doctor C": "kids", "Doctor D": "kids"})
    w.ic.seed(FAMILY_PATH + "a.ics", fam_ics("a", "Doctor A", at(TOMORROW, 9), at(TOMORROW, 10)))
    w.ic.seed(FAMILY_PATH + "b.ics", fam_ics("b", "Doctor B", at(TOMORROW, 11), at(TOMORROW, 12)))
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    assert len(w.g.ours()) == 2 and len(copies(w.ic)) == 1
    with w.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                   " created_at, updated_at) VALUES('k','u','h',0,'','','t','s','e','gone',0,'','')")
        db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state, missing,"
                   " created_at, updated_at) VALUES('k','e',0,'','t','s','e','gone',0,'','')")
    a_id = next(i for i, e in w.g.ours().items() if datetime.fromisoformat(e["start"]["dateTime"]) == at(TOMORROW, 9))
    b_id = next(i for i in w.g.ours() if i != a_id)
    w.g.edit(a_id, summary="Lunch")                     # his edit, not put back before the roll back
    w.g.fail = {"POST": 400, "PATCH": 400}
    w.ic.seed(FAMILY_PATH + "c.ics", fam_ics("c", "Doctor C", at(TOMORROW, 13), at(TOMORROW, 14)))
    w.ic.seed(FAMILY_PATH + "d.ics", fam_ics("d", "Doctor D", at(TOMORROW, 14), at(TOMORROW, 15)))
    tick(w, 180)
    assert store(w).mode() == ss.ROLLED_BACK
    assert w.told[1:] == ["The new calendar sync handed back to the old one: several changes failed in its first "
                          "day. Nothing for you to do; I'm fixing it."]
    assert a_id in w.g.live() and w.g.events[a_id]["summary"] == "Lunch"     # his edit stays
    assert b_id not in w.g.live() and copies(w.ic) == {}
    # Only the old copiers' live rows go; a row in any other state (his doing) stays.
    assert [tuple(r) for r in w.ledger.db.execute("SELECT key, state FROM family_copies")] == [("k", "gone")]
    assert [tuple(r) for r in w.ledger.db.execute("SELECT key, state FROM family_gmail")] == [("k", "gone")]
    assert w.e.holds_old() is False
    # The same build stays handed back.
    w.g.fail = {}
    writes = len(w.g.writes) + len([x for x in w.ic.log if x[0] in ("PUT", "DELETE")])
    settle(w)
    assert store(w).mode() == ss.ROLLED_BACK
    assert len(w.g.writes) + len([x for x in w.ic.log if x[0] in ("PUT", "DELETE")]) == writes
    # A new build starts over in shadow, and leaves his edited block alone.
    w.opt["build"] = "b2"
    w.e = w.make()
    settle(w, 5)
    assert store(w).mode() == ss.SHADOW
    assert a_id in w.g.live() and w.g.events[a_id]["summary"] == "Lunch"


def test_turning_it_off_while_active_rolls_back(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    assert len(copies(w.ic)) == 1
    w.opt["mode"] = "off"
    tick(w)
    assert store(w).mode() == ss.ROLLED_BACK and copies(w.ic) == {}
    assert w.told[-1].startswith("The new calendar sync handed back to the old one: the sync was turned off")
    tick(w)
    assert store(w).mode() == ss.OFF and w.e.status_line() == "Calendar sync: off."


# -- 9. a restart in the middle of a write -----------------------------------------------------------------

def test_restart_settles_a_sent_write_by_reading_it_before_any_retry(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    fence = store(w).fence()
    # A copy whose PUT landed, and a kids block whose POST never got out, both left "sent".
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.ic.seed(FAMILY_PATH + "doc1.ics", fam_ics("doc1", "Doctor visit", at(TOMORROW, 10), at(TOMORROW, 11)))
    tick(w, 180)
    plan, _ = w.e.plan_now(w.clock())
    # Undo what the cycles did, so the journal says "sent" and the calendars say landed / not landed.
    copy = next(x for x in plan.wants.values() if x.role == "copy")
    kids = next(x for x in plan.wants.values() if x.role == "kids")
    with w.ledger.tx() as db:
        db.execute("DELETE FROM sync_owned")
        db.execute("DELETE FROM sync_journal")
    for i in list(w.g.ours()):
        del w.g.events[i], w.g.changed_at[i]
    for p in [p for p in w.ic.events if p.rsplit("/", 1)[-1].startswith("hs-")]:
        w.ic.remove(p)
    href = FAMILY_URL + caldav_uid(copy.key) + ".ics"
    j1 = store(w).plan(copy.key, FAMILY, "create", href, 0, None, _after(copy), fence)
    assert store(w).mark_sent(j1, fence)
    w.ic.seed(FAMILY_PATH + caldav_uid(copy.key) + ".ics",
              caldav.build_sync_ics(caldav_uid(copy.key), copy.key, copy.title, copy.start, copy.end, START))
    j2 = store(w).plan(kids.key, PERSONAL, "create", google_id(kids.key, 0), 0, None, _after(kids), fence)
    assert store(w).mark_sent(j2, fence)
    puts = len([x for x in w.ic.log if x[0] == "PUT"])
    w.g.writes.clear()
    w.e = w.make()                                      # the restart
    tick(w)
    assert store(w).journal(j1).state == ss.READBACK and store(w).owned(copy.key).live
    assert store(w).journal(j2).state == ss.FAILED      # read first: it never landed
    assert len([x for x in w.ic.log if x[0] == "PUT"]) == puts, "the landed copy isn't sent again"
    assert len(copies(w.ic)) == 1
    assert w.g.writes == [("POST", google_id(kids.key, 0))]      # then made once
    assert len(w.g.ours()) == 1 and store(w).unresolved() == []


# -- 10. fixes after review: roll back keeps his rows, adoption of the old copier's own, cycle errors, trips --

def all_day(eid, title, first, last):
    return {"id": eid, "summary": title, "start": {"date": first.isoformat()},
            "end": {"date": (last + timedelta(days=1)).isoformat()}}


def test_roll_back_keeps_a_removed_row_and_the_old_copier_doesnt_make_that_copy_again(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    proof_passed(w)                                     # no live self-test in the way
    tick(w)
    removed = copy_key(w, "Dentist")
    with w.ledger.tx() as db:                           # he took the old copier's copy off, before the switch
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                   " created_at, updated_at) VALUES(?,?,'',0,'','Dentist','Dane - Dentist',?,?,'removed',0,'','')",
                   (removed, family_copy._uid(removed), at(TOMORROW, 15).isoformat(), at(TOMORROW, 16).isoformat()))
    activate(w)
    w.opt["mode"] = "off"
    tick(w)
    assert store(w).mode() == ss.ROLLED_BACK and copies(w.ic) == {}
    assert w.ledger.db.execute("SELECT state FROM family_copies WHERE key=?", (removed,)).fetchone()[0] == "removed"
    old_copier_adds(w)
    assert family_events(w.ic) == {}, "what he took off stays off"


def test_an_edited_block_the_roll_back_kept_gets_no_duplicate(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    w.g.put(timed("pt1", "PT", at(TOMORROW, 9), at(TOMORROW, 10)))
    proof_passed(w)
    tick(w)
    # The old copier's PT copy, which he moved two hours later on his phone: it left it alone (hands_off).
    edited = old_copy(w, 7, "Dane - PT", at(TOMORROW, 11), at(TOMORROW, 12), key=copy_key(w, "PT"), state="hands_off")
    activate(w)
    # The sync's own Dentist copy, which he renamed: the roll back keeps it as his.
    [path] = copies(w.ic, "Dane - Dentist")
    w.ic.human_edit(path, "SUMMARY:Dane - Dentist", "SUMMARY:Dane - Dentist (Dr Lee)")
    w.opt["mode"] = "off"
    tick(w)
    assert store(w).mode() == ss.ROLLED_BACK
    assert w.ledger.db.execute("SELECT state FROM family_copies WHERE uid=?",
                               ("hx-" + f"{7:032d}",)).fetchone()[0] == "hands_off"
    old_copier_adds(w)
    titles = sorted(v[0] for v in family_events(w.ic).values())
    assert titles == ["Dane - Dentist (Dr Lee)", "Dane - PT"], titles
    assert family_events(w.ic)[edited][1] == at(TOMORROW, 11)


def test_a_roll_back_whose_removals_fail_holds_the_old_copiers_and_retries(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    [path] = copies(w.ic)
    w.ic.fail_deletes = True
    w.opt["mode"] = "off"
    tick(w)
    assert store(w).mode() == ss.ROLLED_BACK and path in w.ic.events
    assert w.e.holds_old() is True, "the old copiers wait while a block of the sync's is still there"
    tick(w, 60, 3)
    assert store(w).mode() == ss.ROLLED_BACK and w.e.holds_old() is True
    w.ic.fail_deletes = False
    tick(w, 60)
    assert path not in w.ic.events and w.e.holds_old() is False
    tick(w)
    assert store(w).mode() == ss.OFF


def test_take_over_adopts_a_copy_the_old_copier_made_itself_and_an_update_keeps_its_uid(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    proof_passed(w)
    tick(w)
    path = old_copy(w, 3, "Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16), key=copy_key(w, "Dentist"))
    assert w.ledger.db.execute("SELECT href, hand FROM family_copies").fetchone()[:] == ("", 0)
    activate(w)
    assert copies(w.ic) == {} and list(family_events(w.ic)) == [path], "adopted, no second copy"
    [row] = store(w).owned_in(FAMILY, live_only=True).values()
    assert caldav.href_path(row.ext_id) == path
    # Moved on Gmail: the adopted copy moves in place, keeping its uid at its href.
    w.g.edit("dentist1", start={"dateTime": at(TOMORROW, 17).isoformat(), "timeZone": TZ},
             end={"dateTime": at(TOMORROW, 18).isoformat(), "timeZone": TZ})
    settle(w, 6)
    assert family_events(w.ic) == {path: ("Dane - Dentist", at(TOMORROW, 17), at(TOMORROW, 18))}
    assert uid_at(w, path) == "hx-" + f"{3:032d}"
    assert not w.ledger.db.execute("SELECT * FROM sync_journal WHERE state NOT IN ('readback')").fetchall()
    assert store(w).health("write|any") is None


def test_a_cycle_that_raises_raises_one_health_item_told_once_past_its_deadline(w, monkeypatch):
    classify(w, monkeypatch, {})
    real = w.e._cycle

    def broken(now):
        raise RuntimeError("boom")
    w.e._cycle = broken
    tick(w)
    tick(w, 60)
    assert len(w.errors) >= 2
    [h] = [h for h in store(w).open_health() if h.key == "cycle|any"]
    assert h.kind == "write" and h.detail == "Calendar sync stopped working; it keeps trying."
    first_due = h.due
    assert w.told == []
    tick(w, 60 * 20, 3)                                # past its deadline: told once
    assert store(w).health("cycle|any").due == first_due
    assert w.told == ["Calendar sync stopped working; it keeps trying."]
    tick(w, 60 * 20, 3)
    assert w.told == ["Calendar sync stopped working; it keeps trying."]
    w.e._cycle = real
    w.e.poke()
    tick(w)
    tick(w)
    assert w.told[1:] == ["Calendar sync is working again."] and store(w).health("cycle|any") is None
    w.errors.clear()


def test_a_trip_over_a_day_whose_copy_is_there_keeps_and_follows_it(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    [path] = copies(w.ic, "Dane - Dentist")
    w.g.put(all_day("stay1", "Stay at Hilton", TOMORROW, TOMORROW + timedelta(days=2)))
    settle(w)
    assert copies(w.ic, "Dane - Dentist") == {path: ("Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16))}
    w.g.edit("dentist1", start={"dateTime": at(TOMORROW, 17).isoformat(), "timeZone": TZ},
             end={"dateTime": at(TOMORROW, 18).isoformat(), "timeZone": TZ})
    settle(w, 6)
    assert copies(w.ic, "Dane - Dentist") == {path: ("Dane - Dentist", at(TOMORROW, 17), at(TOMORROW, 18))}
    # A new event inside the trip gets no copy.
    w.g.put(timed("pt1", "PT", at(TOMORROW + timedelta(days=1), 9), at(TOMORROW + timedelta(days=1), 10)))
    settle(w)
    assert copies(w.ic, "Dane - PT") == {}
    assert [v[0] for v in copies(w.ic).values()].count("Dane - away") == 1


def test_a_trip_over_a_day_with_no_copy_adds_none(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(all_day("stay1", "Stay at Hilton", TOMORROW, TOMORROW + timedelta(days=2)))
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    activate(w)
    assert copies(w.ic, "Dane - Dentist") == {}
    assert [v[0] for v in copies(w.ic).values()] == ["Dane - away"]


def test_a_trip_added_later_takes_off_the_kids_block_already_there(w, monkeypatch):
    classify(w, monkeypatch, {"Haircut": "kids"})
    for d in (0, 3):
        day = TOMORROW + timedelta(days=d)
        w.ic.seed(FAMILY_PATH + f"cut{d}.ics", fam_ics(f"cut{d}", "Haircut", at(day, 13), at(day, 14)))
    activate(w)

    def kids():
        return sorted(e["start"]["dateTime"][:10] for e in w.g.ours().values()
                      if e["extendedProperties"]["private"]["sync_key"].startswith("kids|"))
    assert kids() == ["2026-12-11", "2026-12-14"]
    w.g.put(all_day("stay1", "Stay at Hilton", TOMORROW - timedelta(days=1), TOMORROW + timedelta(days=2)))
    settle(w)
    assert kids() == ["2026-12-14"]
    w.g.cancel("stay1")                                 # the trip is off: he has them again
    settle(w)
    assert kids() == ["2026-12-11", "2026-12-14"]


def test_the_self_test_asks_for_its_kids_block_on_a_day_he_is_home(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(all_day("stay1", "Stay at Hilton", TOMORROW + timedelta(days=3), TOMORROW + timedelta(days=4)))
    w.clock.t = at(TOMORROW, 12)                        # Friday: the next work days, Monday and Tuesday, are away
    tick(w)
    slot = json.loads(w.ledger.get_meta(sync_proof.STATE))["work"]
    assert datetime.fromisoformat(slot) == at(TOMORROW + timedelta(days=5), 9)


def test_the_self_test_chooses_no_slot_before_there_is_a_plan(w, monkeypatch):
    classify(w, monkeypatch, {})
    store(w).set_mode(ss.SHADOW)
    assert w.e.last_plan is None
    w.e.proof.step(w.clock())
    assert w.ledger.get_meta(sync_proof.STATE) is None
    tick(w)
    assert json.loads(w.ledger.get_meta(sync_proof.STATE))["work"]


def test_take_over_keeps_an_old_copiers_copy_inside_a_trip(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(all_day("stay1", "Stay at Hilton", TOMORROW, TOMORROW + timedelta(days=2)))
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    proof_passed(w)
    tick(w)
    path = old_copy(w, 4, "Dane - Dentist", at(TOMORROW, 15), at(TOMORROW, 16), key=copy_key(w, "Dentist"))
    activate(w)
    assert path in w.ic.events and copies(w.ic, "Dane - Dentist") == {}, "adopted where it is, not taken off"
    owned = {r.role: r for r in store(w).owned_in(FAMILY, live_only=True).values()}
    assert caldav.href_path(owned["copy"].ext_id) == path
