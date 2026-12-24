"""What Harness says about a calendar change is so: an all-day event ends on the last day he said, and the answer
names every calendar the change reaches. Everything goes through Cain's handover, against fake calendars. All names
and places are invented."""
import json
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from harness import caldav, family_copy, ical, provenance
from harness.calendar_change import ENDED_COPY_NOT_BACK, CalendarChange, Found, changes_summary
from harness.handover import Handover
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_family_copy_ended import over, state
from test_plain_commands import (MOVE_PT, NOW, NY, PT_ID, TZ, Morning, at, change, copier,  # noqa: F401
                                 plain_prompt)
from test_sync_engine import TOMORROW, activate, classify, fam_ics, w  # noqa: F401
from test_sync_engine import TZ as SYNC_TZ, at as sync_at

pytestmark = pytest.mark.cain_builds
BOOKED = "add Pine Lodge Jan 10 to 16 to Gmail and Family"


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def says(m, words, *changes):
    """He says it; Cain hands over the change he built from it."""
    return m.handover(paired=OWNER, message=m.he_says(words),
                      change={"changes": [dict(c, every="", kind="") for c in changes]})


def stay(m, end, words=BOOKED):
    return says(m, words, change("gmail", "add", "Pine Lodge", "", "2027-01-10", end),
                change("family", "add", "Pine Lodge stay", "", "2027-01-10", end))


def on_gmail(m, title="Pine Lodge"):
    return next(e for e in m.gmail.events.values() if e.get("summary") == title and e.get("status") != "cancelled")


# -- the last day of an all-day event ---------------------------------------------------------------

def test_a_stay_ends_on_the_day_he_said_on_both_calendars_and_the_answer_says_which(m):
    out = stay(m, "2027-01-16")
    assert out["status"] == "executed", out
    assert on_gmail(m)["end"]["date"] == "2027-01-17"
    assert [ics for _, ics in m.icloud.events.values() if f"DTEND;VALUE=DATE:{date(2027, 1, 17):%Y%m%d}" in ics]
    assert out["said"].count("Jan 10 to Jan 16") == 2, out["said"]


NOTE = "For you, not him: Pine Lodge is in through Jan 17, and his words seem to say Jan 16."


def test_a_change_that_looks_a_day_long_goes_in_as_asked_and_only_cain_is_told(m):
    out = says(m, "Pine Lodge Jan 10 to 16", change("gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-17"))
    assert out["status"] == "executed" and on_gmail(m)["end"]["date"] == "2027-01-18", "written as asked"
    assert out["said"].startswith("Done. Added Pine Lodge, Jan 10 to Jan 17 (Gmail)"), out
    assert out["said"].endswith(NOTE + " If his message doesn't mean that day too, hand over one correction, "
                                       "else nothing.") and not out["buttons"], out
    m.clock.advance(seconds=1200)
    m.c.tick()
    assert not [x for x in m.seen() if "For you" in x or "his words" in x or "question" in x], "he sees none of it"


def test_a_move_that_looks_a_day_long_is_noted_too_and_a_right_one_is_not(m):
    out = stay(m, "2027-01-16")
    assert "For you" not in out["said"]
    m.clock.advance(seconds=60)
    out = says(m, "move Pine Lodge to Jan 17 to 22",
               change("gmail", "move", "Pine Lodge", "2027-01-10", "2027-01-17", "2027-01-23"))
    assert "Pine Lodge is in through Jan 23, and his words seem to say Jan 22." in out["said"], out
    assert on_gmail(m)["end"]["date"] == "2027-01-24"


def test_a_change_that_did_not_go_in_gets_no_note(m):
    out = says(m, "move Fern Hall to Jan 10 to 16",
               change("gmail", "move", "Fern Hall", "2027-01-09", "2027-01-10", "2027-01-17"))
    assert out["status"] != "executed" and "For you" not in out["said"], out


def test_a_correction_gets_no_second_note(m):
    mid = m.he_says("Pine Lodge Jan 10 to 16")
    m.handover(paired=OWNER, message=mid, change={"changes": [dict(change(
        "gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-17"), every="", kind="")]})
    job = m.ledger.job(m.ledger.db.execute("SELECT id FROM jobs WHERE message_id=?", (int(mid),)).fetchone()[0])
    assert NOTE in m.cc.day_note(job["id"], [job["id"]])
    m.ledger.db.execute("INSERT INTO proposals SELECT 'other', job_id, 'a_reminder', '{\"text\": \"call\"}', params_hash,"
                        " policy_version, 'executed', created_at, expires_at FROM proposals LIMIT 1")
    assert m.cc.day_note(job["id"], [job["id"]]).count(NOTE) == 1, "only a calendar change is read for its days"
    m.ledger.set_meta(f"job_rerun:{job['id']}", "a later run of that message")
    assert m.cc.day_note(job["id"], [job["id"]]) == ""


# -- the first and last day, on every path ----------------------------------------------------------

DAYS = "Sun Jan 10, 2027 through Sat Jan 16, 2027"


def undo(m):
    m.clock.advance(seconds=60)
    return m.send(Handover(paired=OWNER, undo="last", message=m.he_says("undo that")))["said"].split("\n\n")[-1]


def test_taking_a_stay_off_and_each_undo_names_its_first_and_last_day(m):
    add = change("gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-16")
    says(m, "Pine Lodge Jan 10 to 16", add)
    assert f"Taken off: Pine Lodge, {DAYS}." in undo(m)
    m.clock.advance(seconds=60)
    says(m, "Pine Lodge Jan 10 to 16 after all", add)
    m.clock.advance(seconds=60)
    says(m, "Pine Lodge ends the 15th now",
         change("gmail", "move", "Pine Lodge", "2027-01-10", "2027-01-10", "2027-01-15"))
    assert f"Back: Pine Lodge, {DAYS}." in undo(m)
    m.clock.advance(seconds=60)
    days = ",".join(f"2027-01-{d}" for d in range(10, 17))
    out = says(m, "take Pine Lodge off, all of it", change("gmail", "remove", "Pine Lodge", days))
    assert f"Took off Pine Lodge, {DAYS} (Gmail)" in out["said"], out
    assert f"Back: Pine Lodge, {DAYS}." in undo(m)


def test_stays_asked_for_together_each_name_their_first_and_last_day(m):
    cs = [change("gmail", "add", "Pine Lodge", "", a, b) for a, b in (
        ("2027-01-10", "2027-01-16"), ("2027-03-08", "2027-03-12"))]
    both = "Added Pine Lodge, Jan 10 to Jan 16 (Gmail); Added Pine Lodge, Mar 8 to Mar 12 (Gmail)"
    out = says(m, "Pine Lodge Jan 10 to 16 and Mar 8 to 12", *cs)
    assert both in out["said"], out
    card = " ".join(changes_summary(cs, TZ, NOW))                       # a card made with no read of the calendar
    assert DAYS in card and "Mon Mar 8, 2027 through Fri Mar 12, 2027" in card, card


def test_an_undo_that_leaves_an_edited_stay_names_the_days_of_each(m):
    says(m, "Pine Lodge Jan 10 to 16 and Mar 8 to 12", *[change("gmail", "add", "Pine Lodge", "", a, b) for a, b in (
        ("2027-01-10", "2027-01-16"), ("2027-03-08", "2027-03-12"))])
    march = next(e for e in m.gmail.events.values() if (e.get("start") or {}).get("date") == "2027-03-08")
    march.update(location="Cabin 4", etag='"edited"')
    out = undo(m)
    assert out == ("Undone, except Mon Mar 8, 2027 through Fri Mar 12, 2027: it was changed on the calendar since, so I "
                   f"left it as it is, and the rest is undone: {DAYS}."), out
    left = [e["start"]["date"] for e in m.gmail.events.values()
            if e.get("summary") == "Pine Lodge" and e.get("status") != "cancelled"]
    assert left == ["2027-03-08"], "the one nobody touched is off, the edited one stays"


def two_stays_moved_a_week(m):
    for a, b in (("2027-01-10", "2027-01-16"), ("2027-03-08", "2027-03-12")):
        says(m, "a stay", change("gmail", "add", "Pine Lodge", "", a, b))
        m.clock.advance(seconds=60)
    says(m, "both stays a week later", *[change("gmail", "move", "Pine Lodge", a, b, c) for a, b, c in (
        ("2027-01-10", "2027-01-17", "2027-01-23"), ("2027-03-08", "2027-03-15", "2027-03-19"))])
    return next(e for e in m.gmail.events.values() if (e.get("start") or {}).get("date") == "2027-03-15")


LEFT = ("Undone, except {}: it was changed on the calendar since, so I left it as it is, and the rest is undone: "
        + DAYS + ".")


def test_a_stay_left_by_an_undo_is_named_by_the_days_it_has_now(m):
    two_stays_moved_a_week(m).update(location="Cabin 4", etag='"edited"')
    assert undo(m) == LEFT.format("Mon Mar 15, 2027 through Fri Mar 19, 2027"), "where the change put it"


def test_a_stay_he_moved_by_hand_since_is_named_by_where_he_put_it(m):
    two_stays_moved_a_week(m).update(start={"date": "2027-03-22"}, end={"date": "2027-03-26"}, etag='"edited"')
    assert undo(m) == LEFT.format("Mon Mar 22, 2027 through Thu Mar 25, 2027")


def test_a_stay_he_cut_to_one_day_is_still_named(m):
    two_stays_moved_a_week(m).update(end={"date": "2027-03-16"}, etag='"edited"')
    assert undo(m) == LEFT.format("Mon Mar 15")


def test_every_stay_left_is_named_also_one_cut_to_a_day(m):
    stays = [("2027-01-10", "2027-01-16"), ("2027-03-08", "2027-03-12"), ("2027-04-05", "2027-04-09")]
    says(m, "three stays", *[change("gmail", "add", "Pine Lodge", "", a, b) for a, b in stays])
    m.clock.advance(seconds=60)
    march, april = (next(e for e in m.gmail.events.values() if (e.get("start") or {}).get("date") == a)
                    for a, _ in stays[1:])
    march.update(end={"date": "2027-03-09"}, etag='"edited"')
    april.update(location="Cabin 4", etag='"edited"')
    assert undo(m) == ("Undone, except Mon Mar 8, 2027; Mon Apr 5, 2027 through Fri Apr 9, 2027: they were changed on the "
                       f"calendar since, so I left them as they are, and the rest is undone: {DAYS}.")


def test_a_stay_left_whose_days_cannot_be_read_is_named_as_the_change_left_it(m, monkeypatch):
    two_stays_moved_a_week(m).update(location="Cabin 4", etag='"edited"')
    monkeypatch.setattr(m.cc, "_now_at", lambda step: None)
    assert undo(m) == LEFT.format("Mon Mar 15, 2027 through Fri Mar 19, 2027")


def test_a_family_event_left_is_read_from_family_and_a_series_is_not(m):
    ics = fam_ics("hall", "Fern Hall", at(15), at(16))
    path = FAMILY_PATH + "hall.ics"
    m.icloud.seed(path, ics)
    step = {"cal": "family", "href": path}
    assert m.cc._now_at(step) == (at(15), at(16))
    m.icloud.seed(path, ics.replace("SUMMARY:", "RRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:"))
    assert m.cc._now_at(step) is None


@pytest.mark.parametrize("side", [{}, {"date": "soon"}, None])
def test_a_stay_left_that_reads_without_a_start_never_stops_the_undo(m, side):
    march, look = two_stays_moved_a_week(m), m.gmail.look
    march.update(location="Cabin 4", etag='"edited"')

    def bare(address, uid):
        kind, ev = look(address, uid)
        return kind, dict(ev, start=side) if ev and ev.get("etag") == '"edited"' else ev
    m.gmail.look = bare
    assert undo(m) == LEFT.format("Mon Mar 15, 2027 through Fri Mar 19, 2027")


def test_restored_stays_are_named_in_date_order(m):
    stays = [("2027-06-07", "2027-06-09"), ("2027-01-10", "2027-01-16"), ("2027-05-03", "2027-05-05"),
             ("2027-03-08", "2027-03-12"), ("2027-04-05", "2027-04-09")]
    says(m, "five stays", *[change("gmail", "add", "Pine Lodge", "", a, b) for a, b in stays])
    june = next(e for e in m.gmail.events.values() if (e.get("start") or {}).get("date") == "2027-06-07")
    june.update(location="Cabin 4", etag='"edited"')
    assert undo(m).endswith(f"the rest is undone: {DAYS}; Mon Mar 8, 2027 through Fri Mar 12, 2027; Mon Apr 5, 2027 "
                            "through Fri Apr 9, 2027; Mon May 3, 2027 through Wed May 5, 2027.")


def two_stays_one_refused(m):
    real = m.gmail.insert

    def insert(address, event, *a, **k):
        return caldav.Outcome("denied") if event.get("summary") == "Fern Hall" else real(address, event, *a, **k)
    m.gmail.insert = insert
    out = says(m, "Pine Lodge Jan 10 to 16, Fern Hall Mar 8 to 12",
               change("gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-16"),
               change("gmail", "add", "Fern Hall", "", "2027-03-08", "2027-03-12"))
    assert "Only part of that went through" in out["said"] and on_gmail(m), out
    row = m.ledger.db.execute("SELECT proposal_id, settle_json FROM calendar_changes").fetchone()
    return row["proposal_id"], json.loads(row["settle_json"])


def test_an_undo_never_names_a_stay_that_was_never_on(m):
    two_stays_one_refused(m)
    out = undo(m)
    assert out.endswith(f"Taken off: Pine Lodge, {DAYS}.") and "Fern Hall" not in out, out


@pytest.mark.parametrize("pine, fern", [
    ({"status": "unsure"}, {}),                                          # sent, no answer, found on later
    ({}, {"status": "landed", "entry": None, "kind": "as_asked"}),       # there already: nothing of ours to take off
    ({}, {"status": "failed", "entry": {"cal": "gmail", "id": "other", "how": "drop"}})])       # a read found it isn't on
def test_an_undo_names_what_it_wrote_however_the_write_was_confirmed(m, pine, fern):
    pid, plan = two_stays_one_refused(m)
    for part, now in zip(plan["parts"], (pine, fern)):
        part["steps"][0].update(now)
    plan["parts"][0]["steps"].append({"status": "failed", "entry": None})       # a stay only partly in is named too
    m.ledger.db.execute("UPDATE calendar_changes SET settle_json=? WHERE proposal_id=?", (json.dumps(plan), pid))
    out = undo(m)
    assert out.endswith(f"Taken off: Pine Lodge, {DAYS}.") and "Fern Hall" not in out, out


def test_a_stay_confirmed_by_a_read_after_a_restart_is_named_by_its_undo(m):
    says(m, "Pine Lodge Jan 10 to 16", change("gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-16"))
    row = m.ledger.db.execute("SELECT proposal_id, settle_json FROM calendar_changes").fetchone()
    plan = json.loads(row["settle_json"])
    plan["parts"][0]["steps"][0]["status"] = "trying"                    # it died before the answer came
    m.ledger.db.execute("UPDATE calendar_changes SET state='sending', undo_state='none', undo_json='[]', settle_json=?",
                        (json.dumps(plan),))
    m.ledger.db.execute("UPDATE jobs SET state='approved'")
    m.ledger.db.execute("UPDATE proposals SET state='executing'")
    m.cc._fail_orphans()
    for _ in range(3):
        m.clock.advance(seconds=90)
        m.c.tick()
    row = m.ledger.db.execute("SELECT state, settle_json FROM calendar_changes").fetchone()
    step = json.loads(row["settle_json"])["parts"][0]["steps"][0]
    assert (row["state"], step["status"], step.get("by_read")) == ("done", "landed", True)
    assert undo(m).endswith(f"Taken off: Pine Lodge, {DAYS}.")


def test_a_repeating_stay_taken_off_names_each_ones_days(m):
    def stay_on(day):
        first = date(2027, 1, day)
        return Found("camp", str(day), "Camp", first, first + timedelta(days=1), True, first, None, calendar="family",
                     end=first + timedelta(days=2))
    _, done = m.cc._remove_words("Camp", [stay_on(9), stay_on(16)], [], " (Family)")
    assert done == ("Took Camp off Sat Jan 9, 2027 through Sun Jan 10, 2027; Sat Jan 16, 2027 through Sun Jan 17, 2027 "
                    "(Family)")


def test_a_timed_stay_names_both_its_days_when_it_is_taken_off(m):
    says(m, "Fern Hall Nov 13 at 3 PM to Nov 15 at 11", change(
        "gmail", "add", "Fern Hall", "", "2026-11-13T15:00:00-05:00", "2026-11-15T11:00:00-05:00"))
    m.clock.advance(seconds=60)
    out = says(m, "Fern Hall is off, Nov 13 to 15",
               change("gmail", "remove", "Fern Hall", "2026-11-13,2026-11-14,2026-11-15"))
    assert "Took off Fern Hall, Fri Nov 13, 3:00 PM to Sun Nov 15, 11:00 AM (Gmail)" in out["said"], out


def test_shortening_or_moving_a_stay_keeps_his_last_day(m):
    stay(m, "2027-01-16")
    m.clock.advance(seconds=60)
    out = says(m, "Pine Lodge ends the 15th now",
               change("gmail", "move", "Pine Lodge", "2027-01-10", "2027-01-10", "2027-01-15"))
    assert on_gmail(m)["end"]["date"] == "2027-01-16" and "through Fri Jan 15, 2027" in out["said"], out
    m.clock.advance(seconds=60)
    says(m, "move Pine Lodge to Jan 17 to 22",
         change("gmail", "move", "Pine Lodge", "2027-01-10", "2027-01-17", "2027-01-22"))
    assert on_gmail(m)["end"]["date"] == "2027-01-23"


@pytest.mark.parametrize("words,start,end,seems", [
    ("Pine Lodge Jan 10 to 16", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("Pine Lodge Jan 10-16", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("Jan 10th thru the 16th, check-in at 3", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("1/10-1/16", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("Sunday Jan 10 to the 16th", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("10 Jan to 16 Jan", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("Pine Lodge until the 16th", "2027-01-10", "2027-01-17", "2027-01-16"),
    ("Pine Lodge Jan 10-17", "2027-01-10", "2027-01-17", None),
    ("ends the 17th, not the 16th", "2027-01-10", "2027-01-17", None),
    ("Jan 10 for 8 nights, check-in at 3", "2027-01-10", "2027-01-17", None),
    ("stay a day longer, Jan 10 to 16 was too short", "2027-01-10", "2027-01-17", None),
    ("extend Pine Lodge Jan 10 to 16 by a day", "2027-01-10", "2027-01-17", None),
    ("Jan 10 to 16 and an extra night", "2027-01-10", "2027-01-17", None),
    ("Jan 10 to 16, add a day", "2027-01-10", "2027-01-17", None),
    ("leave Jan 10 to 16 a day later", "2027-01-10", "2027-01-17", None),
    ("Pine Lodge Jan 10 to 16", "2027-01-10", "2027-01-16", None),
    ("off Thursday and Friday", "2026-11-12", "2026-11-14", "2026-11-13"),
    ("Pine Lodge Dec 28 to Jan 3", "2026-12-28", "2027-01-04", "2027-01-03"),
    ("field day on the 20th", "2026-11-20", "2026-11-21", "2026-11-20"),
    ("field day on the 20th", "2026-11-20", "2026-11-20", None),
    ("away on Monday to Wednesday", "2026-11-16", "2026-11-17", None),
    ("off on Nov 12, 13", "2026-11-12", "2026-11-13", None),
    ("off on Thursday and the day after", "2026-11-12", "2026-11-13", None),
    ("camping on Friday night", "2026-11-13", "2026-11-14", None),
    ("conference on Dec 3 for 2 days", "2026-12-03", "2026-12-04", None)])
def test_only_a_day_too_many_is_noted(words, start, end, seems):
    """`seems`: the last day his words seem to give, when the change ends the day after it."""
    got = provenance.day_past(change("gmail", "add", "Trip", "", start, end), words, NOW.date())
    assert (got and got.isoformat()) == seems


def test_a_stay_ending_at_midnight_does_not_reach_the_next_day_on_family():
    occ = ical.Occurrence(start=datetime(2027, 1, 10, tzinfo=NY), end=datetime(2027, 1, 17, tzinfo=NY), all_day=False,
                          summary="Stay at Pine Lodge", calendar="owner@gmail.com", uid="stay1")
    (trip,) = family_copy.plan([occ], "Alex", TZ).values()
    assert (trip.start, trip.end) == (date(2027, 1, 10), date(2027, 1, 17))         # through Jan 16


def test_cain_is_told_which_day_is_the_last():
    text = (Path(__file__).parent.parent / "cain/rootfs/opt/cain/CLAUDE.md").read_text(encoding="utf-8")
    text = " ".join(text.split())
    assert "An all-day `end`, in an add or a move, is the last day it shows" in text and "never the day after" in text


# -- every calendar it reaches -----------------------------------------------------------------------

def test_a_gmail_move_in_work_hours_names_work_and_one_outside_them_does_not(m):
    out = says(m, "PT moved to 11:30 today", MOVE_PT)
    assert out["said"] == "Done. Moved PT to 11:30 to 12:30 today (Gmail and Family; work follows)"
    m.clock.advance(seconds=60)
    out = says(m, "PT is at 7 tonight", change("gmail", "move", "PT", start=at(19).isoformat(), end=at(20).isoformat()))
    assert out["said"] == "Done. Moved PT to 7:00 PM to 8:00 PM today (Gmail and Family)"


def test_an_event_marked_free_never_names_work(m):
    m.gmail.events[PT_ID]["transparency"] = "transparent"
    assert "work" not in says(m, "PT moved to 11:30 today", MOVE_PT)["said"]


def test_a_family_event_names_the_gmail_block_the_sync_made_for_it(w, monkeypatch):  # noqa: F811
    """The real sync plans and writes the blocks; the answer finds each by the source the sync kept."""
    classify(w, monkeypatch, {"Pottery class": "kids"})
    evening, noon = [(sync_at(TOMORROW, h), sync_at(TOMORROW, h + 1)) for h in (19, 12)]
    early, saturday = (sync_at(TOMORROW, 7), sync_at(TOMORROW, 8)), TOMORROW + timedelta(days=(5 - TOMORROW.weekday()) % 7)
    w.ic.seed(FAMILY_PATH + "pot1.ics", fam_ics("pot1", "Pottery class", sync_at(TOMORROW, 10), sync_at(TOMORROW, 11)))
    w.ic.seed(FAMILY_PATH + "book1.ics", fam_ics("book1", "Book club", sync_at(TOMORROW, 10), sync_at(TOMORROW, 11)))
    activate(w)
    assert [e["summary"] for e in w.g.ours().values()] == ["Busy (watching kids)"]
    cc = CalendarChange(w.ledger, w.cc, None, enabled=lambda: True, address=lambda: None, tz=SYNC_TZ)

    def done(op, title, times=("", "")):
        c = change("family", op, title, TOMORROW.isoformat(), *(t and t.isoformat() for t in times))
        (part,), _ = cc._plan(c, "k:0")
        return re.search(r"\([^()]*\)$", part.done).group(0)
    block = "(Family; your Gmail block updates to match)"          # true whether the sync moves it or takes it off
    assert done("move", "Pottery class", noon) == "(Family; your Gmail block and work hold update to match)"
    for off_work in (evening, early, (sync_at(saturday, 12), sync_at(saturday, 13))):
        assert done("move", "Pottery class", off_work) == block, off_work
    assert done("remove", "Pottery class") == block
    assert done("move", "Book club", noon) == done("remove", "Book club") == "(Family)"
    w.ledger.db.execute("UPDATE sync_owned SET title='Maybe busy (family)'")     # a block marked free on Gmail
    assert done("move", "Pottery class", noon) == block


def test_what_did_not_go_through_and_what_is_only_offered_name_nothing_that_follows(m):
    (part,), _ = m.cc._plan(MOVE_PT, "k:0")
    assert part.done.endswith("(Gmail and Family; work follows)") and part.will.endswith("(Gmail and Family)")


# -- an undo names the days only of what it put back, and read back so ---------------------------------

def pt_and_a_stay_taken_off(m, title):
    """PT, over today, goes with Harness's own Family copy, and so does a stay; then the copy's record moves on, so
    Undo leaves that copy off."""
    m.gmail.events["stay"] = {**m.gmail.events[PT_ID], "id": "stay", "iCalUID": "stay@google.com", "summary": title,
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-23"}}
    over(m)
    out = says(m, f"PT today and {title} Nov 20 to 22 are off", change("gmail", "remove", "PT"),
               change("gmail", "remove", title, "2026-11-20,2026-11-21,2026-11-22"))
    assert m.gmail.events["stay"]["status"] == "cancelled" and state(m) == "asked_off", out
    copier(m)._let_go({})
    return m.gmail.events["stay"]


def test_an_undo_on_gmail_only_names_no_days(m):
    stay_ = pt_and_a_stay_taken_off(m, "Pine Lodge")
    out = undo(m)
    assert out == "Undone on Gmail only. " + ENDED_COPY_NOT_BACK, out
    assert stay_["status"] == m.gmail.events[PT_ID]["status"] == "confirmed"


def test_a_date_back_on_gmail_only_is_never_said_to_be_back(m):
    stay_ = pt_and_a_stay_taken_off(m, "PT")
    stay_.update(status="confirmed", start={"date": "2026-11-21"}, etag='"edited"')      # he put it on again since
    out = undo(m)
    assert out.startswith("Not fully undone. No date is back the way it was. Not confirmed back: Fri Nov 20 through "
                          "Sun Nov 22: ") and "Nov 11" not in out and out.endswith(ENDED_COPY_NOT_BACK), out


@pytest.mark.parametrize("cal", ["gmail", "family"])
def test_an_undo_whose_read_back_has_no_answer_names_no_days(m, cal):
    stay(m, "2027-01-16")
    real = m.cc._undone_reads
    m.cc._undone_reads = lambda step: "unread" if step["cal"] == cal else real(step)
    out = undo(m)
    assert out.startswith("Undone, not confirmed: I put ") and out.endswith("didn't answer."), out


def test_an_undo_tried_again_names_only_what_that_try_put_back(m):
    says(m, "Pine Lodge Jan 10 to 16 and Mar 8 to 12", *[change("gmail", "add", "Pine Lodge", "", a, b) for a, b in (
        ("2027-01-10", "2027-01-16"), ("2027-03-08", "2027-03-12"))])
    jan, mar = (next(e for e in m.gmail.events.values() if (e.get("start") or {}).get("date") == d)
                for d in ("2027-01-10", "2027-03-08"))
    real = m.gmail.drop
    m.gmail.drop = lambda a, uid, etag: caldav.Outcome("denied") if uid == mar["id"] else real(a, uid, etag)
    first = undo(m)
    assert first.startswith(f"Not fully undone. Back the way it was: {DAYS}. Not put back: Mon Mar 8"), first
    m.gmail.drop = real
    jan.update(status="confirmed", location="Cabin 4", etag='"edited"')                       # he put it on again since
    out = undo(m)
    assert out == ("Undone. It's back the way it was. Taken off: Pine Lodge, Mon Mar 8, 2027 through Fri Mar 12, "
                   "2027."), out
    assert jan["status"] == "confirmed" and mar["status"] == "cancelled"


def test_a_day_note_that_fails_never_costs_the_answer(m, monkeypatch, caplog):
    def fail(*a):
        raise RuntimeError("Pine Lodge")
    monkeypatch.setattr(provenance, "day_past", fail)
    out = says(m, "Pine Lodge Jan 10 to 16", change("gmail", "add", "Pine Lodge", "", "2027-01-10", "2027-01-17"))
    assert out["status"] == "executed" and out["said"] == "Done. Added Pine Lodge, Jan 10 to Jan 17 (Gmail)", out
    assert [r.getMessage() for r in caplog.records if "day note" in r.getMessage()][0].endswith(": RuntimeError")
    assert len([r for r in caplog.records if "day note" in r.getMessage()]) == 1


def test_a_change_or_a_plan_without_its_fields_never_stops_the_words(m):
    c = {"op": "add", "title": "Pine Lodge", "calendar": "gmail", "dates": "2027-01-10,2027-01-12"}
    assert "Pine Lodge" in " ".join(changes_summary([c], TZ, NOW))
    assert m.cc._left_days({"settle_json": "{}"}, [({}, ("part", 3)), ({}, ("whole", ""))]) == "one event"
