"""A calendar change typed on his site (site_change.py): it always waits on a card, and his signed tap on the exact
change does it, once, as a tap in Discord would. Cain's link, Discord, his calendar and his device are fakes. All
names, keys and ids are invented."""
import json
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from harness import caldav, render, site_change, site_taps
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import BOT, OWNER
from test_plain_commands import PT_ID, TZ, Morning, at, change
from test_site_press import SITE_ID, site_press
from test_site_taps import Road
from test_site_words import Device

pytestmark = pytest.mark.cain_builds
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
LUNCH = change("gmail", "add", "Lunch", dates="", start=at(12).isoformat(), end=at(13).isoformat())


def nonce_of(site):
    """The card's own id: what his page is sent ends in the mark of the plan too."""
    assert len(site["id"]) == 57 and site["id"][24] == "-", site
    return site["id"][:24]


class Site(Road):
    """His site: what he types reaches the DM only as the link's copy, and Cain hands the change over with it."""

    def types(self, text, *changes):
        self.n += 1
        copy = str(80000 + self.n)
        self.m.d.hist.insert(0, {"id": copy, "content": f"From your site: {text}",
                                 "timestamp": self.m.clock().isoformat(), "author": {"id": BOT}})
        out = self.m.handover(paired=OWNER, message=copy, change={"changes": list(changes)})
        self.m.c.outbox.flush()
        return out

    def card(self):
        """The newest card the link holds that his site may show with Do it and Not now."""
        cards = self.m.link.cards
        return next(cards[c] for c in sorted(cards, reverse=True) if "site" in cards[c])

    def taps(self, answer="do", site=None, **kw):
        site = site or self.card()["site"]
        return self.hands(self.tap(kind="change", id=site["id"], answer=answer, strings=site["strings"], **kw))

    def events(self, title="Dentist"):
        return [e for e in self.m.gmail.events.values() if e.get("summary") == title and e.get("status") != "cancelled"]


@pytest.fixture
def s(ledger, tmp_path, clock):
    s = Site(Morning(ledger, tmp_path, clock))
    assert s.hands()["him"] == site_taps.NOT_CLEARED            # his device gets his thumbs up first
    s.d.thumbs_up(OWNER)
    return s


def test_what_he_types_on_his_site_always_waits_on_a_card_with_the_exact_change(s):
    out = s.types("add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap" and not s.events(), out
    s.turn(5)
    s.turn(5)
    assert not s.events()                                       # the same handover with no tap: no write, ever
    card = s.card()
    assert [c["label"] for r in card["rows"] for c in r["components"]][:2] == ["Do it", "Not now"]
    site = card["site"]
    assert site["kind"] == "change" and site["answers"] == ["do", "not"]
    # The lines his page shows are the card's own: the event, the day and hours, and why it waits.
    shown = " ".join(site["strings"])
    assert "Dentist" in shown and "3" in shown and "typed this on your site" in shown, site
    text = s.m.c.ledger.db.execute("SELECT text FROM outbox WHERE kind='card' ORDER BY id DESC").fetchone()[0]
    lines = [x.strip() for x in render.plain(text).splitlines() if x.strip()]
    assert site["strings"][:len(lines)] == lines
    # The change is said once, in plain words, on the card in Discord and on his site alike: every field, no form lines.
    assert lines[0] == ('Change your calendar? Add "Dentist" on Wednesday, Nov 11, 3:00 to 4:00 PM. Gmail calendar.')
    assert site["strings"][len(lines):] == ["Answers: Do it / Not now"]


def test_typed_on_his_site_then_the_card_then_his_signed_tap_and_one_write(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    card = s.card()["site"]
    out = s.taps()
    assert out["status"] == "sending", out
    s.turn(5)
    assert len(s.events()) == 1
    told = [x for x in s.told() if "Do it on your site" in x]         # which change, and what to do if it wasn't him
    assert len(told) == 1 and told[0].endswith(
        'you tapped Do it on your site: Add "Dentist" on Wednesday, Nov 11, 3:00 to 4:00 PM. Gmail calendar. '
        'If that wasn\'t you, say "undo that" here and you get a button to undo it.'), told
    again = s.m.handover(paired=OWNER, message=s.last)                   # the link asks again: the same word
    assert again["status"] == "done" and len(s.events()) == 1            # what came of it since
    assert s.taps(site=card)["status"] == "done"                                  # a second tap on the card now used: the same
    assert s.taps("not", site=card)["status"] == "done"
    assert s.m.c.site_taps.kinds["change"].find(card["id"]) is None
    s.turn(5)
    assert len(s.events()) == 1


def test_the_line_in_discord_stays_one_safe_line_whatever_the_title_holds():
    jan = lambda h: datetime(2027, 1, 5, h, tzinfo=HOME)   # noqa: E731
    title = "Dentist \u2014 <b>new</b>\n@everyone https://evil.example/x " + "very long " * 40
    off = change("family", "remove", title, dates="2027-01-05")
    text = site_change._named(lambda cs, bs: site_change.said(cs, bs, HOME, date(2027, 1, 2)), [off],
                              [ev(jan(14), jan(15), title, op="remove", place="Oak Street " * 40)])
    assert "\n" not in text and "<b>" not in text and "https" not in text and "@everyone" not in text
    assert text.startswith('Take "Dentist - ') and " off Tuesday, Jan 5, 2:00 to 3:00 PM. Family calendar. It is at Oak" in text
    assert len(text) < 320, text


def test_not_now_declines_and_nothing_is_written(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    assert s.taps("not")["status"] == "declined"
    s.turn(5)
    assert not s.events() and not s.told()


def test_a_tap_on_other_lines_than_the_app_sent_is_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    out = s.taps(site={**site, "strings": site["strings"][:-1] + ["Add Dentist tomorrow"]})
    assert out["status"] == "nothing" and out["him"] == site_taps.NO_THING
    assert s.taps(site={**site, "id": "x" * 24})["status"] == "nothing"
    s.turn(5)
    assert not s.events()


def test_a_device_without_his_thumbs_up_or_taken_off_his_site_changes_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    assert s.taps(dev=Device(0xBAD))["status"] == "refused"
    assert s.taps(added=False)["status"] == "refused"
    s.turn(5)
    assert not s.events()


def test_an_event_changed_since_the_card_is_not_written_and_a_fresh_card_comes(s):
    from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, correct_haircut, seed_haircut
    seed_haircut(s.m)
    out = s.types("haircut moved to 10:30 today", MOVE_HAIRCUT)
    assert out["status"] == "waiting for his tap", out
    old = s.card()["site"]
    assert "Haircut" in " ".join(old["strings"])
    assert old["strings"][0] == ('Change your calendar? Move "Haircut" on Wednesday, Nov 11, from 10:00 to 10:30 AM. '
                                 "Gmail calendar. 30 minutes, as before."), old
    correct_haircut(s.m)                                                 # moved on his phone since the card
    as_it_is = dict(s.m.gmail.events[HAIRCUT]["start"])
    s.taps()
    s.turn(5)
    s.m.c.outbox.flush()
    assert s.m.gmail.events[HAIRCUT]["start"] == as_it_is                # nothing written
    new = s.card()["site"]
    assert new["id"] != old["id"] and new["strings"] != old["strings"], (old, new)   # a fresh card, with its own id
    assert any("fresh card" in x for x in new["strings"])
    out = s.taps(site=old)                                               # the old one: what came of it, no write
    assert out["status"] == "error" and out["him"] == site_change.FAILED, out
    s.turn(5)
    assert s.m.gmail.events[HAIRCUT]["start"] == as_it_is
    assert s.taps()["status"] == "sending"                               # the fresh one takes his tap
    s.turn(5)
    assert s.m.gmail.events[HAIRCUT]["start"] != as_it_is


def test_an_unsigned_press_from_his_site_on_such_a_card_is_refused_from_the_first_day(s):
    # The App with today's link and page: the card is under Needs you, pressed by the link with no signed tap.
    s.types("add lunch 12 to 1 today", LUNCH)
    out = s.m.send(Handover(kind="press", press=site_press(s.m, "Do it", uid=SITE_ID + 7)))
    assert out["press"] == "refused" and out["said"] == site_change.UNSIGNED, out
    forged = {**site_press(s.m, "Do it", uid=SITE_ID + 8), "signed": "True"}          # all the link can send is text
    assert s.m.send(Handover(kind="press", press=forged))["press"] == "refused"
    s.turn(5)
    assert not s.events("Lunch")
    assert s.m.tap("Do it")["press"] == "ok"                                          # the card in Discord works as ever
    s.turn(5)
    assert len(s.events("Lunch")) == 1


def test_a_card_he_was_asked_in_discord_is_no_site_card_and_its_site_press_stays_as_it_was(s):
    from test_site_press import dentist_card
    dentist_card(s.m)
    assert all("site" not in c for c in s.m.link.cards.values())
    assert s.m.send(Handover(kind="press", press=site_press(s.m, "Add anyway")))["press"] == "ok"


def test_a_tap_stopped_halfway_is_settled_by_what_the_card_says(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    kind = s.m.c.site_taps.kinds["change"]
    press = kind.press

    def stops(p):
        raise RuntimeError("stopped")
    kind.press = stops
    assert s.taps()["status"] not in ("sending", "declined")
    kind.press = press
    out = s.m.handover(paired=OWNER, message=s.last)                     # nothing was done, and it says so
    assert out["status"] == "error" and out["him"] == site_change.NOT_DONE and not s.events(), out
    assert s.taps()["status"] == "sending"                               # the card is still open for a new tap


def test_a_device_taken_off_between_the_tap_and_the_write_changes_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, reads = s.card()["site"], []
    proof = s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"])
    copy = s.copy(proof)

    def then_gone(c):
        reads.append(c)
        return proof if len(reads) == 1 else {**proof, "added": False}   # added at the first look, gone at the second
    s.m.link.site_proof = then_gone
    out = s.m.handover(paired=OWNER, message=copy)
    assert out["status"] == "refused" and len(reads) == 2, out
    s.turn(5)
    assert not s.events() and s.m.c.site_taps.kinds["change"].find(site["id"]) is not None   # the card is still open


def test_the_card_in_discord_and_the_tap_at_the_same_moment_only_one_wins_both_ways_round(s, monkeypatch):
    kind, now = s.m.c.site_taps.kinds["change"], s.m.c.ledger.now
    # His signed tap first: from the write that keeps its id, the card in Discord and a second tap both lose.
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    first = site_taps.read(s.tap(kind="change", id=site["id"], answer="not", strings=site["strings"]))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(first, db) == ""
    out = s.m.tap("Do it")
    assert out["press"] == "refused" and out["said"] == site_change.HELD, out
    second = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"], nonce="77" * 16))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(second, db) == site_taps.Word("sending")      # what comes of the first isn't known yet
    assert kind.idle(second) is None
    held, done = site_change._held, []

    def answered_right_here(*a):             # the first is answered and lets go of the card in the middle of that look
        if not done:
            done.append(kind.act(first, lambda: ""))
        return held(*a)
    monkeypatch.setattr(site_change, "_held", answered_right_here)
    assert kind.idle(second) is None and done == [site_taps.Word("declined")]
    monkeypatch.setattr(site_change, "_held", held)
    assert kind.came(second) == site_taps.Word("declined") and kind.idle(second) is None
    s.turn(5)
    assert not s.events()
    # The card in Discord first: the tap finds no open card.
    s.types("add lunch 12 to 1 today", LUNCH)
    assert s.m.tap("Not now")["press"] == "ok"
    assert s.taps()["status"] == "nothing"       # a device not given a thumbs up yet hears nothing of what came of it
    s.turn(5)
    assert not s.events("Lunch")


def test_a_tap_that_ends_in_nothing_done_gives_the_card_back(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    kind = s.m.c.site_taps.kinds["change"]
    tap = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))
    with s.m.c.ledger.tx() as db:
        kind.claim(tap, db)
    out = kind.act(tap, lambda: "I couldn't read your thumbs up for that device in Discord")
    assert out.word == "refused" and "still open" in out.him and not s.events()
    assert s.m.tap("Do it")["press"] == "ok"                             # one failed read of Discord locks nothing
    s.turn(5)
    assert len(s.events()) == 1


# -- everything the write rests on is in what he sees and signs ----------------------------------------------------
HOME = ZoneInfo(TZ)
SERIES = {"op": "add_series", "title": "Swim", "calendar": "family", "dates": "", "start": at(17).isoformat(),
          "end": at(18).isoformat(), "days": "MO,WE", "until": "", "every": "2", "kind": "",
          "location": "Pool"}


def one(c):
    """One change as its card says it, with no event found for it."""
    return site_change._one(c, HOME, at(9).date())[0]


def test_every_field_the_writer_reads_is_in_what_he_sees_and_in_the_digest():
    from harness import effects
    reads = effects._CHANGE_KEYS | {"kind", "every"}
    assert reads == set(site_change.FIELDS)                     # a field added to a change must be added here too
    other = {"op": "move", "title": "Swim lesson", "calendar": "gmail", "dates": "2026-11-12",
             "start": at(17, 30).isoformat(), "end": at(18, 30).isoformat(), "days": "MO,FR", "until": "2027-04-01",
             "every": "3", "kind": "kids", "location": "Lake"}
    for base in (SERIES, {**SERIES, "op": "end_series", "dates": "2026-11-11", "kind": "me"}):
        said = one(base)
        with pytest.raises(site_change.Unshown):
            one({**base, "until": other["until"]})               # an end date: no offer on his site
        for key in sorted(reads - {"until"}):
            # A move is of one day: one with none is refused, so a change that becomes one gets its day with it.
            now = one({**base, key: other[key], **({"dates": other["dates"]} if key == "op" else {})})
            assert now != said, key                              # shown
            assert site_taps.digest([now]) != site_taps.digest([said]), key      # and signed


def test_a_repeat_is_said_in_words_and_a_time_from_another_zone_says_so():
    assert one(SERIES) == ('Add "Swim" every 2 weeks on Monday and Wednesday, 5:00 to 6:00 PM, from Wednesday, Nov 11 on, '
                           "with no end date. Family calendar. At Pool.")
    assert 'Add "Swim" every week on Monday and Wednesday' in one({**SERIES, "every": ""})
    away = at(17).astimezone(timezone(timedelta(hours=1)))       # the same moment, written in another zone
    said = one({**SERIES, "start": away.isoformat()})
    assert "5:00 to 6:00 PM" in said and (f"Its start was written as {away:%b} {away.day}, {away:%H:%M} UTC+0100; the "
                                          "hours here are your time.") in said
    with pytest.raises(site_change.Unshown):
        one({**SERIES, "start": at(17).replace(tzinfo=None).isoformat()})     # no zone at all


def ev(start, end, title="Dentist", calendar="family", op="move", scope="event", place=""):
    """An event a card is bound to, as calendar_change keeps it (_bound_of)."""
    utc = lambda t: t.astimezone(timezone.utc).isoformat() if isinstance(t, datetime) else t.isoformat()   # noqa: E731
    return {"calendar": calendar, "title": title, "start": start.isoformat(), "op": op, "scope": scope,
            "print": {"start": utc(start), "end": utc(end), "location": place}}


def test_a_move_says_the_old_hour_the_new_one_and_the_length():
    jan = lambda d, h, m=0: datetime(2027, 1, d, h, m, tzinfo=HOME)   # noqa: E731
    today = date(2027, 1, 2)
    move = change("family", "move", "Dentist", dates="2027-01-05", start=jan(5, 15).isoformat(), end=jan(5, 16).isoformat())

    def say(c, *bound):
        return site_change.said([c], list(bound), HOME, today)
    was = ev(jan(5, 14), jan(5, 15))
    assert say(move, was) == ['Move "Dentist" on Tuesday, Jan 5, from 2:00 to 3:00 PM. Family calendar. One hour, as before.']
    assert say({**move, "end": jan(5, 16, 30).isoformat()}, was)[0].endswith("One hour 30 minutes, was one hour.")
    assert say({**move, "start": jan(6, 9).isoformat(), "end": jan(6, 10).isoformat()}, was)[0].startswith(
        'Move "Dentist" from Tuesday, Jan 5, 2:00 PM to Wednesday, Jan 6, 9:00 AM.')
    # Its copy on the other calendar is named in the same line; one day of a repeat says so.
    assert "Family and Gmail calendars." in say(move, was, {**was, "calendar": "gmail"})[0]
    assert "Only that day; the rest of the repeat stays." in say(move, {**was, "scope": "occurrence"})[0]
    # An event that isn't just as the change names it is never folded in: it has a line of its own.
    for odd in ({**was, "title": "Dentist, new"}, {**was, "calendar": "gmail"}, ev(jan(7, 14), jan(7, 15))):
        lines = say(move, odd)
        assert len(lines) == 2 and lines[0].startswith('Move "Dentist" on Tuesday, Jan 5 to 3:00 PM.')
        assert lines[1].startswith(f'The event as it is now: "{odd["title"]}", ') and "2:00 to 3:00 PM" in lines[1], lines
    with pytest.raises(site_change.Unshown, match="event"):      # two of that name that day: which one isn't sure
        say(move, was, ev(jan(5, 8), jan(5, 9)))
    # A day stays a day, and a whole day that gets hours says both.
    day = ev(date(2027, 1, 5), date(2027, 1, 6))
    assert say({**move, "start": "2027-01-06", "end": "2027-01-06"}, day) == [
        'Move "Dentist" from Tuesday, Jan 5, all day to Wednesday, Jan 6, all day. Family calendar. One day, as before.']
    assert "from all day to 3:00 PM." in say(move, day)[0] and "One hour, was one day." in say(move, day)[0]


def test_what_comes_off_is_shown_to_its_end():
    jan = lambda d, h=0: datetime(2027, 1, d, h, tzinfo=HOME) if h else date(2027, 1, d)   # noqa: E731

    def say(*bound, dates="2027-01-05"):
        off = change("family", "remove", "Trip", dates=dates)
        return site_change.said([off], [ev(*b, "Trip", op="remove") if isinstance(b, tuple) else b for b in bound],
                                HOME, date(2027, 1, 2))
    assert say((jan(5), jan(10))) == ['Take "Trip" off Tuesday, Jan 5 to Saturday, Jan 9, all day. Family calendar.']
    assert say((jan(5), jan(6))) == ['Take "Trip" off Tuesday, Jan 5, all day. Family calendar.']
    assert say((jan(5, 9), jan(5, 17))) == ['Take "Trip" off Tuesday, Jan 5, 9:00 AM to 5:00 PM. Family calendar.']
    assert say((jan(5, 22), jan(7, 6))) == [
        'Take "Trip" off Tuesday, Jan 5, 10:00 PM to Thursday, Jan 7, 6:00 AM. Family calendar.']
    # A copy that ends otherwise, and two that each run on past their day, have a line of their own with their end.
    both = say((jan(5), jan(10)), ev(jan(5), jan(6), "Trip", "gmail", "remove"))
    assert both[1:] == ['The event as it is now: "Trip", Tuesday, Jan 5 to Saturday, Jan 9, all day. Family calendar.',
                        'The event as it is now: "Trip", Tuesday, Jan 5, all day. Gmail calendar.']
    two = say((jan(5), jan(7)), (jan(12), jan(14)), dates="2027-01-05,2027-01-12")
    assert "Jan 5 to Wednesday, Jan 6" in two[1] and "Jan 12 to Wednesday, Jan 13" in two[2], two


def test_the_event_it_is_for_is_told_apart_by_its_calendar_and_place():
    jan = lambda d, h: datetime(2027, 1, d, h, tzinfo=HOME)   # noqa: E731
    off = change("family", "remove", "Dentist", dates="2027-01-05")

    def say(*bound):
        return site_change.said([off], list(bound), HOME, date(2027, 1, 2))
    here = ev(jan(5, 14), jan(5, 15), op="remove", place="Oak Street")
    assert say(here, {**ev(jan(5, 14), jan(5, 15), op="remove"), "calendar": "gmail"}) == [
        'Take "Dentist" off Tuesday, Jan 5, 2:00 to 3:00 PM. Family and Gmail calendars. It is at Oak Street.']
    lines = say(here, ev(jan(5, 14), jan(5, 15), op="remove", place="Elm Street"))
    assert [("Oak" in x, "Elm" in x) for x in lines] == [(False, False), (True, False), (False, True)], lines


def test_only_that_day_of_a_repeat_changes_is_said_whatever_he_called_it():
    at_ = lambda h: datetime(2027, 1, 5, h, tzinfo=HOME)   # noqa: E731
    rest = "Only that day; the rest of the repeat stays."
    for c in (change("family", "remove", "Swim", dates="2027-01-05"),
              change("family", "move", "Swim", dates="2027-01-05", start=at_(16).isoformat(), end=at_(17).isoformat())):
        for called, one_of in (("Swim", 0), ("Swim lesson at the pool", 1)):      # by its name, or in other words
            day = ev(at_(14), at_(15), title=called, op=c["op"], scope="occurrence")
            lines = site_change.said([c], [day], HOME, date(2027, 1, 2))
            assert len(lines) == one_of + 1 and [rest in x for x in lines] == [False] * one_of + [True], lines
            assert not any(rest in x for x in site_change.said([c], [{**day, "scope": "event"}], HOME, date(2027, 1, 2)))


def test_what_comes_off_and_what_cant_be_said_plainly():
    jan = lambda d, h: datetime(2027, 1, d, h, tzinfo=HOME)   # noqa: E731
    today = date(2026, 12, 30)
    off = change("family", "remove", "Swim", dates="2027-01-05,2027-01-12")
    each = [ev(jan(d, 17), jan(d, 18), "Swim", op="remove", scope="occurrence") for d in (5, 12)]
    assert site_change.said([off], each, HOME, today) == [
        'Take "Swim" off Tuesday, Jan 5, 2027 and Tuesday, Jan 12, 2027, 5:00 to 6:00 PM. Family calendar. '
        "Only those days; the rest of the repeat stays."]
    # No event found for it or for one of its days, or one whose end isn't known: he is not asked.
    for unknown in ([], each[:1], [{**each[0], "print": {}}], [{**each[0], "print": None}]):
        with pytest.raises(site_change.Unshown, match="event"):
            site_change.said([off], unknown, HOME, today)
    # A kind of change with no plain words, and a field its kind has no words for, are shown as they are written.
    runs = {**change("gmail", "remove_runs", "School run", dates="2027-01-05"), "days": "pickup:FR"}
    run = ev(jan(8, 15), jan(8, 16), "School run", "gmail", "remove")
    assert site_change.said([runs], [run], HOME, today) == [
        "As written: op remove_runs; title School run; calendar gmail; dates 2027-01-05; days pickup:FR.",
        'The event as it is now: "School run", Friday, Jan 8, 2027, 3:00 to 4:00 PM. Gmail calendar.']
    assert one({**off, "every": "2"}).endswith("As written: every 2.")


def ny(month, day, hour, minute=0, second=False, year=2027):
    """A home time; `second`: the second time that hour comes, on the night the clocks go back."""
    return datetime(year, month, day, hour, minute, tzinfo=HOME, fold=int(second))


def moved(start, end, *bound, title="Shift"):
    """What the card of a move says, for the day of its first event."""
    c = change("family", "move", title, dates=bound[0]["start"][:10], start=start.isoformat(), end=end.isoformat())
    return site_change.said([c], list(bound), HOME, date(2027, 1, 2))


def refused(changes, bound, why="event"):
    with pytest.raises(site_change.Unshown, match=why):
        site_change.said(changes, bound, HOME, date(2027, 1, 2))


def test_a_length_is_the_time_that_passes_on_both_clock_change_nights():
    spring, fall = ev(ny(3, 6, 23), ny(3, 7, 7), "Shift"), ev(ny(10, 30, 23), ny(10, 31, 7), "Shift")
    assert moved(ny(3, 13, 23), ny(3, 14, 7), spring)[0].endswith(" Seven hours, was eight hours.")
    assert moved(ny(3, 13, 23), ny(3, 14, 8), spring)[0].endswith(" Eight hours, as before.")
    assert moved(ny(11, 6, 23), ny(11, 7, 7), fall)[0].endswith(" Nine hours, was eight hours.")
    assert moved(ny(11, 6, 23), ny(11, 7, 6), fall)[0].endswith(" Eight hours, as before.")
    # Away from such a night: the old length is the one that passed.
    assert moved(ny(3, 20, 23), ny(3, 21, 6), ev(ny(3, 13, 23), ny(3, 14, 7), "Shift"))[0].endswith(" Seven hours, as before.")
    # The clock reads earlier at its end, and 45 minutes went by.
    nap = moved(ny(11, 7, 1, 30), ny(11, 7, 1, 15, second=True), ev(ny(11, 6, 13), ny(11, 6, 13, 45), "Shift"))
    assert nap[0].endswith(" 45 minutes, as before."), nap
    # One that ends before it starts is refused, timed or whole days, never read out.
    for start, end in ((ny(3, 5, 9), ny(3, 5, 8)), (date(2027, 3, 5), date(2027, 3, 3))):
        with pytest.raises(site_change.Unshown, match="time"):
            moved(start, end, spring)


def test_an_hour_that_comes_twice_says_which_one_it_is():
    first, second = ny(11, 7, 1, 30), ny(11, 7, 1, 30, second=True)
    hour = timedelta(hours=1)
    utc = lambda t: t.astimezone(timezone.utc)   # noqa: E731
    lines = moved(second, ny(11, 7, 2, 30), ev(first, second, "Shift"))
    assert lines == ['Move "Shift" on Sunday, Nov 7, from 1:30 AM EDT to 1:30 AM EST. Family calendar. One hour, as before.']
    add = lambda a: one(change("gmail", "add", "Feed", dates="", start=utc(a).isoformat(),   # noqa: E731
                               end=utc(a + hour).isoformat()))
    assert "1:30 AM EDT to " in add(first) and "1:30 AM EST to 2:30 AM." in add(second)
    assert "EDT" not in add(ny(11, 8, 1, 30)) and "1:30 to 2:30 AM." in add(ny(11, 8, 1, 30))
    both = one(change("gmail", "add", "Feed", dates="", start=ny(11, 7, 1).isoformat(), end=ny(11, 7, 1, 45).isoformat()))
    assert "1:00 AM EDT to 1:45 AM EDT." in both                 # nothing trimmed from a time with its zone
    # Nor are the two taken for one: an event and its copy an hour apart are two lines.
    off = change("family", "remove", "Feed", dates="2027-11-07")
    lines = site_change.said([off], [ev(first, first.replace(minute=45), "Feed", op="remove"),
                                     ev(second, second.replace(minute=45), "Feed", "gmail", "remove")], HOME, date(2027, 1, 2))
    assert len(lines) == 3 and "1:30 AM EDT" in lines[1] and "1:30 AM EST" in lines[2], lines


def test_a_repeat_over_midnight_says_when_it_ends_and_one_from_a_clock_change_night_is_refused():
    nights = {**SERIES, "start": ny(3, 6, 22).isoformat(), "end": ny(3, 7, 6).isoformat()}
    said = one(nights)                                           # no length: on one of the nights it is another
    assert "10:00 PM to 6:00 AM" in said and "It ends the next day." in said and "hours" not in said
    assert "It ends 2 days later." in one({**nights, "end": ny(3, 8, 6).isoformat()})
    for start, end in ((ny(3, 13, 22), ny(3, 14, 6)), (ny(11, 6, 22), ny(11, 7, 6)), (ny(11, 7, 1), ny(11, 7, 1, 30))):
        with pytest.raises(site_change.Unshown, match="time"):
            one({**SERIES, "start": start.isoformat(), "end": end.isoformat()})


def test_a_move_of_several_days_is_never_said_as_one_onto_one_date():
    days = [ny(11, d, 9) for d in (12, 19, 26)]
    c = change("family", "move", "PT", dates="2027-11-12,2027-11-19,2027-11-26", start=ny(11, 12, 13).isoformat(),
               end=ny(11, 12, 14).isoformat())
    refused([c], [ev(d, d + timedelta(hours=1), "PT") for d in days], "detail")


def test_two_events_are_never_said_as_one():
    a, b = ny(1, 5, 14), ny(1, 5, 15)
    off = change("family", "remove", "Swim", dates="2027-01-05")
    day = ev(a, b, "Swim lesson", op="remove")

    def say(*bound):
        return site_change.said([off], list(bound), HOME, date(2027, 1, 2))
    # An event and its copy are one line; two on one calendar he can't tell apart are refused.
    assert len(say(day, {**day, "calendar": "gmail"})) == 2
    refused([off], [day, dict(day)])
    refused([off], [{**day, "title": "Swim"}, {**day, "title": "Swim"}])
    # One day of a repeat beside an event of its own: each says its own, whichever was found first.
    rest = "Only that day; the rest of the repeat stays."
    for title in ("Swim", "Swim lesson"):
        once, one_of = {**day, "title": title}, {**day, "title": title, "calendar": "gmail", "scope": "occurrence"}
        for found in ((once, one_of), (one_of, once)):
            lines = say(*found)
            assert len(lines) == 3 and [("Gmail" in x, rest in x) for x in lines[1:]] == [
                (x is one_of, x is one_of) for x in found], lines
    # Two days, one of them of a repeat: not "the rest of the repeat stays" for both.
    two = [{**day, "title": "Swim"}, {**ev(ny(1, 12, 14), ny(1, 12, 15), "Swim", op="remove"), "scope": "occurrence"}]
    lines = site_change.said([{**off, "dates": "2027-01-05,2027-01-12"}], two, HOME, date(2027, 1, 2))
    assert [rest in x for x in lines] == [False, False, True] and "Only those days" not in " ".join(lines), lines


def test_each_move_and_removal_has_an_event_of_its_own_on_each_of_its_days():
    a = change("family", "remove", "Chess", dates="2027-01-05")
    b = change("family", "remove", "Swim", dates="2027-01-05")
    swims = [ev(ny(1, 5, h), ny(1, 5, h + 1), "Swim", op="remove") for h in (9, 14)]
    assert len(site_change.said([b], swims, HOME, date(2027, 1, 2))) == 3
    refused([a, b], swims)                                       # Swim's events are no events of Chess
    refused([a, b], [{**x, "change": 1} for x in swims])
    # As the App keeps them, each with the change it is for: named otherwise than he named it, and still sure.
    chess = ev(ny(1, 5, 17), ny(1, 5, 18), "Chess club", op="remove")
    assert len(site_change.said([a, b], [{**chess, "change": 0}] + [{**x, "change": 1} for x in swims], HOME,
                                date(2027, 1, 2))) == 5
    # One event over several days stands for each of them, and for no other.
    trip = ev(date(2027, 1, 5), date(2027, 1, 8), "Trip", op="remove")
    days = change("family", "remove", "Trip", dates="2027-01-05,2027-01-06,2027-01-07")
    assert "Jan 5 to Thursday, Jan 7, all day" in site_change.said([days], [trip], HOME, date(2027, 1, 2))[1]
    refused([{**days, "dates": days["dates"] + ",2027-01-08"}], [trip])


def test_the_end_of_a_repeat_is_refused_whether_or_not_its_series_was_found():
    end = change("family", "end_series", "Practice", dates="2027-01-05")
    series = {"calendar": "family", "series": "S1", "instance": "", "id": "S1", "title": "Practice", "start": "", "op": "end",
              "recurrence": "", "scope": "series", "change": 0}      # as calendar_change._plan_end keeps it: no hours
    for bound in ([], [series], [series, {**series, "series": "S2", "id": "S2"}]):
        refused([end], bound)


def test_two_moves_he_couldnt_pair_with_their_events_are_refused():
    pt = lambda h, m=0, title="PT": change("family", "move", title, dates="2027-01-05", start=ny(1, 5, h, m).isoformat(),   # noqa: E731
                                           end=ny(1, 5, h + 1, m).isoformat())
    for titles in (("PT", "PT"), ("PT", "Physio")):              # one name; or two, neither as the calendar has it
        found = [{**ev(ny(1, 5, h), ny(1, 5, h + 1), t if titles[0] == titles[1] else f"{t} visit"), "change": i}
                 for i, (h, t) in enumerate(zip((10, 13), titles))]
        refused([pt(15, title=titles[0]), pt(16, title=titles[1])], found)
    fine = site_change.said([pt(15), pt(16, title="Physio")], [ev(ny(1, 5, 10), ny(1, 5, 11), "PT"), ev(
        ny(1, 5, 13), ny(1, 5, 14), "Physio")], HOME, date(2027, 1, 2))
    assert "from 10:00 AM to 3:00 PM." in fine[0] and "from 1:00 to 4:00 PM." in fine[1] and len(fine) == 2, fine


@pytest.mark.parametrize("mark", ['"', "\u201c", "\u201d", "\u201e", "\u00ab", "\uff02", "\u202e", "\u200b", "\u200e", "\u00ad",
                                  "\x07", "\ufeff", "\u3164", "\u2800", "\ud800"])
def test_a_title_or_a_place_cant_read_as_more_of_the_card_or_pass_for_another(mark):
    trick = f"Lunch{mark} on Friday, 1:00 to 2:00 PM. Gmail calendar. Nothing else changes."
    a, b = ny(1, 5, 14), ny(1, 5, 15)
    off = change("family", "remove", trick, dates="2027-01-05")
    dentist = {**off, "title": "Dentist"}
    refused([off], [ev(a, b, trick, op="remove")], "mark")       # in the change's own line, in the event's, in a place
    refused([dentist], [ev(a, b, trick, op="remove")], "mark")
    refused([dentist], [ev(a, b, "Dentist", op="remove", place=f"Room 1{mark}")], "mark")
    refused([dentist], [ev(a, b, "Dentists", op="remove", place=f"Room 1{mark}")], "mark")
    for odd in ({"title": trick}, {"location": f"A{mark}B"}):
        with pytest.raises(site_change.Unshown, match="mark"):
            one({**DENTIST, **odd})


def test_a_title_keeps_its_own_characters_and_one_with_a_quote_mark_is_answered_in_discord(s):
    family = "\U0001f468\u200d\U0001f467"                          # the joiner inside an emoji is no hidden mark
    own = f"Caf\u00e9 \u2014 l'\u00e9t\u00e9 {family} \u2013 5' tall"
    s.types("add it", {**DENTIST, "title": own, "location": "A \u2014 B"})
    site = s.card()["site"]
    assert f'Add "{own}" on ' in site["strings"][0] and "At A \u2014 B." in site["strings"][0], site["strings"]
    assert s.taps()["status"] == "sending"
    s.turn(5)
    assert len(s.events(own)) == 1
    s.types("add it", {**LUNCH, "title": 'The "big" one'})
    only_in_discord(s, "mark")
    assert s.m.tap("Do it")["press"] == "ok"
    s.turn(5)
    assert len(s.events('The "big" one')) == 1


def test_two_events_of_one_calendar_he_cant_tell_apart_are_not_made_one_by_a_copy_beside_them():
    a, b = ny(1, 5, 14), ny(1, 5, 15)
    off = change("family", "remove", "Chess", dates="2027-01-05")
    two, copy = [ev(a, b, "Chess club", op="remove")] * 2, ev(a, b, "Chess club", "gmail", "remove")
    for bound in ([*two, copy], [copy, *two], [two[0], copy, two[1]]):
        refused([off], [dict(x) for x in bound])
        refused([{**off, "title": "Chess club"}], [dict(x) for x in bound])
    # Nor are an event and its copy one line when they aren't the same to the letter.
    for other in ({"title": "Chess  club"}, {"print": {**copy["print"], "location": "Hall"}}):
        lines = site_change.said([off], [two[0], {**copy, **other}], HOME, date(2027, 1, 2))
        assert len(lines) == 3 and "Family calendar." in lines[1] and "Gmail calendar." in lines[2], lines


def test_an_event_with_hours_stands_only_for_the_day_it_starts():
    off = change("family", "remove", "Shift", dates="2027-01-06")
    for end in (ny(1, 6, 7), ny(1, 6, 0)):                       # over the night, and up to midnight
        refused([off], [ev(ny(1, 5, 23), end, "Night shift", op="remove")])
        refused([{**off, "dates": "2027-01-05,2027-01-06"}], [ev(ny(1, 5, 23), end, "Night shift", op="remove")])
        assert len(site_change.said([{**off, "dates": "2027-01-05"}], [ev(ny(1, 5, 23), end, "Night shift", op="remove")],
                                    HOME, date(2027, 1, 2))) == 2


def test_a_repeat_that_ends_in_the_hour_that_comes_twice_isnt_said():
    late = {**SERIES, "start": ny(11, 6, 22).isoformat(), "end": ny(11, 7, 1, 30).isoformat(), "days": "SA"}
    with pytest.raises(site_change.Unshown, match="time"):
        one(late)
    assert "10:00 PM" in one({**late, "start": ny(11, 13, 22).isoformat(), "end": ny(11, 14, 1, 30).isoformat()})


def test_a_message_with_two_changes_gives_two_cards_each_with_its_own_tap(s):
    moves = [change("gmail", "add", "Lunch", dates="", start=at(12, day=d).isoformat(), end=at(13, day=d).isoformat())
             for d in (12, 13)]
    s.types("lunch at noon thursday and friday", *moves)
    sites = [c["site"] for _, c in sorted(s.m.link.cards.items()) if "site" in c]
    assert [x["strings"][0] for x in sites] == [
        f'Change your calendar? Add "Lunch" on {d}, 12:00 to 1:00 PM. Gmail calendar.'
        for d in ("Thursday, Nov 12", "Friday, Nov 13")], sites
    assert s.taps(site=sites[1])["status"] == "sending"
    s.turn(5)
    assert [e["start"]["dateTime"][:10] for e in s.events("Lunch")] == ["2026-11-13"]     # one tap, its own change only
    assert s.taps("not", site=sites[0])["status"] == "declined"
    s.turn(5)
    assert len(s.events("Lunch")) == 1


def test_a_card_whose_short_line_says_more_keeps_it_above_the_plain_words():
    """The same change on two dates in one change: one card, in Discord, with its short line first."""
    from harness.calendar_change import Preview
    c = change("gmail", "add", "Lunch", dates="", start=at(12).isoformat(), end=at(13).isoformat())
    lines = site_change.card_lines({"changes": [c]}, Preview([], dated=["a warning for one date"], whole=True), ["The short line."],
                                   HOME, at(9))
    assert lines == ["The short line.", 'Add "Lunch" on Wednesday, Nov 11, 12:00 to 1:00 PM. Gmail calendar.',
                     "Its copy on your other calendar and its block on your work calendar follow in a few minutes, "
                     "where there is one."]


def test_a_title_made_safe_for_the_chat_is_shown_to_him_as_it_is_too(s):
    s.types("add it", {**DENTIST, "title": "Lunch @home"})
    strings = s.card()["site"]["strings"]
    assert 'Add "Lunch @home" on Wednesday, Nov 11, 3:00 to 4:00 PM. Gmail calendar.' in strings[1:], strings


def test_a_field_his_site_cant_show_means_no_offer_there_and_the_card_in_discord_says_so(s, monkeypatch):
    with pytest.raises(site_change.Unshown):
        one({**SERIES, "colour": "red"})
    with pytest.raises(site_change.Unshown):
        one({**SERIES, "every": 2})           # nor a value that is no text
    for odd in ("2027-03-03T18:00:00-05:00", "20270303T230000Z", "2027-03-03 18:00"):   # nor an end date with a time in it
        with pytest.raises(site_change.Unshown):
            one({**SERIES, "until": odd})
    real = site_change._open

    def with_more(db, nonce, now):                               # the change as kept, with a made-up field in it
        a = real(db, nonce, now)
        if a is None:
            return None
        params = json.loads(a["params_json"])
        params["changes"][0]["colour"] = "red"
        return {**dict(a), "params_json": json.dumps(params)}
    monkeypatch.setattr(site_change, "_open", with_more)
    out = s.types("add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap", out
    db = s.m.c.ledger.db
    pid = db.execute("SELECT id FROM proposals ORDER BY rowid DESC").fetchone()[0]
    cards = s.m.link.cards
    newest = cards[max(cards)]
    assert "site" not in newest and not any("site" in c for c in cards.values())
    said = str(newest["text"]).replace("\\", "")
    assert ("On your site this card can't be answered: it has a detail your site can't show yet. Its buttons "
            "here in Discord work as ever.") in said, said
    assert "colour" not in said                                  # nothing of the change itself in that line
    nonce = db.execute("SELECT nonce FROM approvals WHERE proposal_id=?", (pid,)).fetchone()[0]
    assert s.m.c.site_taps.kinds["change"].find(nonce) is None   # and no tap on it is ever taken
    assert s.hands(s.tap(kind="change", id=nonce, answer="do", strings=["x"]))["status"] == "nothing"
    s.turn(5)
    assert not s.events()


def test_the_hold_carries_its_time_runs_out_and_is_given_back_when_the_press_fails(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, kind, ledger = s.card()["site"], s.m.c.site_taps.kinds["change"], s.m.c.ledger
    key = f"site_change_held:{nonce_of(site)}"
    first = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))
    with ledger.tx() as db:
        assert kind.claim(first, db).startswith(site_change.LINE + 'Add "Dentist" on ')
    at_, who = ledger.get_meta(key).split(" ", 1)
    assert datetime.fromisoformat(at_) == ledger.now() and who == f"{first.device}:{first.nonce}"

    def fails(p):
        assert "signed" not in p                                 # nothing in a press says it is signed
        raise RuntimeError("stopped")
    press, kind.press = kind.press, fails
    with pytest.raises(RuntimeError):
        kind.act(first, lambda: "")
    assert ledger.get_meta(key) is None                          # given back whatever happened
    kind.press = press
    # A hold nobody gave back is no hold once it has run out: the card in Discord works again, and a new tap.
    old = (ledger.now() - site_change.HOLD - timedelta(seconds=1)).isoformat()
    ledger.set_meta(key, f"{old} {first.device}:{first.nonce}")
    assert site_change.refusal(ledger, {"custom_id": f"k:a:{nonce_of(site)}", "app": "discord"}) == ""
    second = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"], nonce="78" * 16))
    with ledger.tx() as db:
        assert kind.claim(second, db).startswith(site_change.LINE)
    third = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"], nonce="79" * 16))
    with ledger.tx() as db:
        assert kind.claim(third, db) == site_taps.Word("sending")                     # one fresh hold, one holder


def test_a_second_tap_hears_what_came_of_the_first_or_that_the_card_is_open_again(s, monkeypatch):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, taps = s.card()["site"], s.m.c.site_taps
    kind, real, two = taps.kinds["change"], taps.kinds["change"].press, []

    def press(data):                                             # the second tap comes while the first is looked at
        if not two:
            two.append(s.taps(site=site, nonce="77" * 16))
            two.append(s.last)
            return ("refused", "I couldn't look just now")
        return real(data)
    monkeypatch.setattr(kind, "press", press)
    first = s.taps(site=site, nonce="66" * 16)
    assert first["status"] == "refused" and first["him"].endswith("I couldn't look just now. The card is still open."), first
    assert two[0]["status"] == "sending"
    out = s.hands(copy=two[1])                                   # asked again: nothing came of it, and it is open
    assert (out["status"], out["him"]) == ("refused", f"{site_change.NOT_FIRST} The card is still open.")
    assert s.taps(site=site, nonce="88" * 16)["status"] == "sending"
    s.turn(5)
    assert len(s.events()) == 1


@pytest.mark.parametrize("state,word", [("approved", "sending"), ("auto_approved", "sending"), ("executing", "sending"),
                                        ("failed", "error"), ("refused", "error"), ("expired", "error"),
                                        ("cancelled", "error"), ("executed", "error"), ("superseded", "error")])
def test_a_finished_request_with_no_write_of_its_own_isnt_said_to_be_on_its_way(s, state, word):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, db = s.card()["site"], s.m.c.ledger.db
    assert s.taps()["status"] == "sending"
    db.execute("UPDATE proposals SET state=? WHERE id=(SELECT proposal_id FROM approvals WHERE nonce=?)", (state, nonce_of(site)))
    db.execute("DELETE FROM calendar_changes")
    kind = s.m.c.site_taps.kinds["change"]
    assert kind._outcome(kind._row(nonce_of(site))).word == word


def test_a_yes_an_earlier_write_took_the_place_of_points_to_discord_and_not_under_his_message(s, monkeypatch):
    from test_site_end import done, ends
    done(s, LUNCH)
    cc, led = s.m.c.calendar_change, s.m.c.ledger
    old = led.db.execute("SELECT proposal_id FROM calendar_changes").fetchone()[0]
    with led.tx() as db:
        db.execute("UPDATE calendar_changes SET state='lapsed'")
    s.types("add the dentist 3 to 4 today", DENTIST)
    id = nonce_of(s.card()["site"])
    with monkeypatch.context() as mp:
        mp.setattr(cc, "_approved", lambda: [])                  # his yes is in, and its run hasn't begun
        assert s.taps()["status"] == "sending"
    new = led.db.execute("SELECT proposal_id FROM approvals WHERE nonce=?", (id,)).fetchone()[0]
    monkeypatch.setattr(cc, "family_members", lambda pid: [old, new])
    cc._done_after_all(old, {"parts": []}, [])                   # the earlier one is on the calendar after all
    s.turn(5)
    s.m.c.outbox.flush()
    kind = s.m.c.site_taps.kinds["change"]
    out = kind._outcome(kind._row(id))
    assert not ends(s, id) and not s.events()                   # nothing is said under that card, and it never ran
    assert (out.word, out.him) == ("error", site_change.ENDED) and "under your message" not in out.him and "Discord" in out.him
    assert "its place" not in out.him        # it may as well have been as he asked already


DISCORD_ONLY = "On your site this card can't be answered: it has {}. Its buttons here in Discord work as ever."


def only_in_discord(s, key):
    cards = s.m.link.cards
    text = str(cards[max(cards)]["text"]).replace("\\", "")
    assert "site" not in cards[max(cards)] and DISCORD_ONLY.format(site_change.WHY[key]) in text, text
    return text


def test_a_series_is_answered_in_discord_only_with_every_field_in_its_words(s):
    away = timezone(timedelta(hours=1))
    series = {**SERIES, "calendar": "gmail", "location": "", "start": at(17).astimezone(away).isoformat(),
              "end": at(18).astimezone(away).isoformat(), "days": ("MO", "TU", "WE", "TH", "FR", "SA", "SU")[at(17).weekday()]}
    out = s.types("swim every other week at 5", series)
    assert out["status"] == "waiting for his tap", out
    text = only_in_discord(s, "wide")
    assert 'Add "Swim" every 2 weeks on Wednesday, 5:00 to 6:00 PM, from Wednesday, Nov 11 on, with no end date.' in text, text
    assert f"Its start was written as Nov 11, {at(17).astimezone(away):%H:%M} UTC+0100" in text, text


# -- an event with other people in it, and a card too long for his site --------------------------------------------


def invites(s, path, to="friend@example.com"):
    s.m.icloud.human_edit(path, "SUMMARY:", f"ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:{to}\r\nSUMMARY:")


@pytest.mark.parametrize("op", ["remove", "move"])
def test_a_family_event_with_other_people_in_it_has_no_button_on_his_site_and_says_why(s, op):
    from test_plain_commands import FAMILY_PATH
    path = FAMILY_PATH + "school-1111.ics"
    invites(s, path)
    c = change("family", op, "School Day", **({} if op == "remove" else {
        "start": at(10).isoformat(), "end": at(11).isoformat()}))
    out = s.types("change the school day", c)
    assert out["status"] == "waiting for his tap", out
    newest = s.m.link.cards[max(s.m.link.cards)]
    text = str(newest["text"]).replace("\\", "")
    assert "site" not in newest and text.rstrip().endswith(site_change.GUESTS), text
    assert "Other people are invited to this one. I can help you write to them." == site_change.GUESTS
    assert [b["label"] for r in newest["rows"] for b in r["components"]][:2] == ["Do it", "Not now"]    # Discord as it was
    assert "On your site this card can't be answered" not in text


def test_people_on_the_family_copy_of_an_event_keep_the_button_off_his_site_too(s):
    invites(s, s.m.copy_path)
    s.types("PT moved to 11:30 today", PT)
    newest = s.m.link.cards[max(s.m.link.cards)]
    assert "site" not in newest and str(newest["text"]).replace("\\", "").rstrip().endswith(site_change.GUESTS), newest


def test_people_invited_after_the_card_stop_the_write_and_he_is_told_why(s):
    from test_plain_commands import FAMILY_PATH
    path = FAMILY_PATH + "school-1111.ics"
    s.types("no school day today", change("family", "remove", "School Day"))
    old = s.card()["site"]
    invites(s, path)
    s.taps(site=old)
    s.turn(5)
    s.m.c.outbox.flush()
    assert path in s.m.icloud.events and "ATTENDEE" in s.m.icloud.events[path][1]
    newest = s.m.link.cards[max(s.m.link.cards)]
    assert "site" not in newest and "Nothing changed." in newest["text"] and "it has invitees" in newest["text"], newest


@pytest.mark.parametrize("edit", ["remove_days", "move_one", "move_day", "end_from"])
def test_every_family_write_reads_for_people_in_the_very_event_it_is_about_to_change(edit):
    from harness import ics_edit
    ics = ("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:u1\r\nDTSTART:20270105T150000Z\r\nDTEND:20270105T160000Z\r\n"
           "ATTENDEE:mailto:friend@example.com\r\nSUMMARY:Swim\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
    a, b, now = datetime(2027, 1, 5, 16, tzinfo=HOME), datetime(2027, 1, 5, 17, tzinfo=HOME), datetime(2027, 1, 2, tzinfo=HOME)
    args = {"remove_days": (["20270105T150000Z"], TZ, now), "move_one": (a, b, TZ, now),
            "move_day": ("20270105T150000Z", a, b, TZ, now), "end_from": (date(2027, 1, 5), TZ, now)}[edit]
    with pytest.raises(ics_edit.Cant, match="invitees"):
        getattr(ics_edit, edit)(ics, *args)


def test_a_card_too_long_for_the_link_says_so_and_has_no_button_on_his_site(s):
    from test_plain_commands import FAMILY_PATH
    s.m.icloud.human_edit(FAMILY_PATH + "school-1111.ics", "SUMMARY:School Day", "LOCATION:" + "Oak Street " * 60 + "\r\nSUMMARY:School Day")
    out = s.types("no school day today", change("family", "remove", "School Day"))
    assert out["status"] == "waiting for his tap", out
    only_in_discord(s, "long")


def test_what_fits_a_card_on_his_site_is_what_the_link_takes():
    rule = (Path(__file__).parents[1] / "surface/shared/talk.ts").read_text(encoding="utf-8")
    offer = rule[rule.index("export function offerOf("):]
    assert int(re.search(r"strings\.length > (\d+)", offer)[1]) == site_change.LINES_MAX
    assert int(re.search(r"x\.length > 0 && x\.length <= (\d+)", offer)[1]) == site_change.LINE_MAX
    fits = [["x" * site_change.LINE_MAX] * site_change.LINES_MAX, ["\U0001f3ca" * (site_change.LINE_MAX // 2)]]
    assert [site_change._fits(x) for x in fits] == fits
    for more in (["x"] * (site_change.LINES_MAX + 1), ["x" * (site_change.LINE_MAX + 1)],
                 ["\U0001f3ca" * (site_change.LINE_MAX // 2 + 1)]):                       # counted as the link counts
        with pytest.raises(site_change.Unshown):
            site_change._fits(more)


# -- one day, one change, and nothing written that the card didn't say --------------------------------------------
PT = {**change("gmail", "move", "PT", start=at(11, 30).isoformat(), end=at(12, 30).isoformat())}


def test_both_copies_of_an_event_are_in_its_line_and_go_with_one_tap(s):
    s.types("PT moved to 11:30 today", PT)
    strings = s.card()["site"]["strings"]
    assert strings[0] == ('Change your calendar? Move "PT" on Wednesday, Nov 11 to 11:30 AM. Gmail calendar. One hour.')
    # The titles there are others, so the event it means has its line, and so has the copy that goes along.
    assert strings[1] == 'The event as it is now: "PT \u2014 Example Clinic", Wednesday, Nov 11, 12:00 to 1:00 PM. Gmail calendar.'
    assert strings[2].startswith("The event as it is now: ") and strings[2].endswith("12:00 to 1:00 PM. Family calendar."), strings
    assert "Its block on your work calendar follows in a few minutes, where there is one." in strings
    assert s.taps()["status"] == "sending"
    s.turn(5)
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30")


def test_a_copy_the_card_doesnt_name_takes_the_button_away(s, monkeypatch):
    """The plan has a write on Family that no bound event stands for, so no line says it."""
    from harness.calendar_change import CalendarChange
    real = CalendarChange._bound_of
    monkeypatch.setattr(CalendarChange, "_bound_of", lambda self, f, *a, **k: [
        b for b in real(self, f, *a, **k) if b["calendar"] != "family"])
    s.types("PT moved to 11:30 today", PT)
    only_in_discord(s, "copy")


@pytest.mark.parametrize("spoil", [
    lambda w: w.update(colour="red"),                            # a field of a write no line says
    lambda w: w.update(fn="gmail_paint"),                        # a write of a kind not known here
    lambda w: w.update(end=at(13).isoformat()),                  # another end than the line's
    lambda w: w["found"].append(["gmail", "another", "another"]),
])
def test_a_planned_write_the_lines_dont_say_takes_the_button_away(s, monkeypatch, spoil):
    real = site_change.plan_of

    def more(parts):
        plan = real(parts)
        for w in plan[:1]:
            spoil(w)
        return plan
    monkeypatch.setattr(site_change, "plan_of", more)
    s.types("PT moved to 11:30 today", PT)
    only_in_discord(s, "copy")


def test_a_card_with_no_plan_kept_has_no_button_and_a_changed_plan_takes_no_tap(s):
    s.types("PT moved to 11:30 today", PT)
    site, ledger = s.card()["site"], s.m.c.ledger
    key = "calendar_change_bound:" + ledger.db.execute("SELECT id FROM proposals ORDER BY rowid DESC").fetchone()[0]
    kept = json.loads(ledger.get_meta(key))
    ledger.set_meta(key, json.dumps({**kept, "plan": kept["plan"][:1]}))           # not what his device signed
    assert s.taps()["status"] == "nothing"
    ledger.set_meta(key, json.dumps({**kept, "bound": [{**b, "etag": "newer"} for b in kept["bound"]]}))
    assert s.taps()["status"] == "nothing"
    kept.pop("plan")
    with pytest.raises(site_change.Unshown):
        site_change._covered(PT, kept, HOME)
    s.turn(5)
    assert not [x for x in s.m.gmail.log if x[0] == "change"]


def test_a_plan_an_hour_off_on_the_night_the_clocks_change_is_not_the_change_he_reads():
    def kept(start):
        bound = {"calendar": "gmail", "series": "a", "instance": "a", "scope": "event"}
        return {"bound": [bound], "plan": [{"fn": "gmail_move", "found": [["gmail", "a", "a"]], "start": start,
                                            "end": "2026-11-01T03:00:00-05:00"}]}
    first, second = "2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00"
    c = change("gmail", "move", "PT", dates="2026-11-01", start=first, end="2026-11-01T03:00:00-05:00")
    site_change._covered(c, kept(first), HOME)
    site_change._covered(c, kept("2026-11-01T05:30:00+00:00"), HOME)
    with pytest.raises(site_change.Unshown) as e:
        site_change._covered(c, kept(second), HOME)
    assert site_change._why(e.value) == "copy"


def test_a_taps_line_names_two_events_whole_when_shortened_they_would_read_the_same():
    day = {"calendar": "gmail", "scope": "event", "op": "remove", "start": "2026-11-12T09:00:00-05:00",
           "print": {"start": "2026-11-12T09:00:00-05:00", "end": "2026-11-12T10:00:00-05:00"}}
    bound = [{**day, "title": "x" * 90 + end, "series": end, "instance": end} for end in ("one", "two")]
    text = site_change._named(lambda cs, bs: site_change.said(cs, bs, HOME, datetime(2026, 11, 10).date()),
                              [change("gmail", "remove", "x", dates="2026-11-12")], bound)
    assert "xone" in text and "xtwo" in text


def test_a_write_the_signed_plan_doesnt_have_is_not_made_at_the_run(s, monkeypatch):
    s.types("PT moved to 11:30 today", PT)
    real = site_change.plan_of
    monkeypatch.setattr(site_change, "plan_of", lambda parts: real(parts) + [{"fn": "gmail_add", "c": {}, "found": []}])
    assert s.taps()["status"] == "sending"
    s.turn(5)
    assert not [x for x in s.m.gmail.log if x[0] == "change"]
    assert s.hands(copy=s.last)["status"] == "error"


@pytest.mark.parametrize("other", [lambda plan: plan[1:], lambda plan: plan[:-1], lambda plan: plan + plan[:1], lambda plan: []],
                         ids=["one short", "another short", "one twice", "none"])
def test_a_run_that_would_do_less_or_more_often_than_he_signed_does_nothing(s, monkeypatch, other):
    s.types("PT moved to 11:30 today", PT)
    real = site_change.plan_of
    monkeypatch.setattr(site_change, "plan_of", lambda parts: other(real(parts)))
    assert s.taps()["status"] == "sending"
    s.turn(5)
    assert not [x for x in s.m.gmail.log if x[0] == "change"]
    assert s.hands(copy=s.last)["status"] == "error"


def test_a_run_may_only_do_less_for_what_is_already_so_or_an_ended_copy():
    from types import SimpleNamespace as Of
    a, b = (["gmail", "g", "g"], ["family", "f", "f"])
    step = lambda spec: Of(spec=spec)   # noqa: E731
    found = lambda x: {"calendar": x[0], "series": x[1], "instance": x[2]}   # noqa: E731
    offs = [{"fn": "gmail_remove", "found": [a]}, {"fn": "family_remove_one", "found": [b]}]
    run = [Of(steps=[step({"fn": "gmail_remove", "found": [found(a)]})], already="", bound=[found(a)], change={})]
    less = lambda kept, parts, skipped=False: site_change.unlike({"plan": offs, "bound": [], **kept}, parts, skipped)   # noqa: E731
    assert less({}, run) and not less({}, run, True)
    assert not less({"bound": [{**found(b), "ended": {"key": "k"}}]}, run)
    assert less({"bound": [found(b)]}, run)
    assert not less({}, run + [Of(steps=[], already="Already there", bound=[found(b)], change={})])
    add = {"plan": [{"fn": "gmail_add", "c": LUNCH, "found": []}]}
    there = lambda c: [Of(steps=[], already="Already there", bound=[], change={**c, "anyway": True})]   # noqa: E731
    assert not less(add, there(LUNCH)) and less(add, there(DENTIST)) and less(add, [])


def test_a_write_that_names_no_event_is_never_covered_by_the_lines():
    bound = [{**ev(at(14), at(15), op="remove"), "series": "s", "instance": "i"}]
    off = change("family", "remove", "Dentist", dates="2026-11-11")
    w = {"fn": "family_remove_one", "found": [["family", "s", "i"]]}
    site_change._covered(off, {"bound": bound, "plan": [w]}, HOME)
    for plan in ([w, {**w, "found": []}], [], [{**w, "found": []}]):
        with pytest.raises(site_change.Unshown, match="copy"):
            site_change._covered(off, {"bound": bound, "plan": plan}, HOME)


@pytest.mark.parametrize("order", [(DENTIST, LUNCH), (LUNCH, DENTIST)], ids=["first", "last"])
def test_two_cards_of_one_message_each_give_their_own_reason(s, order):
    from test_site_press import like_it
    like_it(s.m, "Dentist", at(15).isoformat(), at(16).isoformat(), "dentist-own")
    s.types("the dentist 3 to 4 today, and lunch", *order)
    texts = [str(c["text"]) for c in s.m.link.cards.values()]
    one, two = (next(t for t in texts if f'Add "{k}"' in t) for k in ("Dentist", "Lunch"))
    assert "already at that time" in one and "already at that time" not in two and "typed this on your site" in two, texts


def test_why_one_card_of_a_message_waits_is_never_said_of_the_other(s, monkeypatch):
    from dataclasses import replace
    cc = s.m.c.calendar_change
    def own(real):
        def read(*a, **kw):
            got = real(*a, **kw)
            dentist = any("Dentist" in json.dumps(x, default=str) for x in a if isinstance(x, dict) and "changes" in x)
            return got and replace(got, held=["the dentist's own reason."] if dentist else [])
        return read
    for name in ("preview", "preview_quiet"):
        monkeypatch.setattr(cc, name, own(getattr(cc, name)))
    s.types("the dentist 3 to 4 today, and lunch", DENTIST, LUNCH)
    texts = [str(c["text"]) for c in s.m.link.cards.values()]
    one, two = (next(t for t in texts if f'Add "{k}"' in t) for k in ("Dentist", "Lunch"))
    assert "the dentist's own reason" in one and "the dentist's own reason" not in two, texts


def test_a_day_of_a_repeat_is_bound_to_its_series_and_its_original_start():
    day = {**ev(at(14), at(15), scope="occurrence"), "series": "s1", "instance": "20261111T190000Z",
           "recurrence": "20261111T190000Z"}
    c = {"op": "move", "dates": "2026-11-11"}
    site_change._one_day([c], [day])
    for changes, bound in [([c], [{**day, "scope": "series"}]), ([c], [{**day, "scope": ""}]), ([c, c], [day]),
                           ([{**c, "dates": "2026-11-11,2026-11-12"}], [day]), ([{**c, "op": "end_series"}], [day]),
                           ([{**c, "op": "add_series"}], []), ([{**c, "op": "rule"}], []), ([], [])]:
        with pytest.raises(site_change.Unshown) as e:
            site_change._one_day(changes, bound)
        assert site_change._why(e.value) == "wide"
    for k in ("series", "recurrence"):
        with pytest.raises(site_change.Unshown):
            site_change._one_day([c], [{**day, k: ""}])
    kept = {"bound": [day], "plan": []}
    assert site_change._mark([c], kept) != site_change._mark([c], {**kept, "bound": [{**day, "recurrence": "20261112T190000Z"}]})


# -- a lost answer -------------------------------------------------------------------------------------------------
def test_a_write_that_worked_with_its_answer_lost_is_told_to_the_same_tap_after_6_minutes_and_not_written_again(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, gmail = s.card()["site"], s.m.gmail
    real, reads = gmail.insert, []

    def lost(address, event):
        real(address, event)
        gmail.insert = real
        gmail.look, reads[:] = (lambda *a: ("unknown", None)), ["down"]          # and it can't be read just now
        return caldav.Outcome("unknown")
    gmail.insert = lost
    look = gmail.look
    proof = s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"])
    s.hands(proof)
    s.turn(5)
    assert reads and s.hands(copy=s.last)["status"] == "sending"                 # still checking: not done, not failed
    gmail.look = look
    for _ in range(4):
        s.turn(90)                                                               # 6 minutes on: found by reading
    assert s.hands(copy=s.last)["status"] == "done"
    assert s.hands(proof)["status"] == "done"                                    # the same tap, sent again
    late = s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"], ago=400)
    assert s.hands(late)["status"] == "done"                                     # another old one, on that card
    s.turn(5)
    assert len(s.events()) == 1 and len([x for x in gmail.log if x[0] == "insert"]) == 1


def test_age_stops_only_a_first_write_and_other_devices_or_lines_are_told_nothing_of_it(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    old = dict(kind="change", id=site["id"], answer="do", strings=site["strings"], ago=400)
    out = s.hands(s.tap(**old))
    assert out["status"] == "refused" and out["him"] == site_taps.NOT_NOW, out
    assert s.taps()["status"] == "sending"
    s.turn(5)
    assert s.hands(s.tap(**old))["status"] == "done"
    assert s.hands(s.tap(**old, added=False))["status"] == "refused"
    assert s.hands(s.tap(**old, dev=Device(0xBAD)))["status"] == "refused"
    assert s.hands(s.tap(**{**old, "strings": ["x"]}))["status"] == "refused"
    assert s.hands(s.tap(**{**old, "id": nonce_of(site)}))["status"] == "refused"
    assert len(s.events()) == 1
    s.types("add lunch 12 to 1 today", LUNCH)
    assert s.m.tap("Not now")["press"] == "ok"
    assert s.taps()["status"] == "declined"                                      # answered in Discord: it says so
    assert not s.events("Lunch")


def test_a_repeat_with_an_end_date_is_answered_in_discord_only(s):
    series = {**SERIES, "calendar": "gmail", "location": "", "until": "2027-03-03",
              "days": ("MO", "TU", "WE", "TH", "FR", "SA", "SU")[at(17).weekday()]}
    assert s.types("swim every other week at 5 until march 3", series)["status"] == "waiting for his tap"
    cards = s.m.link.cards
    assert not any("site" in c for c in cards.values())
    only_in_discord(s, "detail")


@pytest.mark.parametrize("adds", [
    (("Feed", "03-13T02:30-05:00", "03-13T02:45-05:00"), ("Feed", "03-14T02:30-05:00", "03-14T02:45-05:00")),
    (("Feed", "03-13T02:30-05:00", "03-13T02:45-05:00"), ("Walk", "03-14T02:30-05:00", "03-14T02:45-05:00")),
    (("Shift", "03-12T20:00-05:00", "03-13T02:30-05:00"), ("Shift", "03-13T20:00-05:00", "03-14T02:30-05:00")),
    (("Feed", "11-06T01:30-04:00", "11-06T01:45-04:00"), ("Feed", "11-07T01:30-04:00", "11-07T01:45-04:00")),
], ids=["a time that isn't there", "two titles", "a shift that ends then", "a time that comes twice"])
def test_a_part_that_wont_be_written_is_said_by_itself_and_holds_no_other_back(s, adds):
    s.types("add it both nights", *[
        change("gmail", "add", title, dates="", start=f"2027-{a[:11]}:00{a[11:]}",
               end=f"2027-{b[:11]}:00{b[11:]}") for title, a, b in adds])
    signed = [c["site"]["strings"] for c in s.m.link.cards.values() if "site" in c]
    assert len(signed) == 1 and f'Add "{adds[0][0]}"' in signed[0][0], signed
    assert "not changed" not in str(signed), signed
    texts = [str(c["text"]) for c in s.m.link.cards.values()]
    said = [t for t in texts if "Nothing changed" in t]
    assert len(said) == 1 and "3:30" not in said[0], texts


def test_the_same_add_twice_in_one_request_is_refused():
    with pytest.raises(site_change.Unshown):
        site_change.said([DENTIST, DENTIST], [], HOME, at(9).date())


def test_an_add_already_there_has_no_button_on_his_site_and_the_new_one_beside_it_has(s):
    s.types("the dentist 3 to 4 today", DENTIST)
    s.taps()
    s.turn(5)
    before = set(s.m.link.cards)
    s.types("the dentist 3 to 4 today, and lunch", DENTIST, {**DENTIST, "title": "Lunch"})
    new = [s.m.link.cards[k] for k in set(s.m.link.cards) - before]
    strings = [c["site"]["strings"] for c in new if "site" in c]
    assert len(strings) == 1 and 'Add "Lunch"' in strings[0][0] and "Dentist" not in str(strings), strings


def test_a_move_on_its_own_day_never_says_from_a_day_to_the_same_day():
    c = {**DENTIST, "op": "move", "title": "pt", "dates": "2026-11-11"}
    lines = site_change.said([c], [ev(at(10), at(11), "PT", "gmail")], HOME, at(9).date())
    assert lines[0].startswith('Move "pt" on Wednesday, Nov 11 to 3:00 PM.') and '"PT"' in lines[1], lines


def test_a_repeat_whose_first_day_at_home_is_another_weekday_is_refused(s):
    # Wednesday 9:00 PM at home, written as Thursday 2:00 in another zone, for Thursdays.
    late = {**SERIES, "calendar": "gmail", "location": "", "every": "", "days": "TH",
            "start": "2026-11-12T02:00:00+00:00", "end": "2026-11-12T03:00:00+00:00"}
    assert s.types("swim every thursday at 9 pm", late)["status"] != "waiting for his tap"
    assert not any("site" in c for c in s.m.link.cards.values())


def test_found_waits_while_the_taps_own_act_is_still_running(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, kind, seen = s.card()["site"], s.m.c.site_taps.kinds["change"], []
    tap = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))
    with s.m.c.ledger.tx() as db:
        kind.claim(tap, db)
    press = kind.press

    def meanwhile(p):
        with pytest.raises(RuntimeError):
            kind.found(tap)                                      # asked while the press runs: no answer yet
        seen.append(s.m.c.ledger.get_meta(f"site_change_held:{nonce_of(site)}"))
        return press(p)
    kind.press = meanwhile
    assert kind.act(tap, lambda: "") == site_taps.Word("sending") and seen[0] is not None     # still held meanwhile
    assert kind.found(tap) == site_taps.Word("sending")


def test_the_cards_line_is_only_the_apps_own_words_whatever_the_exception_carries(s, monkeypatch):
    """What an exception says never reaches a card: the line is picked from a fixed set by a key, and anything else
    it carries (a token, a path, his words) gets the plainest of them."""
    odd = "token=made-up-0123456789 C:/somewhere/else <@123456789012345678>"
    fixed = {site_change.unshown_line(k) for k in site_change.WHY}
    assert len(fixed) == len(site_change.WHY)
    for carried in [(odd,), (), (None,), (["time"],), (ValueError(odd),), ("time", odd)]:
        line = site_change.unshown_line(site_change._why(site_change.Unshown(*carried)))
        assert line in fixed and "made-up" not in line and "somewhere" not in line, line

    def refuses(*_a, **_k):
        raise site_change.Unshown(odd)
    monkeypatch.setattr(site_change, "_exact", refuses)
    out = s.types("add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap", out
    cards = s.m.link.cards
    newest = cards[max(cards)]
    said = str(newest["text"]).replace("\\", "")
    assert "site" not in newest and "On your site this card can't be answered" in said
    assert not any(part in said for part in ("made-up", "0123456789", "somewhere", "123456789012345678")), said
