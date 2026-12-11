"""The one sync's tables in the ledger (ONESYNC.md "Store"). All names are invented."""
from datetime import date, datetime, timedelta, timezone

import pytest

from harness.ledger import Ledger
from harness.sync_model import FAMILY, PERSONAL, Issue
from harness import sync_store as ss
from harness.sync_store import OwnedRow, SyncStore

T = datetime(2026, 10, 22, 15, 0, tzinfo=timezone.utc)


@pytest.fixture
def store(ledger):
    return SyncStore(ledger)


def row(key="kids|family|u1|", cal=PERSONAL, ext="hsabc", **kw):
    base = dict(key=key, cal=cal, ext_id=ext, href="", etag='"1"', gen=0, role="kids", title="Busy (watching kids)",
                start=T, end=T + timedelta(hours=1), all_day=False, source="family|u1|", day="2026-10-22",
                state=ss.LIVE, written_at="", written_hash="h1")
    base.update(kw)
    return OwnedRow(**base)


def test_tables_are_made_on_open_and_again_harmlessly(tmp_path, clock):
    path = str(tmp_path / "l.sqlite")
    Ledger(path, clock=clock).close()
    again = Ledger(path, clock=clock)
    names = {r[0] for r in again.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"sync_source", "sync_cursor", "sync_owned", "sync_journal", "sync_exception", "sync_health"} <= names
    # No trigger rides on them: only the copy revision triggers exist.
    triggers = {r[0] for r in again.db.execute("SELECT tbl_name FROM sqlite_master WHERE type='trigger'")}
    assert triggers == {"family_copies"}


def test_source_view_put_replace_remove(store):
    store.put_source(FAMILY, "/c/a.ics", "A1", '"e1"')
    store.put_source(FAMILY, "/c/b.ics", "B1", '"e2"')
    store.put_source(PERSONAL, "ev1", "{}", "")
    store.put_source(FAMILY, "/c/a.ics", "A2", '"e3"')
    got = store.source(FAMILY)
    assert list(got) == ["/c/a.ics", "/c/b.ics"]
    assert got["/c/a.ics"].raw == "A2" and got["/c/a.ics"].etag == '"e3"'
    store.remove_source(FAMILY, "/c/b.ics")
    assert list(store.source(FAMILY)) == ["/c/a.ics"]
    store.replace_source(FAMILY, [("/c/z.ics", "Z", "")])
    assert list(store.source(FAMILY)) == ["/c/z.ics"]
    assert list(store.source(PERSONAL)) == ["ev1"]


def test_cursor_sets_only_what_is_given(store):
    assert store.cursor(PERSONAL) is None
    store.set_cursor(PERSONAL, token="t1", complete=True)
    store.set_cursor(PERSONAL, ctag="c")
    c = store.cursor(PERSONAL)
    assert (c.token, c.ctag, c.full_at, c.complete) == ("t1", "c", "", True)
    store.set_cursor(PERSONAL, complete=False, full_at="2026-10-22T03:00:00+00:00")
    c = store.cursor(PERSONAL)
    assert c.token == "t1" and not c.complete and c.full_at.startswith("2026-10-22")


def test_owned_round_trip_by_key_and_ext(store):
    store.upsert_owned(row())
    store.upsert_owned(row("copy|personal|u2|", FAMILY, "https://x/c/hs-1.ics", href="https://x/c/hs-1.ics",
                           start=date(2026, 10, 23), end=date(2026, 10, 25), all_day=True, role="trip"))
    got = store.owned("kids|family|u1|")
    assert got == row(written_at=got.written_at) and got.written_at
    assert store.owned_by_ext("https://x/c/hs-1.ics").start == date(2026, 10, 23)
    assert list(store.owned_in(PERSONAL)) == ["kids|family|u1|"]
    store.upsert_owned(row(title="Busy (family)", etag='"2"', gen=1))
    assert store.owned("kids|family|u1|").title == "Busy (family)" and store.owned("kids|family|u1|").gen == 1
    store.mark_gone("kids|family|u1|")
    assert store.owned("kids|family|u1|").state == ss.GONE
    assert store.owned_in(PERSONAL, live_only=True) == {}
    store.mark_gone_by_ext("https://x/c/hs-1.ics")
    assert not store.owned("copy|personal|u2|").live


def test_journal_plan_mark_and_unresolved(store):
    fence = store.set_mode(ss.SHADOW)
    a = store.plan("k1", PERSONAL, ss.CREATE, "hs1", 0, None, {"title": "x"}, fence)
    b = store.plan("k2", FAMILY, ss.DELETE, "/c/h.ics", 0, {"title": "y"}, None, fence)
    assert store.journal(a).state == ss.PLANNED and store.journal(a).after == {"title": "x"}
    assert store.journal(b).before == {"title": "y"} and store.journal(b).after is None
    assert store.mark_sent(a, fence)
    assert not store.mark_sent(a, fence)                   # only a planned row is marked sent
    assert [j.id for j in store.unresolved()] == [a, b]
    assert [j.id for j in store.unresolved(FAMILY)] == [b]
    store.mark(a, ss.CONFIRMED)
    store.mark(b, ss.UNKNOWN, "no answer")
    # 0.28.1: a confirmed one is still owed its read back, and an unknown one is still to be settled.
    assert [j.id for j in store.unresolved()] == [a, b]
    store.mark(a, ss.READBACK)
    assert [j.id for j in store.unresolved()] == [b]
    store.mark(b, ss.FAILED, "gone")
    assert store.unresolved() == [] and store.journal(b).why == "gone"


def test_mark_sent_refused_once_the_fence_moves(store):
    fence = store.set_mode(ss.SHADOW)
    j = store.plan("k1", PERSONAL, ss.CREATE, "hs1", 0, None, {"title": "x"}, fence)
    moved = store.set_mode(ss.ACTIVE)
    assert moved == fence + 1
    assert not store.mark_sent(j, fence)
    assert store.journal(j).state == ss.PLANNED


def test_exceptions(store):
    store.add_exception("kids", "2026-10-22", "family|u1|", "deleted by hand")
    store.add_exception("kids", "2026-10-22", "family|u1|", "again")
    store.add_exception("drive_there", "2026-10-23", "personal|u2|")
    assert store.exceptions() == frozenset({("kids", "2026-10-22", "family|u1|"),
                                            ("drive_there", "2026-10-23", "personal|u2|")})


def test_health_raise_tell_clear(store, clock):
    issue = Issue("unplaced|personal|u1|", "unplaced", "Dentist has no address I can find", clock() + timedelta(hours=1))
    store.raise_health(issue)
    first = store.health(issue.key).first_at
    assert store.due_untold(clock()) == []
    clock.advance(hours=2)
    store.raise_health(Issue(issue.key, issue.kind, "Dentist still has no address", issue.due))
    assert store.health(issue.key).first_at == first           # still the same item
    assert [h.key for h in store.due_untold(clock())] == [issue.key]
    store.told(issue.key)
    assert store.due_untold(clock()) == []
    store.clear_health(issue.key)
    assert store.open_health() == [] and [h.key for h in store.cleared_told()] == [issue.key]
    store.forget_health(issue.key)
    assert store.health(issue.key) is None
    # One never told just goes when it clears; one raised again after clearing starts over.
    store.raise_health(issue)
    store.clear_health(issue.key)
    assert store.health(issue.key) is None and store.cleared_told() == []


def test_health_raised_again_after_clearing_starts_over(store, clock):
    issue = Issue("impossible|personal|u9|", "impossible", "No time to drive", clock())
    store.raise_health(issue)
    store.told(issue.key)
    store.clear_health(issue.key)
    clock.advance(hours=1)
    store.raise_health(issue)
    h = store.health(issue.key)
    assert h.told_at is None and h.cleared_at is None and h.first_at == clock().isoformat()


def test_mode_fence_and_proof(store):
    assert store.mode() == ss.OFF and store.fence() == 0 and store.activated_at() is None
    assert store.set_mode(ss.SHADOW) == 1 and store.mode() == ss.SHADOW
    assert store.set_mode(ss.ACTIVE) == 2 and store.activated_at() is not None
    with pytest.raises(ValueError):
        store.set_mode("on")
    assert store.proof() is None
    store.set_proof({"passed": True, "steps": [{"name": "copy made", "s": 4.2}]})
    assert store.proof() == {"passed": True, "steps": [{"name": "copy made", "s": 4.2}]}


def test_writes_join_a_callers_transaction(store, ledger):
    with pytest.raises(RuntimeError):
        with ledger.tx() as db:
            store.add_exception("kids", "2026-10-22", "family|u1|", db=db)
            store.upsert_owned(row(), db=db)
            raise RuntimeError("stop")
    assert store.exceptions() == frozenset() and store.owned("kids|family|u1|") is None
