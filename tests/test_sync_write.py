"""The one sync's writing (ONESYNC.md "Writing"): reconcile, and the journaled, guarded writes with
their read-back, on Google and on iCloud. All names and addresses are invented."""
import json
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, unquote, urlsplit
from zoneinfo import ZoneInfo

import pytest

from harness import caldav, google_cal
from harness import sync_store as ss
from harness.net import HttpResponse, TransportError
from harness.sync_model import FAMILY, PERSONAL, Want
from harness.sync_store import OwnedRow, SyncStore
from harness.sync_write import (CONFLICT, CREATE, DELETE, EXCEPTION, FENCED, RECORDED, RECREATE, UPDATE, Block,
                                CalDavWriter, GoogleWriter, Op, caldav_block, caldav_uid, google_id, reconcile,
                                want_hash)
from fake_caldav import APP_PASSWORD, APPLE_ID, FAMILY_PATH, FAMILY_URL, FakeICloud, no_network, props  # noqa: F401

TZ = ZoneInfo("America/Chicago")
ADDRESS = "owner@example.com"
T = datetime(2026, 10, 22, 9, 0, tzinfo=TZ)
KEY = "kids|family|uid-1@example.com|"
COPY_KEY = "copy|personal|uid-2@example.com||Sam - Dentist"


# -- a small fake of Google's events API, for the writes the sync makes ------------------------

class FakeGoogleWrites:
    """As strict as Google on what the writer relies on: a fixed id taken twice is 409 (a deleted one
    too), a change or removal needs If-Match (412 when stale), a deleted event reads as cancelled
    (by default with only its id and status, as Google only guarantees), and an answer can be lost
    after the write lands."""

    def __init__(self):
        self.events = {}
        self.calls = []              # (method, id)
        self.fail = {}               # method -> status, or "drop" (no answer, nothing done)
        self.lose_answer = False     # the next write lands, then its answer is lost
        self.full_tombstones = False
        self.n = 0

    def _etag(self):
        self.n += 1
        return f'"{self.n}"'

    def writes(self):
        return [m for m, _ in self.calls if m != "GET"]

    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        parts = urlsplit(url)
        assert parts.hostname in google_cal.HOSTS
        assert headers["Authorization"] == "Bearer tok"
        path = unquote(parts.path)
        assert path.startswith(f"/calendar/v3/calendars/{ADDRESS}/events"), path
        uid = path.split("/events", 1)[1].strip("/")
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        self.calls.append((method, uid or json.loads(body)["id"]))
        failure = self.fail.get(method)
        if failure == "drop":
            raise TransportError("timeout")
        if failure:
            return HttpResponse(failure, {}, b"{}")
        if method != "GET":
            assert query.get("sendUpdates") == "none"
        if method == "POST":
            event = json.loads(body)
            if event["id"] in self.events:
                return HttpResponse(409, {}, b"{}")
            assert "description" not in event and "attendees" not in event and "recurrence" not in event
            self.events[event["id"]] = {**event, "etag": self._etag()}
            return self._maybe_lost(HttpResponse(200, {}, json.dumps(self.events[event["id"]]).encode()))
        e = self.events.get(uid)
        if e is None:
            return HttpResponse(404, {}, b"{}")
        if method == "GET":
            if e["status"] == "cancelled" and not self.full_tombstones:
                return HttpResponse(200, {}, json.dumps({"id": uid, "status": "cancelled"}).encode())
            return HttpResponse(200, {}, json.dumps(e).encode())
        assert headers.get("If-Match"), "a change must be only to the version read"
        if headers["If-Match"] != e["etag"]:
            return HttpResponse(412, {}, b"{}")
        if method == "DELETE":
            if e["status"] == "cancelled":
                return HttpResponse(410, {}, b"{}")
            e["status"], e["etag"] = "cancelled", self._etag()
            return self._maybe_lost(HttpResponse(204, {}, b""))
        assert method == "PUT"
        self.events[uid] = {**json.loads(body), "etag": self._etag()}
        return self._maybe_lost(HttpResponse(200, {}, json.dumps(self.events[uid]).encode()))

    def _maybe_lost(self, answer):
        if self.lose_answer:
            self.lose_answer = False
            raise TransportError("timeout")
        return answer

    def hand_edit(self, uid, **fields):
        self.events[uid].update(fields)
        self.events[uid]["etag"] = self._etag()

    def he_deletes(self, uid):
        self.events[uid]["status"] = "cancelled"
        self.events[uid]["etag"] = self._etag()


def want(key=KEY, cal=PERSONAL, title="Busy (watching kids)", start=T, hours=1, role="kids",
         source="family|uid-1@example.com|"):
    end = start + timedelta(hours=hours) if isinstance(start, datetime) else start + timedelta(days=hours)
    return Want(cal, key, role, title, start, end, not isinstance(start, datetime), source,
                start.isoformat()[:10])


def owned_for(w: Want, ext_id: str, etag: str, *, cal=None, href="", state=ss.LIVE, gen=0) -> OwnedRow:
    return OwnedRow(key=w.key, cal=cal or w.cal, ext_id=ext_id, href=href, etag=etag, gen=gen, role=w.role,
                    title=w.title, start=w.start, end=w.end, all_day=w.all_day, source=w.source, day=w.day,
                    state=state, written_at="2026-10-21T13:00:00+00:00", written_hash=want_hash(w))


@pytest.fixture
def g(ledger, clock):
    fake = FakeGoogleWrites()
    client = google_cal.GoogleCalendar(fake, lambda: "k", clock)
    client._token = ("k", "tok", clock() + timedelta(days=365))      # signed in: the sign-in has its own tests
    store = SyncStore(ledger)
    fence = store.set_mode(ss.ACTIVE)
    return SimpleNamespace(fake=fake, store=store, fence=fence, w=GoogleWriter(client, ADDRESS, store, tz=str(TZ)))


@pytest.fixture
def c(ledger):
    fake = FakeICloud()
    client = caldav.FamilyCalDav(fake, lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL))
    store = SyncStore(ledger)
    fence = store.set_mode(ss.ACTIVE)
    return SimpleNamespace(fake=fake, store=store, fence=fence, w=CalDavWriter(client, store))


def states(store, key):
    return [(j.op, j.gen, j.state) for j in store.journal_for(key)]


# -- reconcile -------------------------------------------------------------------------------

YES, NO = (lambda row: True), (lambda row: False)


def test_reconcile_creates_a_want_with_no_block_and_leaves_a_true_one():
    w = want()
    assert reconcile(PERSONAL, {w.key: w}, {}, {}, NO) == [Op(CREATE, PERSONAL, w.key, w, None)]
    row = owned_for(w, "hs1", '"1"')
    block = Block(w.title, w.start.astimezone(ZoneInfo("UTC")), w.end, False, '"1"')   # read in another offset
    assert reconcile(PERSONAL, {w.key: w}, {w.key: row}, {"hs1": block}, NO) == []


def test_reconcile_puts_a_hand_edited_block_back_guarded_by_the_version_read():
    w = want()
    row = owned_for(w, "hs1", '"1"')
    edited = Block("Lunch", w.start, w.end, False, '"7"')
    assert reconcile(PERSONAL, {w.key: w}, {w.key: row}, {"hs1": edited}, NO) == [
        Op(UPDATE, PERSONAL, w.key, w, row, '"7"')]
    moved = want(start=T + timedelta(hours=1))           # the want moved on: back to it, with the version written
    assert reconcile(PERSONAL, {w.key: moved}, {w.key: row}, {}, NO) == [Op(UPDATE, PERSONAL, w.key, moved, row, '"1"')]


def test_reconcile_personal_block_deleted_by_hand_is_an_exception_not_a_write():
    w = want()
    row = owned_for(w, "hs1", '"1"')
    gone = Block("", date.min, date.min, True, '"2"', cancelled=True)
    assert reconcile(PERSONAL, {w.key: w}, {w.key: row}, {"hs1": gone}, YES) == [Op(EXCEPTION, PERSONAL, w.key, w, row)]
    # Not found at all is not proof of anything on Personal: no op.
    assert reconcile(PERSONAL, {w.key: w}, {w.key: row}, {}, YES) == []


def test_reconcile_family_copy_deleted_by_hand_comes_back():
    w = want(COPY_KEY, FAMILY, "Sam - Dentist", role="copy", source="personal|uid-2@example.com|")
    href = FAMILY_URL + caldav_uid(w.key) + ".ics"
    row = owned_for(w, href, '"1"', href=href)
    assert reconcile(FAMILY, {w.key: w}, {w.key: row}, {}, NO) == [Op(RECREATE, FAMILY, w.key, w, row)]


def test_reconcile_deletes_only_with_proof():
    w = want()
    row = owned_for(w, "hs1", '"1"')
    block = Block(w.title, w.start, w.end, False, '"3"')
    assert reconcile(PERSONAL, {}, {w.key: row}, {"hs1": block}, NO) == []
    assert reconcile(PERSONAL, {}, {w.key: row}, {"hs1": block}, YES) == [Op(DELETE, PERSONAL, w.key, None, row, '"3"')]
    gone = OwnedRow(**{**row.__dict__, "state": ss.GONE})
    assert reconcile(PERSONAL, {}, {w.key: gone}, {}, YES) == []


def test_reconcile_is_sorted_deterministic_and_keeps_to_its_calendar():
    a, b, f = want("b|x|"), want("a|x|"), want("c|x|", FAMILY, "Sam - Dentist", role="copy")
    wants = {a.key: a, f.key: f, b.key: b}
    first = reconcile(PERSONAL, wants, {}, {}, NO)
    assert [o.key for o in first] == ["a|x|", "b|x|"]
    assert reconcile(PERSONAL, dict(reversed(list(wants.items()))), {}, {}, NO) == first


# -- Google ----------------------------------------------------------------------------------

def test_google_create_reads_back_and_is_owned(g):
    w = want()
    r = g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    ext = google_id(w.key, 0)
    assert (r.state, r.ext_id) == (ss.READBACK, ext)
    ev = g.fake.events[ext]
    assert ev["summary"] == "Busy (watching kids)" and ev["start"]["timeZone"] == "America/Chicago"
    assert ev["extendedProperties"]["private"] == {"harness": "onesync", "sync_key": w.key}
    assert ev["reminders"] == {"useDefault": False} and ev["visibility"] == "private" and "description" not in ev
    row = g.store.owned(w.key)
    assert row.live and row.ext_id == ext and row.etag == ev["etag"] and row.written_hash == want_hash(w)
    assert states(g.store, w.key) == [(CREATE, 0, ss.READBACK)]
    assert g.fake.calls == [("POST", ext), ("GET", ext)]


def test_google_lost_answer_is_settled_by_reading_the_id_not_by_sending_again(g):
    w = want()
    g.fake.lose_answer = True
    g.fake.fail["GET"] = "drop"                     # and the read after it gets no answer either
    r = g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    assert r.state == ss.UNKNOWN and states(g.store, w.key) == [(CREATE, 0, ss.UNKNOWN)]
    # The next cycle wants it again: the earlier write is read first, and while that can't be read nothing is sent.
    again = g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    assert again.state == ss.UNKNOWN and g.fake.writes() == ["POST"]
    # A restart: recover reads the exact id and finds the write landed.
    g.store.waits = google_cal.Waits()
    del g.fake.fail["GET"]
    [settled] = g.w.recover()
    assert settled.state == ss.READBACK and g.fake.writes() == ["POST"]
    assert states(g.store, w.key) == [(CREATE, 0, ss.READBACK)] and g.store.owned(w.key).live
    assert g.store.unresolved() == []


def test_google_lost_answer_is_held_during_its_wait_and_settled_once_after(g, clock):
    w = want()
    g.fake.lose_answer = True
    g.fake.fail["GET"] = "drop"
    assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.UNKNOWN
    assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.UNKNOWN     # read, failed: a wait starts
    del g.fake.fail["GET"]
    calls = len(g.fake.calls)
    # During the wait (waits not reset): not yet is not settled, nothing is read or sent again.
    [waiting] = g.w.recover(key=w.key)
    assert waiting.state == ss.UNKNOWN
    assert g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence).state == ss.UNKNOWN
    assert len(g.fake.calls) == calls and g.fake.writes() == ["POST"]
    assert states(g.store, w.key) == [(CREATE, 0, ss.UNKNOWN)] and g.store.unresolved()
    clock.advance(minutes=6)                                                   # the wait is over
    [settled] = g.w.recover(key=w.key)
    assert settled.state == ss.READBACK and g.fake.writes() == ["POST"]
    assert states(g.store, w.key) == [(CREATE, 0, ss.READBACK)] and g.w.recover() == []


def test_google_recover_settles_a_row_left_sent_by_a_crash(g):
    w = want()
    ext = google_id(w.key, 0)
    after = {"title": w.title, "start": w.start.isoformat(), "end": w.end.isoformat(), "all_day": False,
             "role": w.role, "source": w.source, "day": w.day, "hash": want_hash(w)}
    landed = g.store.plan(w.key, PERSONAL, CREATE, ext, 0, None, after, g.fence)
    assert g.store.mark_sent(landed, g.fence)
    g.fake.events[ext] = {**g.w._body(ext, w.key, after), "etag": '"9"'}     # it landed before the crash
    other = want("kids|family|uid-3@example.com|")
    lost = g.store.plan(other.key, PERSONAL, CREATE, google_id(other.key, 0), 0, None, after, g.fence)
    assert g.store.mark_sent(lost, g.fence)                                   # this one never got out
    results = g.w.recover()
    assert [x.state for x in results] == [ss.READBACK, ss.FAILED]
    assert g.store.owned(w.key).etag == '"9"' and g.store.owned(other.key) is None
    assert g.fake.writes() == [] and g.store.unresolved() == []


def test_google_409_on_our_own_deleted_id_revives_it(g):
    w = want()
    ext = google_id(w.key, 0)
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    g.fake.he_deletes(ext)
    g.store.mark_gone(w.key)                         # e.g. an exception that was since lifted
    g.fake.full_tombstones = True                    # the tombstone comes with its version
    [op] = reconcile(PERSONAL, {w.key: w}, g.store.owned_in(PERSONAL), {}, NO)
    assert op.kind == CREATE and op.row is not None
    g.fake.calls.clear()
    r = g.w.apply(op, g.fence)
    assert r.state == ss.READBACK and g.fake.events[ext]["status"] == "confirmed"
    assert g.fake.calls == [("POST", ext), ("GET", ext), ("PUT", ext), ("GET", ext)]
    assert g.store.owned(w.key).live and g.store.owned(w.key).gen == 0


def test_google_409_that_cant_be_revived_takes_the_next_gen_journaled_first(g):
    w = want()
    taken = google_id(w.key, 0)
    g.fake.events[taken] = {"id": taken, "status": "confirmed", "summary": "Not ours", "etag": '"x"',
                            "start": {"dateTime": T.isoformat()}, "end": {"dateTime": T.isoformat()},
                            "extendedProperties": {"private": {"harness": "family_gmail"}}}
    r = g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    nxt = google_id(w.key, 1)
    assert r.state == ss.READBACK and r.ext_id == nxt
    assert states(g.store, w.key) == [(CREATE, 0, ss.FAILED), (CREATE, 1, ss.READBACK)]
    assert g.fake.events[taken]["summary"] == "Not ours"
    row = g.store.owned(w.key)
    assert (row.ext_id, row.gen) == (nxt, 1)


def test_google_deleted_id_without_its_version_takes_the_next_gen(g):
    w = want()
    old = google_id(w.key, 0)
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    g.fake.he_deletes(old)                           # read back with only its id and status
    g.store.mark_gone(w.key)
    [op] = reconcile(PERSONAL, {w.key: w}, g.store.owned_in(PERSONAL), {}, NO)
    r = g.w.apply(op, g.fence)
    assert r.state == ss.READBACK and r.ext_id == google_id(w.key, 1)
    assert g.fake.events[old]["status"] == "cancelled"


def test_google_update_on_a_stale_version_is_a_conflict(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    row = g.store.owned(w.key)
    g.fake.hand_edit(row.ext_id, summary="Lunch")
    moved = want(start=T + timedelta(hours=2))
    r = g.w.apply(Op(UPDATE, PERSONAL, w.key, moved, row, row.etag), g.fence)
    assert r.state == CONFLICT and g.fake.events[row.ext_id]["summary"] == "Lunch"
    assert states(g.store, w.key)[-1] == (UPDATE, 0, ss.FAILED)


def test_google_hand_edited_block_is_put_back(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    row = g.store.owned(w.key)
    g.fake.hand_edit(row.ext_id, summary="Lunch")
    ev = g.fake.events[row.ext_id]
    read = Block(ev["summary"], datetime.fromisoformat(ev["start"]["dateTime"]),
                 datetime.fromisoformat(ev["end"]["dateTime"]), False, ev["etag"])
    [op] = reconcile(PERSONAL, {w.key: w}, {w.key: row}, {row.ext_id: read}, NO)
    assert op.kind == UPDATE and op.etag == ev["etag"]
    r = g.w.apply(op, g.fence)
    assert r.state == ss.READBACK and g.fake.events[row.ext_id]["summary"] == "Busy (watching kids)"
    assert g.store.owned(w.key).etag == g.fake.events[row.ext_id]["etag"]


def test_google_fence_moved_sends_nothing(g):
    w = want()
    old = g.fence
    g.store.set_mode(ss.ROLLED_BACK)
    r = g.w.apply(Op(CREATE, PERSONAL, w.key, w), old)
    assert r.state == FENCED and g.fake.calls == []
    assert states(g.store, w.key) == [(CREATE, 0, ss.FAILED)] and g.store.owned(w.key) is None


def test_google_block_deleted_by_hand_is_recorded_as_an_exception(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    row = g.store.owned(w.key)
    g.fake.he_deletes(row.ext_id)
    tomb = Block("", date.min, date.min, True, g.fake.events[row.ext_id]["etag"], cancelled=True)
    [op] = reconcile(PERSONAL, {w.key: w}, {w.key: row}, {row.ext_id: tomb}, NO)
    g.fake.calls.clear()
    r = g.w.apply(op, g.fence)
    assert r.state == RECORDED and g.fake.calls == []
    assert g.store.exceptions() == frozenset({("kids", "2026-10-22", "family|uid-1@example.com|")})
    assert not g.store.owned(w.key).live


def test_google_delete_only_with_proof_and_read_back(g):
    w = want()
    g.w.apply(Op(CREATE, PERSONAL, w.key, w), g.fence)
    row = g.store.owned(w.key)
    assert reconcile(PERSONAL, {}, {w.key: row}, {}, NO) == []
    [op] = reconcile(PERSONAL, {}, {w.key: row}, {}, YES)
    r = g.w.apply(op, g.fence)
    assert r.state == ss.READBACK and g.fake.events[row.ext_id]["status"] == "cancelled"
    assert not g.store.owned(w.key).live and states(g.store, w.key)[-1] == (DELETE, 0, ss.READBACK)


# -- iCloud ----------------------------------------------------------------------------------

def copy_want(title="Sam - Dentist", start=T, hours=1):
    return want(COPY_KEY, FAMILY, title, start, hours, "copy", "personal|uid-2@example.com|")


def path_of(key):
    return FAMILY_PATH + caldav_uid(key) + ".ics"


def test_caldav_create_is_if_none_match_and_marked(c):
    w = copy_want()
    r = c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence)
    assert r.state == ss.READBACK
    put = [x for x in c.fake.log if x[0] == "PUT"]
    assert len(put) == 1 and put[0][2].get("If-None-Match") == "*" and "If-Match" not in put[0][2]
    etag, ics = c.fake.events[path_of(w.key)]
    p = props(ics)
    assert p["X-HARNESS-OWNED"] == ["X-HARNESS-OWNED:1"] and p["UID"] == [f"UID:{caldav_uid(w.key)}"]
    assert p["X-HARNESS-SYNC-KEY"] == [f"X-HARNESS-SYNC-KEY:{w.key}"]
    assert "DESCRIPTION" not in p and "LOCATION" not in p
    row = c.store.owned(w.key)
    assert row.ext_id == row.href == FAMILY_URL + caldav_uid(w.key) + ".ics" and row.etag == etag
    assert caldav_block(ics, etag) == Block(w.title, w.start, w.end, False, etag)


def test_caldav_trip_copy_is_whole_days(c):
    w = copy_want("Sam - Trip", date(2026, 10, 24), 3)
    assert c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence).state == ss.READBACK
    assert c.store.owned(w.key).start == date(2026, 10, 24)


def test_caldav_lost_answer_and_an_earlier_landing_are_read_not_doubled(c):
    w = copy_want()
    c.fake.drop_response_next = True
    assert c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence).state == ss.READBACK
    # Asked again (as if the owned row were lost): If-None-Match refuses, the read finds ours.
    c.store.mark_gone(w.key)
    assert c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence).state == ss.READBACK
    assert len(c.fake.family()) == 1 and c.store.owned(w.key).live


def test_caldav_update_and_delete_send_if_match(c):
    w = copy_want()
    c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence)
    row = c.store.owned(w.key)
    moved = copy_want(start=T + timedelta(days=1))
    [op] = reconcile(FAMILY, {w.key: moved}, {w.key: row}, {row.ext_id: Block(w.title, w.start, w.end, False, row.etag)}, NO)
    assert op.kind == UPDATE
    assert c.w.apply(op, c.fence).state == ss.READBACK
    put = [x for x in c.fake.log if x[0] == "PUT"][-1]
    assert put[2].get("If-Match") == row.etag and "If-None-Match" not in put[2]
    row = c.store.owned(w.key)
    assert row.start == moved.start and row.etag == c.fake.events[path_of(w.key)][0]
    [op] = reconcile(FAMILY, {}, {w.key: row}, {}, YES)
    assert c.w.apply(op, c.fence).state == ss.READBACK
    delete = [x for x in c.fake.log if x[0] == "DELETE"]
    assert len(delete) == 1 and delete[0][2].get("If-Match") == row.etag
    assert c.fake.family() == {} and not c.store.owned(w.key).live


def test_caldav_stale_version_is_a_conflict(c):
    w = copy_want()
    c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence)
    row = c.store.owned(w.key)
    c.fake.human_edit(path_of(w.key), "SUMMARY:Sam - Dentist", "SUMMARY:Sam - Dentist (moved)")
    r = c.w.apply(Op(UPDATE, FAMILY, w.key, copy_want(start=T + timedelta(hours=3)), row, row.etag), c.fence)
    assert r.state == CONFLICT and "(moved)" in c.fake.events[path_of(w.key)][1]


def test_caldav_family_copy_deleted_by_hand_is_made_again(c):
    w = copy_want()
    c.w.apply(Op(CREATE, FAMILY, w.key, w), c.fence)
    row = c.store.owned(w.key)
    del c.fake.events[path_of(w.key)]                # he deleted it on his phone
    [op] = reconcile(FAMILY, {w.key: w}, {w.key: row}, {}, NO)
    assert op.kind == RECREATE
    assert c.w.apply(op, c.fence).state == ss.READBACK
    assert path_of(w.key) in c.fake.events and c.store.owned(w.key).etag == c.fake.events[path_of(w.key)][0]


class TwistingICloud(FakeICloud):
    """Lands each PUT, then keeps something else than what was sent."""

    def request(self, method, url, **kw):
        answer = super().request(method, url, **kw)
        if method == "PUT" and answer.status in (200, 201, 204):
            path = unquote(urlsplit(url).path)
            etag, ics = self.events[path]
            self.events[path] = (etag, ics.replace("SUMMARY:", "SUMMARY:Not "))
        return answer


def test_caldav_read_back_that_differs_fails(ledger):
    store = SyncStore(ledger)
    fence = store.set_mode(ss.ACTIVE)
    w = CalDavWriter(caldav.FamilyCalDav(TwistingICloud(), lambda: (APPLE_ID, APP_PASSWORD, FAMILY_URL)), store)
    want_ = copy_want()
    r = w.apply(Op(CREATE, FAMILY, want_.key, want_), fence)
    assert r.state == ss.FAILED and "different" in r.why
    assert states(store, want_.key) == [(CREATE, 0, ss.FAILED)]
    # Kept as ours, so the next cycle puts it right with If-Match.
    assert store.owned(want_.key).live


def test_caldav_fence_moved_sends_nothing(c):
    w = copy_want()
    old = c.fence
    c.store.set_mode(ss.SHADOW)
    assert c.w.apply(Op(CREATE, FAMILY, w.key, w), old).state == FENCED
    assert c.fake.log == []


def test_no_user_facing_why_has_an_em_dash():
    import harness.sync_write as sw
    import inspect
    assert chr(0x2014) not in inspect.getsource(sw)
