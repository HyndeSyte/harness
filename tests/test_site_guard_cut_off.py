"""His "Remove this device" and "Go on" in Discord, stopped or failing at every line from the tap to the last save: the App
carries the tap out again by itself (site_guard.Guard.repeats). He hears it once, gets no card about it, and a removed
device counts as off all the while. Cain's link, Discord, his calendar and his devices are fakes. All ids are invented."""
import copy
import gc
import os
import re
import sqlite3
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

from harness import controller, drive_cards, family_gmail, handover, ledger, migrate, site_change, site_guard, site_words
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_meaning_live import CLINIC, blocks, drives_rig, go, mine, quiet_family, when
from test_site_change import DENTIST, LUNCH
from test_site_guard import g  # noqa: F401
from test_site_guard_pause import full
from test_site_press_device import restart

pytestmark = pytest.mark.cain_builds
SAVES = {Path(m.__file__).name: names for m, names in (
    (site_guard, None), (site_words, ("turn_off", "_row")), (ledger, ("tx", "enqueue", "set_meta", "event")))}
STEPS = {**SAVES, Path(controller.__file__).name: ("_take_handovers", "_press", "_press_inner"),
         Path(handover.__file__).name: ("journal_intent", "journal_commit", "journal_done", "_append", "_append_locked",
                                        "_strike_locked", "_rewrite", "finish")}
PARTS = 3


class Stop(BaseException):
    """The App is gone at that line."""


class Broken(Exception):
    """That line failed."""


class At:
    """Raises `what` at the `n`th line (None: nowhere) run in `files` while the tap itself is taken. `lines`: where each ran."""

    def __init__(self, files, n=None, what=Stop):
        self.files, self.stop, self.what, self.n, self.hit = files, n, what, 0, False
        self.lines = {}

    def __enter__(self):
        sys.settrace(self._call)
        return self

    def __exit__(self, kind, e, tb):
        sys.settrace(None)
        self.hit = self.hit or isinstance(self.what, type) and isinstance(e, self.what)
        return isinstance(e, Stop)

    def _call(self, frame, event, arg):
        name = Path(frame.f_code.co_filename).name
        if name in self.files and (self.files[name] is None or frame.f_code.co_name in self.files[name]):
            return self._line
        return None

    def _line(self, frame, event, arg):
        if event == "line" and not self.hit:
            self.n += 1
            self.lines[frame.f_code.co_filename, frame.f_lineno, frame.f_back.f_code.co_name, frame.f_back.f_lineno] = self.n
            if self.n == self.stop:
                self.hit = True
                if not isinstance(self.what, type):
                    self.what()                              # something else happens right then
                else:
                    raise self.what("here")
        return self._line


def places(at, part, callers):
    """Each line once (a loop's last turn stands for the others), or once for each place it is called from, which matters
    to one that fails: who catches it. In `PARTS` lots, so no one test takes minutes."""
    lines = at.lines if callers else {k[:2]: n for k, n in at.lines.items()}
    assert len(lines) > 60
    return sorted(lines.values())[part::PARTS]


class Tap:
    """One tap on that button, taken again and again from the same start."""

    def __init__(self, g, monkeypatch, tmp_path, which):
        self.journal = str(tmp_path / "taps.jsonl")
        full(g, monkeypatch)
        self.open, real = set(), (os.open, os.close)

        def opened(path, *a, **kw):
            fd = real[0](path, *a, **kw)
            if str(path).startswith(self.journal):
                self.open.add(fd)
            return fd
        monkeypatch.setattr(os, "open", opened)
        monkeypatch.setattr(os, "close", lambda fd: (self.open.discard(fd), real[1](fd))[1])
        g.does(DENTIST)                                      # paused: a message with both buttons
        g.turn(5)
        self.g, self.L, self.which = g, g.m.ledger, which
        self.button = [b for b in g.buttons(which) if g.dev.id in b[1]][-1]
        self.start = sqlite3.connect(":memory:")
        self.L.db.backup(self.start)
        self.sent, self.at = [dict(s) for s in g.d.sent], g.m.clock()
        self.last = self.L.db.execute("SELECT MAX(id) FROM outbox").fetchone()[0]

    def again(self, files, n=None, what=Stop):
        """Back at the start, and the tap comes in at the door and is taken, up to that line."""
        self.fresh()
        with At(files, n, what) as at:
            self.g.m.c._take_handovers()
        if at.hit:
            gc.collect()                                     # as is a file its frames still held
        return at

    def fresh(self):
        Path(self.journal).unlink(missing_ok=True)
        self.back()
        self.g.m.clock.t = self.at                           # or the card runs out after some sixty rounds
        for now, then in zip(self.g.d.sent, self.sent):      # and his message about the device as it was
            now.update(then)
        self.restart()
        self.turns(1)
        c, self.notes = self.g.m.c, []
        c.handovers.tell = lambda h, text: self.notes.append(text) or True
        self.comes()

    def comes(self, id="1300000000000000555"):
        c = self.g.m.c
        h = Handover(kind="press", press={"id": id, "token": "t", "app": "999",
                                          "custom_id": self.button[1], "message_id": self.button[0]})
        assert c.handovers.journal_add(h)
        c.handovers.tapped(h.press)
        c.handovers.queue.put(h)

    def back(self):
        self.start.backup(self.L.db)

    def restart(self):
        for fd in list(self.open):                           # a stopped App's files are closed, and its lock with them
            os.close(fd)
        self.L.pauses_told = False                           # only in the App's memory
        restart(self.g, self.journal)

    def turns(self, n=4, seconds=1):
        for _ in range(n):
            self.g.m.clock.advance(seconds=seconds)
            self.g.m.c.tick()

    def off(self):
        return site_guard._devices(self.L).is_off(self.g.dev.id)

    def said(self):
        return [r[0] for r in self.L.db.execute("SELECT text FROM outbox WHERE id>? ORDER BY id", (self.last,))]

    def ended_right(self, at, lines=1):
        said = self.said()
        late = [s for s in said if " is removed. The change still waiting for your tap is closed too." in s]
        assert len(said) - len(late) == lines, (at, said)    # a card closed after he was told has a line of its own
        assert sum("closed too" in s for s in said) == (self.which != "Go on"), (at, said)
        assert said[0].startswith("Removed. ") if self.which != "Go on" else "answer invitations again." in said[0], at
        assert self.off() == (self.which != "Go on") and not self.L.removing, at
        assert not site_guard._json(self.L, f"site_pause:{self.g.dev.id}"), at
        assert '"closing"' not in (self.L.get_meta(f"site_device:{self.g.dev.id}") or ""), at
        assert not self.L.db.execute("SELECT 1 FROM choices WHERE kind='tap_reconfirm'").fetchone(), at
        assert not self.g.m.c.handovers.journaled(), at


@pytest.fixture(params=["Remove this device", "Go on"])
def tap(g, monkeypatch, tmp_path, request):  # noqa: F811
    return Tap(g, monkeypatch, tmp_path, request.param)


@pytest.mark.parametrize("part", range(PARTS))
@pytest.mark.parametrize("records", ["as they were", "put back to before the tap"])
def test_stopped_at_any_line_the_tap_is_carried_out_at_the_next_start(tap, records, part):
    lines = places(tap.again(STEPS), part, False)
    tap.turns()
    tap.ended_right("no stop")
    for n in lines:
        assert tap.again(STEPS, n).hit, n
        tap.restart()                                        # a new App: nothing the old one held in memory is held
        if records != "as they were":
            if not tap.g.m.c.handovers.journaled():          # struck off: done, and then the records were put back
                continue
            tap.back()
            tap.restart()
        c, held = tap.g.m.c, []
        c.restored_at_start = records != "as they were"
        replay = c._replay_taps
        c._replay_taps = lambda: (held.append(tap.off()), replay())
        tap.turns()
        assert held[0] == (tap.which != "Go on"), n         # off from the first turn on, before anything is written
        tap.ended_right(n)


@pytest.mark.parametrize("part", range(PARTS))
def test_a_line_that_fails_is_tried_again_by_itself_until_it_is_done(tap, part):
    for n in places(tap.again(SAVES), part, True):
        assert tap.again(SAVES, n, Broken).hit, n
        assert tap.off() == (tap.which != "Go on"), n
        fails_next(tap, "journal_intent")                    # and the journal turns down a line of the next try too
        tap.turns(1, 61)
        assert tap.off() == (tap.which != "Go on"), n
        tap.turns(6, 121)
        tap.ended_right(n)


def fails_next(tap, name, times=1, out=False):
    left, real = [times], getattr(tap.g.m.c.handovers, name)

    def fails(*a, **kw):
        left[0] -= 1
        return out if left[0] >= 0 else real(*a, **kw)
    setattr(tap.g.m.c.handovers, name, fails)


@pytest.mark.parametrize("which", ["journal_intent", "_append"])
@pytest.mark.parametrize("times", [1, 9])
def test_a_journal_that_turns_down_its_lines_loses_no_tap(tap, which, times, monkeypatch):
    real = handover.Inbox._append if which == "_append" else handover.Inbox.journal_intent
    left = [times]

    def fails(self, *a, **kw):
        left[0] -= 1
        return False if left[0] >= 0 else real(self, *a, **kw)
    tap.fresh()
    monkeypatch.setattr(handover.Inbox, which, fails)
    for _ in range(12):
        tap.turns(1, 61)
        assert tap.off() == (tap.which != "Go on")
    tap.turns(24, 1900)
    assert len(tap.notes) == 1
    if tap.which != "Go on":
        tap.ended_right(times)
    else:                                                    # not begun, and he's told so: still paused, his to tap again
        assert tap.notes == [handover.UNRECORDED_TAP] and site_guard._json(tap.L, f"site_pause:{tap.g.dev.id}")


@pytest.mark.parametrize("then", ["a stop", "the records closed", "a second tap turned down", "he can't be told"])
def test_what_comes_between_a_failed_try_and_the_next_lets_no_removed_device_back(tap, monkeypatch, then):
    tap.again(SAVES, 1, Broken)
    c, on = tap.g.m.c, tap.which == "Go on"
    assert len(tap.notes) == 1 and tap.off() != on
    if then == "a stop":
        fails_next(tap, "journal_intent", 99)
        tap.turns(3, 61)
        tap.restart()
        fails_next(tap, "journal_intent")
        tap.turns(1)
    elif then == "the records closed":
        h = Handover(kind="press", press=c.handovers.journaled()[0]["press"], journaled=True)
        c._refuse_tap(h, "Not now.")
    elif then == "a second tap turned down":
        h = Handover(kind="press", press={**c.handovers.journaled()[0]["press"], "id": "1300000000000000556"})
        c.handovers.tapped(h.press)
        c._refuse_tap(h, "Not taken.")
    else:
        tap.fresh()
        tap.g.m.c.handovers.tell = lambda h, text: tap.notes.append(text) or len(tap.notes) > 2
        monkeypatch.setattr(tap.g.m.c.site_guard, "press", lambda *a: 1 / 0)
        tap.turns(6, 1900)
        monkeypatch.undo()
        assert len(tap.notes) == 3                           # until one of them got to him, and never after
    assert tap.off() != on
    tap.turns(6, 1900)
    tap.ended_right(then)


class Torn:
    """It opens, and its first read fails."""

    def __init__(self, f):
        self.f = f

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.f.close()

    def __iter__(self):
        raise OSError("bad sector")


def wont_open(real, journal):
    def opens(path, *a, **kw):
        if str(path) == journal:
            raise OSError("busy")
        return real(path, *a, **kw)
    return opens


def wont_read(real, journal):
    return lambda path, *a, **kw: Torn(real(path, *a, **kw)) if str(path) == journal else real(path, *a, **kw)


@pytest.mark.parametrize("how", [wont_open, wont_read])
def test_taps_that_cant_be_read_at_the_start_hold_once_they_can_be_and_are_done_at_the_next_one(tap, monkeypatch, how):
    assert tap.again(STEPS, 30).hit
    tap.restart()
    monkeypatch.setattr(handover, "open", how(open, tap.journal), raising=False)
    tap.turns(2)
    monkeypatch.undo()
    assert tap.said() == []                                  # and nothing of it is taken before it can be read
    tap.turns(1)
    assert tap.off() == (tap.which != "Go on")
    tap.restart()
    tap.turns()
    tap.ended_right("read later")


WRITES = ("_replay_taps", "_take_handovers", "_recheck_taps", "_work", "_finish_handovers")


@pytest.mark.parametrize("devices", [True, False])
def test_while_taps_cant_be_read_nothing_that_writes_for_a_device_runs(tap, monkeypatch, devices):
    tap.fresh()                                              # his tap waits in the journal when the App stops
    tap.restart()
    if not devices:                                          # never let in: no removal can be among them, all as before
        tap.L.db.execute("DELETE FROM meta WHERE key LIKE 'site_device:%'")
    c, ran = tap.g.m.c, []
    for name in WRITES:
        monkeypatch.setattr(c, name, lambda real=getattr(c, name), name=name: (ran.append(name), real())[1])
    with monkeypatch.context() as m:
        m.setattr(handover, "open", wont_open(open, tap.journal), raising=False)
        tap.turns(1)
        if devices:
            tap.comes("1300000000000000556")                 # and one comes in now
        tap.turns(2)
        assert ran == ([] if devices else list(WRITES) * 3)
        assert tap.said() == []
        assert not devices or c.handovers.pending() == 1     # it isn't lost
    tap.turns(1)
    assert set(ran) == set(WRITES)
    if devices:
        tap.turns()
        assert tap.off() == (tap.which != "Go on") and tap.said() and not c.handovers.journaled()


@pytest.mark.parametrize("stopped", [False, True])
def test_he_hears_once_a_day_that_his_taps_cant_be_read_and_only_when_it_lasts(tap, monkeypatch, stopped):
    """Nothing for the first 15 minutes; then once a day what waits; after two hours the health answer says stuck, so the
    watch takes it up. Counted over a restart, and over once they can be read, also when that is after a stop. The
    mark is then not read again, turn after turn."""
    def unread(n, seconds):
        tap.turns(n, seconds)
        return tap.said(), tap.g.m.c.handovers.health()["status"]
    tap.fresh()
    tap.restart()
    with monkeypatch.context() as m:
        m.setattr(handover, "open", wont_open(open, tap.journal), raising=False)
        assert unread(1, 1) == ([], "ok") and unread(14, 60) == ([], "ok")
        (text,), health = unread(1, 61)
        assert health == "ok" and "what you tap or ask for waits, here in Discord and on your site" in text, text
        assert "M today. Until" in text and "Nothing to do" not in text, text
        tap.restart()
        assert unread(1, 100 * 60) == ([text], "ok")
        assert unread(1, 5 * 60) == ([text], "stuck")
        tap.restart()
        assert unread(1, 1) == ([text], "stuck") and unread(4, 5 * 3600) == ([text], "stuck")
        said, health = unread(1, 3 * 3600)
        assert len(said) == 2 and health == "stuck"
        tap.last += 2
    if stopped:
        tap.restart()
    tap.turns(1)
    assert tap.g.m.c.handovers.health()["status"] == "ok" and not tap.L.get_meta("taps_unread_since")
    asked, get = [], tap.L.get_meta
    monkeypatch.setattr(tap.L, "get_meta", lambda key, *a: (asked.append(key), get(key, *a))[1])
    tap.turns(5)
    assert asked and "taps_unread_since" not in asked
    assert not any("read or save your last taps" in s for s in tap.said())


def put_back(tap, monkeypatch, *ids):
    """His taps are carried out, the App stops before it strikes them off, and his records are put back to before them."""
    tap.fresh()
    for id in ids:
        tap.comes(id)
    monkeypatch.setattr(handover.Inbox, "journal_done", lambda *a, **kw: None)
    tap.turns(1)
    monkeypatch.undo()
    assert {r["state"] for r in tap.g.m.c.handovers.journaled()} == {"committed"}
    tap.back()
    mark = Path(tap.L.path + migrate.TAPS_AGAIN)
    mark.write_text("{}")                                    # as the start that swaps them in leaves it
    tap.restart()
    return mark


@pytest.mark.parametrize("stop", ["its line turned down", "before its first turn", "the mark stays", "a second one turned down"])
def test_a_start_after_the_one_that_put_the_records_back_still_knows_it(tap, monkeypatch, stop):
    """The start that swapped his records in stops before the journal says what that undid. The next one is an ordinary
    start: the removed device is off in it all the same, and its own "Undo" does nothing."""
    two = ["1300000000000000556"] if stop.startswith("a second") else []
    mark, on = put_back(tap, monkeypatch, *two), tap.which == "Go on"
    c = tap.g.m.c
    if stop != "before its first turn":
        c.restored_at_start = True                           # that start, and no other
        ran, real = [], handover.Inbox.journal_intent
        monkeypatch.setattr(c, "_replay_taps", lambda: ran.append(1))
        if stop == "the mark stays":
            monkeypatch.setattr(os, "remove", lambda p, *a, r=os.remove, **kw: str(p) != str(mark) and r(p, *a, **kw))
        else:
            n = iter([True, False] if two else [False])
            monkeypatch.setattr(handover.Inbox, "journal_intent",
                                lambda self, *a, **kw: next(n, False) and real(self, *a, **kw))
        tap.turns(3)
        # The mark holds nobody once the journal has it all: the removed device is off, the others are written for.
        assert bool(ran) == (stop == "the mark stays") and mark.exists() and tap.off() == (not on)
        monkeypatch.undo()
    tap.restart()
    g = tap.g                                                # the first thing it finds in its queue: "Undo" from that device
    ends = [c["end"]["offer"] for c in g.m.link.cards.values() if (c.get("end") or {}).get("offer")] or \
        [c["site"] for c in g.m.link.cards.values() if (c.get("site") or {}).get("kind") == site_change.UNDO]
    before = len(g.events("Game 2")) + len(g.events("Game 3"))
    out = g.hands(g.tap(kind="undo", id=ends[-1]["id"], answer="undo", strings=ends[-1]["strings"]))
    assert (out["status"] == "sending") == on and not mark.exists(), out
    tap.turns()
    assert before and (len(g.events("Game 2")) + len(g.events("Game 3")) == before) == (not on)
    assert tap.off() == (not on) and not g.m.c.handovers.journaled()
    tap.restart()
    tap.turns(1)
    assert not getattr(tap.g.m.c, "restored_at_start", False)


@pytest.mark.parametrize("how", ["denied", "its folder can't be saved"])
def test_a_mark_that_cant_be_removed_holds_only_the_removed_device_over_turns_and_restarts(tap, monkeypatch, caplog, how):
    mark, on = put_back(tap, monkeypatch), tap.which == "Go on"
    real, folder = os.remove, migrate._fsync_dir

    def denied(p, *a, **kw):
        if str(p) == str(mark):
            raise PermissionError("denied")
        return real(p, *a, **kw)

    def unsaved(path):
        mark.write_text("{}")                                # as a power cut would leave it
        raise OSError("full")
    with monkeypatch.context() as m:
        m.setattr(*((os, "remove", denied) if how == "denied" else (migrate, "_fsync_dir", unsaved)))
        for _ in range(3):
            caplog.clear()
            tap.turns(3, 3600)
            c, lines = tap.g.m.c, [r.message for r in caplog.records]
            assert c.handovers.health()["status"] == "ok" and mark.exists()
            assert tap.off() == (not on) and not c.handovers.journaled()          # done again, and struck off
            (line,) = [x for x in lines if mark.name in x]                         # once a start, with its name
            assert ("OSError" in line) == (how != "denied") and not any("last taps can't be" in x for x in lines), lines
            tap.last = max(tap.last, tap.L.db.execute("SELECT MAX(id) FROM outbox").fetchone()[0])
            tap.restart()
            m.setattr(*((os, "remove", denied) if how == "denied" else (migrate, "_fsync_dir", unsaved)))
    assert tap.said() == []                                  # said once, at the first, and never that his taps wait
    monkeypatch.setattr(migrate, "_fsync_dir", folder)
    tap.turns(2)
    assert not mark.exists() and tap.off() == (not on)


def test_taps_that_were_read_are_never_said_to_be_unread_when_one_cant_be_written_down(tap, monkeypatch, caplog):
    put_back(tap, monkeypatch)
    c = tap.g.m.c

    def full(*a, **kw):
        raise OSError("no space")
    with monkeypatch.context() as m:
        m.setattr(c.handovers, "journal_intent", full)
        tap.turns(17, 60)
    (text,) = tap.said()
    assert "been able to write to its own storage since " in text, text
    (line,) = [r.message for r in caplog.records if "last taps can't be" in r.message]
    assert "can't be written down (OSError)" in line


def test_a_second_outage_the_same_day_is_told_for_itself(tap, monkeypatch):
    def out(minutes):
        with monkeypatch.context() as m:
            m.setattr(handover, "open", wont_open(open, tap.journal), raising=False)
            tap.restart()                                    # what can't be read is looked for at a start
            tap.turns(minutes, 60)
        return len([s for s in tap.said() if "read or save your last taps" in s])
    tap.fresh()
    assert out(18) == 1
    tap.turns(1)
    assert not tap.L.get_meta("taps_unread_since") and not tap.L.get_meta("taps_unread_said")
    assert out(14) == 1 and out(5) == 2                      # nothing for its own first 15 minutes, then once
    assert out(60) == 2


@pytest.mark.parametrize("then", ["it lasts", "a restart"])
def test_while_the_end_of_an_outage_cant_be_saved_nothing_is_written_and_health_counts_on(tap, monkeypatch, then):
    tap.fresh()
    tap.restart()
    with monkeypatch.context() as m:
        m.setattr(handover, "open", wont_open(open, tap.journal), raising=False)
        tap.turns(2, 3000)
    ran, real = [], tap.L.tx
    full_disk = ["taps_unread_since"]

    def wont_end(sql, *a):
        if full_disk and sql.startswith("DELETE FROM meta") and "taps_unread_since" in str(a):
            raise sqlite3.OperationalError("database or disk is full")
    class Db:
        def __init__(self, db):
            self.db = db

        def execute(self, sql, *a):
            wont_end(sql, *a)
            return self.db.execute(sql, *a)

        def __getattr__(self, name):
            return getattr(self.db, name)

    @contextmanager
    def tx():
        with real() as db:
            yield Db(db)
    monkeypatch.setattr(tap.L, "tx", tx)
    if then == "a restart":
        tap.restart()
        monkeypatch.setattr(tap.L, "tx", tx)
    c = tap.g.m.c
    monkeypatch.setattr(c, "_replay_taps", lambda: ran.append(1))
    tap.turns(1, 1)
    assert c.handovers.health()["status"] == "ok" and c.handovers.unread_s >= 3000 and not ran
    tap.turns(1, 7200)
    assert c.handovers.health()["status"] == "stuck" and not ran
    full_disk.clear()
    tap.turns(1)
    assert c.handovers.health()["status"] == "ok" and ran and not tap.L.get_meta("taps_unread_since")


def one_cause_then_the_other(tap, monkeypatch, *minutes):
    """An outage on which his taps can't be read, then can be, but can't be written down; and so on, `minutes` of each."""
    c, can = tap.g.m.c, {"read": True}
    real = handover.Inbox.journaled

    def journaled(*a, **kw):
        if not can["read"]:
            raise OSError("denied")
        return real(c.handovers, *a, **kw)
    monkeypatch.setattr(c.handovers, "journaled", journaled)
    monkeypatch.setattr(c.handovers, "_append_locked", lambda data: False)
    for i, n in enumerate(minutes):
        can["read"] = bool(i % 2)
        if n:
            tap.turns(n, 60)


def test_a_moments_lock_after_a_long_outage_says_nothing_of_his_storage(tap, monkeypatch):
    """Each reason has its own quiet quarter of an hour and its own time of day; /health counts the whole of it."""
    put_back(tap, monkeypatch)
    one_cause_then_the_other(tap, monkeypatch, 60, 1)
    (text,) = tap.said()
    assert "read or save your last taps" in text and tap.g.m.c.handovers.unread_s >= 60 * 60, text


def test_each_reason_that_lasts_is_told_with_its_own_time(tap, monkeypatch):
    put_back(tap, monkeypatch)
    one_cause_then_the_other(tap, monkeypatch, 60, 20, 5, 20)
    unread, storage = tap.said()
    times = [re.search(r"since (.*?)[.;]", text)[1] for text in (unread, storage)]
    assert "read or save your last taps" in unread and "its own storage" in storage and times[0] != times[1], times


def test_a_clock_put_back_again_and_again_does_not_repeat_it(tap, monkeypatch):
    put_back(tap, monkeypatch)
    own = [1000.0]
    monkeypatch.setattr(controller, "time", SimpleNamespace(**{**vars(time), "monotonic": lambda: own[0]}))
    monkeypatch.setattr(tap.g.m.c.handovers, "_append_locked", lambda data: False)
    for _ in range(8):
        own[0] += 1000
        tap.turns(1, -3600)

    def told():                                              # the clock itself has a card of its own
        return [t for t in tap.said() if "its own storage" in t]
    assert len(told()) == 1
    own[0] += 86400
    tap.turns(1, 0)
    assert len(told()) == 2                                  # a day on its own clock, whatever the other says


def test_a_start_that_can_keep_nothing_counts_by_its_own_clock_and_still_sends(tap, monkeypatch):
    """No line of it can be kept or read, and the machine's clock is put back at each turn: only the run's own clock is left."""
    put_back(tap, monkeypatch)
    c, own, sent = tap.g.m.c, [1000.0], []
    for name in ("get_meta", "set_meta"):
        def broken(self, key, *a, real=getattr(type(tap.L), name), **kw):
            if key.startswith("taps_un"):
                raise sqlite3.OperationalError("database or disk is full")
            return real(self, key, *a, **kw)
        monkeypatch.setattr(type(tap.L), name, broken)
    monkeypatch.setattr(c.handovers, "_append_locked", lambda data: False)
    monkeypatch.setattr(controller, "time", SimpleNamespace(**{**vars(time), "monotonic": lambda: own[0]}))
    monkeypatch.setattr(c.outbox, "flush", lambda *a, **kw: sent.append(1))
    for _ in range(4):
        tap.turns(1, -60)
        own[0] += 2500
    assert c.handovers.health()["status"] == "stuck" and len(sent) == 4


def test_a_full_disk_has_words_of_its_own_and_is_logged_once(tap, monkeypatch, caplog):
    put_back(tap, monkeypatch)
    c = tap.g.m.c
    with monkeypatch.context() as m:
        m.setattr(c.handovers, "_append_locked", lambda data: False)
        tap.turns(17, 60)
        (text,) = tap.said()
        assert "been able to write to its own storage since " in text and "your last taps since" not in text, text
        assert "A new tap it can't keep isn't taken" in text and "M today; it may be full" in text, text
        assert len([r for r in caplog.records if "can't be written down" in r.message]) == 1
        m.setattr(handover, "open", wont_open(open, tap.journal), raising=False)
        tap.turns(2)
        (why,) = [r.message for r in caplog.records if "last taps can't be read" in r.message]
        assert "(OSError)" in why
        tap.last += 1
    tap.turns(1)
    assert c.handovers.health()["status"] == "ok"


def test_when_his_line_cant_be_kept_either_the_health_answer_still_says_stuck(tap, monkeypatch, caplog):
    put_back(tap, monkeypatch)
    c, real = tap.g.m.c, type(tap.L).set_meta

    def full_disk(self, key, *a, **kw):
        if key.startswith("taps_un"):
            raise sqlite3.OperationalError("database or disk is full")
        return real(self, key, *a, **kw)
    with monkeypatch.context() as m:
        m.setattr(c.handovers, "_append_locked", lambda data: False)
        m.setattr(type(tap.L), "set_meta", full_disk)
        tap.turns(2, 60)
        assert c.handovers.health()["status"] == "ok"
        tap.turns(3, 3600)
        assert c.handovers.health()["status"] == "stuck" and tap.said() == []
        assert len([r for r in caplog.records if "couldn't be written down for him" in r.message]) == 1
    tap.turns(1)
    assert c.handovers.health()["status"] == "ok"


@pytest.mark.parametrize("journal", ["takes the line", "turns it down first"])
def test_one_done_before_the_records_were_put_back_holds_until_it_is_done_again(tap, monkeypatch, journal):
    tap.fresh()
    monkeypatch.setattr(handover.Inbox, "journal_done", lambda *a, **kw: None)   # the App stops before its strike
    tap.turns(1)
    monkeypatch.undo()
    assert [r["state"] for r in tap.g.m.c.handovers.journaled()] == ["committed"]
    tap.back()
    tap.restart()
    c = tap.g.m.c
    c.restored_at_start = True
    monkeypatch.setattr(c.site_guard, "press", lambda *a: 1 / 0)     # and that start can't do it
    if journal != "takes the line":
        fails_next(tap, "journal_intent")
        tap.turns(1)
        assert tap.said() == [] and tap.off() == (tap.which != "Go on")      # one turn: nothing to tell yet
    tap.turns(2)
    assert tap.off() == (tap.which != "Go on") and tap.said() == []
    tap.restart()                                            # an ordinary start
    held, replay = [], tap.g.m.c._replay_taps
    tap.g.m.c._replay_taps = lambda: (held.append(tap.off()), replay())
    tap.turns()
    assert held[0] == (tap.which != "Go on")
    tap.ended_right(journal)


def test_tapped_twice_the_first_one_cut_off_says_nothing_after_the_second(tap):
    for n in places(tap.again(SAVES), 0, False)[::4]:
        tap.again(SAVES, n, Broken)
        had = len(tap.said())                                # cut off after its word: then each tap has one of its own
        row = tap.L.get_meta(f"site_device:{tap.g.dev.id}") or ""
        begun = not had and '"closing"' in row               # and so has each when the first had begun: its word, then this
        tap.comes("1300000000000000556")
        tap.turns(8, 61)
        tap.ended_right(n, had + begun + 1)
        assert not (had or begun) or tap.which == "Go on" or "was already off" in tap.said()[-1], (n, tap.said())


def test_a_removal_that_kept_no_list_of_what_was_open_still_closes_the_devices_own_cards(tap, monkeypatch):
    if tap.which == "Go on":
        pytest.skip("it closes nothing")
    guard, L, key = site_guard.Guard, tap.L, f"site_device:{tap.g.dev.id}"
    monkeypatch.setattr(guard, "_from", lambda self, job: tap.g.dev.id)
    tap.g.types("add lunch 12 to 1 today", LUNCH)
    tap.L.db.backup(tap.start)
    real = guard._close_one
    monkeypatch.setattr(guard, "_close_one", lambda self, *a: 1 / 0)
    tap.fresh()
    tap.turns(1)
    row = site_guard._json(L, key)
    assert row["closing"].pop("open")
    L.set_meta(key, site_guard.json.dumps(row))
    monkeypatch.setattr(guard, "_close_one", real)
    tap.turns(4, 61)
    assert not L.db.execute("SELECT 1 FROM proposals WHERE state='proposed'").fetchone()
    assert "closing" not in site_guard._json(L, key)


def test_one_that_came_in_after_it_was_done_already_and_failed_first_is_said_once_it_is_taken(tap):
    for n in range(1, 999, 12):
        tap.again(SAVES)
        tap.turns(1)
        assert len(tap.said()) == 1
        tap.comes("1300000000000000556")
        with At(SAVES, n, Broken) as at:
            tap.g.m.c._take_handovers()
        tap.turns(8, 61)
        tap.ended_right(n, 2)
        assert ("isn't on that pause any more" if tap.which == "Go on" else "was already off") in tap.said()[1], n
        if not at.hit:
            break
    assert n > 24


def test_a_start_replay_taken_up_again_leaves_a_failed_one_to_its_own_next_try(tap):
    tap.again(SAVES, 1, Broken)
    c = tap.g.m.c
    c.__dict__["_replay_again_at"] = c._clock()
    c._replay_taps()
    assert not c.handovers.queued_keys() and len(c._device_tries) == 1
    tap.turns(6, 121)
    tap.ended_right("its own try")


def test_a_later_try_closes_only_what_was_open_when_he_removed_it(tap, monkeypatch):
    if tap.which == "Go on":
        pytest.skip("it closes nothing")
    guard, L = site_guard.Guard, tap.L
    monkeypatch.setattr(guard, "_from", lambda self, job: "")     # whose it is can't be read
    tap.g.types("add lunch 12 to 1 today", LUNCH)
    tap.L.db.backup(tap.start)
    real = guard._close_one
    monkeypatch.setattr(guard, "_close_one", lambda self, *a: 1 / 0)
    tap.fresh()
    tap.turns(1)
    first = [r[0] for r in L.db.execute("SELECT id FROM proposals WHERE state='proposed'")]
    tap.g.types("add supper 6 to 7 today", LUNCH)
    monkeypatch.setattr(guard, "_close_one", real)
    tap.turns(4, 61)
    left = [r[0] for r in L.db.execute("SELECT id FROM proposals WHERE state='proposed'")]
    assert first and len(left) == 1 and left[0] not in first


def test_one_that_keeps_failing_is_said_once_and_the_device_stays_off(tap, monkeypatch):
    tap.again(SAVES, 1, Broken)
    c = tap.g.m.c

    def broken(*a):
        raise OSError("no")
    monkeypatch.setattr(c.site_guard, "_remove", broken)
    monkeypatch.setattr(c.site_guard, "_go_on", broken)
    tap.turns(30, 600)
    assert tap.notes == ["That isn't done yet (the reason is in the log). It's tried again by itself, and you hear when "
                         "it's done. Nothing to do." + (" Until then that device can't change your calendar." if tap.off() else "")]
    assert tap.off() == (tap.which != "Go on")
    [row] = c.handovers.journaled()
    assert row["checks"] > 5 and row["state"] == "unknown"
    monkeypatch.undo()
    tap.turns(8, 1000)
    tap.ended_right("after a while")


# -- his Undo of two drives, with the device it came from removed at any line of it -------------------

UNDO = {Path(family_gmail.__file__).name: ("_drive_undo", "_drop_legs"), Path(site_guard.__file__).name: ("undo_gone",),
        Path(drive_cards.__file__).name: ("undo_stopped", "removed")}


@pytest.mark.parametrize("how", ["removed right then", "the App stops there, and it is removed"])
def test_what_a_stopped_undo_said_is_off_stays_off_and_undo_takes_off_the_rest(tmp_path, how, monkeypatch):
    rig = drives_rig(tmp_path / "drives")
    quiet_family(rig)
    mine(rig, "Dentist", when(rig, days=3, hour=10), CLINIC)
    go(rig)
    go(rig)
    assert rig.gm.send_drive_receipts() == 1
    rig.tick()
    [key] = [x[0] for x in rig.ledger.db.execute("SELECT key FROM drive_cards WHERE receipt='shown'")]
    card = rig.with_button("Undo")
    start, events = sqlite3.connect(":memory:"), copy.deepcopy(rig.google.events)
    rig.ledger.db.backup(start)

    def removed():
        if key in rig.gm.live.drive_cards.removals():
            rig.ledger.set_meta(f"site_undo:{key}", "ab" * 8)

    def undo(n=None):
        """His Undo on a card with two drives, up to that line; then the device is removed, and his calendar is read."""
        start.backup(rig.ledger.db)
        rig.google.events = copy.deepcopy(events)
        rig.bot.sent.clear()
        with At(UNDO, n, removed if how == "removed right then" else Stop) as at:
            rig.press(card, "Undo")
            rig.tick()
        if n is not None:
            removed()
            for _ in range(3):
                go(rig)                                      # the next reads of his calendar
        return at

    lines = {k[:2]: n for k, n in undo().lines.items()}
    told = 0
    for n in sorted(lines.values()):
        assert undo(n).hit, n
        said, on = [x for x in rig.bot.sent if "I stopped taking" in x[1]], [b[0] for b in blocks(rig)]
        assert len(said) <= 1, n
        if not said:
            assert on == [], n
            continue
        told += 1
        for which in ("there", "back"):
            if f"The drive {which} is off already" in said[0][1]:
                assert f"Busy (drive {which})" not in on and len(on) == 1, n
        assert on or "off already" not in said[0][1], n
        rig.press(said[0], "Undo")
        go(rig)
        go(rig)
        assert blocks(rig) == [], n
        assert len([x for x in rig.bot.sent if "I stopped taking" in x[1]]) == 1, n
    assert told > 10
