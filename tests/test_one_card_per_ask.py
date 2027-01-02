"""0.24.7: one card per ask, and short cards.

He asked in one message to move a 12-Friday repeating event to a 1:15 start, and got 12 cards, each
a paragraph with several warning lines, then 12 "Approved, doing it now" notices and 12 receipts. Now
the same change to several dates (a series's days, "every Friday", a list of dates) is one card with
one Approve and one Decline, one notice, and one receipt with one Undo, plus one line naming any date
that failed. Every change card is the change in one line plus at most one warning line. All names and
ids invented.
"""
import json
from datetime import datetime, timedelta

import pytest

from harness import caldav, calendar_change, effects, render
from harness.calendar_change import ask_groups, dates_words
from test_discord_keeper import OWNER
from test_plain_commands import (DROP_OFF, GMAIL, MOVE_PT, NY, PT_ID, TZ, Morning, ask, change,
                                 plain_prompt)  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

TITLE = "Computer Lab elective"
SERIES = "lab0series"
# Twelve Fridays from the rig's Wednesday Nov 11, 2026: Nov 13 to Jan 29.
FRIDAYS = [(datetime(2026, 11, 13) + timedelta(weeks=n)).date() for n in range(12)]


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _at(day, hour, minute=0):
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=NY)


def _lab(m, days=FRIDAYS):
    """A weekly elective on his Gmail calendar, 1:00 to 2:30 on Fridays since the week before, each day of it
    listed."""
    first = days[0] - timedelta(weeks=1)
    m.gmail.events[SERIES] = {"id": SERIES, "summary": TITLE, "status": "confirmed", "etag": '"s"',
                              "organizer": {"email": GMAIL, "self": True}, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=FR"],
                              "start": {"dateTime": _at(first, 13).isoformat(), "timeZone": TZ},
                              "end": {"dateTime": _at(first, 14, 30).isoformat(), "timeZone": TZ}}
    ids = []
    for day in days:
        uid = f"{SERIES}_{day:%Y%m%d}T180000Z"
        m.gmail.events[uid] = {"id": uid, "recurringEventId": SERIES, "summary": TITLE, "status": "confirmed",
                               "etag": f'"{day:%m%d}"', "organizer": {"email": GMAIL, "self": True},
                               "originalStartTime": {"dateTime": _at(day, 13).isoformat()},
                               "start": {"dateTime": _at(day, 13).isoformat(), "timeZone": TZ},
                               "end": {"dateTime": _at(day, 14, 30).isoformat(), "timeZone": TZ}}
        ids.append(uid)
    return ids


def _moves(days):
    return [change("gmail", "move", TITLE, dates=d.isoformat(), start=_at(d, 13, 15).isoformat(),
                   end=_at(d, 15).isoformat()) for d in days]


def _starts(m, ids):
    return [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids]


def _approve_cards(m):
    return [cid for cid in m.link.cards
            if any(c["label"] == "Approve" for r in m.link.cards[cid]["rows"] for c in r["components"])]


def _handed_over_late(m, text, changes):
    """His message, handed over ten minutes on: a flag that needs his tap, so it comes on a card (the
    path that once split a message into a card per change)."""
    mid = m.he_says(text, ago=10 * 60)
    m.claude.script = [ask(*changes)]
    return m.handover(paired=OWNER, message=mid)


def _short(text):
    """The change on one line (every date on it), at most one warning line, and his words on their own line."""
    lines = [x for x in text.splitlines() if not x.startswith("You said: ")]
    return len(lines) <= 2 and all(len(render.plain(x)) <= max(render.CARD_LINE_MAX, render.CARD_WARN_MAX)
                                   for x in lines)


ALL_FRIDAYS = "Fri Nov 13, 20, 27; Dec 4, 11, 18, 25; Jan 1, 8, 15, 22, 29"
LONGER = " (1 hour 45 minutes long instead of 1 hour 30 minutes)"          # round 2: a changed length is shown


# -- what makes one set ------------------------------------------------------------------------------

def test_the_same_change_to_several_dates_is_one_set_and_different_changes_are_not():
    moves = _moves(FRIDAYS)
    assert ask_groups(moves) == [list(range(12))]
    assert ask_groups([MOVE_PT, DROP_OFF]) == [[0], [1]]
    other_time = change("gmail", "move", TITLE, dates="2026-11-13", start=_at(FRIDAYS[0], 9).isoformat(),
                        end=_at(FRIDAYS[0], 10).isoformat())
    assert ask_groups(moves[:2] + [other_time]) == [[0, 1], [2]]
    # Round 1: every other field he approves must be equal: a title written another way, or another place, is
    # another change, never folded in under the first one's words.
    shouty = dict(moves[1], title="computer  LAB elective")
    assert ask_groups([moves[0], shouty]) == [[0], [1]]
    elsewhere = dict(moves[1], location="Room 12")
    assert ask_groups([moves[0], elsewhere]) == [[0], [1]]
    longer = dict(moves[1], end=_at(FRIDAYS[1], 15, 30).isoformat())          # same start, another length
    assert ask_groups([moves[0], longer]) == [[0], [1]]


def test_dates_are_listed_compactly_and_every_one_is_named():
    today = datetime(2026, 11, 11).date()
    assert dates_words(FRIDAYS, today) == ALL_FRIDAYS
    assert dates_words(FRIDAYS[:3], today) == "Fri Nov 13, 20, 27"
    assert dates_words([today + timedelta(days=n) for n in range(3)], today) == \
        "Wed Nov 11, Thu Nov 12, Fri Nov 13"
    assert dates_words([today], today) == "today"


# -- one card, one Approve, one receipt ----------------------------------------------------------------

def test_a_series_move_from_one_message_is_one_card_one_notice_and_one_receipt_with_one_undo(m):
    ids = _lab(m)
    out = _handed_over_late(m, "move computer lab elective to 1:15 every friday", _moves(FRIDAYS))
    assert out["status"] == "waiting for his tap"
    cards = _approve_cards(m)
    assert len(cards) == 1
    card = m.seen()[-1]
    assert card.startswith("Change your calendar? Move Computer Lab elective to 1:15 to 3:00 (1 hour 45 minutes "
                           f"long instead of 1 hour 30 minutes), {ALL_FRIDAYS}, Gmail (applies to each date; any "
                           "that fail are listed)")
    assert _short(card) and card.count("Check:") <= 1
    assert _starts(m, ids) == ["13:00"] * 12                 # nothing before his tap
    before = len(m.seen())
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15"] * 12
    after = m.seen()[before:]
    assert sum("Doing it now" in x for x in after) == 1
    receipts = [x for x in after if x.startswith(("Done.", "Only part", "Not "))]
    assert receipts == [f"Done. Moved Computer Lab elective to 1:15 to 3:00, {ALL_FRIDAYS}, Gmail"]
    assert m.labels().count("Undo") == 1
    m.tap("Undo")
    assert _starts(m, ids) == ["13:00"] * 12                 # one Undo puts back the whole set
    assert m.seen()[-1] == "Undone. It's back the way it was."


def test_a_list_of_three_dates_is_one_card_and_decline_changes_none(m):
    ids = _lab(m, FRIDAYS[:3])
    out = _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    assert out["status"] == "waiting for his tap" and len(_approve_cards(m)) == 1
    card = m.seen()[-1]
    assert f"Move Computer Lab elective to 1:15 to 3:00{LONGER}, Fri Nov 13, 20, 27, Gmail" in card and _short(card)
    m.tap("Decline")
    assert _starts(m, ids) == ["13:00"] * 3
    assert m.ledger.db.execute("SELECT COUNT(*) FROM calendar_changes").fetchone()[0] == 0


def test_different_changes_in_one_message_still_split_but_each_set_stays_whole(m):
    _lab(m, FRIDAYS[:2])
    pt = change("gmail", "remove", "PT")
    _handed_over_late(m, "lab at 1:15 the next two fridays, and no PT today", _moves(FRIDAYS[:2]) + [pt])
    cards = _approve_cards(m)
    assert len(cards) == 2
    texts = sorted(render.plain(m.link.cards[c]["text"]) for c in cards)
    assert any("Fri Nov 13, 20" in t for t in texts) and any("PT" in t for t in texts)


def test_a_partial_failure_is_one_receipt_naming_the_date_that_failed(m):
    ids = _lab(m, FRIDAYS[:3])
    real = m.gmail.change
    bad = ids[1]

    def refuses_one(address, uid, fields, etag):
        if uid == bad:
            return caldav.Outcome("denied")
        return real(address, uid, fields, etag)
    m.gmail.change = refuses_one
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    before = len(m.seen())
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15", "13:00", "13:15"]
    after = m.seen()[before:]
    receipts = [x for x in after if x.startswith(("Done.", "Only part", "Not "))]
    assert len(receipts) == 1
    lines = receipts[0].splitlines()
    assert lines[0] == ("Only part of that went through. Moved Computer Lab elective to 1:15 to 3:00, "
                        "Fri Nov 13, 27, Gmail")
    assert len(lines) == 2 and lines[1].startswith("Not done on Fri Nov 20: ")
    assert m.labels().count("Undo") == 1


# -- short cards --------------------------------------------------------------------------------------

def test_every_card_is_one_line_and_at_most_one_warning_line_and_never_drops_a_date():
    long_title = "Computer Lab elective " + "x" * 190
    many = [change("gmail", "move", long_title, dates=d.isoformat(), start=_at(d, 13, 15).isoformat(),
                   end=_at(d, 15).isoformat()) for d in FRIDAYS]
    card = render.proposal_card(effects.REGISTRY["calendar_change"], {"changes": many}, tz=TZ,
                                expires=datetime(2026, 11, 12, tzinfo=NY), job_id="j",
                                warnings=["one " * 80, "two", "three"], now=datetime(2026, 11, 11, 8, tzinfo=NY))
    assert _short(card) and card.count("⚠") == 1 and "2 other notes" in card
    assert ALL_FRIDAYS in render.plain(card)                 # the long name is cut, never a date
    summary = calendar_change.changes_summary(many, TZ, datetime(2026, 11, 11, 8, tzinfo=NY))
    assert len(summary) == 1 and ALL_FRIDAYS in render.plain(summary[0])
    # Twelve dates on different weekdays (the longest list) still all fit, with the name cut to make room.
    days = [FRIDAYS[0] + timedelta(days=5 * n) for n in range(12)]
    mixed = [change("family", "move", long_title, dates=d.isoformat(), start=_at(d, 13, 15).isoformat(),
                    end=_at(d, 15).isoformat()) for d in days]
    line = render.plain(calendar_change.changes_summary(mixed, TZ, datetime(2026, 11, 11, 8, tzinfo=NY))[0])
    assert calendar_change.dates_list(days) in line and "…" in line and len(line) <= calendar_change.SET_LINE_MAX


def test_a_card_quotes_his_words_whole(m):
    # Round 3: never shortened, filler included, so no limit of his can drop out of the quote.
    _lab(m, FRIDAYS[:2])
    words = ("hey could you please move the computer lab elective to one fifteen on the next two fridays "
             "but not the 27th thanks so much")
    _handed_over_late(m, words, _moves(FRIDAYS[:2]))
    card = m.seen()[-1]
    quoted = card.split("You said: “", 1)[1].split("”", 1)[0]
    assert quoted == words


def test_a_quote_is_whole_or_not_at_all():
    text = "  please move PT\n to 11:30 today,  only the one with Bob  thanks "
    assert render.whole_quote(text) == "please move PT to 11:30 today, only the one with Bob thanks"
    assert render.whole_quote("x" * render.QUOTE_MAX) == "x" * render.QUOTE_MAX
    assert render.whole_quote("x" * (render.QUOTE_MAX + 1)) == ""
    assert not hasattr(render, "scope_quote")


# -- round 1: exceptions, warnings by date, and the 12-date limit ---------------------------------------

def test_a_day_already_moved_before_is_its_own_line_not_folded_into_the_set(m):
    ids = _lab(m, FRIDAYS[:3])
    moved = m.gmail.events[ids[1]]                          # Nov 20 was moved to 2:00 on its own before
    moved["start"]["dateTime"] = _at(FRIDAYS[1], 14).isoformat()
    moved["end"]["dateTime"] = _at(FRIDAYS[1], 15, 30).isoformat()
    moves = _moves(FRIDAYS[:3])
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", moves)
    card = m.seen()[-1]
    lines = card.splitlines()
    assert f"Move Computer Lab elective to 1:15 to 3:00{LONGER}, Fri Nov 13, 27, Gmail" in lines[0]
    assert "⚠ Fri Nov 20 not changed: it was already moved on its own before, so it stays as it is." in lines, card


def test_a_day_edited_on_its_own_is_its_own_line(m):
    ids = _lab(m, FRIDAYS[:3])
    m.gmail.events[ids[2]]["location"] = "Gym"               # Nov 27 edited on its own before
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    card = m.seen()[-1]
    assert "Fri Nov 13, 20, Gmail" in card
    assert "⚠ Fri Nov 27 not changed: it was already edited on its own before, so it stays as it is." in \
        card.splitlines()


def test_a_cancelled_day_is_named_on_its_own_line_and_nothing_is_written_there(m):
    ids = _lab(m, FRIDAYS[:3])
    m.gmail.events[ids[1]]["status"] = "cancelled"           # Nov 20 is off
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    card = m.seen()[-1]
    assert "Fri Nov 13, 27, Gmail" in card
    assert "⚠ Fri Nov 20 not changed: it's cancelled that day, so it stays cancelled." in card.splitlines()
    m.tap("Approve")
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in (ids[0], ids[2])] == ["13:15", "13:15"]
    assert m.gmail.events[ids[1]]["status"] == "cancelled"


def test_a_warning_for_only_some_dates_names_them_and_a_shared_one_is_said_once(m):
    from harness.calendar_change import Part
    cc = m.cc
    moves = _moves(FRIDAYS[:4])
    parts = [Part(f"Move it {d}", f"Moved it {d}", [], name=TITLE, change=c,
                  warns=["the room is booked then."] * (i in (1, 3)) + ["it's a school day."])
             for i, (d, c) in enumerate(zip(FRIDAYS, moves))]
    cc._check_words = ""
    lines, dated = cc._summary(parts)
    assert lines[0].startswith("Move Computer Lab elective to 1:15 to 3:00, Fri Nov 13, 20, 27; Dec 4")
    assert lines[1] == "⚠ Fri Nov 20; Dec 4: the room is booked then."
    assert len(lines) == 2 and dated == ["the room is booked then."]
    assert "it's a school day." in cc._checks({"id": "j", "chat_id": 1}, parts)


def test_a_set_crossing_a_change_of_clocks_is_one_set_and_lands_at_the_same_local_time(m):
    days = [datetime(2027, 2, 26).date() + timedelta(weeks=n) for n in range(4)]   # clocks change Sun Mar 14
    ids = _lab(m, days)
    moves = _moves(days)
    assert {x["start"][-6:] for x in moves} == {"-05:00", "-04:00"}
    assert ask_groups(moves, TZ) == [[0, 1, 2, 3]]
    # The same offset written for every date is another local time after the change: not the same set.
    wrong = [dict(c, start=c["start"][:-6] + "-05:00", end=c["end"][:-6] + "-05:00") for c in moves]
    assert ask_groups(wrong, TZ) == [[0, 1, 2], [3]]
    _handed_over_late(m, "lab elective at 1:15 on those fridays", moves)
    assert len(_approve_cards(m)) == 1 and "Fri Feb 26; Mar 5, 12, 19, Gmail" in m.seen()[-1]
    m.tap("Approve")
    for uid in ids:
        e = m.gmail.events[uid]
        assert datetime.fromisoformat(e["start"]["dateTime"]).astimezone(NY).strftime("%H:%M") == "13:15"
        assert datetime.fromisoformat(e["end"]["dateTime"]).astimezone(NY).strftime("%H:%M") == "15:00"


def test_the_limit_counts_each_date_and_a_thirteen_date_ask_is_refused_whole(m):
    thirteen = FRIDAYS + [FRIDAYS[-1] + timedelta(weeks=1)]
    with pytest.raises(effects.ChangeRefusal) as e:
        effects.REGISTRY["calendar_change"].validate({"changes": _moves(thirteen)})
    assert "13 dates" in str(e.value) and "at most 12" in str(e.value)
    # Twelve dates in one removal and one more change is thirteen dates, though only two changes.
    off = change("gmail", "remove", TITLE, dates=",".join(d.isoformat() for d in FRIDAYS))
    with pytest.raises(effects.ChangeRefusal) as e:
        effects.REGISTRY["calendar_change"].validate({"changes": [off] + _moves(FRIDAYS[:1])})
    assert "13 dates" in str(e.value)
    assert effects.REGISTRY["calendar_change"].validate({"changes": [off]}) == {"changes": [off]}
    ids = _lab(m, thirteen)
    _handed_over_late(m, "lab elective at 1:15 every friday", _moves(thirteen))
    said = m.seen()[-1]
    assert said.startswith("Nothing changed: that's 13 dates in one message") and "Two messages will do it" in said
    assert not _approve_cards(m) and _starts(m, ids) == ["13:00"] * 13


def test_card_and_tap_reply_say_each_date_applies_on_its_own(m):
    _lab(m, FRIDAYS[:3])
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    assert "(applies to each date; any that fail are listed)" in m.seen()[-1]
    before = len(m.seen())
    m.tap("Approve")
    notice = next(x for x in m.seen()[before:] if "Doing it now" in x)
    assert "applies to each date; any that fail are listed" in notice


def test_dates_failing_for_different_reasons_get_a_line_each(m):
    ids = _lab(m, FRIDAYS[:4])
    real = m.gmail.change

    def refuses(address, uid, fields, etag):
        if uid in (ids[1], ids[3]):
            return caldav.Outcome("denied")
        if uid == ids[2]:
            return caldav.Outcome("failed", 500)
        return real(address, uid, fields, etag)
    m.gmail.change = refuses
    _handed_over_late(m, "lab elective at 1:15 on the next four fridays", _moves(FRIDAYS[:4]))
    before = len(m.seen())
    m.tap("Approve")
    receipt = next(x for x in m.seen()[before:] if x.startswith(("Done.", "Only part", "Not ", "That stopped")))
    lines = receipt.splitlines()
    assert any(x.startswith("Not done on Fri Nov 20; Dec 4: ") for x in lines)
    assert any(x.startswith("Not done on Fri Nov 27: ") for x in lines)


# -- round 1: one Undo puts back exactly what went through ---------------------------------------------

def test_undo_after_8_of_12_went_through_puts_back_those_8(m):
    ids = _lab(m)
    real = m.gmail.change
    bad = set(ids[2::3])                                     # 4 of the 12 dates are refused

    def refuses(address, uid, fields, etag):
        if uid in bad:
            return caldav.Outcome("denied")
        return real(address, uid, fields, etag)
    m.gmail.change = refuses
    _handed_over_late(m, "move computer lab elective to 1:15 every friday", _moves(FRIDAYS))
    m.tap("Approve")
    assert sum(t == "13:15" for t in _starts(m, ids)) == 8
    m.gmail.change = real
    assert m.labels().count("Undo") == 1
    m.tap("Undo")
    assert _starts(m, ids) == ["13:00"] * 12
    assert m.seen()[-1] == "Undone. It's back the way it was."


def test_undo_after_a_date_went_through_only_in_part_puts_back_what_landed(m):
    from harness import family_copy, google_cal
    from harness.ledger import iso
    from test_plain_commands import COPY_TITLE, FAMILY_PATH, PT_ID, PT_TITLE, at
    # PT today (with Harness's Family copy, from the rig) and the same PT tomorrow, with its copy.
    tomorrow = "pt20261112"
    m.gmail.events[tomorrow] = {**m.gmail.events[PT_ID], "id": tomorrow, "iCalUID": f"{tomorrow}@google.com",
                                "start": {"dateTime": at(12, day=12).isoformat(), "timeZone": TZ},
                                "end": {"dateTime": at(13, day=12).isoformat(), "timeZone": TZ}}
    occ = google_cal._occurrence(m.gmail.events[tomorrow], "owner@gmail.com", "")
    key = family_copy._key(occ)
    uid = family_copy._uid(key)
    path = FAMILY_PATH + uid + ".ics"
    m.icloud.seed(path, caldav.build_copy_ics(uid, COPY_TITLE, at(12, day=12), at(13, day=12), m.clock()))
    with m.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state,"
                   " missing, created_at, updated_at) VALUES(?,?,'',0,'','PT',?,?,?,'live',0,?,?)",
                   (key, uid, COPY_TITLE, at(12, day=12).isoformat(), at(13, day=12).isoformat(),
                    iso(m.clock()), iso(m.clock())))
    moves = [change("gmail", "move", "PT", dates=f"2026-11-{d}", start=at(11, 30, day=d).isoformat(),
                    end=at(12, 30, day=d).isoformat()) for d in (11, 12)]
    assert ask_groups(moves, TZ) == [[0, 1]]
    writes = []

    def second_copy_refused():                              # the second Family write (tomorrow's copy) fails
        writes.append(1)
        if len(writes) == 2:
            m.icloud.force_status = 403
        else:
            m.icloud.before_write = second_copy_refused
    m.icloud.before_write = second_copy_refused
    _handed_over_late(m, "PT at 11:30 today and tomorrow", moves)
    m.tap("Approve")
    assert m.gmail_times(PT_ID) == ("11:30", "12:30") and m.gmail_times(tomorrow) == ("11:30", "12:30")
    assert m.copy_times() == ("11:30", "12:30")
    receipt = m.seen()[-1]
    assert "Partly done" in receipt and m.labels().count("Undo") == 1
    m.icloud.before_write = None
    m.tap("Undo")
    assert m.gmail_times(PT_ID) == ("12:00", "13:00") and m.gmail_times(tomorrow) == ("12:00", "13:00")
    assert m.copy_times() == ("12:00", "13:00")
    assert m.seen()[-1] == "Undone. It's back the way it was."
    assert PT_TITLE  # the rig's title, unchanged


def test_the_undo_of_a_removal_of_several_days_reads_and_names_each_by_its_own_day(m, monkeypatch):
    ids = _lab(m, FRIDAYS[:3])
    off = change("gmail", "remove", TITLE, dates=",".join(d.isoformat() for d in FRIDAYS[:3]))
    _handed_over_late(m, "no lab elective the next three fridays", [off])
    m.tap("Approve")
    steps = {"steps": json.loads(m.ledger.db.execute("SELECT undo_json FROM calendar_changes").fetchone()[0])}
    assert m.cc.undo_parts(steps) == ["not_done"] * 3
    m.gmail.events[ids[0]]["status"] = "confirmed"
    m.gmail.events[ids[1]].update(status="confirmed", location="Room 4")      # back, but somewhere else
    assert sorted(m.cc.undo_parts(steps)) == ["changed", "done", "not_done"]
    m.gmail.events[ids[1]].update(status="cancelled", location="")
    monkeypatch.setattr(m.cc, "_undone_reads", lambda step: "differs" if step["id"] == ids[2] else "ok")
    m.tap("Undo")
    assert "back: Fri Nov 27:" in m.seen()[-1] and "Back the way it was: Fri Nov 13, 20." in m.seen()[-1], m.seen()[-1]


@pytest.mark.parametrize("cain", [False, True], ids=["with its button", "with Cain in front"])
def test_an_undo_half_done_names_only_a_way_on_that_is_there(m, monkeypatch, cain):
    m.tells("PT moved to 11:30 today", ask(MOVE_PT))
    m.cc.taps_off, write = cain, m.gmail.change
    monkeypatch.setattr(m.gmail, "change", lambda *a, **kw: caldav.Outcome("denied"))       # after the copy went back
    m.undo()
    said = m.seen()[-1]
    assert said.startswith("Not fully undone:") and m.gmail_times(PT_ID) == ("11:30", "12:30"), said
    if cain:
        assert said.endswith('What\'s left is on Gmail. Say "undo that" to Cain in Discord, and you get a button that tries what\'s left again.')
    else:
        assert said.endswith("Undo tries what's left again.") and "Undo" in m.labels(), said
    monkeypatch.setattr(m.gmail, "change", write)
    m.undo() if cain else m.tap("Undo")
    assert m.seen()[-1].startswith("Undone.") and m.gmail_times(PT_ID) == ("12:00", "13:00"), m.seen()[-1]


def test_undo_skips_a_date_edited_since_and_names_it(m):
    ids = _lab(m, FRIDAYS[:3])
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15"] * 3
    edited = m.gmail.events[ids[1]]                          # he moved Nov 20 to 1:30 himself since
    edited["start"]["dateTime"] = _at(FRIDAYS[1], 13, 30).isoformat()
    edited["etag"] = '"his"'
    m.tap("Undo")
    assert _starts(m, ids) == ["13:00", "13:30", "13:00"]   # his edit stands; the rest are back
    said = m.seen()[-1]
    assert said.startswith("Undone, except Fri Nov 20: that date was changed on the calendar since")
    assert "Back the way it was: Fri Nov 13, 27." in said                # round 2: each date's outcome


def test_a_date_put_back_elsewhere_and_changed_or_that_reads_back_otherwise_is_never_kept_as_undone(m, monkeypatch):
    ids = _lab(m, FRIDAYS[:3])
    off = change("gmail", "remove", TITLE, dates=",".join(d.isoformat() for d in FRIDAYS[:3]))
    _handed_over_late(m, "no lab elective the next three fridays", [off])
    m.tap("Approve")
    m.gmail.events[ids[1]].update(status="confirmed", summary="Another lab", etag='"his"')
    real = m.cc._undone_reads
    monkeypatch.setattr(m.cc, "_undone_reads", lambda step: "differs" if step["id"] == ids[2] else real(step))
    m.tap("Undo")
    said = m.seen()[-1]
    assert [m.gmail.events[i]["summary"] for i in ids] == [TITLE, "Another lab", TITLE]
    assert said.startswith("Not fully undone. Back the way it was: Fri Nov 13. ") and "back: Fri Nov 27:" in said, said
    assert "Left as it is: Fri Nov 20, changed on the calendar since." in said, said
    row = m.ledger.db.execute("SELECT undo_state, undo_json FROM calendar_changes").fetchone()
    assert row["undo_state"] == "open" and sorted(st["id"] for st in json.loads(row["undo_json"])) == sorted(ids[1:])


def test_a_date_whose_read_back_never_answered_is_read_again_and_only_then_said_to_be_back(m, monkeypatch):
    ids = _lab(m, FRIDAYS[:3])
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    m.tap("Approve")
    edited = m.gmail.events[ids[1]]                          # he moved Nov 20 himself since
    edited["start"]["dateTime"], edited["etag"] = _at(FRIDAYS[1], 13, 30).isoformat(), '"his"'
    real, silent = m.cc._undone_reads, [ids[2]]
    monkeypatch.setattr(m.cc, "_undone_reads", lambda step: "unread" if step["id"] in silent else real(step))
    m.tap("Undo")
    said, state = m.seen()[-1], "SELECT undo_state FROM calendar_changes"
    assert "Back the way it was: Fri Nov 13." in said and "Not confirmed back: Fri Nov 27:" in said, said
    assert said.endswith("didn't answer. I'm still checking.") and "Undo tries" not in said, said
    assert m.ledger.db.execute(state).fetchone()[0] == "settling"
    silent.clear()
    m.clock.advance(minutes=2)
    writes = len(m.gmail.log)
    m.c.tick()
    said = m.seen()[-1]
    assert said.startswith("Undone, except Fri Nov 20:") and "Back the way it was: Fri Nov 27." in said, said
    assert m.ledger.db.execute(state).fetchone()[0] == "undone" and len(m.gmail.log) == writes
    assert _starts(m, ids) == ["13:00", "13:30", "13:00"]


# -- round 2: the rest of the series, days kept out, every field, the clock change, Undo by date ------------

def _written(m):
    """The Gmail ids each write went to, in order."""
    return [x[1] if x[0] != "insert" else x[1]["id"] for x in m.gmail.log]


def test_a_series_card_says_what_happens_to_the_rest_of_the_series(m):
    ids = _lab(m)
    master = dict(m.gmail.events[SERIES])
    _handed_over_late(m, "move computer lab elective to 1:15 every friday", _moves(FRIDAYS))
    assert "The series continues at its old time after Jan 29." in m.seen()[-1].splitlines()[0]
    m.tap("Approve")
    # Each day only, as before: the series itself is untouched, and so is the next day after the set.
    assert m.gmail.events[SERIES] == master and SERIES not in _written(m)
    assert sorted(set(_written(m))) == sorted(ids)


def test_a_removal_of_some_days_of_a_series_says_the_rest_stays(m):
    ids = _lab(m, FRIDAYS[:3])
    off = change("gmail", "remove", TITLE, dates=",".join(d.isoformat() for d in FRIDAYS[:2]))
    _handed_over_late(m, "no lab elective the next two fridays", [off])
    line = m.seen()[-1].splitlines()[0]
    assert "Fri Nov 13, 20" in line and "The series continues as it is after Nov 20." in line, line
    m.tap("Approve")
    assert [m.gmail.events[i]["status"] for i in ids] == ["cancelled", "cancelled", "confirmed"]
    assert SERIES not in _written(m)


def test_a_series_card_names_a_day_it_skips_and_says_when_the_listed_dates_are_all_of_it(m):
    ids = _lab(m, FRIDAYS[:3])
    m.gmail.events[SERIES]["recurrence"] = ["RRULE:FREQ=WEEKLY;BYDAY=FR;UNTIL=20261128T045959Z"]   # ends Nov 27
    moves = _moves([FRIDAYS[0], FRIDAYS[2]])
    _handed_over_late(m, "lab elective at 1:15 on the 13th and the 27th", moves)
    line = m.seen()[-1].splitlines()[0]
    assert "The series stays at its old time on Fri Nov 20, and ends after Nov 27." in line, line
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15", "13:00", "13:15"]
    m.tap("Undo")
    _handed_over_late(m, "lab elective at 1:15 on the last three fridays", _moves(FRIDAYS[:3]))
    assert "The listed dates are all that's left of the series." in m.seen()[-1].splitlines()[0]


def test_a_day_kept_out_of_the_set_says_not_changed_and_approve_writes_nothing_there(m):
    import copy
    ids = _lab(m, FRIDAYS[:4])
    m.gmail.events[ids[1]]["location"] = "Gym"                # Nov 20 edited on its own before
    gone = m.gmail.events[ids[2]]                             # Nov 27 cancelled, with a guest on it
    gone.update(status="cancelled", attendees=[{"email": "guest@example.com", "responseStatus": "declined"}])
    before = {i: copy.deepcopy(m.gmail.events[i]) for i in ids[1:3]}
    _handed_over_late(m, "lab elective at 1:15 on the next four fridays", _moves(FRIDAYS[:4]))
    lines = m.seen()[-1].splitlines()
    assert "Fri Nov 13; Dec 4, Gmail" in lines[0]
    assert "⚠ Fri Nov 20 not changed: it was already edited on its own before, so it stays as it is." in lines
    assert "⚠ Fri Nov 27 not changed: it's cancelled that day, so it stays cancelled." in lines
    m.tap("Approve")
    # The edited day is left as it is, and the cancelled day is never restored or re-invited: no write at all.
    assert sorted(set(_written(m))) == sorted([ids[0], ids[3]])
    for uid, was in before.items():
        assert m.gmail.events[uid] == was
    receipt = next(x for x in m.seen() if x.startswith("Done."))
    assert "Moved Computer Lab elective to 1:15 to 3:00, Fri Nov 13; Dec 4, Gmail" in receipt
    assert "Fri Nov 20 not changed" in receipt and "Fri Nov 27 not changed" in receipt


def test_a_day_that_stops_being_an_exception_before_the_tap_writes_nothing(m):
    ids = _lab(m, FRIDAYS[:3])
    m.gmail.events[ids[1]]["location"] = "Gym"
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    m.gmail.events[ids[1]].pop("location")                   # put back the same as the series before his tap
    m.tap("Approve")
    # The card said Nov 20 wasn't changed; the run would now move it, so nothing is written at all.
    assert _starts(m, ids) == ["13:00"] * 3


def test_every_changed_field_is_on_the_card_and_nothing_else_is_written(m):
    import copy
    ids = _lab(m, FRIDAYS[:2])
    before = {i: copy.deepcopy(m.gmail.events[i]) for i in ids}
    # Moved a day later, to a new time and a new length: every one of those is on the line.
    later = [change("gmail", "move", TITLE, dates=d.isoformat(), start=_at(d + timedelta(days=1), 9).isoformat(),
                    end=_at(d + timedelta(days=1), 11).isoformat()) for d in FRIDAYS[:2]]
    _handed_over_late(m, "move the lab elective to saturday 9 to 11 the next two weeks", later)
    line = m.seen()[-1].splitlines()[0]
    assert ("Move Computer Lab elective from Fri Nov 13, 20 to Sat Nov 14, 21 (1 day later), 9:00 to 11:00 "
            "(2 hours long instead of 1 hour 30 minutes), Gmail") in line, line
    m.tap("Approve")
    for uid in ids:
        now = m.gmail.events[uid]
        assert {k for k in now if now[k] != before[uid].get(k)} <= {"start", "end", "etag"}
        assert datetime.fromisoformat(now["start"]["dateTime"]).astimezone(NY).strftime("%a %H:%M") == "Sat 09:00"
    # An add's title and place are on the line, and that is what's written.
    adds = [dict(change("gmail", "add", "Chess club", dates="", start=_at(d, 16).isoformat(),
                        end=_at(d, 17).isoformat()), location="Room 12") for d in FRIDAYS[2:4]]
    _handed_over_late(m, "chess club in room 12 at 4 the next two fridays after", adds)
    line = render.plain(m.seen()[-1].splitlines()[0])
    assert "Add Chess club at 4:00 to 5:00, at Room 12, Fri Nov 27; Dec 4, Gmail" in line, line
    m.tap("Approve")
    made = [x[1] for x in m.gmail.log if x[0] == "insert"]
    assert len(made) == 2 and all(e["summary"] == "Chess club" and e["location"] == "Room 12" for e in made)
    assert {k for e in made for k in e} <= {"id", "summary", "status", "start", "end", "location",
                                            "guestsCanInviteOthers", "extendedProperties"}


def test_a_time_the_clock_change_skips_or_repeats_is_refused_for_that_date():
    from harness.calendar_change import clock_trouble
    skipped = change("gmail", "move", TITLE, dates="2027-03-14", start="2027-03-14T02:30:00-05:00",
                     end="2027-03-14T03:30:00-04:00")
    day, why = clock_trouble(skipped, TZ)
    assert day == "Sun Mar 14" and why.startswith("2:30 AM doesn't exist that day (the clocks go forward")
    for offset in ("-04:00", "-05:00"):                       # either 1:30 on Nov 7, 2027: never guessed
        twice = change("gmail", "move", TITLE, dates="2027-11-07", start=f"2027-11-07T01:30:00{offset}",
                       end="2027-11-07T03:00:00-05:00")
        day, why = clock_trouble(twice, TZ)
        assert day == "Sun Nov 7" and why.startswith("1:30 AM happens twice that day (the clocks go back")
    fine = change("gmail", "move", TITLE, dates="2027-03-14", start="2027-03-14T13:15:00-04:00",
                  end="2027-03-14T15:00:00-04:00")
    assert clock_trouble(fine, TZ) == ("", "")


def test_a_set_crossing_the_clock_change_at_a_skipped_time_leaves_that_date_and_names_it(m):
    days = [datetime(2027, 3, 7).date() + timedelta(weeks=n) for n in range(3)]     # Sundays; clocks change the 14th
    ids = _lab(m, days)
    moves = [change("gmail", "move", TITLE, dates=d.isoformat(), start=_at(d, 2, 30).isoformat(),
                    end=_at(d, 4).isoformat()) for d in days]
    assert ask_groups(moves, TZ) == [[0, 1, 2]]
    _handed_over_late(m, "lab elective at 2:30 am on those sundays", moves)
    assert len(_approve_cards(m)) == 1
    lines = m.seen()[-1].splitlines()
    assert "Sun Mar 7, 21, Gmail" in lines[0]
    assert any(x.startswith("⚠ Sun Mar 14 not changed: 2:30 AM doesn't exist that day") for x in lines), lines
    m.tap("Approve")
    assert ids[1] not in _written(m)
    assert m.gmail.events[ids[1]]["start"]["dateTime"] == _at(days[1], 13).isoformat()
    for uid in (ids[0], ids[2]):
        e = m.gmail.events[uid]
        assert datetime.fromisoformat(e["start"]["dateTime"]).astimezone(NY).strftime("%H:%M") == "02:30"


def test_undo_reports_each_dates_outcome_and_never_says_a_failed_restore_is_done(m):
    ids = _lab(m, FRIDAYS[:3])
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    m.tap("Approve")
    edited = m.gmail.events[ids[1]]                          # he moved Nov 20 to 1:30 himself since
    edited["start"]["dateTime"] = _at(FRIDAYS[1], 13, 30).isoformat()
    edited["etag"] = '"his"'
    real = m.gmail.change

    def refuses_27th(address, uid, fields, etag):
        if uid == ids[2]:
            return caldav.Outcome("denied")
        return real(address, uid, fields, etag)
    m.gmail.change = refuses_27th
    m.tap("Undo")
    assert _starts(m, ids) == ["13:00", "13:30", "13:15"]
    said = m.seen()[-1]
    assert said.startswith("Not fully undone. Back the way it was: Fri Nov 13.")
    assert "Left as it is: Fri Nov 20, changed on the calendar since." in said
    assert "Not put back: Fri Nov 27, because Google says this calendar isn't shared for changes." in said
    assert "Undone." not in said and m.labels().count("Undo") >= 1
    m.gmail.change = real
    m.tap("Undo")                                            # what's left: Nov 27 goes back, Nov 20 stays his
    assert _starts(m, ids) == ["13:00", "13:30", "13:00"]
    assert m.seen()[-1].startswith("Undone, except Fri Nov 20:") and "Back the way it was: Fri Nov 27." in m.seen()[-1]
