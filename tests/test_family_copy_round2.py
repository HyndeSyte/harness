"""0.25.0, round 2 of review: his own Gmail events on Family, the last fixes.

One section per item of the review, in its order. All names, places and events are invented.
"""
from dataclasses import replace
from datetime import date, timedelta

import pytest

from harness import copy_words, family_copy, ical
from harness.family_copy import MAX_APPROVED_PER_READ, MAX_CHANGES_AT_ONCE, MAX_WRITES_PER_READ, PROBLEM, plan, \
    word_for
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, plain_prompt, rig  # noqa: F401
from test_family_copy import GMAIL, TZ, events, read, starts, titles, when
from test_family_copy_round1 import all_day, feed, parse, utc
from test_family_copy_v2 import cards, fresh, going, occ  # noqa: F401

CLINIC = "clinic@example.com"


def seed_event(rig, uid, title, start, *extra):
    fmt = "%Y%m%dT%H%M%SZ"
    s, e = start.astimezone(ical.ZoneInfo("UTC")), (start + timedelta(hours=1)).astimezone(ical.ZoneInfo("UTC"))
    return rig.icloud.seed(f"{FAMILY_PATH}{uid}.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", f"UID:{uid}", f"DTSTAMP:{s:{fmt}}", f"DTSTART:{s:{fmt}}",
        f"DTEND:{e:{fmt}}", f"SUMMARY:{title}", *extra, "END:VEVENT", "END:VCALENDAR"]) + "\r\n")


def rows(rig):
    return rig.ledger.db.execute("SELECT key, state FROM family_copies").fetchall()


# -- 1. adoption: only Harness's own copy of this very event -----------------------------------------------

def test_an_event_someone_else_made_with_the_copy_id_is_never_adopted(going):
    e = occ("Therapy", uid="a1", start=when(going, 3, 15))
    uid = family_copy._uid(family_copy._key(e))
    seed_event(going, uid, "Sam - appointment", e.start)               # same id, no Harness copy marker
    going.icloud.log.clear()
    read(going, e)
    assert "PUT" not in going.icloud.methods()                         # nothing written over it
    assert not rows(going) and events(going, "family_copy_adopted") == 0
    assert events(going, "family_copy_not_adopted") == 1


def test_his_partners_copy_of_the_same_invite_is_never_adopted(going):
    e = occ("Therapy", uid="shared-invite", start=when(going, 3, 15), organizer=CLINIC,
            attendees=(GMAIL, CLINIC), partstat="ACCEPTED")
    # The partner holds the same invitation on Family, with Google's own uid and its guest list.
    seed_event(going, "shared-invite", "Sam - appointment", e.start, f"ORGANIZER:mailto:{CLINIC}",
               f"ATTENDEE;PARTSTAT=ACCEPTED:mailto:{GMAIL}")
    before = dict(going.icloud.family())
    read(going, e)
    assert events(going, "family_copy_adopted") == 0 and not rows(going)
    assert going.icloud.family() == before                             # the partner's event untouched


def test_only_the_copy_for_the_same_recurrence_is_adopted(going):
    days = [occ("Therapy", uid="s1", instance=f"i{i}", start=when(going, 2 + i, 15)) for i in range(2)]
    read(going, days[0])
    assert len(going.icloud.family()) == 1
    with going.ledger.tx() as db:                                      # the record lost
        db.execute("DELETE FROM family_copies")
    read(going, days[1])                                               # another occurrence of the series
    assert events(going, "family_copy_adopted") == 0 and len(going.icloud.family()) == 2
    read(going, *days)                                                 # its own occurrence: adopted
    assert events(going, "family_copy_adopted") == 1 and len(going.icloud.family()) == 2


# -- 2. ownership --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("organizer, attendees, partstat, his", [
    (GMAIL, (GMAIL, CLINIC), "", True),                  # he organized it
    ("", (), "", True),                                  # he made it alone
    (CLINIC, (GMAIL, CLINIC), "ACCEPTED", True),         # another's, which he accepted
    (CLINIC, (), "", False),                             # another's, its guest list left out
    (CLINIC, (), "ACCEPTED", False),
    ("", (GMAIL, CLINIC), "ACCEPTED", False),            # a guest list and no organizer
    (CLINIC, (GMAIL, CLINIC), "TENTATIVE", False),
    (GMAIL, (GMAIL, CLINIC), "DECLINED", False),         # his DECLINED wins over everything
    ("", (), "DECLINED", False),
])
def test_an_event_is_his_only_by_the_rule(organizer, attendees, partstat, his):
    got = word_for(occ("Therapy", organizer=organizer, attendees=attendees, partstat=partstat))
    assert (got == "appointment") is his


def test_an_invite_with_its_attendees_left_out_is_skipped_from_the_feed(going):
    start = when(going, 3, 10).astimezone(ical.ZoneInfo(TZ))
    got = parse(feed("BEGIN:VEVENT", "UID:bare", f"DTSTART;TZID={TZ}:{start:%Y%m%dT%H%M%S}",
                     f"DTEND;TZID={TZ}:{start + timedelta(hours=1):%Y%m%dT%H%M%S}", "SUMMARY:Dentist",
                     f"ORGANIZER:mailto:{CLINIC}", "END:VEVENT"), start=when(going, 0, 0))
    assert len(got) == 1 and got[0].organizer == CLINIC and not got[0].attendees
    read(going, *got)
    assert titles(going) == []


# -- 3. negative words: all-day absences only --------------------------------------------------------------

@pytest.mark.parametrize("title", ["Dentist call", "Meeting with the doctor", "Doctor review", "Therapy sync",
                                   "Dentist budget", "Physio planning"])
def test_appointment_words_are_never_undone_by_a_negative_word(title):
    assert word_for(occ(title)) == "appointment"


def test_dentist_call_and_meeting_with_the_doctor_go_on_as_appointments(going):
    read(going, occ("Dentist call", uid="d1", start=when(going, 3, 9)),
         occ("Meeting with the doctor", uid="d2", start=when(going, 4, 9)))
    assert titles(going) == ["Sam - appointment", "Sam - appointment"]


def test_negative_words_keep_only_all_day_absences_off():
    first = date(2026, 12, 10)
    assert copy_words.NEGATIVE == ("planning", "budget", "party")
    assert word_for(all_day("PTO planning", first)) is None
    assert word_for(all_day("Holiday party", first)) is None
    for title in ("Vacation review", "Out of office sync", "Travel call", "Trip meeting"):
        assert word_for(all_day(title, first)) == "trip", title


# -- 4. many changes to existing copies at once ------------------------------------------------------------

def many(rig, n, hour):
    return [occ(f"Haircut {i}", uid=f"h{i}", start=when(rig, 2 + i, hour)) for i in range(n)]


@pytest.fixture
def stocked(going, monkeypatch):
    monkeypatch.setattr(family_copy, "MAX_WRITES_PER_READ", 1000)
    read(going, *many(going, MAX_CHANGES_AT_ONCE + 1, 10))
    assert len(going.icloud.family()) == MAX_CHANGES_AT_ONCE + 1
    going.bot.sent.clear()
    return going


def test_up_to_ten_moves_still_flow(stocked):
    moved = many(stocked, MAX_CHANGES_AT_ONCE, 14) + many(stocked, MAX_CHANGES_AT_ONCE + 1, 10)[-1:]
    read(stocked, *moved)
    assert sum(s.endswith(utc(m.start)) for s in starts(stocked) for m in moved) == len(moved)
    assert not cards(stocked, "Make them")


def test_more_than_ten_changes_are_held_and_asked_on_one_card(stocked):
    moved = many(stocked, MAX_CHANGES_AT_ONCE + 1, 14)
    stocked.icloud.log.clear()
    read(stocked, *moved)
    read(stocked, *moved)
    assert "PUT" not in stocked.icloud.methods()                       # nothing moved
    (card,) = cards(stocked, "Make them")                              # one card, not one a read
    assert f"{MAX_CHANGES_AT_ONCE + 1} copies" in card[1] and "becomes" in card[1]
    assert card[1].count("Sam busy") == 2 * family_copy.BULK_EXAMPLES  # a few examples, before and after
    assert "wait for your answer" in stocked.ledger.get_meta(PROBLEM)
    stocked.press(card, "Make them")
    assert "Making them" in stocked.texts()[-1]
    read(stocked, *moved)
    assert sum(s.endswith(utc(m.start)) for s in starts(stocked) for m in moved) == len(moved)


def test_retitles_count_toward_the_hold_too(stocked):
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["massage"], appointment=["haircut", "therapy"]))
    copy_words.store(stocked.ledger, lists)
    stocked.copy._set_plan({"approved": copy_words.load(stocked.ledger).digest})
    changed = [replace(o, location="Suite 2") for o in many(stocked, MAX_CHANGES_AT_ONCE + 1, 10)]
    read(stocked, *changed)
    assert titles(stocked) == ["Sam busy"] * (MAX_CHANGES_AT_ONCE + 1)
    assert cards(stocked, "Make them")


def test_not_now_leaves_them_and_asks_again_tomorrow(stocked):
    moved = many(stocked, MAX_CHANGES_AT_ONCE + 1, 14)
    read(stocked, *moved)
    stocked.press(cards(stocked, "Not now")[-1], "Not now")
    assert "Not now" in stocked.texts()[-1]
    read(stocked, *moved)
    assert len(cards(stocked, "Make them")) == 1
    assert not any(s.endswith(utc(m.start)) for s in starts(stocked) for m in moved)
    stocked.advance(days=1, minutes=1)
    read(stocked, *moved)
    assert len(cards(stocked, "Make them")) == 2


# -- 5. tap matching by the whole source text, and at most 3 cards a day -----------------------------------

def long_one(rig, uid, instance, day, tail):
    full = "Therapy " + "with a very long note " * 5 + tail
    o = occ(full[:ical.MAX_SUMMARY], uid=uid, instance=instance, start=when(rig, day, 15))
    return replace(o, full_summary=full)


def test_a_title_cut_on_the_card_is_matched_by_its_whole_text(going):
    a, b = long_one(going, "s1", "i0", 2, "on Monday"), long_one(going, "s1", "i1", 3, "on Tuesday")
    wa, wb = (plan([o], "Sam", TZ)[family_copy._key(o)] for o in (a, b))
    assert wa.real == wb.real and wa.ask != wb.ask                     # the same display, different texts
    read(going, a, b)
    going.tick()
    shown = cards(going, "Show it")
    assert len(shown) == 2                                             # each text its own card
    going.press(shown[0], "Show it")
    read(going, a, b)
    assert sorted(titles(going)) == sorted([wa.real, "Sam - appointment"])   # only the text he tapped


def test_the_whole_text_is_read_from_the_feed():
    full = "Therapy " + "x" * 120
    (o,) = parse(feed("BEGIN:VEVENT", "UID:l1", "DTSTART:20261203T200000Z", "DTEND:20261203T210000Z",
                      f"SUMMARY:{full}", "END:VEVENT"))
    assert len(o.summary) == ical.MAX_SUMMARY and o.full_summary == full


def test_at_most_three_new_tap_cards_a_day(going, monkeypatch):
    monkeypatch.setattr(family_copy, "MAX_WRITES_PER_READ", 1000)
    monkeypatch.setattr(family_copy, "MAX_OPEN_ASKS", 1000)
    es = [occ(f"Therapy {i}", uid=f"t{i}", start=when(going, 2 + i, 15)) for i in range(6)]
    for _ in range(4):
        read(going, *es)
    assert len(cards(going, "Show it")) == family_copy.MAX_ASKS_PER_DAY == 3
    going.advance(days=1)
    read(going, *es)
    assert len(cards(going, "Show it")) > 3


# -- 6. Go ahead: the exact events and window it showed ----------------------------------------------------

def test_go_ahead_writes_the_listed_events_not_three_at_a_time(fresh):
    es = [occ(f"Dentist {i}", uid=f"d{i}", start=when(fresh, 2 + i, 9)) for i in range(5)]
    read(fresh, *es)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    d = fresh.copy._plan()
    assert sorted(d["keys"]) == sorted(family_copy._key(o) for o in es) and d["until"]
    read(fresh, *es)
    assert len(fresh.icloud.family()) == 5 > MAX_WRITES_PER_READ


def test_events_outside_the_approved_set_wait_for_the_usual_rules(fresh):
    listed = [occ(f"Dentist {i}", uid=f"d{i}", start=when(fresh, 2 + i, 9)) for i in range(5)]
    read(fresh, *listed)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    later = [occ(f"Doctor {i}", uid=f"n{i}", start=when(fresh, 2 + i, 14)) for i in range(5)]
    read(fresh, *listed, *later)
    assert len(fresh.icloud.family()) == 5 + MAX_WRITES_PER_READ
    assert sum(t.startswith("Sam") for t in titles(fresh)) == 8


def test_a_listed_event_moved_past_the_window_shown_waits_too(fresh):
    listed = [occ(f"Dentist {i}", uid=f"d{i}", start=when(fresh, 2 + i, 9)) for i in range(5)]
    read(fresh, *listed)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    far = [replace(o, start=when(fresh, 20 + i, 9), end=when(fresh, 20 + i, 10)) for i, o in enumerate(listed)]
    read(fresh, *far)
    assert len(fresh.icloud.family()) == MAX_WRITES_PER_READ


def test_a_long_list_goes_on_at_twelve_a_read(fresh, monkeypatch):
    monkeypatch.setattr(family_copy, "MAX_WRITES_PER_DAY", 1000)
    es = [occ(f"Dentist {i}", uid=f"d{i}", start=when(fresh, 1 + i // 2, 8 + i % 2 * 4)) for i in range(15)]
    read(fresh, *es)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    read(fresh, *es)
    assert len(fresh.icloud.family()) == MAX_APPROVED_PER_READ
    read(fresh, *es)
    assert len(fresh.icloud.family()) == 15
