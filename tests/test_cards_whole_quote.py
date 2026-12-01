"""0.24.7, round 3: a card's quote is his whole message, and no card is over Discord's limit.

108's last review held it for two things: the shortened quote kept date clauses but could drop another limit
("only the ones with Bob"), so a card could show less than the request applies; and a grouped card was never
measured against Discord's 2000 characters, so Approve could sit under text the link cut. Now his words are
quoted whole or not at all, and words too long to quote whole are never grouped under; and a card whose final
text is over the limit is never posted: its changes come each on its own card, or it's refused in one line.
All names and ids invented.
"""
from harness import render
from test_one_card_per_ask import (FRIDAYS, TITLE, _approve_cards, _handed_over_late, _lab, _moves,
                                   m)  # noqa: F401  (fixture)
from test_plain_commands import plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

BOB = "only the ones with Bob"


def _texts(m):
    return [m.link.cards[c]["text"] for c in _approve_cards(m)]


def _shown(text):
    """A card as he reads it in Discord (its markdown undone)."""
    return text.replace("\\", "").replace("**", "")


def _never_cut(text):
    """Within Discord's limit as posted, and nothing on it cut to fit."""
    return render.units(text) <= render.DISCORD_LIMIT and "cut to fit" not in text


# -- 1. his words whole, or not grouped ----------------------------------------------------------------

def test_a_long_request_keeps_its_non_date_limit_on_the_card(m):
    _lab(m, FRIDAYS[:3])
    words = ("the computer lab elective has been running long and the kids keep missing the bus home, which has "
             "been a real problem this term, and the teacher agreed it could start later, so move it to 1:15 on "
             f"the next three fridays, {BOB}, and keep the room the same as it is now")
    assert 240 < len(words) <= render.QUOTE_MAX          # 108 cut a message this long; BOB was the part it dropped
    _handed_over_late(m, words, _moves(FRIDAYS[:3]))
    texts = _texts(m)
    assert len(texts) == 1                                    # still one card for the set
    shown = _shown(texts[0])
    assert f"You said: “{words}”" in shown and BOB in shown


def test_a_request_too_long_to_quote_whole_is_never_grouped_and_says_so(m):
    ids = _lab(m, FRIDAYS[:3])
    words = ("the computer lab elective has been running long and the kids keep missing the bus home " * 7
             + f"so move it to 1:15 on the next three fridays, {BOB}")
    assert len(words) > render.QUOTE_MAX
    _handed_over_late(m, words, _moves(FRIDAYS[:3]))
    texts = [_shown(t) for t in _texts(m)]
    assert len(texts) == 3                                    # each change on its own card, as before 0.24.7
    for day, text in zip(("Friday", "Nov 20", "Nov 27"), texts):
        assert day in text
        assert "You said" not in text and "…" not in text   # no cut quote above an Approve
        assert "Your message is too long to quote whole here, so it isn't quoted." in text.splitlines()
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 3


def test_a_grouped_card_whose_words_are_too_long_lists_each_change_instead():
    sets = ["Move PT to 1:15, Fri Nov 13, 20"]
    each = ["Move PT to 1:15 on Fri Nov 13", "Move PT to 1:15 on Fri Nov 20"]
    card = render.plain(render.change_card(sets, ["it's a school day."], too_long=True, each=each))
    assert card.splitlines() == [
        "Change your calendar? Move PT to 1:15 on Fri Nov 13", "Move PT to 1:15 on Fri Nov 20",
        "⚠ Check: it's a school day.",
        "Your message is too long to quote whole here, so it isn't quoted, and each change is on a line of its own."]
    # A card that wouldn't show the quote anyway (no warning) keeps its sets.
    assert render.change_card(sets, [], too_long=True, each=each).count("\n") == 0


def test_a_newer_notes_quote_on_a_card_is_never_cut():
    note = "A newer note, “" + "move it to 1:15 but " * 20 + BOB + "”, doesn't speak to the earlier card."
    card = render.plain(render.change_card(["Move PT to 1:15 today"], [render.escape(note)]))
    assert BOB + "”" in card and "You said" not in card


# -- 2. never over Discord's limit -------------------------------------------------------------------------

def _crowded(m):
    """Twelve Fridays, eleven of them edited on their own before (a line each), a long name, and a long message
    of his with characters Discord's markdown escapes: a card well over 2000 characters as one."""
    ids = _lab(m)
    name = (TITLE + " with the robotics club and the after school chess group, room 12 in the north building, "
            "with snacks after for the whole group")
    for e in m.gmail.events.values():
        e["summary"] = name
    for n, uid in enumerate(ids[1:], 1):
        m.gmail.events[uid]["location"] = f"Room {n}"
    words = (f"move the lab elective to 1:15 on fridays through january ({BOB}, not Sam) " * 7)[:595].rstrip()
    assert len(words) <= render.QUOTE_MAX
    _handed_over_late(m, words, [dict(c, title=name) for c in _moves(FRIDAYS)])
    return ids, words


def test_a_twelve_date_card_over_the_limit_comes_as_cards_within_it_each_whole(m):
    ids, words = _crowded(m)
    texts = _texts(m)
    assert len(texts) == 12                                  # the one card would have been over: never posted
    for day, text in zip(FRIDAYS, texts):
        assert _never_cut(text), render.units(text)
        shown = _shown(text)
        assert (f"{day:%b} {day.day}" if day != FRIDAYS[0] else "Friday") in shown.splitlines()[0]
        assert f"You said: “{words}”" in shown               # his whole message, BOB included
    assert all(_never_cut(c["text"]) for c in m.link.cards.values())
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 12


def test_every_card_posted_is_measured_as_discord_gets_it():
    # Markdown escapes count: 1990 characters of brackets are well over 2000 once escaped.
    assert render.fits_discord("x" * render.DISCORD_LIMIT)
    assert not render.fits_discord("x" * (render.DISCORD_LIMIT + 1))
    assert not render.fits_discord("(" * 1990)


def test_a_card_over_the_limit_with_nothing_to_split_is_refused_in_one_plain_line(m, monkeypatch):
    ids = _lab(m, FRIDAYS[:3])
    monkeypatch.setattr(render, "DISCORD_LIMIT", 120)       # even one change's card is over
    out = _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    assert not _approve_cards(m)
    said = m.seen()[-1]
    assert said.startswith("Nothing changed: the card for this is longer than Discord shows in one message")
    assert "\n" not in said and out["status"] != "waiting for his tap"
    assert m.ledger.db.execute("SELECT COUNT(*) FROM approvals").fetchone()[0] == 0     # nothing to approve
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 3
