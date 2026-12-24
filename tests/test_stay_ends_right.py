"""An all-day event ends on the last day he says, on both calendars and in the answer, and the answer names another
calendar only for what was written there and read back. All names and places are invented."""
from datetime import date
from pathlib import Path

import pytest

from harness import effects, google_cal, ical
from harness.calendar_change import CalendarChange, Part, Step
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import MOVE_PT, Morning, change, plain_prompt  # noqa: F401
from test_sync_engine import TOMORROW, activate, classify, fam_ics, w  # noqa: F401
from test_sync_engine import TZ as SYNC_TZ, at as sync_at

pytestmark = pytest.mark.cain_builds


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def days(calendar, op, title, start, last="", end="", dates=""):
    return dict(change(calendar, op, title, dates, start, end), every="", kind="", last_day=last)


def says(m, words, *changes, mid=None):
    mid = mid or m.he_says(words)
    return mid, m.handover(paired=OWNER, message=mid, change={"changes": list(changes)})


def on_gmail(m, title):
    return [(e["start"]["date"], e["end"]["date"]) for e in m.gmail.events.values()
            if e.get("summary") == title and e.get("status") != "cancelled"]


# -- the last day --------------------------------------------------------------------------------------

@pytest.mark.parametrize("title, last, after, words", [
    ("Pine Lodge", "2027-01-16", "2027-01-17", "Jan 10 to Jan 16"),          # a stay, by its check-out day
    ("Lake trip", "2027-02-02", "2027-02-03", "Jan 10 to Feb 2"),            # over a month's end
    ("Conference", "2027-01-11", "2027-01-12", "Jan 10 to Jan 11")])
def test_an_event_over_several_days_ends_on_its_last_day_on_both_calendars(m, title, last, after, words):
    _, out = says(m, f"add {title} to both calendars", days("gmail", "add", title, "2027-01-10", last),
                  days("family", "add", title + " stay", "2027-01-10", last))
    assert out["status"] == "executed", out
    assert on_gmail(m, title) == [("2027-01-10", after)]
    assert [i for _, i in m.icloud.events.values() if f"DTEND;VALUE=DATE:{after.replace('-', '')}" in i]
    assert out["said"].count(words) == 2 and out["said"].startswith("Done."), out["said"]


def test_a_move_ends_on_its_last_day_too(m):
    says(m, "Pine Lodge", days("gmail", "add", "Pine Lodge", "2027-01-10", "2027-01-16"))
    m.clock.advance(seconds=60)
    _, out = says(m, "a week later", days("gmail", "move", "Pine Lodge", "2027-01-17", "2027-01-23", dates="2027-01-10"))
    assert on_gmail(m, "Pine Lodge") == [("2027-01-17", "2027-01-24")]
    assert "Sun Jan 17, 2027 through Sat Jan 23, 2027" in out["said"], out


def test_an_end_that_could_be_the_day_after_writes_nothing_and_the_same_message_can_go_again(m):
    """`end` is what calendars give, the day after; his last day is `last_day`. His words need not name a date."""
    mid, out = says(m, "booked", days("gmail", "add", "Pine Lodge", "2027-01-10", end="2027-01-17"))
    assert out["status"] == "refused" and "last_day" in out["said"] and "Nothing changed" in out["said"], out
    assert not on_gmail(m, "Pine Lodge")
    _, out = says(m, "", days("gmail", "add", "Pine Lodge", "2027-01-10", "2027-01-16"), mid=mid)
    assert out["status"] == "executed" and on_gmail(m, "Pine Lodge")== [("2027-01-10", "2027-01-17")], out


def test_one_day_and_an_hour_bound_event_are_as_before(m):
    _, out = says(m, "field day", days("gmail", "add", "Field day", "2026-11-20", end="2026-11-20"))
    assert on_gmail(m, "Field day") == [("2026-11-20", "2026-11-21")], out
    m.clock.advance(seconds=60)
    _, out = says(m, "PT moved to 11:30 today", dict(MOVE_PT, last_day=""))
    assert out["said"] == "Done. Moved PT to 11:30 to 12:30 today (Gmail and Family)"


def test_the_shape_of_what_cain_hands_over():
    def read(**c):
        return effects.from_cain({"changes": [days("gmail", "add", "Trip", **c)]})["changes"][0]
    assert read(start="2027-01-10", last="2027-01-16") == dict(
        change("gmail", "add", "Trip", "", "2027-01-10", "2027-01-16"), every="", kind="")
    assert read(start="2027-01-10", last="2027-01-16", end="2027-01-17")["end"] == "2027-01-16"      # his day wins
    validate = effects.REGISTRY[effects.CALENDAR_CHANGE].validate
    for bad in (days("gmail", "remove", "Trip", "", "2027-01-16", dates="2027-01-10"),
                days("gmail", "add", "Trip", "2027-01-10T09:00:00-05:00", "2027-01-16", "2027-01-10T10:00:00-05:00"),
                days("gmail", "add", "Trip", "2027-01-10", 16), days("gmail", "add", "Trip", "2027-01-10", "2027-01-09")):
        with pytest.raises(effects.ParamError):
            validate(effects.from_cain({"changes": [bad]}))
    for odd in ({}, {"changes": None}, {"changes": ["x"]}):
        assert effects.from_cain(odd) == odd


def test_the_day_after_is_worked_out_in_one_place():
    assert ical.day_after(date(2027, 2, 28)) == date(2027, 3, 1) and ical.last_day(date(2027, 3, 1)) == date(2027, 2, 28)
    assert google_cal.note_span(date(2027, 2, 28))["end"] == {"date": "2027-03-01"}


def test_an_add_the_calendar_shows_with_another_last_day_is_not_called_done(m):
    real = m.gmail.insert

    def longer(address, event, *a, **k):
        out = real(address, event, *a, **k)
        m.gmail.events[event["id"]]["end"] = {"date": "2027-01-18"}
        return out
    m.gmail.insert = longer
    _, out = says(m, "Pine Lodge", days("gmail", "add", "Pine Lodge", "2027-01-10", "2027-01-16"))
    assert "Done" not in out["said"] and "through Sun Jan 17, 2027 instead" in out["said"], out


def test_cain_is_told_to_give_the_last_day():
    text = (Path(__file__).parent.parent / "cain/rootfs/opt/cain/CLAUDE.md").read_text(encoding="utf-8")
    assert "`last_day`" in text and "check-out day" in " ".join(text.split())


# -- the calendars it names ----------------------------------------------------------------------------

@pytest.fixture
def s(w, monkeypatch):  # noqa: F811
    """The real sync, on, with a Family class and his Gmail block for it."""
    classify(w, monkeypatch, {"Pottery class": "kids"})
    for uid, title in (("pot1", "Pottery class"), ("book1", "Book club")):
        w.ic.seed(FAMILY_PATH + uid + ".ics", fam_ics(uid, title, sync_at(TOMORROW, 10), sync_at(TOMORROW, 11)))
    activate(w)
    assert [e["summary"] for e in w.g.ours().values()] == ["Busy (watching kids)"]
    w.change = CalendarChange(w.ledger, w.cc, None, enabled=lambda: True, address=lambda: None, tz=SYNC_TZ)

    def follow():
        w.e.poke()
        w.e.tick()
    w.change.follow = follow
    return w


def answer(s, op, title, hour=None):
    """The change made on Family, and its part of the answer."""
    times = [sync_at(TOMORROW, h).isoformat() for h in (hour, hour + 1)] if hour else ["", ""]
    (part,), _ = s.change._plan(change("family", op, title, TOMORROW.isoformat(), *times), "k:0")
    for step in part.steps:
        step.run()
    s.change._reach([(part, part.steps, None, None)])
    return part.done


def test_a_family_move_names_gmail_once_its_block_there_has_moved(s):
    assert answer(s, "move", "Pottery class", 14).endswith("(Gmail and Family)")
    (block,) = s.g.ours().values()
    assert block["start"]["dateTime"] == sync_at(TOMORROW, 14).isoformat()


def test_a_family_removal_names_gmail_once_its_block_there_is_off(s):
    assert answer(s, "remove", "Pottery class").endswith("(Gmail and Family)") and not s.g.ours()


def test_an_event_with_no_block_names_family_alone(s):
    assert answer(s, "move", "Book club", 14).endswith("(Family)")


def test_a_block_that_did_not_move_is_not_named(s):
    (block,) = s.g.ours()
    s.g.fail["PUT"] = 500
    assert answer(s, "move", "Pottery class", 14).endswith("(Family)")
    assert s.g.ours()[block]["start"]["dateTime"] == sync_at(TOMORROW, 10).isoformat()
    s.errors.clear()


def test_no_sync_or_one_that_fails_never_costs_the_answer(s):
    s.change.follow = None
    assert answer(s, "move", "Pottery class", 14).endswith("(Family)")

    def broken():
        raise RuntimeError("no")
    s.change.follow = broken
    assert answer(s, "move", "Pottery class", 15).endswith("(Family)")


def part_for(calendar, **expect):
    return Part("Move X (Family)", "Moved X (Family)" if calendar == "family" else "Moved X (Gmail)",
                [Step("s", dict)], change=change(calendar, "move", "X", start="2026-12-03", end="2026-12-03"), name="X",
                expect=[dict({"kind": "moved", "calendar": calendar, "id": "x", "title": "X"}, **expect)])


def journal(s, cal, source, state="readback"):
    store = s.e.store
    jid = store.plan("k|" + source, cal, "update", "hs1", 0, None, {"source": source}, store.fence())
    store.mark(jid, state)


@pytest.mark.parametrize("calendar, expect, cal, source, state, named", [
    ("family", {"series": "x", "instance": "20261203"}, "personal", "family|x|20261203", "readback", True),
    ("family", {"series": "x", "instance": "20261203"}, "personal", "family|x|20261210", "readback", False),
    ("family", {"series": "x", "instance": ""}, "personal", "family|xy|", "readback", False),
    ("family", {"series": "x", "instance": ""}, "personal", "family|x|", "unknown", False),
    ("family", {"kind": "there", "repeats": True}, "personal", "family|x|20261210", "readback", True),
    ("gmail", {"series": "x", "instance": "x"}, "family", "personal|x@google.com|", "readback", True),
    ("gmail", {"series": "x", "instance": "x_20261203T170000Z"}, "family", "personal|x@google.com|20261203T170000Z",
     "readback", True),
    ("gmail", {"series": "x", "instance": "x"}, "personal", "personal|x@google.com|", "readback", False)])
def test_only_a_write_for_this_very_event_read_back_on_the_other_calendar_is_named(
        s, calendar, expect, cal, source, state, named):
    part = part_for(calendar, **expect)
    journal(s, cal, source)                                       # an older one says nothing about this change
    s.change.follow = lambda: None
    s.change._reach([(part, part.steps, None, None)])
    assert "and" not in part.done
    s.change.follow = lambda: journal(s, cal, source, state)
    s.change._reach([(part, part.steps, None, None)])
    assert part.done.endswith("(Gmail and Family)") is named, part.done


def test_a_set_of_dates_names_the_other_calendar_only_when_every_date_reached_it(s):
    parts = []
    for n in (3, 4):
        p = part_for("family", series="x", instance=f"2026120{n}")
        p.change = change("family", "move", "X", f"2026-12-0{n}", f"2026-12-0{n}", f"2026-12-0{n}")
        parts.append(p)
    for reached, where in (([], ", Family"), (["Gmail"], ", Gmail and Family")):
        parts[0].reached = ["Gmail"]
        parts[1].reached = reached
        (line,) = s.change.summary_of(parts, past=True)
        assert line.endswith(where) and ("Gmail" in line) is bool(reached), line


@pytest.mark.parametrize("on", [True, False])
def test_the_receipt_runs_the_sync_first_and_names_what_it_wrote(m, on):
    class Sync:
        ran = 0

        def holds_old(self):
            return on

        def poke(self):
            self.ran += 1

        def tick(self):
            if self.ran == 1:
                self.ran = 2
                with m.ledger.tx() as db:
                    db.execute("INSERT INTO sync_journal(key, cal, op, ext_id, state, after, at, fence) VALUES('k', "
                               "'personal', 'update', 'hs1', 'readback', '{\"source\": \"family|school-1111|\"}', 'x', 1)")
    m.c.sync = Sync()
    move = change("family", "move", "School Day", start="2026-11-11T09:30:00-05:00", end="2026-11-11T16:00:00-05:00")
    _, out = says(m, "School Day is 9:30 to 4 today", dict(move, every="", kind=""))
    assert out["said"] == "Done. Moved School Day to 9:30 to 4:00 today " + ("(Gmail and Family)" if on else "(Family)"), out
    if on:
        m.ledger.set_meta("paused", "1")
        m.c.sync.ran = 0
        m.c._sync_now()
        assert m.c.sync.ran == 0, "nothing is written while he has it stopped"
