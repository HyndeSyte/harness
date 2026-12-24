"""Where 0.29.8's lines meet 0.29.7's reasons and 0.29.5's held password (sync_engine.py: `if failures:` in _cycle,
and _health_lines). The real engine over the fakes of test_sync_engine.py. All names are invented."""
from datetime import timedelta

from harness import google_cal, sync_engine
from harness import sync_store as ss
from harness.sync_model import FAMILY, PERSONAL
from fake_caldav import FAMILY_PATH
from test_sync_engine import (GMAIL_DOWN, OVER, TOMORROW, WRITE_DOWN, activate, at, classify, fam_ics, settle, store,
                              tick, w)  # noqa: F401

LIMITED = f"Calendar sync couldn't make some changes: {google_cal.LIMIT}; it keeps trying."
REFUSED = "Calendar sync couldn't read the Family calendar: iCloud refused the app-specific password."


def past_the_first_day(w, monkeypatch, hour: int, minute: int = 0):
    """Active, past the day in which a failed write rolls back, on Saturday at `hour`. Returns Sunday."""
    classify(w, monkeypatch, {"Swim meet": "attend"})
    activate(w)
    w.told.clear()
    w.clock.t = at(TOMORROW + timedelta(days=1), hour, minute)
    settle(w)
    return TOMORROW + timedelta(days=2)


def swim(w, day, hour: int) -> None:
    w.ic.seed(FAMILY_PATH + "swim.ics", fam_ics("swim", "Swim meet", at(day, hour), at(day, hour + 1)))


# -- `if failures:` ---------------------------------------------------------------------------------------

def test_an_open_write_line_says_the_latest_reason_once_at_its_first_deadline(w, monkeypatch):
    """Refused for half an hour, then out of requests: one line, an hour after the first failure and no later,
    with the reason of that moment. Raising it each cycle moves neither the deadline nor what he was told."""
    sun = past_the_first_day(w, monkeypatch, 10)
    w.g.fail = {"POST": 400}
    swim(w, sun, 15)
    began = w.clock()
    tick(w, 120, 15)
    h = store(w).health("write|any")
    assert h.detail == WRITE_DOWN and w.told == []
    w.g.fail = {"POST": 429}
    tick(w, 120, 10)
    assert store(w).health("write|any").detail == LIMITED and w.told == []
    assert store(w).health("write|any").due == h.due and store(w).health("write|any").first_at == h.first_at
    while w.clock() < began + sync_engine.WRITE_DUE + timedelta(minutes=6):
        tick(w, 120)
    assert w.told == [LIMITED]
    w.g.fail = {"POST": 400}                            # another reason after he was told: he knows
    tick(w, 120, 45)
    assert w.told == [LIMITED] and store(w).health("write|any").told_at
    w.g.fail = {}
    tick(w, 120, 10)
    assert w.told == [LIMITED, OVER] and store(w).health("write|any") is None


def test_a_write_line_open_since_the_evening_is_said_at_ten_for_something_before_seven(w, monkeypatch):
    """Failing from 9:40 PM for a 6 AM event: due at 10:40 PM by day's rule, but at 10 PM it can't wait."""
    sun = past_the_first_day(w, monkeypatch, 21, 30)
    w.g.fail = {"POST": 400}
    swim(w, sun, 6)
    while w.clock() < at(sun - timedelta(days=1), 21, 58):
        tick(w, 60)
    assert w.told == [] and store(w).health("write|any").told_at is None
    tick(w, 60, 14)                                     # Family is read every 10 minutes at night
    assert w.told == [WRITE_DOWN] and w.clock() < at(sun - timedelta(days=1), 22, 15)
    tick(w, 600, 60)                                    # through the night and past 7 AM: never again
    assert w.told == [WRITE_DOWN]


def test_a_write_line_open_since_the_evening_waits_for_the_morning_for_something_later(w, monkeypatch):
    sun = past_the_first_day(w, monkeypatch, 21, 30)
    w.g.fail = {"POST": 400}
    swim(w, sun, 9)
    while w.clock() < at(sun, 6, 55):
        tick(w, 300)
    assert w.told == []
    tick(w, 300, 4)
    assert w.told == [WRITE_DOWN]


def test_a_write_failure_back_in_other_words_before_working_again_is_said_and_over_once(w, monkeypatch):
    """Told, over at night (so not yet said to be), back with another reason: said for that reason at its own
    deadline, and working again once, after the last of it."""
    sun = past_the_first_day(w, monkeypatch, 20)
    w.g.fail = {"POST": 400}
    swim(w, sun, 15)
    tick(w, 120, 35)
    assert w.told == [WRITE_DOWN]
    w.clock.t = at(sun - timedelta(days=1), 23)
    w.g.fail = {}
    settle(w, 30)
    assert w.told == [WRITE_DOWN] and w.g.ours()         # over at night: not said
    w.g.fail = {"PATCH": 429, "PUT": 429, "POST": 429, "DELETE": 429}
    swim(w, sun, 16)
    while w.clock() < at(sun, 7, 30):
        tick(w, 300)
    assert w.told == [WRITE_DOWN, LIMITED]
    w.g.fail = {}
    tick(w, 300, 6)
    assert w.told == [WRITE_DOWN, LIMITED, OVER]
    tick(w, 300, 12)
    assert w.told == [WRITE_DOWN, LIMITED, OVER] and not store(w).open_health()


# -- _health_lines: a refused iCloud password the input watch holds ---------------------------------------

def lose(w, monkeypatch, family_why: str = "iCloud refused the app-specific password"):
    down = set()
    for cal, name, why in ((PERSONAL, "read_personal", "Google couldn't be read"),
                           (FAMILY, "read_family", family_why)):
        def read(*a, _real=getattr(sync_engine.sync_read, name), _cal=cal, _why=why, **k):
            if _cal in down:
                return sync_engine.sync_read.Read(_cal, False, False, why=_why)
            return _real(*a, **k)
        monkeypatch.setattr(sync_engine.sync_read, name, read)
    classify(w, monkeypatch, {})
    activate(w)
    w.told.clear()
    return down


def test_a_held_password_is_not_said_beside_an_outage_that_began_with_it(w, monkeypatch):
    """Family's password is refused and the input watch holds it; Gmail fails 5 minutes later, inside the ten
    minutes that make one outage. Only Gmail's line goes out: the password is the watch's to tell."""
    down = lose(w, monkeypatch)
    w.e.held = lambda: True
    down.add(FAMILY)
    tick(w, 60, 5)
    down.add(PERSONAL)
    tick(w, 60, 90)
    assert w.told == [GMAIL_DOWN]
    assert store(w).health("read|family").told_at is None
    down.discard(PERSONAL)
    tick(w, 60, 10)
    assert w.told == [GMAIL_DOWN], "Family still can't be read: not working again"
    down.clear()
    tick(w, 60, 10)
    assert w.told == [GMAIL_DOWN, OVER] and not store(w).open_health()


def test_a_held_password_alone_is_never_said_here_nor_said_to_be_over(w, monkeypatch):
    down = lose(w, monkeypatch)
    w.e.held = lambda: True
    down.add(FAMILY)
    tick(w, 60, 120)
    down.clear()
    tick(w, 60, 10)
    assert w.told == [] and not store(w).open_health() and not store(w).cleared_told()


def test_a_refused_password_nobody_holds_is_one_line_with_the_outage(w, monkeypatch):
    down = lose(w, monkeypatch)
    down.add(FAMILY)
    tick(w, 60, 5)
    down.add(PERSONAL)
    tick(w, 60, 90)
    assert w.told == [REFUSED + "\n\n" + GMAIL_DOWN]


def test_a_password_no_longer_held_is_said_then(w, monkeypatch):
    """The watch lets go of it (it is no longer watched): from then it is this line's to say, once."""
    down = lose(w, monkeypatch)
    held = [True]
    w.e.held = lambda: held[0]
    down.add(FAMILY)
    tick(w, 60, 60)
    assert w.told == []
    held[0] = False
    tick(w, 60, 3)
    assert w.told == [REFUSED]
    tick(w, 60, 30)
    assert w.told == [REFUSED] and store(w).mode() == ss.ACTIVE
