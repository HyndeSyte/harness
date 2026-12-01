"""0.25.0, round 1 of review: his own Gmail events on Family, the fixes.

One section per item of the review, in its order. All names, places and events are invented.
"""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from harness import copy_words, family_copy, ical
from harness.family_copy import BASIS, MAX_WRITES_PER_DAY, PROBLEM, plan, word_for
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, plain_prompt, rig  # noqa: F401
from test_family_copy import GMAIL, NY, TZ, events, read, starts, titles, when
from test_family_copy_v2 import HOME, OTHER, cards, fresh, going, occ  # noqa: F401

CLINIC = "clinic@example.com"


def all_day(summary, first, days=1, uid=None, transparent=False, private=False, attendees=(), organizer=GMAIL,
            partstat=""):
    return ical.Occurrence(first, first + timedelta(days=days), True, summary, GMAIL, transparent,
                           uid or summary, "", tuple(attendees), "", organizer, partstat, private)


def feed(*lines):
    return "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", f"X-WR-CALNAME:{GMAIL}", *lines, "END:VCALENDAR"]) + "\r\n"


def parse(text, start=datetime(2026, 12, 1, tzinfo=NY)):
    return ical.window(text, start=start, end=start + timedelta(days=60), tz=TZ).occurrences


def utc(moment):
    return f"{moment.astimezone(ZoneInfo('UTC')):%Y%m%dT%H%M%SZ}"


# -- 1. all-day absences marked free -------------------------------------------------------------------------

def test_an_all_day_absence_marked_free_still_goes_on():
    first = date(2026, 12, 10)
    for title in ("PTO", "Vacation", "Out of office", "Ski trip"):
        assert word_for(all_day(title, first, transparent=True)) == "trip", title
    assert word_for(all_day("Birthday", first, transparent=True)) is None
    assert word_for(occ("Therapy", transparent=True)) is None          # a timed one marked free stays off


def test_a_free_all_day_absence_from_the_feed_goes_on_as_away(going):
    first = when(going, 4).date()
    read(going, all_day("Vacation", first, transparent=True))
    assert titles(going) == ["Sam away"]


# -- 2. invitations count only when he made or accepted them --------------------------------------------------

@pytest.mark.parametrize("partstat", ["NEEDS-ACTION", "TENTATIVE", "DECLINED", ""])
def test_an_invitation_he_has_not_accepted_never_counts(partstat):
    assert word_for(occ("Therapy", organizer=CLINIC, attendees=(GMAIL, CLINIC), partstat=partstat)) is None


def test_an_invitation_that_does_not_name_him_never_counts():
    assert word_for(occ("Therapy", organizer=CLINIC, attendees=("someone@example.com", CLINIC))) is None


def test_what_he_made_or_accepted_counts():
    assert word_for(occ("Therapy", organizer=CLINIC, attendees=(GMAIL, CLINIC), partstat="ACCEPTED")) == "appointment"
    assert word_for(occ("Therapy", organizer=GMAIL, attendees=(GMAIL, CLINIC))) == "appointment"
    assert word_for(occ("Therapy", organizer="", attendees=())) == "appointment"


def test_a_spam_invitation_never_reaches_family(going):
    start = when(going, 3, 10).astimezone(NY)
    got = parse(feed(
        "BEGIN:VEVENT", "UID:spam", f"DTSTART;TZID={TZ}:{start:%Y%m%dT%H%M%S}",
        f"DTEND;TZID={TZ}:{start + timedelta(hours=1):%Y%m%dT%H%M%S}", "SUMMARY:Free doctor consult! Claim now",
        "ORGANIZER:mailto:promo@example.com", f"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:{GMAIL}", "END:VEVENT"),
        start=when(going, 0, 0))
    assert len(got) == 1 and word_for(got[0]) is None
    read(going, *got)
    going.tick()
    assert titles(going) == [] and not cards(going, "Show it")


# -- 3. private: plain "Name busy", no card, checked at the tap and before the write --------------------------

def test_any_class_but_public_is_private():
    got = {o.uid: o for o in parse(feed(*[x for uid, cls in (("a", "PRIVATE"), ("b", "CONFIDENTIAL"),
                                                             ("c", "X-SECRET"), ("d", "PUBLIC"), ("e", None))
                                          for x in ["BEGIN:VEVENT", f"UID:{uid}", "DTSTART:20261203T200000Z",
                                                    "DTEND:20261203T210000Z", "SUMMARY:Therapy",
                                                    *([f"CLASS:{cls}"] if cls else []), "END:VEVENT"]]))}
    assert [got[u].private for u in "abcde"] == [True, True, True, False, False]


def test_a_private_event_is_only_name_busy_whatever_its_kind():
    first = date(2026, 12, 10)
    for e in (occ("Therapy", private=True), occ("Lunch", location=OTHER, private=True),
              all_day("Vacation", first, private=True)):
        (w,) = plan([e], "Sam", TZ, home=HOME).values()
        assert w.title == "Sam busy" and w.real == "" and w.ask == "" and w.private
        assert "appointment" not in w.title and "away" not in w.title


def test_a_private_event_gets_no_card_on_family(going):
    read(going, occ("Therapy", location=OTHER, start=when(going, 2, 15), private=True))
    going.tick()
    assert titles(going) == ["Sam busy"] and not cards(going, "Show it")


def test_an_event_made_private_after_its_card_is_refused_at_the_tap(going):
    public = occ("Therapy", uid="t1", start=when(going, 2, 15), location="Telehealth")
    read(going, public)
    going.tick()
    (card,) = cards(going, "Show it")
    # Gmail now says private; the tap comes before the next read is looked at.
    going.feeds.window.occurrences = [occ("Therapy", uid="t1", start=when(going, 2, 15), location="Telehealth",
                                          private=True)]
    going.press(card, "Show it")
    assert "private" in going.texts()[-1]
    assert not going.copy._shown()
    read(going, going.feeds.window.occurrences[0])
    assert titles(going) == ["Sam busy"]


def test_the_write_looks_at_privacy_once_more(going):
    e = occ("Therapy", uid="t2", start=when(going, 3, 15))
    read(going, e)
    key = family_copy._key(e)
    (w,) = plan([e], "Sam", TZ).values()
    going.feeds.window.occurrences = [occ("Therapy", uid="t2", start=when(going, 3, 15), private=True)]
    checked = going.copy._checked(key, family_copy.replace(w, title=w.real))
    assert checked.title == "Sam busy" and checked.real == "" and checked.private


# -- 4. tap cards: the exact text, only that text, only to his private chat ----------------------------------

def test_the_card_shows_exactly_what_is_written(going):
    e = occ("Therapy", start=when(going, 2, 15), location="Telehealth")
    read(going, e)
    going.tick()
    (card,) = cards(going, "Show it")
    (w,) = plan([e], "Sam", TZ).values()
    assert f"<b>{w.real}</b>" in card[1]
    going.press(card, "Show it")
    read(going, e)
    assert titles(going) == [w.real]


def test_a_long_title_is_cut_on_the_card_as_on_family(going):
    e = occ("Therapy " + "very " * 20 + "long", start=when(going, 2, 15), location="Telehealth")
    read(going, e)
    going.tick()
    (w,) = plan([e], "Sam", TZ).values()
    assert len(w.real) <= ical.MAX_SUMMARY
    (card,) = cards(going, "Show it")
    assert w.real in card[1]
    going.press(card, "Show it")
    read(going, e)
    assert titles(going) == [w.real]


def test_a_changed_occurrence_keeps_fixed_words_and_gets_its_own_card(going):
    days = [occ("Therapy", uid="s1", instance=f"i{i}", start=when(going, 2 + i, 15)) for i in range(2)]
    read(going, *days)
    going.tick()
    (card,) = cards(going, "Show it")
    going.press(card, "Show it")
    read(going, *days)
    assert titles(going) == ["Sam - Therapy", "Sam - Therapy"]
    changed = occ("Therapy with Dr Lee", uid="s1", instance="i1", start=when(going, 3, 15))
    read(going, days[0], changed)
    going.tick()
    assert titles(going) == ["Sam - Therapy", "Sam - appointment"]
    new = cards(going, "Show it")
    assert len(new) == 2 and "Sam - Therapy with Dr Lee" in new[-1][1]
    going.press(new[-1], "Show it")
    read(going, days[0], changed)
    assert titles(going) == ["Sam - Therapy", "Sam - Therapy with Dr Lee"]


def test_cards_go_only_to_his_private_chat(fresh):
    owner = 4242
    fresh.c.config = None                     # bound again, as at a start
    fresh.copy.chat_id = None
    fresh.c._bind_owner(owner)
    assert fresh.copy.chat_id == owner        # his user id: the chat layer opens his DM for it
    e = occ("Therapy", start=when(fresh, 2, 15), location="Telehealth")
    read(fresh, e)
    fresh.tick()
    go = cards(fresh, "Go ahead")
    assert go and {s[0] for s in go} == {owner}
    fresh.copy._set_plan({"approved": copy_words.load(fresh.ledger).digest})
    read(fresh, e)
    fresh.tick()
    show = cards(fresh, "Show it")
    assert show and {s[0] for s in show} == {owner}


# -- 5. caps only for new copies; idempotent creates ---------------------------------------------------------

def test_moves_and_removals_go_through_past_the_limits(going, monkeypatch):
    monkeypatch.setattr(family_copy, "MAX_WRITES_PER_READ", 1000)
    a = [occ(f"PT {i}", uid=f"m{i}", start=when(going, 2 + i, 10)) for i in range(3)]
    read(going, *a)
    assert len(going.icloud.family()) == 3
    with going.ledger.tx() as db:
        for _ in range(MAX_WRITES_PER_DAY):
            going.ledger.event("family_copy_added", {"key": "x"}, db=db)
    moved = [occ(f"PT {i}", uid=f"m{i}", start=when(going, 2 + i, 14)) for i in range(2)]
    read(going, *moved, occ("PT new", uid="n1", start=when(going, 9, 10)))
    assert len(going.icloud.family()) == 3                       # the new one waits for tomorrow
    assert "limit" in going.ledger.get_meta(PROBLEM)
    assert sum(s.endswith(utc(m.start)) for s in starts(going) for m in moved) == 2   # both moves went through
    read(going, *moved)
    read(going, *moved)                                          # two reads: the third is cancelled
    assert len(going.icloud.family()) == 2


def test_a_create_after_a_lost_record_finds_its_copy_instead_of_doubling(going):
    e = occ("Therapy", uid="c1", start=when(going, 3, 15))
    read(going, e)
    assert len(going.icloud.family()) == 1
    with going.ledger.tx() as db:                                 # the crash: written, not recorded
        db.execute("DELETE FROM family_copies")
    going.icloud.log.clear()
    read(going, e)
    assert len(going.icloud.family()) == 1 and "PUT" not in going.icloud.methods()
    assert going.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == "live"
    assert events(going, "family_copy_adopted") == 1


# -- 6. the gate holds back only new copies, and is bound to the list it showed ------------------------------

def test_while_waiting_for_go_ahead_existing_copies_still_follow(going):
    e = occ("Haircut", uid="h1", start=when(going, 3, 10))
    gone = occ("Dentist", uid="d1", start=when(going, 4, 10))
    read(going, e, gone)
    assert titles(going) == ["Sam - appointment", "Sam busy"]
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut", "massage"]))
    going.c._copy_words(Handover(kind="copy_words", rows=[lists]))
    moved = occ("Haircut", uid="h1", start=when(going, 3, 13))
    read(going, moved, occ("Massage", uid="m1", start=when(going, 5, 10)))
    read(going, moved, occ("Massage", uid="m1", start=when(going, 5, 10)))
    assert titles(going) == ["Sam busy"]                          # moved, the dentist cancelled, no massage
    assert len(going.icloud.family()) == 1 and cards(going, "Go ahead")
    assert "Go ahead" in going.ledger.get_meta(PROBLEM)


def test_go_ahead_on_a_list_that_has_changed_asks_again(fresh):
    a = occ("Therapy", uid="a1", start=when(fresh, 3, 15))
    read(fresh, a)
    fresh.tick()
    (card,) = cards(fresh, "Go ahead")
    fresh.feeds.window.occurrences = [a, occ("Dentist", uid="b1", start=when(fresh, 4, 9))]
    fresh.press(card, "Go ahead")
    assert "changed since this card" in fresh.texts()[-1]
    read(fresh, *fresh.feeds.window.occurrences)
    fresh.tick()
    assert not fresh.icloud.family()
    fresh_card = cards(fresh, "Go ahead")[-1]
    assert fresh_card is not card and "Sam - appointment" in fresh_card[1]
    fresh.press(fresh_card, "Go ahead")
    assert "Going ahead" in fresh.texts()[-1]
    read(fresh, *fresh.feeds.window.occurrences)
    assert titles(fresh) == ["Sam - appointment", "Sam - appointment"]


def test_go_ahead_for_an_older_word_list_changes_nothing(fresh):
    a = occ("Therapy", uid="a1", start=when(fresh, 3, 15))
    read(fresh, a)
    fresh.tick()
    (card,) = cards(fresh, "Go ahead")
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"]))
    fresh.c._copy_words(Handover(kind="copy_words", rows=[lists]))
    fresh.press(card, "Go ahead")
    assert "word lists changed" in fresh.texts()[-1]
    assert fresh.copy._plan().get("approved") != copy_words.load(fresh.ledger).digest


def test_not_now_holds_only_new_copies(going):
    e = occ("Haircut", uid="h1", start=when(going, 3, 10))
    read(going, e)
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut", "massage"]))
    going.c._copy_words(Handover(kind="copy_words", rows=[lists]))
    read(going, e)
    going.tick()
    going.press(cards(going, "Not now")[-1], "Not now")
    moved = occ("Haircut", uid="h1", start=when(going, 3, 16))
    read(going, moved, occ("Massage", uid="m1", start=when(going, 5, 10)))
    assert titles(going) == ["Sam busy"]
    assert starts(going)[0].endswith(utc(moved.start))            # it moved


# -- 7. copies keep their words until their source changes ---------------------------------------------------

def test_a_change_of_description_only_keeps_the_words(going, monkeypatch):
    e = occ("Massage", uid="k1", start=when(going, 3, 10))
    read(going, e)
    assert titles(going) == ["Sam busy"]
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"], appointment=["massage", "therapy"]))
    copy_words.store(going.ledger, lists)
    going.copy._set_plan({"approved": copy_words.load(going.ledger).digest})
    going.icloud.log.clear()
    read(going, e)                       # the same title, time, place and class: its words stay
    read(going, e)
    assert titles(going) == ["Sam busy"] and "PUT" not in going.icloud.methods()
    read(going, occ("Massage", uid="k1", start=when(going, 3, 10), location="Suite 2"))
    assert titles(going) == ["Sam - appointment"]


def test_a_copy_no_longer_picked_stays_until_its_event_changes(going):
    e = occ("Massage", uid="k2", start=when(going, 3, 10))
    read(going, e)
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"]))
    copy_words.store(going.ledger, lists)
    going.copy._set_plan({"approved": copy_words.load(going.ledger).digest})
    for _ in range(3):
        read(going, e)
    assert titles(going) == ["Sam busy"]
    changed = occ("Massage", uid="k2", start=when(going, 3, 11))
    read(going, changed)
    read(going, changed)
    assert titles(going) == []


def test_a_copy_from_before_gets_a_basis_without_a_write(going):
    e = occ("Massage", uid="k3", start=when(going, 3, 10))
    read(going, e)
    key = family_copy._key(e)
    with going.ledger.tx() as db:
        db.execute("DELETE FROM meta WHERE key=?", (BASIS + key,))
    going.icloud.log.clear()
    read(going, e)
    assert going.ledger.get_meta(BASIS + key) == family_copy.source_basis(e)
    assert "PUT" not in going.icloud.methods()


# -- 8. word matching ----------------------------------------------------------------------------------------

@pytest.mark.parametrize("title", ["PTO day", "Script review", "Apt viewing", "Optional", "Adapt plan"])
def test_pt_is_only_ever_the_whole_word(title):
    assert word_for(occ(title)) != "appointment"


def test_trip_never_matches_tripod():
    first = date(2026, 12, 10)
    assert word_for(all_day("Tripod repair", first)) is None
    assert word_for(all_day("Ski TRIP", first)) == "trip"


@pytest.mark.parametrize("title", ["PTO planning", "Holiday party", "Trip budget", "Vacation review",
                                   "Out of office sync", "Travel call"])
def test_a_negative_word_means_not_an_absence(title):
    assert word_for(all_day(title, date(2026, 12, 10))) is None


def test_away_beats_appointment_beats_busy():
    assert word_for(occ("Dentist", location=OTHER), home=HOME) == "away"
    assert word_for(occ("Dentist and coffee")) == "appointment"
    assert word_for(occ("Coffee")) == "busy"


def test_all_day_words_are_only_for_all_day_events():
    assert word_for(occ("Vacation")) is None
    assert word_for(all_day("Dentist", date(2026, 12, 10))) is None


def test_an_ordinary_meeting_stays_off():
    assert word_for(occ("Quarterly planning")) is None
    assert word_for(occ("Team standup")) is None


# -- 9. the word-list route ----------------------------------------------------------------------------------

@pytest.mark.parametrize("bad, why", [
    (["dr"], "under 3"), (["ab"], "under 3"), (["ther*"], "wildcard"), (["?pto"], "wildcard"),
    (["%"], "wildcard"), ([f"word{i}" for i in range(51)], "at most 50")])
def test_the_route_refuses_short_words_wildcards_and_long_lists(bad, why):
    lists, said = copy_words.validate(dict(copy_words.DEFAULTS, appointment=bad))
    assert lists is None and why in said


def test_pt_and_ooo_are_allowed_short_words():
    lists, said = copy_words.validate(dict(copy_words.DEFAULTS, appointment=["PT", "pt"], all_day=["OOO"]))
    assert lists is not None, said
    assert copy_words.validate(copy_words.DEFAULTS)[0] is not None


def test_an_unreadable_set_never_turns_into_the_defaults(going):
    with going.ledger.tx() as db:
        going.ledger.set_meta(copy_words.META, "{broken", db)
        going.ledger.set_meta(copy_words.GOOD, "{broken", db)
    assert copy_words.load(going.ledger) is None
    read(going, occ("Therapy", start=when(going, 3, 15)))
    assert titles(going) == []
    assert going.ledger.get_meta(PROBLEM) == copy_words.NONE_READABLE
    assert "couldn't be read" in going.copy.status_line()


def test_an_unreadable_set_with_a_good_copy_is_reported(going):
    lists, _ = copy_words.validate(dict(copy_words.DEFAULTS, busy=["haircut"]))
    copy_words.store(going.ledger, lists)
    going.copy._set_plan({"approved": copy_words.digest(lists)})
    with going.ledger.tx() as db:
        going.ledger.set_meta(copy_words.META, "{broken", db)
    read(going, occ("Haircut", start=when(going, 3, 10)))
    assert titles(going) == ["Sam busy"]
    assert going.ledger.get_meta(PROBLEM) == copy_words.UNREADABLE


# -- 10. each occurrence of a repeating event on its own -----------------------------------------------------

def test_each_occurrence_is_judged_on_its_own_with_exceptions():
    got = parse(feed(
        "BEGIN:VEVENT", "UID:rr", f"DTSTART;TZID={TZ}:20261207T150000", f"DTEND;TZID={TZ}:20261207T160000",
        "RRULE:FREQ=WEEKLY;COUNT=3", "SUMMARY:Therapy", "END:VEVENT",
        "BEGIN:VEVENT", "UID:rr", f"RECURRENCE-ID;TZID={TZ}:20261214T150000",
        f"DTSTART;TZID={TZ}:20261214T170000", f"DTEND;TZID={TZ}:20261214T180000", "SUMMARY:Team sync",
        "END:VEVENT",
        "BEGIN:VEVENT", "UID:rr", f"RECURRENCE-ID;TZID={TZ}:20261221T150000",
        f"DTSTART;TZID={TZ}:20261221T150000", f"DTEND;TZID={TZ}:20261221T160000", "SUMMARY:Therapy",
        "CLASS:PRIVATE", "END:VEVENT"))
    assert len(got) == 3 and len({family_copy._key(o) for o in got}) == 3
    wants = plan(got, "Sam", TZ)
    by_day = sorted((w.start.day, w.title) for w in wants.values())
    assert by_day == [(7, "Sam - appointment"), (21, "Sam busy")]      # the 14th is a sync: off
    keys = {family_copy._key(o): o.instance for o in got}
    assert all(k in keys for k in wants)
