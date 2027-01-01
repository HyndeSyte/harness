"""His "Remove this device" and "Go on" in Discord, stopped or failing at every line from the tap to the last save: the App
carries the tap out again by itself (site_guard.Guard.repeats). He hears it once, gets no card about it, and a removed
device counts as off all the while. Cain's link, Discord, his calendar and his devices are fakes. All ids are invented."""
import gc
import os
import sqlite3
import sys
from pathlib import Path

import pytest

from harness import controller, handover, ledger, site_guard, site_words
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_site_change import DENTIST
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
        self.hit = self.hit or isinstance(e, self.what)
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
        self.last = self.L.db.execute("SELECT MAX(id) FROM outbox").fetchone()[0]

    def again(self, files, n=None, what=Stop):
        """Back at the start, and the tap comes in at the door and is taken, up to that line."""
        Path(self.journal).unlink(missing_ok=True)
        self.back()
        self.restart()
        self.turns(1)
        c, self.notes = self.g.m.c, []
        c.handovers.tell = lambda h, text: self.notes.append(text) or True
        h = Handover(kind="press", press={"id": "1300000000000000555", "token": "t", "app": "999",
                                          "custom_id": self.button[1], "message_id": self.button[0]})
        assert c.handovers.journal_add(h)
        c.handovers.tapped(h.press)
        c.handovers.queue.put(h)
        with At(files, n, what) as at:
            c._take_handovers()
        if at.hit:
            gc.collect()                                     # as is a file its frames still held
        return at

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

    def ended_right(self, at):
        said = [r[0] for r in self.L.db.execute("SELECT text FROM outbox WHERE id>? ORDER BY id", (self.last,))]
        assert len(said) == 1, (at, said)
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
        tap.turns(6, 61)
        tap.ended_right(n)


def test_one_that_keeps_failing_is_said_once_and_the_device_stays_off(tap, monkeypatch):
    tap.again(SAVES, 1, Broken)
    c = tap.g.m.c

    def broken(*a):
        raise OSError("no")
    monkeypatch.setattr(c.site_guard, "_remove", broken)
    monkeypatch.setattr(c.site_guard, "_go_on", broken)
    tap.turns(30, 600)
    assert tap.notes == ["That hit an error in Harness (logged). It's tried again by itself, and you hear when it's done. "
                         "Nothing to do." + (" Until then that device can't change your calendar." if tap.off() else "")]
    assert tap.off() == (tap.which != "Go on")
    [row] = c.handovers.journaled()
    assert row["checks"] > 5 and row["state"] == "unknown"
    monkeypatch.undo()
    tap.turns(8, 1000)
    tap.ended_right("after a while")
