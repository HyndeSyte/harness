"""Harness 0.26.0: which school runs go on his Gmail calendar ahead is his standing rule.

The school-run sync put both runs on every school day of this week and next, and he took off the ones he doesn't do
each week. Now a stored rule (school_rule.py) says which runs it adds: "pickup:FR" (only Friday pickups), "both" (as
before, and the rule while none is set) or "none". It never takes off or moves a block already there. One card asks
him for it, once; his tap stores it. A plain-words request can set it too, on a card he approves.

The title-rule rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York: Fridays this week and next are Oct 23
and Oct 30. All names are invented.
"""
from datetime import timedelta

import pytest

from harness import effects, render, school_rule
from harness.family_gmail import DROP_TITLE, PICK_TITLE
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g, go, school, school_day  # noqa: F401
from test_school_two_weeks import changes, runs_on

FRIDAY_PICKUPS = [(PICK_TITLE, "2026-10-23", "15:00"), (PICK_TITLE, "2026-10-30", "15:00")]


def two_weeks(rig):
    for d in range(1, 12):           # Thursday Oct 22 through Sunday Nov 1: this week and next
        school_day(rig, days=d)


def set_rule(rig, spec):
    with rig.ledger.tx() as db:
        school_rule.put(rig.ledger, spec, db)


def cards(rig):
    """Each school-runs card he was sent: (text, its button labels)."""
    return [(text, [t for row in buttons for t, _ in row]) for _, text, buttons, _ in rig.bot.sent
            if school_rule.QUESTION in text]


# -- the rule itself --------------------------------------------------------------------------------

def test_the_rule_reads_like_remove_runs_days_plus_both_and_none():
    for spec in ("both", "none", "pickup:FR", "dropoff", "dropoff,pickup:FR", "pickup:MO,pickup:FR"):
        assert school_rule.valid(spec)
    for spec in ("", "fridays", "pickup:FRI", "both,pickup:FR", "pickup:FR,"):
        assert not school_rule.valid(spec)
    assert school_rule.words("pickup:FR") == "only Friday pickups"
    assert school_rule.words("dropoff,pickup:FR") == "only every drop-off and Friday pickups"
    assert school_rule.words("both") == "both runs every school day" and school_rule.words("none") == "none"
    assert school_rule.names("pickup:FR", PICK_TITLE, 4) and not school_rule.names("pickup:FR", PICK_TITLE, 3)
    assert not school_rule.names("pickup:FR", DROP_TITLE, 4)
    assert school_rule.names("pickup:FR", "Maybe busy (school pickup)", 4)
    assert school_rule.names("both", DROP_TITLE, 0) and not school_rule.names("none", PICK_TITLE, 4)


def test_no_rule_stored_means_both(rig):
    assert school_rule.stored(rig.ledger) == "" and school_rule.in_force(rig.ledger) == "both"


# -- the sync ---------------------------------------------------------------------------------------

def test_only_friday_pickups_over_two_weeks(school):
    set_rule(school, "pickup:FR")
    two_weeks(school)
    go(school)
    assert runs_on(school) == FRIDAY_PICKUPS


def test_both_is_what_it_was(school):
    two_weeks(school)
    go(school)
    before = runs_on(school)
    assert len(before) == 22         # both runs, eleven school days
    school.google.calls.clear()
    set_rule(school, "both")
    go(school)
    assert runs_on(school) == before and changes(school) == []


def test_both_set_on_a_fresh_calendar_adds_both_runs(school):
    set_rule(school, "both")
    two_weeks(school)
    go(school)
    assert len(runs_on(school)) == 22


def test_none_adds_nothing(school):
    set_rule(school, "none")
    two_weeks(school)
    go(school)
    assert school.google.live() == {}


def test_blocks_already_on_gmail_outside_the_rule_are_untouched(school):
    two_weeks(school)
    go(school)                       # written under the old way: both runs every day
    before = {k: dict(v) for k, v in school.google.live().items()}
    assert len(before) == 22
    set_rule(school, "pickup:FR")
    school.google.calls.clear()
    for _ in range(3):
        go(school)
    assert changes(school) == [] and school.google.live() == before
    # Over to "none": still nothing taken off.
    set_rule(school, "none")
    for _ in range(3):
        go(school)
    assert changes(school) == [] and school.google.live() == before


def test_a_block_outside_the_rule_still_follows_its_school_day_as_before(school):
    path = school_day(school, days=1)
    school_day(school, days=5)       # Monday Oct 26
    go(school)
    assert len(school.google.live()) == 4
    set_rule(school, "none")
    del school.icloud.events[path]   # Thursday's school day is cancelled on Family: its runs come off, as before
    for _ in range(3):
        go(school)
    assert [r[:2] for r in runs_on(school)] == [(DROP_TITLE, "2026-10-26"), (PICK_TITLE, "2026-10-26")]


def test_a_block_he_removed_by_hand_stays_removed_and_none_comes_back(school):
    school_day(school, days=2)       # Friday Oct 23
    go(school)
    pick = next(k for k, v in school.google.live().items() if v["summary"] == PICK_TITLE)
    school.google.events[pick]["status"] = "cancelled"
    school.google.events[pick]["etag"] = school.google._etag()
    for _ in range(3):
        go(school)
    set_rule(school, "pickup:FR")    # the rule names it, but he took it off: it stays off
    for _ in range(3):
        go(school)
    assert [v["summary"] for v in school.google.live().values()] == [DROP_TITLE]


# -- the one card ------------------------------------------------------------------------------------

def test_one_card_three_buttons_its_tap_stores_the_rule_and_the_next_sync_follows_it(school):
    go(school)
    go(school)
    sent = cards(school)
    assert len(sent) == 1
    text, labels = sent[0]
    assert labels == ["Only Friday pickups", "Both runs every school day", "None"]
    assert school_rule.stored(school.ledger) == ""
    card = next(s for s in school.bot.sent if school_rule.QUESTION in s[1])
    school.press(card, "Only Friday pickups")
    assert school_rule.stored(school.ledger) == "pickup:FR"
    receipt = school.bot.sent[-1][1]
    assert receipt.startswith("Stored: only Friday pickups go on your Gmail calendar ahead. It takes effect at the "
                              "next sync")
    two_weeks(school)
    go(school)
    assert runs_on(school) == FRIDAY_PICKUPS
    assert len(cards(school)) == 1   # never asked again once set


def test_each_button_stores_its_rule(school):
    for label, spec in school_rule.BUTTONS:
        with school.ledger.tx() as db:
            school.ledger.set_meta(school_rule.RULE, "", db)
            school.ledger.set_meta(school_rule.ASKED, "", db)
        school.bot.sent.clear()
        go(school)
        card = next(s for s in school.bot.sent if school_rule.QUESTION in s[1])
        school.press(card, label)
        assert school_rule.stored(school.ledger) == spec


def test_a_restart_does_not_post_it_again(school):
    go(school)
    assert len(cards(school)) == 1
    school.start()                   # a fresh process over the same ledger
    school.c.family_gmail = school.gm
    for _ in range(3):
        go(school)
    assert len(cards(school)) == 1


def test_an_untapped_card_is_posted_again_at_most_once_a_week(school):
    go(school)
    assert len(cards(school)) == 1
    school.advance(days=4)           # it ran out (3 days) untapped
    go(school)
    assert len(cards(school)) == 1
    school.advance(days=2, hours=23)
    go(school)
    assert len(cards(school)) == 1
    school.advance(hours=2)          # a week since it was posted
    go(school)
    go(school)
    assert len(cards(school)) == 2


def test_no_card_without_school_runs_in_use(g):
    go(g)
    go(g)
    assert cards(g) == []


def test_no_card_while_stopped(school):
    from harness import commands
    with school.ledger.tx() as db:
        school.ledger.set_meta("paused", "1", db)          # as /stop leaves it
    assert commands.is_paused(school.ledger)
    go(school)
    assert cards(school) == []


# -- what he sees ------------------------------------------------------------------------------------

def test_the_status_page_and_the_digest_say_which_rule_is_in_force(school):
    go(school)
    assert "School runs put on Gmail ahead: both runs every school day (no rule set yet)" in school.c.status_text()
    since = school.clock() - timedelta(minutes=1)
    set_rule(school, "pickup:FR")
    assert "School runs put on Gmail ahead: only Friday pickups (your rule)" in school.c.status_text()
    with school.ledger.tx() as db:
        school.ledger.set_meta("last_digest_at", since.isoformat(), db)
    assert "School runs on Gmail ahead: only Friday pickups, your rule since the last digest." in \
        school.gm.digest_line()
    with school.ledger.tx() as db:
        school.ledger.set_meta("last_digest_at", (school.clock() + timedelta(minutes=1)).isoformat(), db)
    assert "School runs on Gmail ahead" not in school.gm.digest_line()


# -- in his own words, on a card ---------------------------------------------------------------------

RULE = {"calendar": "gmail", "op": "rule", "title": "school runs", "dates": "", "start": "", "end": "",
        "days": "pickup:FR", "until": "", "location": "", "kind": "runs"}


def test_the_rule_change_has_a_strict_shape():
    check = effects.REGISTRY["calendar_change"].validate
    assert check({"changes": [RULE]}) == {"changes": [RULE]}
    for bad in ({"calendar": "family"}, {"days": "fridays"}, {"days": ""}):
        with pytest.raises(effects.ParamError):
            check({"changes": [{**RULE, **bad}]})
    with pytest.raises(effects.ParamError):
        check({"changes": [{**RULE, "dates": "2026-11-12"}]})
    # A repair never fills in or empties the rule itself.
    fixed, _ = effects.repair_fields({"type": "proposal", "effect_type": "calendar_change", "summary": "s",
                                      "params": {"changes": [{**RULE, "location": None}]}})
    assert fixed["params"]["changes"][0]["days"] == "pickup:FR"


def test_the_card_line_says_the_rule():
    from datetime import datetime, timezone
    line = render.change_line(RULE, "America/New_York", datetime(2026, 11, 11, tzinfo=timezone.utc))
    assert line == "From now on, school runs on your Gmail calendar ahead: only Friday pickups"


@pytest.fixture
def m(ledger, tmp_path, clock):
    from test_plain_commands import Morning
    return Morning(ledger, tmp_path, clock)


def test_a_typed_request_goes_through_a_card_he_approves_and_undo_puts_it_back(m):
    from test_plain_commands import ask
    from test_school_runs_bulk_removal import _approve_cards
    out = m.tells("only block friday pickups ahead", ask(RULE))
    assert out["status"] == "waiting for his tap"
    assert len(_approve_cards(m)) == 1
    assert "only Friday pickups" in m.seen()[-1]
    assert school_rule.stored(m.ledger) == ""          # nothing before his tap
    m.tap("Approve")
    assert school_rule.stored(m.ledger) == "pickup:FR"
    assert any("only Friday pickups go on your Gmail calendar ahead" in x for x in m.seen())
    m.tap("Undo")
    assert school_rule.stored(m.ledger) == ""
