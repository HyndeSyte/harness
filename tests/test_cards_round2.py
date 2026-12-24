"""0.24.7, review round 2 of #115: never an Approve without his words in view, and the protections a card for several
dates already had, each with a test.

1. A card that can't hold his whole message comes under it: his message is posted first as a message of its own
   (split across messages when it is itself over Discord's limit, never cut), and the card with Approve is a reply
   to it, saying his message is just above. The card goes only once his words are out, and never without them.
2. a. Approve binds to the versions the card was built from: a date edited, cancelled or changed since the card stops
      the whole run before any write, and every write carries the version just read.
   b. Undo puts back only a date still as the approval left it; one edited since is skipped and named.
   c. A run that fails partway says each date's outcome on one receipt, never "Done", with Undo for what was written.
   d. One line only for dates that come out alike: a day at another length, or in another room, is a line of its own.
All names and ids invented.
"""
import re
from datetime import timedelta

from harness import caldav, render
from harness.cain_relay import LinkError
from test_one_card_per_ask import (SUNDAYS, TITLE, _approve_cards, _at, _handed_over_late, _weekly, _moves, _starts,
                                   m)  # noqa: F401  (fixture)
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

BOB = "only the ones with Bob"


def _shown(text):
    return text.replace("\\", "").replace("**", "")


def _quotes(m):
    """His words as posted above a card: the link's cards with no buttons that quote him, in order."""
    return [cid for cid in sorted(m.link.cards) if m.link.cards[cid]["kind"] == "alert"
            and _shown(m.link.cards[cid]["text"]).startswith("You said")]


def _words_of(m, cids):
    parts = [re.sub(r"^You said(?:, part \d+ of \d+)?: “|”$", "", _shown(m.link.cards[c]["text"]))
             for c in cids]
    return " ".join(parts).replace(render.WORD_JOINER, "")


def _crowded(m):
    """Twelve Sundays, eleven of them edited on their own before, a long name: with his words, over 2000."""
    ids = _weekly(m)
    name = (TITLE + " with the robotics club and the after school chess group, room 12 in the north building, "
            "with snacks after for the whole group")
    for e in m.gmail.events.values():
        e["summary"] = name
    for n, uid in enumerate(ids[1:], 1):
        m.gmail.events[uid]["location"] = f"Room {n}"
    words = (f"move the pottery workshop to 5:25 on sundays through january ({BOB}, not Sam) " * 7)[:595].rstrip()
    _handed_over_late(m, words, [dict(c, title=name) for c in _moves(SUNDAYS)])
    return ids, words


# -- 1. his words always in view -----------------------------------------------------------------------------

def test_his_whole_message_comes_first_and_the_card_with_approve_is_a_reply_to_it(m):
    ids, words = _crowded(m)
    cards = _approve_cards(m)
    assert len(cards) == 1
    above = _quotes(m)
    assert len(above) == 1 and above[0] < cards[0]                 # his words first
    assert _shown(m.link.cards[above[0]]["text"]) == f"You said: “{words}”".replace("@", "@" + render.WORD_JOINER)
    assert m.link.cards[above[0]]["rows"] == []                    # nothing to tap on his words
    card = m.link.cards[cards[0]]
    assert card["after"] == above[0]                               # posted as a reply to them
    assert render.QUOTE_ABOVE in _shown(card["text"]).splitlines() and "You said" not in card["text"]
    assert all(render.units(c["text"]) <= render.DISCORD_LIMIT for c in m.link.cards.values())
    m.tap("Approve")
    assert _starts(m, ids)[0] == "17:25"


def test_a_message_itself_over_the_limit_is_split_across_messages_and_never_cut(m):
    ids = _weekly(m, SUNDAYS)
    words = (f"move the pottery workshop to 5:25 on every sunday through january ({BOB}) " * 60).strip()
    assert render.units(words) > 2 * render.DISCORD_LIMIT
    _handed_over_late(m, words, _moves(SUNDAYS))
    cards = _approve_cards(m)
    above = _quotes(m)
    assert len(cards) == 1 and len(above) >= 3
    n = len(above)
    for i, cid in enumerate(above, 1):
        text = m.link.cards[cid]["text"]
        assert _shown(text).startswith(f"You said, part {i} of {n}: “")
        assert render.units(text) <= render.DISCORD_LIMIT and "cut to fit" not in text
    assert _words_of(m, above) == words                            # every word, in order, nothing dropped
    assert max(above) < cards[0] and m.link.cards[cards[0]]["after"] == above[-1]
    m.tap("Approve")
    assert _starts(m, ids) == ["17:25"] * 12


def test_the_card_waits_until_his_words_are_out(m, monkeypatch):
    _weekly(m, SUNDAYS)
    real = m.link.card
    down = {"on": True}

    def words_fail(text, rows, kind, *a, **kw):
        if kind == "alert" and down["on"]:
            raise LinkError(503, "Discord didn't answer")
        return real(text, rows, kind, *a, **kw)
    monkeypatch.setattr(m.link, "card", words_fail)
    words = (f"move the pottery workshop to 5:25 on every sunday through january ({BOB}) " * 30).strip()
    _handed_over_late(m, words, _moves(SUNDAYS))
    assert not _approve_cards(m) and not _quotes(m)               # no Approve while his words aren't out
    down["on"] = False
    for _ in range(4):
        m.clock.t += timedelta(minutes=5)
        m.c.tick()
    cards, above = _approve_cards(m), _quotes(m)
    assert len(cards) == 1 and above and max(above) < cards[0]
    assert m.link.cards[cards[0]]["after"] == above[-1]


def test_a_card_whose_words_can_never_go_is_never_posted(m, monkeypatch):
    ids = _weekly(m, SUNDAYS)
    real = m.link.card

    def words_refused(text, rows, kind, *a, **kw):
        if kind == "alert":
            raise LinkError(400, "Discord refused it")
        return real(text, rows, kind, *a, **kw)
    monkeypatch.setattr(m.link, "card", words_refused)
    words = (f"move the pottery workshop to 5:25 on every sunday through january ({BOB}) " * 30).strip()
    _handed_over_late(m, words, _moves(SUNDAYS))
    for _ in range(3):
        m.clock.t += timedelta(minutes=5)
        m.c.tick()
    assert not _approve_cards(m)
    dead = m.ledger.db.execute("SELECT kind FROM outbox WHERE state='dead' ORDER BY id").fetchall()
    kinds = [r["kind"] for r in dead]
    assert kinds[-1] == "card" and set(kinds[:-1]) == {"quote"}   # his words, and the card that waited on them
    assert _starts(m, ids) == ["16:10"] * 12


def test_the_just_above_line_replaces_the_too_long_one():
    assert not hasattr(render, "TOO_LONG_TO_QUOTE")
    assert render.QUOTE_ABOVE == "Your message is just above, whole. Every date and change it asks for is on this card."
    one = render.quote_messages("move PT to 5:25 @everyone")
    assert one == [f"You said: “move PT to 5:25 @{render.WORD_JOINER}everyone”"]
    long_word = "x" * 4500                                          # a word longer than a message: split, kept
    parts = render.quote_messages(long_word)
    assert len(parts) == 3 and "".join(re.sub(r"^You said, part \d of 3: “|”$", "", p) for p in parts) == long_word


# -- 2a. Approve binds to the versions the card was built from ---------------------------------------------

def test_a_date_edited_after_the_card_stops_the_whole_run_before_any_write(m):
    ids = _weekly(m, SUNDAYS[:3])
    _handed_over_late(m, "pottery workshop at 5:25 on the next three sundays", _moves(SUNDAYS[:3]))
    first = _approve_cards(m)
    m.gmail.events[ids[1]]["transparency"] = "transparent"        # someone set Nov 22 to free since the card
    m.gmail._bump(ids[1])
    writes = len(m.gmail.log)
    m.tap("Approve")
    assert _starts(m, ids) == ["16:10"] * 3                        # nothing written, not even Nov 15 or 29
    assert len(m.gmail.log) == writes
    said = [x for x in m.seen() if x.startswith("Nothing changed: Sun Nov 22 changed on the calendar")]
    assert said and "A fresh card follows" in said[0]
    fresh = [c for c in _approve_cards(m) if c not in first]
    assert len(fresh) == 1                                         # one fresh card, read anew
    m.tap("Approve")
    assert _starts(m, ids) == ["17:25"] * 3


def test_a_date_cancelled_after_the_card_stops_the_whole_run_before_any_write(m):
    ids = _weekly(m, SUNDAYS[:3])
    _handed_over_late(m, "pottery workshop at 5:25 on the next three sundays", _moves(SUNDAYS[:3]))
    m.gmail.events[ids[2]]["status"] = "cancelled"
    m.gmail._bump(ids[2])
    writes = len(m.gmail.log)
    m.tap("Approve")
    assert _starts(m, ids) == ["16:10"] * 3 and len(m.gmail.log) == writes
    assert any(x.startswith("Nothing changed:") for x in m.seen())


def test_every_write_carries_the_version_just_read(m):
    ids = _weekly(m, SUNDAYS[:3])
    real = m.gmail.change
    sent = []

    def records(address, uid, fields, etag):
        sent.append((uid, etag, m.gmail.events[uid]["etag"]))
        return real(address, uid, fields, etag)
    m.gmail.change = records
    _handed_over_late(m, "pottery workshop at 5:25 on the next three sundays", _moves(SUNDAYS[:3]))
    m.tap("Approve")
    assert [uid for uid, _, _ in sent] == ids
    assert all(etag and etag == now for _, etag, now in sent)      # If-Match is the version the calendar has


# -- 2b. Undo restores only what is still as the approval left it ------------------------------------------

def test_undo_skips_a_date_edited_since_names_it_and_never_overwrites_it(m):
    ids = _weekly(m, SUNDAYS[:3])
    _handed_over_late(m, "pottery workshop at 5:25 on the next three sundays", _moves(SUNDAYS[:3]))
    m.tap("Approve")
    m.gmail.events[ids[2]]["location"] = "Gym"                    # he put Nov 29 in the gym since
    m.gmail._bump(ids[2])
    real = m.gmail.change
    touched = []
    m.gmail.change = lambda a, uid, f, etag: touched.append(uid) or real(a, uid, f, etag)
    m.tap("Undo")
    assert ids[2] not in touched                                   # never written, so never overwritten
    assert _starts(m, ids) == ["16:10", "16:10", "17:25"] and m.gmail.events[ids[2]]["location"] == "Gym"
    said = m.seen()[-1]
    assert said.startswith("Undone, except Sun Nov 29: that date was changed on the calendar since")


# -- 2c. a failure partway -------------------------------------------------------------------------------------

def test_a_failure_partway_names_each_dates_outcome_never_done_with_undo_for_what_was_written(m):
    ids = _weekly(m, SUNDAYS[:4])
    real = m.gmail.change

    def partway(address, uid, fields, etag):
        if uid == ids[1]:
            return caldav.Outcome("denied")
        if uid == ids[2]:
            return caldav.Outcome("failed", 500)
        return real(address, uid, fields, etag)
    m.gmail.change = partway
    _handed_over_late(m, "pottery workshop at 5:25 on the next four sundays", _moves(SUNDAYS[:4]))
    before = len(m.seen())
    m.tap("Approve")
    for _ in range(3):
        m.clock.t += timedelta(minutes=3)
        m.c.tick()
    receipts = [x for x in m.seen()[before:] if x.startswith(("Done", "Only part", "Not "))]
    assert len(receipts) == 1 and not receipts[0].startswith("Done")
    text = receipts[0]
    assert text.startswith("Only part of that went through. Moved Pottery Hour workshop to 5:25 to 6:35, "
                           "Sun Nov 15; Dec 6, Gmail")
    assert "Sun Nov 22" in text and "Sun Nov 29" in text           # each date that didn't go, with why
    assert m.labels().count("Undo") == 1
    m.gmail.change = real
    m.tap("Undo")
    assert _starts(m, ids) == ["16:10"] * 4                        # Undo puts back what was written


# -- 2d. one line only for dates that come out alike -----------------------------------------------------------

def test_a_day_at_another_length_and_a_day_in_another_room_are_each_their_own_line(m):
    ids = _weekly(m, SUNDAYS[:4])
    longer = m.gmail.events[ids[1]]                               # Nov 22 runs to 5:20 this time
    longer["end"]["dateTime"] = _at(SUNDAYS[1], 17, 20).isoformat()
    m.gmail.events[ids[2]]["location"] = "Room 9"                  # Nov 29 is in another room
    _handed_over_late(m, "pottery workshop at 5:25 on the next four sundays", _moves(SUNDAYS[:4]))
    lines = _shown(m.link.cards[_approve_cards(m)[-1]]["text"]).splitlines()
    assert "Sun Nov 15; Dec 6, Gmail" in lines[0]                  # the shared line has only the alike dates
    assert "Nov 22" not in lines[0] and "Nov 29" not in lines[0]
    assert "⚠ Sun Nov 22 not changed: it was already edited on its own before, so it stays as it is." in lines
    assert "⚠ Sun Nov 29 not changed: it was already edited on its own before, so it stays as it is." in lines
    m.tap("Approve")
    assert _starts(m, ids) == ["17:25", "16:10", "16:10", "17:25"]
    assert m.gmail.events[ids[2]]["location"] == "Room 9"


def test_a_removal_never_folds_in_a_day_edited_on_its_own(m):
    ids = _weekly(m, SUNDAYS[:3])
    m.gmail.events[ids[2]]["location"] = "Room 9"
    removes = [dict(c, op="remove", start="", end="") for c in _moves(SUNDAYS[:3])]
    _handed_over_late(m, "take the pottery workshop off the next three sundays", removes)
    lines = _shown(m.link.cards[_approve_cards(m)[-1]]["text"]).splitlines()
    assert "Take off Pottery Hour workshop, Sun Nov 15, 22, Gmail" in lines[0]
    assert "⚠ Sun Nov 29 not changed: it was already edited on its own before, so it stays as it is." in lines


def test_one_off_events_that_differ_in_room_or_length_are_not_one_line(m):
    from harness import calendar_change as cc
    cal = m.c.runner.calendar_change
    def part(day, room, minutes):
        p = cc.Part(f"Move {TITLE} to 5:25", f"Moved {TITLE}", [], None, name=TITLE,
                    bound=[{"print": {"title": TITLE, "location": room}}])
        p.change = dict(_moves([day])[0])
        p.length = (timedelta(minutes=minutes), timedelta(minutes=105), None, TITLE) if minutes else ()
        return p
    alike = [part(SUNDAYS[0], "Studio", 90), part(SUNDAYS[1], "Studio", 90)]
    assert len(set(cal.set_keys(alike))) == 1
    assert len(set(cal.set_keys([part(SUNDAYS[0], "Studio", 90), part(SUNDAYS[1], "Gym", 90)]))) == 2
    assert len(set(cal.set_keys([part(SUNDAYS[0], "Studio", 90), part(SUNDAYS[1], "Studio", 60)]))) == 2
