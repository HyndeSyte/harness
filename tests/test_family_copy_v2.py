"""0.25.0: his own Gmail events on Family, the second version of the copy rule.

Two tiers: fixed words with no tap ("Sam - appointment", "Sam away", "Sam busy"), and his real title and
place after his tap on a card for that event or series. A list card before the first write and after any
change of the word lists; a few writes a read; copies already there keep their words until their Gmail
event changes. All names, places and events are invented.
"""
import json
from datetime import datetime, timedelta

import pytest

from harness import copy_words, family_copy, ical
from harness.family_copy import (BASIS, MAX_WRITES_PER_READ, NOT_NOW_FOR, PLAN, PROBLEM, FamilyCopy, plan,
                                 word_for)
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, plain_prompt, rig  # noqa: F401
from test_family_copy import GMAIL, NY, TZ, Feeds, day_occ, events, on_family, read, titles, when

HOME = "1 Elm St, Springfield, VA 22150"
OTHER = "200 Oak Ave, Springfield, VA 22150"


def occ(summary="Therapy", start=None, hours=1, uid=None, location="", organizer=GMAIL, transparent=False,
        partstat="", private=False, instance="", attendees=()):
    start = start or datetime(2026, 12, 3, 15, tzinfo=NY)
    return ical.Occurrence(start, start + timedelta(hours=hours), False, summary, GMAIL, transparent,
                           uid or summary, instance, tuple(attendees), location, organizer, partstat, private)


@pytest.fixture
def fresh(on):
    """Copies turned on for the first time: nothing approved yet, cards to his private chat."""
    on.feeds = Feeds()
    on.name = "Sam"
    on.copy = FamilyCopy(on.ledger, on.fa, on.feeds, name_fn=lambda: on.name, tz=TZ, home_fn=lambda: HOME)
    on.copy.chat_id = on.c.callbacks.owner
    on.c.family_copy = on.copy
    on.c.callbacks.family_copy = on.copy
    on.bot.sent.clear()
    return on


@pytest.fixture
def going(fresh):
    """After his Go ahead on the first list card."""
    read(fresh)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    fresh.bot.sent.clear()
    return fresh


def cards(rig, label):
    return [s for s in rig.bot.sent if s[2] and any(t == label for row in s[2] for t, _ in row)]


# -- which events, and which words -------------------------------------------------------------------------

def test_therapy_at_telehealth_is_an_appointment():
    assert word_for(occ("Therapy", location="Telehealth")) == "appointment"
    wants = plan([occ("Therapy", location="Telehealth")], "Sam", TZ)
    (w,) = wants.values()
    assert w.title == w.fixed == "Sam - appointment"
    assert w.real == "Sam - Therapy (Telehealth)"


@pytest.mark.parametrize("title", ["Therapy session", "Telehealth check", "PT", "Appt: eye doctor",
                                   "Consult", "THERAPIST", "Dentist"])
def test_each_appointment_word_is_a_whole_word_any_case(title):
    assert word_for(occ(title)) == "appointment"


@pytest.mark.parametrize("title", ["Apt viewing", "Optional reading", "Therapyland tickets", "Consultants lunch"])
def test_a_word_inside_another_is_not_one(title):
    assert word_for(occ(title)) is None


def test_a_street_address_away_from_home_is_away():
    assert word_for(occ("Lunch with Pat", location=OTHER), home=HOME) == "away"
    assert plan([occ("Lunch with Pat", location=OTHER)], "Sam", TZ, home=HOME)[family_copy._key(
        occ("Lunch with Pat", location=OTHER))].title == "Sam away"


@pytest.mark.parametrize("location", [HOME, "1 Elm Street, Springfield, VA 22150", "Telehealth", "phone",
                                      "https://meet.example/abc", "Room 4B", "Conference room", ""])
def test_home_a_link_a_room_phone_or_telehealth_is_not_away(location):
    assert word_for(occ("Lunch with Pat", location=location), home=HOME) is None


def test_a_private_event_is_only_ever_name_busy_even_with_his_yes():
    e = occ("Therapy", location="Telehealth", private=True)
    yes = family_copy.ask_key(family_copy.series_of(e), "Sam - Therapy (Telehealth)")
    (w,) = plan([e], "Sam", TZ, real=frozenset({yes})).values()
    assert w.title == w.fixed == "Sam busy" and w.real == "" and w.ask == ""


def test_a_declined_or_free_event_is_skipped():
    assert word_for(occ("Therapy", partstat="DECLINED", organizer="clinic@example.com",
                        attendees=(GMAIL, "clinic@example.com"))) is None
    assert word_for(occ("Therapy", transparent=True)) is None
    assert word_for(occ("Lunch", location=OTHER, transparent=True), home=HOME) is None


def test_an_invitation_he_accepted_counts():
    assert word_for(occ("Therapy", organizer="clinic@example.com", partstat="ACCEPTED",
                        attendees=(GMAIL, "clinic@example.com"))) == "appointment"


def test_all_day_goes_on_only_by_its_words():
    first = datetime(2026, 12, 10).date()
    for title in ("PTO", "Vacation", "Out of office", "OOO", "Holiday", "Travel day", "Ski trip"):
        assert word_for(day_occ(title, first, first)) == "trip", title
        (w,) = plan([day_occ(title, first, first)], "Sam", TZ).values()
        assert w.title == "Sam away" and w.start == first and w.end == first + timedelta(days=1)
    for title in ("Birthday", "Recycling", "Trash day"):
        assert word_for(day_occ(title, first, first)) is None


def test_a_block_harness_wrote_on_gmail_never_comes_back():
    block = occ("Busy (watching kids)", uid="hb" + "0" * 32 + "@google.com", location=OTHER)
    assert word_for(block, home=HOME) is None
    assert word_for(occ("Therapy", uid="hb" + "1" * 32 + "@google.com")) is None


def test_the_feed_carries_class_partstat_and_transp():
    body = "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", f"X-WR-CALNAME:{GMAIL}",
        "BEGIN:VEVENT", "UID:a", "DTSTART:20261203T200000Z", "DTEND:20261203T210000Z", "SUMMARY:Therapy",
        "CLASS:PRIVATE", "END:VEVENT",
        "BEGIN:VEVENT", "UID:b", "DTSTART:20261204T200000Z", "DTEND:20261204T210000Z", "SUMMARY:Therapy",
        "CLASS:CONFIDENTIAL", "END:VEVENT",
        "BEGIN:VEVENT", "UID:c", "DTSTART:20261205T200000Z", "DTEND:20261205T210000Z", "SUMMARY:Therapy",
        "TRANSP:TRANSPARENT", "END:VEVENT",
        "BEGIN:VEVENT", "UID:d", "DTSTART:20261206T200000Z", "DTEND:20261206T210000Z", "SUMMARY:Therapy",
        f"ATTENDEE;PARTSTAT=DECLINED:mailto:{GMAIL}", "ORGANIZER:mailto:clinic@example.com", "END:VEVENT",
        "BEGIN:VEVENT", "UID:e", "DTSTART:20261207T200000Z", "DTEND:20261207T210000Z", "SUMMARY:Therapy",
        "CLASS:PUBLIC", "END:VEVENT",
        "END:VCALENDAR"]) + "\r\n"
    got = ical.window(body, start=datetime(2026, 12, 1, tzinfo=NY), end=datetime(2026, 12, 9, tzinfo=NY),
                      tz=TZ).occurrences
    by = {o.uid: o for o in got}
    assert "d" not in by                                  # declined never gets this far
    assert by["a"].private and by["b"].private and not by["e"].private
    assert by["c"].transparent and word_for(by["c"]) is None
    wants = plan(got, "Sam", TZ)
    assert sorted(w.title for w in wants.values()) == ["Sam - appointment", "Sam busy", "Sam busy"]
    assert {w.real for w in wants.values()} == {"", "Sam - Therapy"}


# -- the first run: one list card, nothing written before Go ahead -----------------------------------------

def test_the_first_run_posts_one_list_card_and_writes_nothing(fresh):
    read(fresh, occ("Therapy", start=when(fresh, 2, 15), location="Telehealth"),
         occ("Lunch", start=when(fresh, 3, 12), location=OTHER))
    fresh.tick()
    read(fresh, occ("Therapy", start=when(fresh, 2, 15), location="Telehealth"),
         occ("Lunch", start=when(fresh, 3, 12), location=OTHER))
    fresh.tick()
    assert not fresh.icloud.family()
    (card,) = cards(fresh, "Go ahead")
    assert cards(fresh, "Not now") == [card]
    text = card[1]
    assert "Sam - appointment" in text and "Sam away" in text and "14 days" in text
    assert "Therapy" not in text and "Lunch" not in text        # what goes on, in the words that go on
    assert "Go ahead" in fresh.ledger.get_meta(PROBLEM)
    assert "waiting for your Go ahead" in fresh.copy.status_line()


def test_go_ahead_starts_it(fresh):
    e = occ("Therapy", start=when(fresh, 2, 15), location="Telehealth")
    read(fresh, e)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    assert "Going ahead" in fresh.texts()[-1]
    read(fresh, e)
    assert titles(fresh) == ["Sam - appointment"]
    assert not fresh.ledger.get_meta(PROBLEM)


def test_not_now_writes_nothing_and_asks_again_in_a_week(fresh):
    e = occ("Therapy", start=when(fresh, 9, 15))
    read(fresh, e)
    fresh.tick()
    fresh.press(fresh.with_button("Not now"), "Not now")
    for _ in range(3):
        read(fresh, e)
        fresh.tick()
    assert not fresh.icloud.family() and len(cards(fresh, "Go ahead")) == 1
    assert "Not now" in fresh.copy.status_line()
    fresh.advance(days=NOT_NOW_FOR.days)
    read(fresh, e)
    fresh.tick()
    assert len(cards(fresh, "Go ahead")) == 2 and not fresh.icloud.family()


def test_at_most_a_few_writes_a_read(going):
    events_ = [occ(f"PT {i}", uid=f"p{i}", start=when(going, 2 + i, 10)) for i in range(MAX_WRITES_PER_READ + 2)]
    read(going, *events_)
    assert len(going.icloud.family()) == MAX_WRITES_PER_READ
    assert not going.ledger.get_meta(PROBLEM)            # a read's few is how it goes, not a problem
    read(going, *events_)
    assert len(going.icloud.family()) == len(events_)


# -- the word lists, as data -------------------------------------------------------------------------------

def test_a_new_word_list_from_cain_asks_again_before_writing(going):
    e = occ("Haircut", start=when(going, 2, 10))
    massage = occ("Massage", start=when(going, 3, 10))
    read(going, e)
    assert titles(going) == ["Sam busy"]
    lists = dict(copy_words.DEFAULTS, busy=["haircut"])
    checked, why = copy_words.validate(lists)
    assert checked is not None, why
    h = Handover(kind="copy_words", rows=[checked])
    going.c._copy_words(h)
    assert h.result["status"] == "ok" and h.result.get("changed") is True
    read(going, e, massage)
    going.tick()
    assert titles(going) == ["Sam busy"]                 # nothing written, Massage isn't a busy word now
    (card,) = cards(going, "Go ahead")
    assert "word lists" in card[1]
    going.press(card, "Go ahead")
    read(going, e, massage)
    assert titles(going) == ["Sam busy"]


@pytest.mark.parametrize("body", [
    {"appointment": ["therapy"], "busy": []},                                  # a list missing
    {"appointment": [], "busy": [], "all_day": ["PTO"]},                         # empty appointment list
    {"appointment": ["<b>x</b>"], "busy": [], "all_day": ["PTO"]},               # not a plain word
    {"appointment": ["x" * 41], "busy": [], "all_day": ["PTO"]},
    {"appointment": "therapy", "busy": [], "all_day": ["PTO"]},
    {"appointment": ["therapy"], "busy": [], "all_day": ["PTO"], "extra": []},
])
def test_a_list_that_cant_be_read_is_refused_and_the_last_good_one_stays(fresh, body):
    good, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"]))
    copy_words.store(fresh.ledger, good)
    lists, why = copy_words.validate(body)
    assert lists is None and why
    assert copy_words.load(fresh.ledger).lists == good


def test_a_stored_list_that_cant_be_read_keeps_the_last_good_set_and_says_so(fresh):
    good, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"]))
    copy_words.store(fresh.ledger, good)
    with fresh.ledger.tx() as db:
        fresh.ledger.set_meta(copy_words.META, "{not json", db)
    words = copy_words.load(fresh.ledger)
    assert words.lists == good and words.digest != copy_words.digest(copy_words.DEFAULTS)
    assert words.problem == copy_words.UNREADABLE


def test_the_same_lists_in_another_order_are_the_same_lists():
    a = copy_words.digest(copy_words.DEFAULTS)
    b = copy_words.digest({k: list(reversed([w.upper() for w in v])) for k, v in copy_words.DEFAULTS.items()})
    assert a == b


# -- his real title, by his tap ----------------------------------------------------------------------------

def test_therapy_goes_on_as_fixed_words_with_a_real_title_card(going):
    e = occ("Therapy", start=when(going, 2, 15), location="Telehealth")
    read(going, e)
    going.tick()
    assert titles(going) == ["Sam - appointment"]
    (card,) = cards(going, "Show it")
    assert "Sam - Therapy (Telehealth)" in card[1] and "Sam - appointment" in card[1]
    assert cards(going, "Keep fixed words") == [card]
    read(going, e)
    going.tick()
    assert len(cards(going, "Show it")) == 1                 # once per event
    going.press(card, "Show it")
    read(going, e)
    assert titles(going) == ["Sam - Therapy (Telehealth)"]
    assert events(going, "family_copy_moved") == 1


def test_keep_fixed_words_keeps_them(going):
    e = occ("Therapy", start=when(going, 2, 15), location="Telehealth")
    read(going, e)
    going.tick()
    going.press(going.with_button("Keep fixed words"), "Keep fixed words")
    read(going, e)
    read(going, e)
    assert titles(going) == ["Sam - appointment"]
    assert len(cards(going, "Show it")) == 1


def test_one_answer_covers_a_repeating_series(going):
    days = [occ("Therapy", uid="series1", instance=f"2026120{i}T150000", start=when(going, 2 + 7 * i, 15))
            for i in range(2)]
    read(going, *days)
    going.tick()
    (card,) = cards(going, "Show it")
    assert "every one in the series" in card[1]
    going.press(card, "Show it")
    read(going, *days)
    assert titles(going) == ["Sam - Therapy", "Sam - Therapy"]


def test_a_private_event_gets_no_card(going):
    read(going, occ("Therapy", start=when(going, 2, 15), private=True))
    going.tick()
    assert titles(going) == ["Sam busy"] and not cards(going, "Show it")


# -- copies already there keep their words until their event changes ---------------------------------------

def test_copies_from_before_are_not_rewritten_on_install(fresh, monkeypatch):
    e = occ("PT at the clinic", uid="u1", start=when(fresh, 5, 9))
    # As the first picker left it: "Sam - PT" on Family, followed, with no record of the event as written.
    with fresh.ledger.tx() as db:
        fresh.ledger.set_meta(PLAN, json.dumps({"approved": copy_words.load(fresh.ledger).digest}), db)
    monkeypatch.setattr(family_copy, "fixed_title", lambda word, name, private=False: f"{name} - PT")
    read(fresh, e)
    assert titles(fresh) == ["Sam - PT"]
    with fresh.ledger.tx() as db:
        db.execute("DELETE FROM meta WHERE key=? OR substr(key, 1, ?)=?", (PLAN, len(BASIS), BASIS))
    monkeypatch.undo()
    fresh.icloud.log.clear()
    read(fresh, e)
    fresh.tick()
    fresh.press(fresh.with_button("Go ahead"), "Go ahead")
    for _ in range(3):
        read(fresh, e)
    assert titles(fresh) == ["Sam - PT"]
    assert "PUT" not in fresh.icloud.methods()
    # The event changes on Gmail: now its copy takes the new words.
    read(fresh, occ("PT at the clinic", uid="u1", start=when(fresh, 5, 9), location="Suite 2"))
    assert titles(fresh) == ["Sam - appointment"]
    assert len(fresh.icloud.family()) == 1
