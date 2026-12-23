"""When Harness stops doing its job he hears it, once, in plain words, and it never says it's fine when it isn't:
/health while passes fail, the sync's lines straight to him, a morning digest that can't be written, a clock set
back, and a calendar that comes back empty. All names are invented; no network."""
import json
import sqlite3
from dataclasses import replace
from datetime import timedelta
from zoneinfo import ZoneInfo

import pytest

from harness import __main__ as main_mod
from harness import daily, discord_chat, handover, inputs, migrate, report
from harness import sync_store as ss
from harness.controller import NO_DIGEST
from harness.ledger import LedgerBusy
from harness.net import HttpResponse, TransportError
from harness.sync_model import FAMILY, PERSONAL, Issue
from conftest import OWNER
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_family_add import on, rig  # noqa: F401
from test_sync_engine import (ON_LINE, TOMORROW, activate, at, classify, copies, delivered, fam_ics, family_events,
                              old_copy, proof_passed, settle, store, tick, timed, w)  # noqa: F401

BACK = "Calendar sync is working again."


# -- /health ---------------------------------------------------------------------------------------------

def run_main(monkeypatch, passes, woken=None):
    """main() over a controller whose passes do what `passes` says (None: a good one); /health after each."""
    inbox, seen, left = handover.Inbox.for_tests(lambda: "t"), [], list(passes)

    class Pool:
        def shutdown(self, **kw):
            pass

    class Fake:
        handovers, executor, ledger = inbox, Pool(), type("L", (), {"close": lambda self: None})()
        mail_judge = meaning = None
        shutdown = drain_on_stop = startup = lambda self: None

        def _wait(self, s):
            if woken is not None:
                woken.append(s)

        def tick(self):
            if len(left) < len(passes):
                seen.append(inbox.health())
            if not left:
                raise main_mod.Stop()
            inbox.beat()
            problem = left.pop(0)
            if problem is not None:
                raise problem
    fake = Fake()
    monkeypatch.setattr(main_mod, "build", lambda *a, **k: (fake, fake, None))
    monkeypatch.setattr(main_mod.signal, "signal", lambda *a: None)
    monkeypatch.setattr(main_mod.os, "umask", lambda m: 0)
    monkeypatch.setattr(main_mod, "scrub_environment", lambda: None)
    monkeypatch.setattr(main_mod, "configure_logging", lambda: None)
    assert main_mod.main() == 0
    return seen


def test_health_stops_saying_ok_after_three_failed_passes_and_says_it_again_after_a_good_one(monkeypatch):
    full = sqlite3.OperationalError("database or disk is full")
    seen = run_main(monkeypatch, [None, full, None, full, full, full, full, None])
    assert [h["status"] for h in seen] == ["ok", "ok", "ok", "ok", "ok", "stuck", "stuck", "ok"]
    assert seen[-2]["failing"] == 4 and "failing" not in seen[-1]


def test_a_start_that_keeps_failing_and_the_report_say_so_too():
    inbox = handover.Inbox.for_tests(lambda: "t")
    assert inbox.health()["status"] == "starting"
    inbox.passed(3)
    assert inbox.health()["status"] == "stuck"          # the word Cain's watch calls down
    assert report.Reporter().report(inbox)["status"] == "stuck"      # and one Keeper reads


@pytest.mark.parametrize("failing_before", [False, True])
def test_records_that_take_no_writes_fail_every_pass_until_they_do(w, monkeypatch, failing_before):
    classify(w, monkeypatch, {})
    activate(w)
    if failing_before:                                  # its health item is open already
        real = w.e._cycle
        w.e._cycle = lambda now: 1 / 0
        w.e.poke()
        tick(w, 60)
        assert store(w).health("cycle|any") is not None
        w.e._cycle = real
    w.ledger.db.execute("PRAGMA query_only=ON")
    for wait in (60, 3, 3, 3):                          # from the first read due on, each pass
        tick(w, wait)
        assert isinstance(w.e.unsaid, sqlite3.OperationalError)      # the controller fails the pass with it
    w.ledger.db.execute("PRAGMA query_only=OFF")
    w.errors.clear()
    tick(w, 3)
    assert w.e.unsaid is None


def test_google_and_icloud_both_down_fail_no_pass(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    monkeypatch.setattr(w.g, "request", lambda *a, **k: (_ for _ in ()).throw(TransportError("network", "OSError")))
    w.ic.down = True
    tick(w, 60, 90)                                     # an exception here would be a failed pass


def test_a_failed_pass_leaves_his_taps_able_to_wake_the_loop(monkeypatch):
    woken = []
    run_main(monkeypatch, [RuntimeError("boom"), RuntimeError("boom"), None], woken)
    assert woken == [2, 4]


# -- one part of a pass that fails ----------------------------------------------------------------------------

def test_a_sync_that_cant_keep_its_own_health_fails_the_pass_and_nothing_else(on, w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    w.e._cycle = lambda now: 1 / 0
    monkeypatch.setattr(w.e.store, "health", lambda key: (_ for _ in ()).throw(sqlite3.DatabaseError("malformed")))
    for wait in (60, 3, 3):                             # each pass, or three in a row would never come
        w.e.poke()
        tick(w, wait)                                   # it goes on to the old copiers and the rest
        assert isinstance(w.e.unsaid, sqlite3.DatabaseError)
    assert w.e.said(FAMILY) is False
    monkeypatch.setattr(w.e, "tick", lambda: None)
    on.c.sync, watched = w.e, []
    monkeypatch.setattr(on.c, "_watch_inputs", lambda: watched.append(1))
    on.ledger.enqueue(chat_id=OWNER, kind="reply", text="hello")
    with pytest.raises(sqlite3.DatabaseError):
        on.tick()
    assert watched and on.ledger.db.execute("SELECT state FROM outbox WHERE text='hello'").fetchone()[0] == "sent"
    w.errors.clear()


def test_records_that_are_only_busy_fail_no_pass(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    real = w.e._cycle
    w.e._cycle = lambda now: (_ for _ in ()).throw(LedgerBusy("busy"))
    w.e.poke()
    with monkeypatch.context() as m:
        m.setattr(w.ledger, "set_meta", lambda *a, **k: (_ for _ in ()).throw(LedgerBusy("busy")))
        tick(w, 60)
    assert w.e.unsaid is None
    w.e._cycle = real
    w.errors.clear()


# -- how the sync's lines reach him --------------------------------------------------------------------------

def test_a_health_line_goes_straight_out_and_other_lines_through_cain(on):
    on.c.sync_notice("The new calendar sync is on.")
    on.c.sync_notice(BACK, "sync")
    kinds = [r["kind"] for r in on.ledger.db.execute("SELECT kind FROM outbox ORDER BY id DESC LIMIT 2")]
    assert kinds == ["sync", "notice"]
    sent = []

    class Link:
        def card(self, text, rows, kind, **kw):
            sent.append((text, rows, kind))
            return 1
    discord_chat.LinkChat(Link()).send_message(1, BACK, kind="sync")
    assert sent == [(BACK, [], "alert")]


def test_a_fault_at_night_is_told_once_in_the_morning_and_one_over_by_then_never(w, monkeypatch):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    tick(w, 3600, 34)                                   # past the first day, to 10 PM and on
    assert w.e._night(w.clock())
    w.ic.down = True
    tick(w, 600, 6)
    w.ic.down = False
    tick(w, 600, 6)                                     # over by itself in the night
    w.ic.down = True
    while w.e._night(w.clock()):
        assert direct == []
        tick(w, 600)
    tick(w, 600, 3)
    assert direct == ["Calendar sync couldn't read the Family calendar: Family couldn't be read."]
    w.ic.down = False
    tick(w, 600, 3)
    assert direct[1:] == [BACK] and w.told == [ON_LINE]


@pytest.mark.parametrize("ends", ["night", "day"])
def test_a_told_fault_that_comes_and_goes_in_the_night_is_said_to_be_over_once(w, monkeypatch, ends):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    tick(w, 3600, 32)
    w.ic.down = True
    while not w.e._night(w.clock()):
        tick(w, 300)
    assert len(direct) == 1
    for down in (False, True, False, True):             # fixed after 10 PM, one failed read, fixed, failing again
        w.ic.down = down
        tick(w, 600, 2)
    w.ic.down = ends == "day"
    while w.e._night(w.clock()):
        tick(w, 600)
    tick(w, 600, 6)
    assert direct[1:] == ([BACK] if ends == "night" else [])
    w.ic.down = False
    tick(w, 600, 3)
    assert direct[1:] == [BACK]


def test_one_outage_is_told_by_the_sync_or_the_input_watch_never_both(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    tick(w, 3600, 25)                                   # past the first day, where failed writes roll back
    w.ic.down = True
    tick(w, 60, 20)
    assert len(w.told) == 2 and w.e.said(FAMILY)        # the sync's own; the watch leaves it out from here
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    tick(w, 60, 90)
    assert len(w.told) == 2 and store(w).health("write|family") is not None  # its failed writes aren't another
    w.ic.down = False
    tick(w, 60, 5)
    assert w.told[2:] == [BACK] and not w.e.said(FAMILY)
    w.e.known = lambda cal: cal == FAMILY               # told by the input watch this time
    w.ic.down = True
    tick(w, 60, 30)
    assert len(w.told) == 3
    w.ic.down = False
    tick(w, 60, 5)
    assert len(w.told) == 3 and store(w).open_health() == []     # the watch says its own "working again"


def test_the_input_watch_leaves_out_what_the_sync_told(ledger, clock):
    watch = inputs.Watch(ledger, tz="America/Chicago", active={inputs.FAMILY: lambda: True})
    for _ in range(8):
        ledger.input_failed(inputs.FAMILY, "couldn't reach iCloud", inputs.UNREACHABLE)
        clock.advance(hours=1)
    watch.elsewhere = lambda: {inputs.FAMILY}
    assert watch.tell(OWNER) == 0 and not watch.said(inputs.FAMILY)
    watch.active[inputs.GOOGLE] = lambda: True          # another outage doesn't bring it along
    for _ in range(8):
        ledger.input_failed(inputs.GOOGLE, "couldn't reach Google", inputs.UNREACHABLE)
        clock.advance(hours=1)
    ledger.input_failed(inputs.FAMILY, "couldn't reach iCloud", inputs.UNREACHABLE)
    assert watch.tell(OWNER) == 1 and watch.said(inputs.GOOGLE) and not watch.said(inputs.FAMILY)
    clock.advance(minutes=20)
    watch.elsewhere = lambda: set()
    assert watch.tell(OWNER) == 1 and watch.said(inputs.FAMILY)


def test_the_app_joins_the_two(tmp_path, monkeypatch):
    monkeypatch.setattr(handover, "check_local", lambda path: None)      # neither works on a Windows laptop
    monkeypatch.setattr(migrate, "hold_process_lock", lambda path, wait_s=0: True)
    c, web, listener = main_mod.build(str(tmp_path), port=0, family_port=0)
    try:
        c.inputs.active = {inputs.GOOGLE: lambda: True}
        assert not c.sync.known(PERSONAL) and not c.sync.known("write|any") and c.inputs.elsewhere() == set()
        for _ in range(2):
            c.ledger.input_failed(inputs.GOOGLE, "Google refused the service account key", inputs.REFUSED)
        c.inputs.tell(OWNER)
        assert c.sync.known(PERSONAL) and not c.sync.known(FAMILY)
        c.sync.store.set_mode(ss.ACTIVE)
        c.sync.store.raise_health(Issue(f"read|{FAMILY}", "read", "x", c.ledger.now()))
        c.sync.store.told(f"read|{FAMILY}")
        assert c.inputs.elsewhere() == {inputs.FAMILY}
        c.config = c.base_config
        c.sync.alert(BACK)
        assert c.ledger.db.execute("SELECT kind FROM outbox ORDER BY id DESC").fetchone()["kind"] == "sync"
    finally:
        web.shutdown()
        listener.shutdown()
        c.executor.shutdown(wait=False)
        c.ledger.close()


def test_a_switch_over_that_is_held_is_told_once_and_once_when_it_is_on(w, monkeypatch):
    classify(w, monkeypatch, {})
    for n in range(21):
        old_copy(w, n + 10, "Dane - Doctor", at(TOMORROW, 8) + timedelta(days=n), at(TOMORROW, 9) + timedelta(days=n))
    proof_passed(w)
    tick(w, 1200, 9)
    assert w.told == ["Calendar sync didn't take over: it would take off 21 old blocks at once."]
    for path in sorted(family_events(w.ic))[:5]:
        w.ic.remove(path)
    tick(w, 600, 6)
    assert store(w).mode() == ss.ACTIVE and w.told[1:] == [ON_LINE]


def test_a_held_switch_over_that_goes_on_at_night_is_said_through_cain(w, monkeypatch):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    for n in range(21):
        old_copy(w, n + 10, "Dane - Doctor", at(TOMORROW, 8) + timedelta(days=n), at(TOMORROW, 9) + timedelta(days=n))
    proof_passed(w)
    tick(w, 1200, 9)
    assert len(direct) == 1
    while not w.e._night(w.clock()):
        tick(w, 600)
    for path in sorted(family_events(w.ic))[:5]:
        w.ic.remove(path)
    tick(w, 600, 4)
    assert store(w).mode() == ss.ACTIVE and len(direct) == 1 and w.told == [ON_LINE]


# -- the morning digest -------------------------------------------------------------------------------------

def digests(on):
    return [r["text"] for r in on.ledger.db.execute("SELECT text FROM outbox WHERE kind IN ('digest', 'sync')")]


def test_a_digest_that_fails_once_is_written_a_little_later(on, monkeypatch):
    real, tries = on.c._compose_digest, []

    def once(paused):
        tries.append(1)
        if len(tries) == 1:
            raise RuntimeError("boom")
        return real(paused)
    monkeypatch.setattr(on.c, "_compose_digest", once)
    on.ledger.set_meta("digest_date", "")
    on.tick()                                           # the pass itself doesn't fail
    on.tick()
    assert len(tries) == 1 and not on.ledger.get_meta("digest_date") and digests(on) == []
    on.clock.advance(minutes=6)
    on.tick()
    on.tick()
    assert len(tries) == 2 and len(digests(on)) == 1 and digests(on) != [NO_DIGEST]


@pytest.mark.parametrize("fails", ["compose", "deliver"])
def test_a_digest_that_cant_be_written_is_said_once(on, monkeypatch, fails):
    if fails == "compose":
        monkeypatch.setattr(on.c, "_compose_digest", lambda paused: 1 / 0)
    else:
        monkeypatch.setattr(daily, "deliver", lambda *a, **k: 1 / 0)
    on.ledger.set_meta("digest_date", "")
    for _ in range(6):
        on.tick()                                       # no pass is lost to it
        on.clock.advance(minutes=6)
    assert digests(on) == [NO_DIGEST]


def test_an_early_digest_that_fails_is_told_at_seven(on, monkeypatch):
    monkeypatch.setattr(on.c, "_compose_digest", lambda paused: 1 / 0)
    on.c.config = replace(on.c.config, digest_time="05:00")
    tz = ZoneInfo(on.c.config.timezone)
    while on.clock().astimezone(tz).hour != 5:
        on.clock.advance(minutes=20)
    on.ledger.set_meta("canary_date", daily.local_date(on.clock(), on.c.config.timezone))
    on.ledger.set_meta("digest_date", "")
    while on.clock().astimezone(tz).hour < 7:
        on.tick()
        assert digests(on) == []
        on.clock.advance(minutes=6)
    for _ in range(3):
        on.tick()
        on.clock.advance(minutes=6)
    assert digests(on) == [NO_DIGEST]


# -- a clock set back ----------------------------------------------------------------------------------------

def test_a_clock_set_back_some_hours_reads_and_copies_at_once(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    w.clock.advance(hours=-6)                           # the same day, so no nightly read hides it
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    tick(w, 20, 3)
    assert len(copies(w.ic)) == 1


# -- a calendar that comes back empty ------------------------------------------------------------------------

def many(w, n=14):
    for i in range(n):
        day = TOMORROW + timedelta(days=i)
        w.g.put(timed(f"dentist{i}", "Dentist", at(day, 15), at(day, 16)))
        w.ic.seed(f"{FAMILY_PATH}visit{i}.ics", fam_ics(f"visit{i}", "Doctor visit", at(day, 10), at(day, 11)))
    settle(w)


def whole(w):
    """Both calendars read whole again: their tokens no longer count."""
    for cal in (PERSONAL, FAMILY):
        store(w).set_cursor(cal, complete=False)
    w.e.poke()


def empty_lists(w, monkeypatch, on=True):
    """Each calendar's list comes back whole, well formed and empty, however often it's asked."""
    for fake, is_list, answer in (
            (w.g, lambda m, url, kw: m == "GET" and url.split("?")[0].endswith("/events"),
             HttpResponse(200, {}, json.dumps({"kind": "calendar#events", "items": [], "nextSyncToken": "s1"}).encode())),
            (w.ic, lambda m, url, kw: b"calendar-query" in (kw.get("body") or b""),
             HttpResponse(207, {}, b'<D:multistatus xmlns:D="DAV:"></D:multistatus>'))):
        real = type(fake).request.__get__(fake)

        def request(method, url, real=real, is_list=is_list, answer=answer, **kw):
            body = kw.get("body")
            kw["body"] = body.encode() if isinstance(body, str) else body
            return answer if on and is_list(method, url, kw) else real(method, url, **kw)
        monkeypatch.setattr(fake, "request", request)


def test_empty_reads_again_and_again_clear_nothing_and_he_is_told(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    many(w)
    was = (len(copies(w.ic)), len(w.g.ours()))
    assert min(was) == 10                               # the visits on work days
    tick(w, 3600, 21)                                   # past the first day's roll back, by day
    was = (len(copies(w.ic)), len(w.g.ours()))
    whole(w)
    empty_lists(w, monkeypatch)
    tick(w, 60, 60)
    assert (len(copies(w.ic)), len(w.g.ours())) == was
    assert sorted("\n\n".join(w.told[1:]).split("\n\n")) == [
        "Calendar sync couldn't read the Family calendar: it came back empty, though it had events.",
        "Calendar sync couldn't read your Gmail calendar: it came back empty, though it had events."]
    empty_lists(w, monkeypatch, on=False)
    n = len(w.told)
    tick(w, 60, 5)
    assert (len(copies(w.ic)), len(w.g.ours())) == was and set(w.told[n:]) == {BACK}


def test_an_empty_list_with_not_found_by_id_is_asked_again_before_anything_comes_off(w, monkeypatch):
    """A fault on their side can say both at once: his events are gone for two minutes, and back."""
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    many(w)
    was = (len(copies(w.ic)), len(w.g.ours()))
    whole(w)
    empty_lists(w, monkeypatch)
    monkeypatch.setattr(w.e, "_really_empty", lambda cal, rids: True)
    tick(w, 60, 2)
    assert (len(copies(w.ic)), len(w.g.ours())) == was
    empty_lists(w, monkeypatch, on=False)
    tick(w, 60, 10)
    assert (len(copies(w.ic)), len(w.g.ours())) == was and w.told == [ON_LINE] and not w.e._empty


def test_a_calendar_he_really_emptied_is_followed(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    many(w)
    for path in list(w.ic.family()):
        w.ic.remove(path)                               # Family emptied, and only a whole read left to say so
    for i in range(14):
        w.g.cancel(f"dentist{i}")
    whole(w)
    tick(w, 60, 10)
    assert copies(w.ic) == {} and w.g.ours() == {} and w.told == [ON_LINE]


# -- a normal day ---------------------------------------------------------------------------------------------

def test_a_normal_day_says_nothing(w, monkeypatch):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    many(w, 3)
    for hour in range(26):                              # a day and a night, with a change and a blip now and then
        tick(w, 60, 57)
        w.ic.down = hour % 5 == 0
        tick(w, 60, 3)
        w.ic.down = False
        w.g.edit("dentist1", summary=f"Dentist {hour}")
    w.g.cancel("dentist2")
    tick(w, 60, 5)
    assert len(copies(w.ic)) == 2 and w.told == [ON_LINE]
    assert store(w).open_health() == []


# -- round 1 of #365's review ----------------------------------------------------------------------------------

def raised(w, key, kind, detail, *, after=0, why=ss.CONNECTION):
    """A health item first seen `after` minutes on, due at once, failing for `why` (the lost connection unless
    said)."""
    w.clock.advance(minutes=after)
    store(w).raise_health(Issue(key, kind, detail, w.clock()))
    store(w).note_why(key, why, w.clock())


def lines(w, direct):
    w.e._health_lines(w.clock())
    return direct


def test_a_failure_of_its_own_is_told_beside_an_outage_he_knows_of(w, monkeypatch):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    raised(w, "write|family", "write", "Family writes failing from before.")
    raised(w, f"read|{FAMILY}", "read", "Family down.", after=5)
    raised(w, "write|family", "write", "Family writes failing from before.", after=5)    # keeps its first time
    raised(w, "write|personal", "write", "Gmail writes failing.")
    raised(w, "cycle|any", "write", "Calendar sync stopped working; it keeps trying.")
    assert sorted(lines(w, direct)) == ["Calendar sync stopped working; it keeps trying.", "Family down.",
                                        "Family writes failing from before.", "Gmail writes failing."]
    store(w).forget_health("write|family")
    raised(w, "write|family", "write", "Family writes failing with it.", after=1)
    assert lines(w, direct)[4:] == [] and store(w).health("write|family").told_at is None
    store(w).clear_health("write|family")                         # over with the outage: never said
    assert store(w).health("write|family") is None


def test_an_outage_the_input_watch_told_is_the_syncs_to_tell_once_the_watch_is_over(w, monkeypatch):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    watch = {"down": True}
    w.e.known = lambda cal: cal == FAMILY and watch["down"]
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    assert lines(w, direct) == [] and not w.e.said(FAMILY)        # the watch's to say
    assert lines(w, direct) == []
    watch["down"] = False                                         # its input is back; the sync's read is not
    assert lines(w, direct) == ["Family down."] and w.e.said(FAMILY)
    assert lines(w, direct) == ["Family down."]


def test_working_again_comes_once_when_all_it_told_is_over_and_never_for_the_watchs(w, monkeypatch):
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    w.e.known = lambda cal: cal == PERSONAL
    raised(w, f"read|{PERSONAL}", "read", "Gmail down.")          # the watch's
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    raised(w, "cycle|any", "write", "Stopped.")
    assert sorted(lines(w, direct)) == ["Family down.", "Stopped."]
    store(w).clear_health(f"read|{PERSONAL}")
    store(w).clear_health(f"read|{FAMILY}")
    assert lines(w, direct)[2:] == []                             # the cycle still fails
    assert store(w).health(f"read|{PERSONAL}") is None
    store(w).clear_health("cycle|any")
    assert lines(w, direct)[2:] == [BACK]
    assert lines(w, direct)[2:] == [BACK] and store(w).open_health() == [] and store(w).cleared_told() == []


def wired(w):
    """The sync's own lines queued on its records as the app queues them, through an outbox with the app's check."""
    from fakes import FakeBot
    from harness.controller import Controller
    from harness.outbox import Outbox
    from types import SimpleNamespace
    bot = FakeBot()
    ob = Outbox(w.ledger, bot, sleep=lambda s: None, tz="America/Chicago")
    w.e.alert = lambda text, db=None: w.ledger.enqueue(chat_id=OWNER, kind="sync", text=text, db=db)
    app = SimpleNamespace(config=None, sync=w.e, ledger=w.ledger)
    ob.stands = lambda row, db: Controller._still_so(app, row, db)
    return ob, bot


def sent(bot):
    return [s[1] for s in bot.sent]


def to(w, hour, minute=0):
    tz = ZoneInfo("America/Chicago")
    while (w.clock().astimezone(tz).hour, w.clock().astimezone(tz).minute) != (hour, minute):
        w.clock.advance(minutes=1)


@pytest.mark.parametrize("over", [False, True])
def test_a_line_whose_send_fails_before_ten_waits_for_seven_and_only_if_still_so(w, monkeypatch, over):
    from fakes import chat_error
    classify(w, monkeypatch, {})
    activate(w)
    ob, bot = wired(w)
    to(w, 21, 58)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    w.e._health_lines(w.clock())
    bot.fail_sends = [chat_error(503, "down")]
    assert ob.flush() == 0                                        # retried in a few seconds: by then it's night
    for _ in range(9 * 6):
        w.clock.advance(minutes=10)
        assert ob.flush() == 0 and sent(bot) == []
        if over:
            store(w).clear_health(f"read|{FAMILY}")
    to(w, 7, 0)
    w.e._health_lines(w.clock())
    ob.flush()
    assert [t.split("\n")[-1] for t in sent(bot)] == ([] if over else ["Family down."])     # marked delayed
    w.clock.advance(minutes=10)
    store(w).clear_health(f"read|{FAMILY}")
    w.e._health_lines(w.clock())
    ob.flush()
    assert [t.split("\n")[-1] for t in sent(bot)] == ([] if over else ["Family down.", BACK]) and store(w).cleared_told() == []


def test_a_line_left_queued_overnight_goes_nowhere_once_over_even_before_the_sync_looks(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    ob, bot = wired(w)
    to(w, 21, 59)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    w.e._health_lines(w.clock())
    to(w, 22, 1)
    assert ob.flush() == 0
    store(w).clear_health(f"read|{FAMILY}")
    to(w, 7, 0)
    assert ob.flush() == 0 and sent(bot) == [] and store(w).health(f"read|{FAMILY}") is None
    w.e._health_lines(w.clock())
    ob.flush()
    assert sent(bot) == []


def test_a_missing_digest_is_never_said_at_night(on, monkeypatch):
    monkeypatch.setattr(on.c, "_compose_digest", lambda paused: 1 / 0)
    on.c.config = replace(on.c.config, digest_time="21:55")
    tz = ZoneInfo(on.c.config.timezone)
    while (on.clock().astimezone(tz).hour, on.clock().astimezone(tz).minute) < (21, 55):
        on.clock.advance(minutes=5)
    on.ledger.set_meta("digest_date", "")
    for _ in range(12):
        on.tick()
        on.clock.advance(minutes=6)
    assert digests(on) == [] and on.bot.sent == []


def test_a_missing_digest_line_left_over_to_the_next_day_goes_nowhere(on):
    on.c.config = replace(on.c.config, digest_time="21:00")
    tz = ZoneInfo(on.c.config.timezone)
    while on.clock().astimezone(tz).hour != 21:
        on.clock.advance(minutes=20)
    from harness.sync_engine import ABOUT
    with on.ledger.tx() as db:
        oid = on.ledger.enqueue(chat_id=OWNER, kind="sync", text=NO_DIGEST, db=db)
        on.ledger.set_meta(f"{ABOUT}{oid}", json.dumps({"digest": daily.local_date(on.clock(), "America/New_York")}),
                           db)
        db.execute("UPDATE outbox SET not_before=? WHERE id=?",
                   ((on.clock() + timedelta(hours=2)).isoformat(), oid))  # a retry, after 10 PM
    on.clock.advance(hours=2)
    on.c.outbox.flush()
    while on.clock().astimezone(tz).hour != 7:
        on.clock.advance(minutes=20)
    on.c.outbox.flush()
    assert on.ledger.outbox_row(oid)["state"] == "dead" and on.bot.sent == []


def test_health_says_starting_until_a_pass_goes_through(monkeypatch):
    boom = RuntimeError("boom")
    seen = run_main(monkeypatch, [boom, boom, None, boom])
    assert [h["status"] for h in seen] == ["starting", "starting", "ok", "ok"]
    inbox = handover.Inbox.for_tests(lambda: "t")
    inbox.beat()
    inbox.passed(1)
    assert inbox.health()["status"] == "starting"
    inbox.passed(0)
    assert inbox.health()["status"] == "ok"


def test_a_line_and_its_told_mark_are_one_write(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    wired(w)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    real = store(w).told

    def crash(*a, **k):
        real(*a, **k)
        raise RuntimeError("stopped here")
    monkeypatch.setattr(store(w), "told", crash)
    with pytest.raises(RuntimeError):
        w.e._health_lines(w.clock())
    monkeypatch.setattr(store(w), "told", real)
    assert w.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE kind='sync'").fetchone()[0] == 0
    w.e._health_lines(w.clock())
    w.e._health_lines(w.clock())
    texts = [r[0] for r in w.ledger.db.execute("SELECT text FROM outbox WHERE kind='sync'")]
    assert texts == ["Family down."]
    w.ledger.db.execute("UPDATE outbox SET state='sent' WHERE kind='sync'")      # it went
    store(w).clear_health(f"read|{FAMILY}")

    def crash_forget(*a, **k):
        raise RuntimeError("stopped here")
    monkeypatch.setattr(store(w), "forget_health", crash_forget)
    with pytest.raises(RuntimeError):
        w.e._health_lines(w.clock())
    monkeypatch.undo()
    w.e._health_lines(w.clock())
    texts = [r[0] for r in w.ledger.db.execute("SELECT text FROM outbox WHERE kind='sync'")]
    assert texts == ["Family down.", BACK]


# -- round 2 of the review ------------------------------------------------------------------------------

def test_a_conflict_on_the_same_calendar_that_begins_during_the_outage_is_told(w, monkeypatch):
    """Only a failed write that is itself the lost connection folds into the read outage he was told of; one with a
    cause of its own on the same calendar, beginning after the read failed, keeps its own line."""
    classify(w, monkeypatch, {})
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    activate(w)
    to(w, 12)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    assert lines(w, direct) == ["Family down."]
    raised(w, "write|family", "write", "Family writes conflict.", after=1, why="conflict: it changed since it was read")
    assert lines(w, direct)[1:] == ["Family writes conflict."]
    store(w).forget_health("write|family")
    raised(w, "write|family", "write", "Family writes failing.", after=1)          # no answer: it follows
    assert lines(w, direct)[2:] == []
    w.clock.advance(minutes=5)
    store(w).note_why("write|family", "failed: iCloud refused the change", w.clock() + timedelta(hours=1))
    assert lines(w, direct)[2:] == []                   # its own now, with its own hour to clear
    w.clock.advance(hours=1)
    assert lines(w, direct)[2:] == ["Family writes failing."]


def test_writes_that_get_no_answer_follow_the_outage_and_refused_ones_do_not():
    from harness import sync_engine
    from harness.sync_write import Result
    assert sync_engine._write_why(Result("unknown", "iCloud didn't answer")) == ss.CONNECTION
    assert sync_engine._write_why(Result("failed", "iCloud couldn't be reached")) == ss.CONNECTION
    assert sync_engine._write_why(Result("conflict", "it changed since it was read")) != ss.CONNECTION
    assert sync_engine._write_why(Result("failed", "iCloud refused the change")) != ss.CONNECTION


def test_a_problem_line_that_died_earns_no_working_again(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    ob, bot = wired(w)
    to(w, 12)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    w.e._health_lines(w.clock())
    w.ledger.db.execute("UPDATE outbox SET state='dead' WHERE kind='sync'")      # it never reached him
    store(w).clear_health(f"read|{FAMILY}")
    w.e._health_lines(w.clock())
    ob.flush()
    assert sent(bot) == [] and store(w).health(f"read|{FAMILY}") is None
    assert w.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE text=?", (BACK,)).fetchone()[0] == 0


def as_0293(w):
    """The file as 0.29.3 left it (no record of who told him, or why), opened by this version."""
    from harness.ledger import Ledger
    with w.ledger.tx() as db:
        for col in ("told_by", "told_outbox", "why"):
            db.execute(f"ALTER TABLE sync_health DROP COLUMN {col}")
    Ledger(w.ledger.path, clock=w.clock).close()


def test_an_upgrade_with_a_told_write_failure_still_failing_says_nothing_until_it_is_over(w, monkeypatch):
    from harness.ledger import iso
    classify(w, monkeypatch, {})
    activate(w)
    tick(w, 3600, 25)                                   # past the first day, where failed writes roll back
    real, refuse = w.ic.request, {"on": True}

    def request(method, url, **kw):
        return HttpResponse(403) if refuse["on"] and method == "PUT" else real(method, url, **kw)
    monkeypatch.setattr(w.ic, "request", request)
    w.g.put(timed("dentist1", "Dentist", at(TOMORROW, 15), at(TOMORROW, 16)))
    tick(w, 60, 5)
    was = store(w).health("write|family")
    assert was is not None and was.told_at is None
    told_at = iso(w.clock())
    with w.ledger.tx() as db:                          # 0.29.3: one item for both calendars, told through Cain
        db.execute("UPDATE sync_health SET key='write|any', told_at=? WHERE key='write|family'", (told_at,))
    as_0293(w)
    h = store(w).health("write|family")
    assert store(w).health("write|any") is None and h.told_at == told_at and h.told_by == "before"
    assert h.due == was.due and h.first_at == was.first_at
    n = len(w.told)
    tick(w, 60, 120)
    assert w.told[n:] == []                             # neither a false "working again" nor told twice
    refuse["on"] = False
    tick(w, 60, 120)
    assert w.told[n:] == [BACK]


def test_an_upgrade_with_a_told_write_failure_no_longer_failing_lets_it_go_quietly(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    raised(w, "write|any", "write", "Writes failing.")
    store(w).told("write|any")
    as_0293(w)
    assert store(w).open_health() == [] and store(w).cleared_told() == []
    n = len(w.told)
    tick(w, 60, 30)
    assert w.told[n:] == []


def test_an_upgrade_hands_a_told_read_outage_to_the_input_watch_that_told_it(w, monkeypatch):
    classify(w, monkeypatch, {})
    activate(w)
    to(w, 6)
    watch = inputs.Watch(w.ledger, tz="America/Chicago", active={inputs.FAMILY: lambda: True})
    for _ in range(8):
        w.ledger.input_failed(inputs.FAMILY, "couldn't reach iCloud", inputs.UNREACHABLE)
        w.clock.advance(hours=1)
    assert watch.tell(OWNER) == 1 and watch.said(inputs.FAMILY)
    for cal in (FAMILY, PERSONAL):                      # both told by 0.29.3's own line; the watch told of one
        raised(w, f"read|{cal}", "read", f"{cal} down.")
        store(w).told(f"read|{cal}")
    as_0293(w)
    assert store(w).health(f"read|{FAMILY}").told_by == "watch" and not w.e.said(FAMILY)
    assert store(w).health(f"read|{PERSONAL}") is None          # judged afresh
    direct = []
    w.e.alert = delivered(w.ledger, direct)
    w.e.known = lambda cal: watch.said({FAMILY: inputs.FAMILY, PERSONAL: inputs.GOOGLE}[cal])
    store(w).clear_health(f"read|{FAMILY}")
    assert lines(w, direct) == [] and store(w).cleared_told() == []      # the watch says its own "back"


def test_a_loop_that_beats_once_and_hangs_in_its_first_pass_is_stuck(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(handover.time, "monotonic", lambda: now[0])
    inbox = handover.Inbox.for_tests(lambda: "t")
    inbox.beat()
    assert inbox.health()["status"] == "starting"
    now[0] += handover.STUCK_S - 1
    assert inbox.health()["status"] == "starting"
    now[0] += 2
    assert inbox.health()["status"] == "stuck"


def test_two_outages_that_close_with_the_first_working_again_still_waiting_send_one(w, monkeypatch):
    from fakes import chat_error
    classify(w, monkeypatch, {})
    activate(w)
    ob, bot = wired(w)
    to(w, 12)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    w.e._health_lines(w.clock())
    ob.flush()
    store(w).clear_health(f"read|{FAMILY}")
    w.e._health_lines(w.clock())
    bot.fail_sends = [chat_error(503, "down")]
    ob.flush()                                          # its "working again" waits for a retry
    raised(w, f"read|{PERSONAL}", "read", "Gmail down.")
    w.e._health_lines(w.clock())
    ob.flush()
    store(w).clear_health(f"read|{PERSONAL}")
    w.e._health_lines(w.clock())
    for _ in range(6):
        w.clock.advance(minutes=10)
        w.e._health_lines(w.clock())
        ob.flush()
    assert [t.split("\n")[-1] for t in sent(bot)] == ["Family down.", "Gmail down.", BACK]


@pytest.mark.parametrize("lands", [True, False])
def test_a_problem_line_on_its_way_as_its_problem_ends_goes_with_its_working_again_or_neither(w, monkeypatch,
                                                                                              lands):
    from fakes import chat_error
    classify(w, monkeypatch, {})
    activate(w)
    ob, bot = wired(w)
    to(w, 12)
    raised(w, f"read|{FAMILY}", "read", "Family down.")
    w.e._health_lines(w.clock())
    real = bot.send_message

    def send(*a, **k):
        monkeypatch.setattr(bot, "send_message", real)
        store(w).clear_health(f"read|{FAMILY}")        # over while its line is on its way
        w.e._health_lines(w.clock())
        if not lands:
            raise chat_error(503, "down")
        return real(*a, **k)
    monkeypatch.setattr(bot, "send_message", send)
    ob.flush()
    for _ in range(6):
        w.clock.advance(minutes=10)
        w.e._health_lines(w.clock())
        ob.flush()
    assert [t.split("\n")[-1] for t in sent(bot)] == (["Family down.", BACK] if lands else [])
    assert store(w).open_health() == [] and store(w).cleared_told() == []
