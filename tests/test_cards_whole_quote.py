"""0.24.7, round 3: a card's quote is his whole message, and no card is over Discord's limit.

108's last review held it for two things: the shortened quote kept date clauses but could drop another limit
("only the ones with Bob"), so a card could show less than the request applies; and a grouped card was never
measured against Discord's 2000 characters, so Approve could sit under text the link cut. Now his words are
quoted whole or not at all, and words too long to quote whole are never grouped under; and a card whose final
text is over the limit is never posted: its changes come each on its own card, or it's refused in one line.
Review round 1 of #115: grouping never depends on how long his message is (a long one only loses its quote, and
only when the card can't hold it whole), a card over the limit splits by change and never by date, a warning
for only some dates names them on its own line, and no quote can ping anyone. All names and ids invented.
"""
from harness import render
from test_one_card_per_ask import (ALL_FRIDAYS, FRIDAYS, TITLE, _approve_cards, _handed_over_late, _lab, _moves,
                                   m)  # noqa: F401  (fixture)
from test_plain_commands import MOVE_PT, plain_prompt  # noqa: F401  (autouse)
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


def test_a_long_message_still_groups_one_change_on_several_dates_and_is_quoted_whole(m):
    # Review round 1 of #115: he often dictates; a message over 600 characters keeps one card per ask.
    ids = _lab(m, FRIDAYS[:3])
    words = ("the computer lab elective has been running long and the kids keep missing the bus home " * 7
             + f"so move it to 1:15 on the next three fridays, {BOB}")
    assert len(words) > 600
    _handed_over_late(m, words, _moves(FRIDAYS[:3]))
    texts = _texts(m)
    assert len(texts) == 1                                    # one card for the set, whatever its length
    shown = _shown(texts[0])
    assert "Fri Nov 13, 20, 27, Gmail" in shown.splitlines()[0]
    assert f"You said: “{words}”" in shown                   # whole, since the card still fits
    assert _never_cut(texts[0])
    m.tap("Approve")
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:15"] * 3


def test_a_message_too_long_for_the_card_is_just_above_it_and_every_date_and_change_is_on_it(m):
    ids = _lab(m, FRIDAYS)
    words = (f"move the lab elective to 1:15 on every friday through january ({BOB}) " * 30).strip()
    assert render.units(words) > render.DISCORD_LIMIT
    _handed_over_late(m, words, _moves(FRIDAYS))
    texts = _texts(m)
    assert len(texts) == 1                                    # still grouped: only the quote is affected
    shown = _shown(texts[0])
    assert ALL_FRIDAYS in shown.splitlines()[0] and "1:15 to 3:00" in shown.splitlines()[0]
    # Review round 2 of #115: his whole message is just above, and the card says so (test_cards_round2.py).
    assert render.QUOTE_ABOVE in shown.splitlines() and "You said" not in shown
    assert _never_cut(texts[0])
    m.tap("Approve")
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:15"] * 12


def test_the_just_above_line_keeps_every_set_line():
    sets = ["Move PT to 1:15, Fri Nov 13, 20", "⚠ Fri Nov 20: the room is booked then."]
    card = render.plain(render.change_card(sets, ["it's a school day."], above=True))
    assert card.splitlines() == ["Change your calendar? Move PT to 1:15, Fri Nov 13, 20",
                                 "⚠ Fri Nov 20: the room is booked then.", "⚠ Check: it's a school day.",
                                 render.QUOTE_ABOVE]
    assert not hasattr(render, "scope_quote") and not hasattr(render, "TOO_LONG_TO_QUOTE")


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


def test_a_crowded_twelve_date_card_stays_one_card_with_his_words_just_above(m):
    # Review round 1 of #115: the same change on twelve dates is one change, never a card per date. With his
    # words it would be over Discord's limit, so it says it can't quote them and keeps every line.
    ids, words = _crowded(m)
    texts = _texts(m)
    assert len(texts) == 1
    assert _never_cut(texts[0]), render.units(texts[0])
    shown = _shown(texts[0])
    assert render.QUOTE_ABOVE in shown.splitlines() and "You said" not in shown
    lines = shown.splitlines()
    assert "1:15 to 3:00 Friday" in lines[0]                 # the first Friday is this week's
    for day in FRIDAYS[1:]:                                  # each day edited before still has its line
        assert f"⚠ Fri {day:%b} {day.day} not changed: it was already edited on its own before, so it stays as it " \
               "is." in lines                            # each day edited before still has its line
    assert all(_never_cut(c["text"]) for c in m.link.cards.values())
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 12


def test_a_card_over_the_limit_splits_by_change_and_a_set_of_dates_stays_one_card(m, monkeypatch):
    # Review round 1 of #115: overflow keeps the unit. A card with two different changes (three Fridays of the
    # elective, and PT) that is over the limit comes as two cards, the three dates together on one.
    from harness import effects as fx
    ids = _lab(m, FRIDAYS[:3])
    d = fx.REGISTRY[fx.CALENDAR_CHANGE]
    params = d.validate({"changes": [dict(c, kind="", every="") for c in _moves(FRIDAYS[:3]) + [MOVE_PT]]})
    real = render.fits_discord
    monkeypatch.setattr(render, "fits_discord", lambda card: real(card) and not (TITLE in card and "PT to" in card))
    with m.ledger.tx() as db:
        job = m.ledger.made_job(m.c.config.owner_user_id, "From his mail", kind="mail_family", db=db)
    m.c.runner._offer(m.ledger.job(job), d, params, {"source": "mail"}, [], None, may_split=set())
    m.c.tick()
    texts = [_shown(t) for t in _texts(m)]
    assert len(texts) == 2, texts
    lab = [t for t in texts if TITLE in t]
    assert len(lab) == 1 and "Fri Nov 13, 20, 27, Gmail" in lab[0].splitlines()[0]
    assert any("PT to 11:30" in t for t in texts)
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 3


def test_a_single_set_over_the_limit_is_refused_never_split_by_date(m, monkeypatch):
    ids = _lab(m, FRIDAYS[:3])
    monkeypatch.setattr(render, "DISCORD_LIMIT", 300)       # the set's card is over even without his words
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    assert not _approve_cards(m)
    assert m.seen()[-1].startswith("Nothing changed: the card for this is longer than Discord shows")
    assert [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids] == ["13:00"] * 3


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


# -- 3. warnings by date -----------------------------------------------------------------------------------

def test_two_different_warnings_for_some_dates_each_name_their_dates_on_one_card(m):
    from harness.calendar_change import Part
    cc = m.cc
    moves = _moves(FRIDAYS[:4])
    parts = [Part(f"Move it {d}", f"Moved it {d}", [], name=TITLE, change=c,
                  warns=["it's a school day."] + ["the room is booked then."] * (i in (1, 3))
                  + ["the teacher is away."] * (i == 2))
             for i, (d, c) in enumerate(zip(FRIDAYS, moves))]
    cc._check_words = ""
    lines, dated = cc._summary(parts)
    assert lines[1:] == ["⚠ Fri Nov 20; Dec 4: the room is booked then.", "⚠ Fri Nov 27: the teacher is away."]
    assert dated == ["the room is booked then.", "the teacher is away."]
    # The card: both dated lines, and the one warning every date shares on the single warning line.
    card = render.plain(render.change_card(lines, ["it's a school day."], quote="move it"))
    assert card.splitlines()[1:] == ["⚠ Fri Nov 20; Dec 4: the room is booked then.",
                                     "⚠ Fri Nov 27: the teacher is away.", "⚠ Check: it's a school day.",
                                     "You said: “move it”"]
    assert card.count("Check:") == 1


def test_a_warning_dated_in_one_set_is_still_said_for_a_change_it_holds_for_whole(m):
    from harness.calendar_change import Part
    cc = m.cc
    moves = _moves(FRIDAYS[:2])
    pt = dict(MOVE_PT, kind="", every="")
    parts = [Part(f"Move it {d}", f"Moved it {d}", [], name=TITLE, change=c,
                  warns=["the room is booked then."] * (i == 1)) for i, (d, c) in enumerate(zip(FRIDAYS, moves))]
    parts.append(Part("Move PT", "Moved PT", [], name="PT", change=pt, warns=["the room is booked then."]))
    cc._check_words = ""
    lines, dated = cc._summary(parts)
    assert "⚠ Fri Nov 20: the room is booked then." in lines
    assert dated == []                                      # PT's own card line still needs it said


# -- 4. no pings from a quote ------------------------------------------------------------------------------

def test_a_quote_can_never_ping_anyone(m):
    from harness.discord_chat import to_markdown
    _lab(m, FRIDAYS[:2])
    words = "lab at 1:15 next two fridays @everyone @here <@42> <@&7> @Sam"
    _handed_over_late(m, words, _moves(FRIDAYS[:2]))
    texts = _texts(m)
    assert len(texts) == 1
    out = texts[0]
    assert "@everyone" not in out and "@here" not in out and "<@4" not in out and "<@&" not in out
    assert out.count("@" + render.WORD_JOINER) == 5           # every @ is inert, nothing else of his changed
    assert _shown(out).replace(render.WORD_JOINER, "").count(words.replace("<", "").replace(">", "")[:40]) == 1
    card = render.change_card(["Move PT"], ["x."], quote="@everyone")
    assert "@\u2060everyone" in to_markdown(card)
