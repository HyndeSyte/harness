"""School runs made ahead of time (Harness 0.24.5, Dane's rule of Nov 28): none, but Friday pickups this
school term, from one dated setting (school_runs_ahead). Blocks made ahead before that come off, each one
only if it's the add-on's own and unchanged, with one digest line and no card each. And a receipt saying
Added goes out only for a block written in the last day and found there as written by the latest read."""
import json
from datetime import date, datetime, timedelta

import pytest

from harness import family_gmail
from harness.family_gmail import (DROP_TITLE, PICK_TITLE, RUNS_CLEARED, RUNS_LEFT, SCHOOL_RUNS_AHEAD,
                                  parse_runs_ahead, runs_ahead_from_options)
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, occ, seed, when
from test_family_gmail import EVERY_RUN, count, g, go  # noqa: F401
from test_meaning_live import answer_ex, judged, live, ob  # noqa: F401

# The rigs' clock starts on Wednesday Oct 21, 2026: Monday Oct 26 is five days on.
MON, FRI = 5, 9


def his_rule():
    return parse_runs_ahead(SCHOOL_RUNS_AHEAD)


@pytest.fixture
def school(g):
    g.rules = ()
    g.gm.school_fn = lambda: ("school day",)
    g.gm.runs_fn = his_rule
    g.feeds.window.occurrences.append(occ("Filler", start=when(g, days=40, hour=20)))   # his Gmail is read
    return g


def week(rig):
    for d in range(MON, FRI + 1):
        seed(rig, "School Day", when(rig, days=d, hour=8, minute=30), hours=6.75)


def on_gmail(rig):
    out = []
    for v in rig.google.live().values():
        start = datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY)
        out.append((v["summary"], f"{start:%a} {start:%H:%M}"))
    return sorted(out)


def cards(rig):
    return rig.ledger.db.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]


# -- the setting ---------------------------------------------------------------------------------------

def test_the_default_is_friday_pickups_only():
    rule = parse_runs_ahead(SCHOOL_RUNS_AHEAD)
    friday, thursday = date(2026, 12, 4), date(2026, 12, 3)
    assert rule.readable and rule.allows("pick", friday)
    assert not rule.allows("drop", friday)
    assert not rule.allows("pick", thursday)
    assert not rule.allows("pick", friday - timedelta(days=4))          # Monday


def test_a_dated_rule_ends_on_its_day():
    rule = parse_runs_ahead("Friday pickup until 2026-12-18")
    assert rule.allows("pick", date(2026, 12, 18))
    assert not rule.allows("pick", date(2027, 1, 8))
    assert rule.words() == "Friday pickup until Dec 18, 2026"


@pytest.mark.parametrize("text", ["", "  ", ";"])
def test_empty_allows_none(text):
    rule = parse_runs_ahead(text)
    assert rule.readable and rule.allowed == ()


@pytest.mark.parametrize("text", ["Fridays", "Friday lunch", "Funday pickup", "Friday pickup until soon",
                                  "Friday pickup until 2026-13-40", None, 5])
def test_an_unreadable_rule_allows_none(text):
    rule = parse_runs_ahead(text)
    assert not rule.readable and not rule.allows("pick", date(2026, 12, 4))


def test_the_option_is_read_and_missing_means_his_rule(tmp_path):
    assert runs_ahead_from_options(str(tmp_path)) == his_rule()           # no options file at all
    (tmp_path / "options.json").write_text(json.dumps({"family_school": "School Day"}))
    assert runs_ahead_from_options(str(tmp_path)) == his_rule()           # an install from before the option
    (tmp_path / "options.json").write_text(json.dumps({"school_runs_ahead": ""}))
    assert runs_ahead_from_options(str(tmp_path)).allowed == ()
    (tmp_path / "options.json").write_text(json.dumps({"school_runs_ahead": "Friday pickup until 2026-12-18"}))
    assert runs_ahead_from_options(str(tmp_path)).allows("pick", date(2026, 12, 18))


def test_config_yaml_carries_the_option_with_his_rule_as_default():
    import yaml
    from pathlib import Path
    cfg = yaml.safe_load((Path(__file__).resolve().parents[1] / "harness" / "config.yaml").read_text())
    assert cfg["options"]["school_runs_ahead"] == SCHOOL_RUNS_AHEAD
    assert cfg["schema"]["school_runs_ahead"] == "str?"


# -- what's made ---------------------------------------------------------------------------------------

def test_no_drop_off_or_monday_to_thursday_pickup_only_the_friday_pickup(school):
    week(school)
    go(school)
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]


def test_no_friday_pickup_past_the_rules_last_day(school):
    end = when(school, days=FRI - 1).date().isoformat()                  # the Thursday before
    school.gm.runs_fn = lambda: parse_runs_ahead(f"Friday pickup until {end}")
    week(school)
    go(school)
    assert school.google.live() == {}
    assert count(school, "family_gmail_added") == 0


def test_with_the_setting_emptied_none_is_made(school):
    school.gm.runs_fn = lambda: parse_runs_ahead("")
    week(school)
    go(school)
    assert school.google.live() == {}


def test_an_unreadable_setting_makes_none_and_the_status_says_so(school):
    school.gm.runs_fn = lambda: parse_runs_ahead("every day")
    week(school)
    go(school)
    assert school.google.live() == {}
    assert "school_runs_ahead setting can't be read" in school.gm.status_line()


def test_judged_school_runs_in_live_mode_follow_the_same_rule(live):
    live.gm.runs_fn = his_rule
    live.feeds.window.occurrences.append(occ("Filler", start=when(live, days=40, hour=20)))   # his Gmail is read
    days = {}
    for d in (MON, FRI):
        start = when(live, days=d, hour=8, minute=30)
        seed(live, "Day at school", start, hours=6.75)
        days[d] = start
    eid = answer_ex(live, "Day at school", ["transport"])
    live.judge.script = [judged(ob("transport", s, s + timedelta(hours=6.75), place="school"), cites=[eid])
                         for s in days.values()]
    for _ in range(3):
        go(live)
    assert [t for t, _ in on_gmail(live)] == [PICK_TITLE]
    assert on_gmail(live)[0][1] == "Fri 15:00"


# -- what was made before comes off ------------------------------------------------------------------------

def made_ahead_before(rig):
    """A week of runs as the add-on made them before this release: every one."""
    rig.gm.runs_fn = lambda: EVERY_RUN
    week(rig)
    go(rig)
    go(rig)
    assert len(rig.google.live()) == 10
    rig.gm.runs_fn = his_rule


def test_old_blocks_come_off_only_the_friday_pickup_stays_and_no_card_each(school):
    made_ahead_before(school)
    before = cards(school)
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]
    assert count(school, RUNS_CLEARED) == 9
    assert cards(school) == before                                       # not one card for any of them
    line = school.gm.digest_line()
    assert "School runs on Gmail: took off 9 school-run blocks made ahead of time (only Friday pickup ahead now)." in line
    assert "Left" not in line
    go(school)                                                           # and never written again
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]
    assert count(school, "family_gmail_added") == 10


def test_a_block_someone_changed_is_left_alone_and_counted(school):
    made_ahead_before(school)
    [moved] = [uid for uid, v in school.google.live().items() if v["summary"] == DROP_TITLE
               and datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).strftime("%a") == "Mon"]
    start = when(school, days=MON, hour=7, minute=30)
    school.google.hand_edit(moved, start={"dateTime": start.isoformat()},
                            end={"dateTime": (start + timedelta(hours=1)).isoformat()})
    go(school)
    assert sorted(on_gmail(school)) == [(DROP_TITLE, "Mon 07:30"), (PICK_TITLE, "Fri 15:00")]
    assert (count(school, RUNS_CLEARED), count(school, RUNS_LEFT)) == (8, 1)
    assert "took off 8 school-run blocks" in school.gm.digest_line()
    assert "Left 1 alone: it was changed on Gmail, so it is yours." in school.gm.digest_line()
    go(school)
    assert school.google.events[moved]["status"] != "cancelled"          # still his


def test_a_block_that_changes_between_the_list_and_the_removal_is_left_alone(school, monkeypatch):
    made_ahead_before(school)
    monkeypatch.setattr(school.gm.google, "still_ours", lambda address, block: False)
    go(school)
    assert len(school.google.live()) == 10                               # nothing taken off
    assert count(school, RUNS_CLEARED) == 0 and count(school, RUNS_LEFT) == 9


def test_a_school_run_block_it_didnt_make_is_never_touched(school):
    made_ahead_before(school)
    start = when(school, days=MON + 1, hour=15)
    school.google.events["hisownpickup"] = {
        "id": "hisownpickup", "status": "confirmed", "summary": PICK_TITLE, "etag": '"x"',
        "start": {"dateTime": start.isoformat()}, "end": {"dateTime": (start + timedelta(hours=1)).isoformat()}}
    go(school)
    assert school.google.events["hisownpickup"]["status"] == "confirmed"
    assert DELETE_OF(school, "hisownpickup") == []


def DELETE_OF(rig, uid):
    return [c for c in rig.google.calls if c[0] == "DELETE" and c[1].endswith("/" + uid)]


def test_each_removal_is_read_again_by_its_id_and_made_only_to_that_version(school):
    made_ahead_before(school)
    school.google.calls.clear()
    go(school)
    deletes = [c for c in school.google.calls if c[0] == "DELETE"]
    assert len(deletes) == 9
    for _, path in deletes:                                              # each read by its id just before
        i = school.google.calls.index(("DELETE", path))
        assert ("GET", path) in school.google.calls[:i]


# -- receipts ------------------------------------------------------------------------------------------

def receipt_rig(live, *, made_ago=timedelta(0), state="live", missing=0, row=True):
    """A receipt read back as found ('new'), and the block record it is for."""
    now = live.clock()
    start = now + timedelta(days=3)
    made = (now - made_ago).isoformat()
    with live.ledger.tx() as db:
        db.execute("INSERT INTO meaning_receipts(id, gmail_key, title, said, start, end, features, state, action,"
                   " created_at, updated_at) VALUES(?,?,?,?,?,?,?,'new','',?,?)",
                   ("k" * 24 + ".0", "k" * 32, PICK_TITLE, "School Day", start.isoformat(),
                    (start + timedelta(minutes=45)).isoformat(), json.dumps({"said": "School Day"}), made, made))
        if row:
            db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state,"
                       " missing, created_at, updated_at, place, rewritten, seen)"
                       " VALUES(?,?,0,'',?,?,?,?,?,?,?,'',0,1)",
                       ("k" * 32, "e" * 26, PICK_TITLE, start.isoformat(),
                        (start + timedelta(minutes=45)).isoformat(), state, missing, made, made))
    live.ledger.db.execute("DELETE FROM outbox")
    return live


def sent_added(live):
    return [r["text"] for r in live.ledger.db.execute("SELECT text FROM outbox")
            if r["text"].startswith("Added to your Gmail")]


def test_a_block_just_written_and_read_back_gets_its_receipt(live):
    receipt_rig(live, made_ago=timedelta(hours=2))
    assert live.live.send_receipts() == 1 and len(sent_added(live)) == 1


@pytest.mark.parametrize("ago", [timedelta(days=5), timedelta(days=7), timedelta(hours=27)])
def test_no_receipt_for_a_block_made_earlier(live, ago):
    receipt_rig(live, made_ago=ago)
    assert live.live.digest_line() == ""
    assert live.live.send_receipts() == 0 and sent_added(live) == []
    state = live.ledger.db.execute("SELECT state FROM meaning_receipts").fetchone()["state"]
    assert state == "past"                                               # dropped for good, not held


@pytest.mark.parametrize("kw", [dict(row=False), dict(state="cancelled"), dict(state="removed"),
                                dict(state="hands_off"), dict(missing=1)])
def test_no_receipt_for_a_block_it_cant_find(live, kw):
    receipt_rig(live, **kw)
    assert live.live.digest_line() == ""
    assert live.live.send_receipts() == 0 and sent_added(live) == []


def test_receipts_past_the_cards_limit_are_named_once_never_sent_later(live):
    from harness.meaning_live import MAX_RECEIPTS
    now = live.clock()
    with live.ledger.tx() as db:
        for n in range(MAX_RECEIPTS + 2):
            key = f"{n:02d}" + "k" * 30
            start = now + timedelta(days=2 + n)
            db.execute("INSERT INTO meaning_receipts(id, gmail_key, title, said, start, end, features, state,"
                       " action, created_at, updated_at) VALUES(?,?,?,?,?,?,?,'new','',?,?)",
                       (key[:24] + ".0", key, PICK_TITLE, "School Day", start.isoformat(),
                        (start + timedelta(minutes=45)).isoformat(), "{}", now.isoformat(), now.isoformat()))
            db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state,"
                       " missing, created_at, updated_at, place, rewritten, seen)"
                       " VALUES(?,?,0,'',?,?,?,'live',0,?,?,'',0,1)",
                       (key, f"e{n:02d}" + "e" * 24, PICK_TITLE, start.isoformat(),
                        (start + timedelta(minutes=45)).isoformat(), now.isoformat(), now.isoformat()))
    assert "named here only" in live.live.digest_line()
    assert live.live.send_receipts() == MAX_RECEIPTS
    live.clock.advance(hours=24)
    assert live.live.send_receipts() == 0                                # the rest never come a day late


def test_the_end_to_end_receipt_for_a_week_old_block_never_goes(live):
    """As on Nov 28: a block written and found a week before its receipt would have gone out."""
    start = when(live, days=10)
    seed(live, "Turkey harvest", start)
    eid = answer_ex(live, "Turkey harvest", ["supervision"])
    live.judge.script = [judged(ob("supervision", start, start + timedelta(hours=1)), cites=[eid])]
    go(live)
    go(live)
    go(live)                                                             # found as written
    live.clock.advance(days=7)
    assert live.live.send_receipts() == 0


def test_the_rule_lives_in_one_place():
    """Nothing else in the add-on decides which runs are made ahead: only _runs_allowed calls the rule."""
    from pathlib import Path
    src = Path(family_gmail.__file__).read_text()
    assert src.count("self._runs_allowed(") == 1 and src.count("rule.allows(") == 1
