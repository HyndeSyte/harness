"""Harness 0.26.0: which school runs go on his Gmail calendar ahead is his standing rule.

The school-run sync put both runs on every school day of this week and next, and he took off the ones he doesn't do
each week. Now a stored rule (school_rule.py) says which runs it adds: "pickup:FR" (only Friday pickups), "both" (as
before, and the rule while none is set) or "none". It never takes off or moves a block already there. One card asks
him for it, once; his tap stores it. A plain-words request can set it too, on a card he approves.

The title-rule rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York: Fridays this week and next are Oct 23
and Oct 30. All names are invented.
"""
import json
from datetime import datetime, timedelta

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
    assert receipt == ("Stored: only Friday pickups go on your Gmail calendar ahead. The rule applies to every run "
                       "added from now on. Runs already on your calendar stay; ask me to take any off.")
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


# -- fix round of #155 -------------------------------------------------------------------------------

def card_of(rig):
    return next(s for s in rig.bot.sent if school_rule.QUESTION in s[1])


# 1. One card, one answer.

def test_a_sibling_tap_after_the_first_leaves_the_rule_and_the_card_shows_the_choice(school):
    go(school)
    card = card_of(school)
    school.press(card, "Only Friday pickups")
    assert school_rule.stored(school.ledger) == "pickup:FR"
    rev = school_rule.revision(school.ledger)
    school.press(card, "None")                                    # the other button, on the same card
    school.press(card, "Both runs every school day")
    assert school_rule.stored(school.ledger) == "pickup:FR" and school_rule.revision(school.ledger) == rev
    # The card was edited to show what's stored, its three buttons gone.
    shown = [b for _, mid, b in school.bot.edits if mid == card[3]]
    assert shown and [t for row in shown[-1] for t, _ in row] == ["Stored: Only Friday pickups"]
    # Even past the buttons' own single use: a sibling's target on its own is refused by the rule's card check.
    sib = school.ledger.db.execute("SELECT target FROM choices WHERE kind=? AND target LIKE '%\"none\"%'",
                                   (school_rule.KIND,)).fetchone()["target"]
    assert "nothing changed" in school_rule.on_choice(school.ledger, sib)
    assert school_rule.stored(school.ledger) == "pickup:FR" and school_rule.revision(school.ledger) == rev


def test_a_tap_counts_only_on_the_current_card(school):
    go(school)
    old = school.ledger.db.execute("SELECT target FROM choices WHERE kind=? AND target LIKE '%\"both\"%'",
                                   (school_rule.KIND,)).fetchone()["target"]
    with school.ledger.tx() as db:                               # a newer card took its place
        asked = json.loads(school.ledger.get_meta(school_rule.ASKED))
        school.ledger.set_meta(school_rule.ASKED, json.dumps({**asked, "id": "another"}), db)
    assert "nothing changed" in school_rule.on_choice(school.ledger, old)
    assert school_rule.state(school.ledger) == ("absent", "")


@pytest.fixture
def m(ledger, tmp_path, clock):
    from test_plain_commands import Morning
    return Morning(ledger, tmp_path, clock)


from harness.handover import Handover  # noqa: E402


def school_card(m):
    """The school-runs card, posted to him on the link."""
    assert school_rule.ask(m.ledger, m.c.config.owner_user_id, m.ledger.now(), "America/New_York")
    m.c.tick()
    return next(cid for cid in m.link.cards if school_rule.QUESTION in m.link.cards[cid]["text"])


def test_a_card_tap_after_a_typed_approval_leaves_the_rule(m):
    from test_plain_commands import ask
    cid = school_card(m)
    none = next(c["custom_id"] for r in m.link.cards[cid]["rows"] for c in r["components"] if c["label"] == "None")
    m.tells("only block friday pickups ahead", ask(RULE))
    m.tap("Approve")
    assert school_rule.stored(m.ledger) == "pickup:FR"
    rev = school_rule.revision(m.ledger)
    assert json.loads(m.ledger.get_meta(school_rule.ASKED))["open"] is False   # the approval retired the card
    m.send(Handover(kind="press", press={"id": "90999", "token": "t", "app": "999", "custom_id": none,
                                         "message_id": str(cid)}))   # his tap on the card's old None button
    assert m.link.answers[-1][1] == "Already done."            # refused as used up, on the right card
    assert school_rule.stored(m.ledger) == "pickup:FR" and school_rule.revision(m.ledger) == rev
    labels = [c["label"] for r in m.link.cards[cid]["rows"] for c in r["components"]]
    assert "None" not in labels and "Stored: Only Friday pickups" in labels


# 2. Undo only what it set.

def test_typed_set_then_a_card_tap_then_undo_leaves_the_tapped_rule(m):
    from test_plain_commands import ask
    m.tells("only block friday pickups ahead", ask(RULE))
    m.tap("Approve")
    assert school_rule.stored(m.ledger) == "pickup:FR"
    with m.ledger.tx() as db:                    # what's stored becomes unreadable, so the card may ask again
        m.ledger.set_meta(school_rule.RULE, "fridays", db)
    school_card(m)
    m.tap("Both runs every school day")
    assert school_rule.stored(m.ledger) == "both"
    m.tap("Undo")
    assert school_rule.stored(m.ledger) == "both"
    assert any("your school-runs rule was changed since, so I left it as it is" in x for x in m.seen())


def test_every_write_moves_the_revision_on_by_either_path(school):
    assert school_rule.revision(school.ledger) == 0
    go(school)
    school.press(card_of(school), "None")                        # the card's path
    assert school_rule.revision(school.ledger) == 1
    with school.ledger.tx() as db:                               # the typed path's write, and its Undo, use put too
        assert school_rule.put(school.ledger, "pickup:FR", db) == 2
        assert school_rule.put(school.ledger, None, db) == 3


def test_undo_back_to_no_rule_does_not_post_the_card_at_once(m):
    from test_plain_commands import ask
    m.tells("only block friday pickups ahead", ask(RULE))
    m.tap("Approve")
    m.tap("Undo")
    assert school_rule.state(m.ledger) == ("absent", "")
    assert not school_rule.due(m.ledger, m.ledger.now())
    assert not school_rule.due(m.ledger, m.ledger.now() + timedelta(days=6))
    assert school_rule.due(m.ledger, m.ledger.now() + school_rule.ASK_AGAIN)


# 3. A rule that can't be read.

def test_a_corrupt_stored_rule_adds_no_new_runs_warns_and_says_so(school, caplog):
    import logging
    with school.ledger.tx() as db:
        school.ledger.set_meta(school_rule.RULE, "pickup:FRI", db)
    assert school_rule.state(school.ledger) == ("invalid", "")
    two_weeks(school)
    with caplog.at_level(logging.WARNING, logger="harness.school_rule"):
        go(school)
    assert school.google.live() == {}                            # "none": no new runs
    assert any("can't be read" in r.getMessage() for r in caplog.records)
    line = "Problem: the school-runs rule can't be read, so no new school runs are added. Set it again."
    assert line in school.c.status_text()
    assert line in school.gm.digest_line()
    assert len(cards(school)) == 1                               # the card may ask again
    school.press(card_of(school), "Only Friday pickups")
    assert school_rule.state(school.ledger) == ("set", "pickup:FR")
    go(school)
    assert runs_on(school) == FRIDAY_PICKUPS and line not in school.c.status_text()


# 4. The card's gate, and when it counts as asked.

def test_the_card_comes_with_school_runs_in_use_whether_family_adds_are_on_or_not(school):
    from harness.family_add import ENABLED
    with school.ledger.tx() as db:
        school.ledger.set_meta(ENABLED, "0", db)
    assert not school.fa.enabled()
    go(school)
    assert len(cards(school)) == 1


def test_the_card_counts_as_asked_only_once_posted_and_runs_out_from_then(school):
    from fakes import chat_error
    school.bot.fail_sends = [chat_error(500, "down")] * 3
    go(school)
    assert cards(school) == []
    card = json.loads(school.ledger.get_meta(school_rule.ASKED))
    assert card["open"] and "at" not in card                    # queued, not asked
    assert not school_rule.due(school.ledger, school.clock())   # and never queued twice meanwhile
    for _ in range(6):
        school.advance(hours=6)
        go(school)
        if cards(school):
            break
    assert len(cards(school)) == 1
    posted = school.clock()
    card = json.loads(school.ledger.get_meta(school_rule.ASKED))
    assert abs((datetime.fromisoformat(card["at"]) - posted).total_seconds()) < 600
    ends = {datetime.fromisoformat(r["expires_at"]) for r in school.ledger.db.execute(
        "SELECT expires_at FROM choices WHERE kind=?", (school_rule.KIND,)).fetchall()}
    assert len(ends) == 1 and abs((ends.pop() - posted).total_seconds() - school_rule.CARD_TTL_S) < 600
    # The weekly re-ask runs from the post, not the queueing.
    at = datetime.fromisoformat(card["at"])
    assert not school_rule.due(school.ledger, at + school_rule.ASK_AGAIN - timedelta(minutes=1))
    assert school_rule.due(school.ledger, at + school_rule.ASK_AGAIN)


# 5. Wording.

def test_the_card_says_from_now_on_and_that_runs_already_on_stay(school):
    go(school)
    text = card_of(school)[1]
    assert APPLIES in text


# 6. The typed path, as the model shapes it.

def test_a_model_shaped_rule_is_validated_run_and_always_on_a_card(m):
    from harness import calendar_change
    from test_plain_commands import ask
    shaped = {"op": "rule", "kind": "runs", "calendar": "gmail", "title": "school runs", "days": "pickup:FR"}
    fixed, _ = effects.repair_fields({"type": "proposal", "effect_type": "calendar_change", "summary": "s",
                                      "params": {"changes": [shaped]}})
    assert fixed is not None
    effects.REGISTRY["calendar_change"].validate(fixed["params"])
    calendar_change.set_fast_path(m.ledger, True, {"run": "abc123"}, by="1")   # even with changes going straight through
    out = m.tells("only block friday pickups ahead", ask(shaped))
    assert out["status"] == "waiting for his tap"                # the card is forced
    from test_school_runs_bulk_removal import _approve_cards
    assert len(_approve_cards(m)) == 1
    assert "this sets which school runs go on your Gmail calendar ahead" in m.seen()[-1]
    assert school_rule.state(m.ledger) == ("absent", "") and school_rule.revision(m.ledger) == 0
    m.tap("Approve")
    assert school_rule.stored(m.ledger) == "pickup:FR"


# 7. A school day re-created on Family.

def test_a_recreated_school_day_loses_its_old_runs_and_gets_only_the_rules(school):
    path = school_day(school, days=2)                            # Friday Oct 23
    go(school)
    assert len(school.google.live()) == 2                        # both, written before the rule
    set_rule(school, "pickup:FR")
    href, ics = path, school.icloud.events[path][1]
    uid = href.rsplit("/", 1)[1].removesuffix(".ics")
    del school.icloud.events[href]
    school.icloud.seed(href.replace(uid, "remade-1"), ics.replace(f"UID:{uid}", "UID:remade-1"))
    for _ in range(4):
        go(school)
    assert runs_on(school) == [FRIDAY_PICKUPS[0]]


# -- 0.26.1: follow-ups to the outside review of 0.26.0 ----------------------------------------------

APPLIES = ("The rule applies to every run added from now on. Runs already on your calendar stay; "
           "ask me to take any off.")


# 1. Undo after a repair puts the unreadable rule back.

def test_undo_of_a_typed_rule_over_an_unreadable_one_puts_the_unreadable_one_back(m):
    from test_plain_commands import ask
    with m.ledger.tx() as db:
        m.ledger.set_meta(school_rule.RULE, "pickup:FRI", db)
    assert school_rule.state(m.ledger) == ("invalid", "")
    m.tells("only block friday pickups ahead", ask(RULE))
    m.tap("Approve")
    assert school_rule.stored(m.ledger) == "pickup:FR"
    m.tap("Undo")
    assert m.ledger.get_meta(school_rule.RULE) == "pickup:FRI"        # exactly what was there, not "no rule"
    assert school_rule.state(m.ledger) == ("invalid", "") and school_rule.in_force(m.ledger) == "none"
    assert not any("your school-runs rule was changed since" in x for x in m.seen())


def test_corrupt_rule_typed_approve_undo_then_the_sync_adds_nothing_new(school):
    from harness.calendar_change import CalendarChange
    with school.ledger.tx() as db:
        school.ledger.set_meta(school_rule.RULE, "pickup:FRI", db)
    cc = CalendarChange(school.ledger, None, None, enabled=lambda: True, address=lambda: "x",
                        tz="America/New_York")
    entry = cc._rule(RULE).run()                                       # the typed rule, as his Approve runs it
    assert entry["before"] is None and entry["before_unreadable"] == "pickup:FRI"
    assert school_rule.stored(school.ledger) == "pickup:FR"
    assert cc._undo_step(entry, {}) == "ok"                            # his Undo
    assert school_rule.state(school.ledger) == ("invalid", "")
    two_weeks(school)
    for _ in range(2):
        go(school)
    assert school.google.live() == {}                                  # no new runs, never "both"


def test_undo_over_no_rule_still_goes_back_to_no_rule(school):
    from harness.calendar_change import CalendarChange
    cc = CalendarChange(school.ledger, None, None, enabled=lambda: True, address=lambda: "x",
                        tz="America/New_York")
    entry = cc._rule(RULE).run()
    assert "before_unreadable" not in entry
    assert cc._undo_step(entry, {}) == "ok"
    assert school_rule.state(school.ledger) == ("absent", "") and school_rule.in_force(school.ledger) == "both"


def test_put_back_unreadable_takes_only_an_unreadable_value(school):
    with school.ledger.tx() as db:
        for bad in ("pickup:FR", ""):
            with pytest.raises(ValueError):
                school_rule.put(school.ledger, None, db, unreadable=bad)
        with pytest.raises(ValueError):
            school_rule.put(school.ledger, "both", db, unreadable="pickup:FRI")


# 2. The same words everywhere.

def test_the_applies_words_are_the_same_on_the_card_the_receipt_the_typed_card_and_docs(school, m):
    from pathlib import Path
    from test_plain_commands import ask
    assert school_rule.APPLIES == APPLIES
    go(school)
    card = card_of(school)
    assert APPLIES in card[1]
    school.press(card, "Only Friday pickups")
    assert school.bot.sent[-1][1].endswith(APPLIES)                    # the receipt
    m.tells("only block friday pickups ahead", ask(RULE))
    assert f"From now on, only Friday pickups go on your Gmail calendar ahead. {APPLIES}" in m.seen()[-1]
    docs = " ".join((Path(__file__).parent.parent / "harness" / "DOCS.md").read_text(encoding="utf-8").split())
    assert APPLIES in docs
    assert "next new week" not in docs and "next new week" not in school_rule.APPLIES


# 3. A school-runs rule never shares a proposal.

def test_a_runs_rule_mixed_with_another_change_is_refused_at_validation():
    check = effects.REGISTRY["calendar_change"].validate
    other = {"calendar": "gmail", "op": "remove", "title": "Dentist", "dates": "2026-11-12", "start": "",
             "end": "", "days": "", "until": "", "location": ""}
    check({"changes": [other]})
    for changes in ([RULE, other], [other, RULE], [RULE, {**RULE, "days": "none"}]):
        with pytest.raises(effects.ChangeRefusal, match="on its own"):
            check({"changes": changes})
    assert check({"changes": [RULE]}) == {"changes": [RULE]}


def test_the_model_is_told_to_send_it_on_its_own():
    from harness import prompts
    assert "never with another change in the same proposal" in prompts.__dict__.get("SYSTEM", "") or any(
        isinstance(v, str) and "rule with kind runs" in v and "never with another change in the same proposal" in v
        for v in prompts.__dict__.values())


# 4. A tap whose nonce is still live, after a rule was stored without retiring the card.

def test_a_live_tap_after_a_rule_stored_since_the_card_was_made_stores_nothing(school, monkeypatch):
    go(school)
    card = card_of(school)
    with monkeypatch.context() as patched:                             # as a race with retire would leave it
        patched.setattr(school_rule, "retire", lambda *a, **k: False)
        set_rule(school, "none")
    assert json.loads(school.ledger.get_meta(school_rule.ASKED))["open"] is True
    live = school.ledger.db.execute("SELECT COUNT(*) AS n FROM choices WHERE kind=? AND consumed_at IS NULL",
                                    (school_rule.KIND,)).fetchone()["n"]
    assert live == 3                                                   # its buttons are still live
    rev = school_rule.revision(school.ledger)
    school.press(card, "Only Friday pickups")
    assert school_rule.stored(school.ledger) == "none" and school_rule.revision(school.ledger) == rev
    assert any("was set since that card was posted, so nothing changed" in s[1] for s in school.bot.sent)
    assert json.loads(school.ledger.get_meta(school_rule.ASKED))["open"] is False   # and the card is retired


# 5. A rule stored while the card is on its way.

def _store_mid_send(school, monkeypatch, spec):
    real = school_rule.posting

    def posting(ledger, binds):
        real(ledger, binds)
        set_rule(school, spec)                                         # between posting() and choices.bind()
    monkeypatch.setattr(school_rule, "posting", posting)
    go(school)
    monkeypatch.setattr(school_rule, "posting", real)
    go(school)                                                         # the edit goes out


def test_a_rule_stored_while_the_card_is_sent_edits_the_card_once_posted(school, monkeypatch):
    _store_mid_send(school, monkeypatch, "pickup:FR")
    card = card_of(school)
    asked = json.loads(school.ledger.get_meta(school_rule.ASKED))
    assert asked["open"] is False and "unbound" not in asked
    shown = [b for _, mid, b in school.bot.edits if mid == card[3]]
    assert shown and [t for row in shown[-1] for t, _ in row] == ["Stored: Only Friday pickups"]
    rev = school_rule.revision(school.ledger)
    school.press(card, "None")                                         # its old buttons stay used up
    assert school_rule.stored(school.ledger) == "pickup:FR" and school_rule.revision(school.ledger) == rev


def test_back_to_no_rule_while_the_card_is_sent_takes_its_buttons_off(school, monkeypatch):
    _store_mid_send(school, monkeypatch, None)
    card = card_of(school)
    assert [b for _, mid, b in school.bot.edits if mid == card[3]][-1] in (None, [], ())


def test_a_card_killed_before_it_went_leaves_no_edit(school):
    from fakes import chat_error
    school.bot.fail_sends = [chat_error(500, "down")] * 3
    go(school)                                                         # queued, not sent
    set_rule(school, "pickup:FR")
    school.bot.fail_sends = []
    for _ in range(3):
        school.advance(hours=1)
        go(school)
    assert cards(school) == []
    assert school.ledger.db.execute("SELECT COUNT(*) AS n FROM outbox WHERE kind IN ('rebutton','unbutton')"
                                    " AND text IN (SELECT CAST(message_id AS TEXT) FROM choices WHERE kind=?)",
                                    (school_rule.KIND,)).fetchone()["n"] == 0
    assert not school.ledger.db.execute("SELECT 1 FROM events WHERE kind='school_runs_rule_card_retired_late'"
                                        ).fetchone()
