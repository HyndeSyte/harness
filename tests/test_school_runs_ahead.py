"""School runs made ahead of time (Harness 0.24.5, Dane's rule of Nov 28): none, but Friday pickups this
school term, from one dated setting (school_runs_ahead). Blocks made ahead before that come off, each one
only if it's the add-on's own and unchanged, with one digest line and no card each. And a receipt saying
Added goes out only for a block written in the last day and found there as written by the latest read."""
import json
from datetime import date, datetime, timedelta, timezone

import pytest

from harness import family_gmail
from harness import google_cal
from harness.family_gmail import (DROP_TITLE, PICK_TITLE, RUNS_CLEARED, RUNS_LEFT, RUNS_RETRY, RUNS_STUCK,
                                  SCHOOL_RUNS_AHEAD, parse_runs_ahead, runs_ahead_from_options)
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


@pytest.mark.parametrize("text", ["Fri pickup", "Friday pickup", "Fridays pickup", "FRIDAY PICK UP",
                                  "friday pick-up", "Fri  Pickups", "Monday drop-off", "monday dropoff",
                                  "Mon Drop Off"])
def test_the_grammar_accepts_each_way_of_saying_it(text):
    rule = parse_runs_ahead(text)
    assert rule.readable and len(rule.allowed) == 1
    run, day = ("pick", date(2026, 12, 4)) if "fri" in text.lower() else ("drop", date(2026, 11, 30))
    assert rule.allows(run, day)


def test_until_is_inclusive_of_its_day():
    rule = parse_runs_ahead("Friday pickup UNTIL 2026-12-18")
    assert rule.allows("pick", date(2026, 12, 18)) and not rule.allows("pick", date(2026, 12, 25))


@pytest.mark.parametrize("text", ["Fridays", "Friday lunch", "Funday pickup", "Friday pickup until soon",
                                  "Friday pickup until 2026-13-40", "Friday pickup until 2026-02-30",
                                  "Friday pickup; Monday drop-off until 2026-02-30", "Friday pickup; nonsense",
                                  "Fr pickup", "Friday pick", None, 5])
def test_an_unreadable_rule_allows_none(text):
    rule = parse_runs_ahead(text)
    assert not rule.readable and not rule.allows("pick", date(2026, 12, 4))


def test_an_options_file_that_cant_be_read_is_not_the_default(tmp_path):
    (tmp_path / "options.json").write_text("{not json")
    assert not runs_ahead_from_options(str(tmp_path)).readable
    (tmp_path / "options.json").write_text(json.dumps({"school_runs_ahead": None}))
    assert not runs_ahead_from_options(str(tmp_path)).readable


def test_the_option_is_read_and_missing_means_his_rule(tmp_path):
    assert not runs_ahead_from_options(str(tmp_path)).readable            # no options file at all: can't be read
    (tmp_path / "options.json").write_text(json.dumps({"family_school": "School Day"}))
    unset = runs_ahead_from_options(str(tmp_path))                       # an install from before the option
    assert unset.allowed == his_rule().allowed and unset.readable and not unset.explicit
    assert his_rule().explicit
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
    assert "Left alone: Mon Oct 26 8:00 drop-off, changed on Gmail." in school.gm.digest_line()
    go(school)
    assert school.google.events[moved]["status"] != "cancelled"          # still his


def test_a_block_that_changes_between_the_read_and_the_removal_is_left_alone(school, monkeypatch):
    """The removal is If-Match on the read's version: a 412 leaves it alone."""
    made_ahead_before(school)
    read = school.gm.google.read_back

    def stale(address, uid):
        how, found = read(address, uid)
        return how, ({**found, "etag": '"older"'} if found else found)
    monkeypatch.setattr(school.gm.google, "read_back", stale)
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

def on_fake(rig, uid, title, start, end):
    """A block on the fake Gmail as the add-on writes it."""
    rig.google.events[uid] = {"id": uid, "status": "confirmed", "summary": title, "etag": rig.google._etag(),
                              "start": {"dateTime": start.isoformat()}, "end": {"dateTime": end.isoformat()},
                              "visibility": "private", "transparency": "opaque",
                              "reminders": {"useDefault": False},
                              "extendedProperties": {"private": dict(google_cal.MARK)}}


RECEIPT_UID = "hb" + "e" * 32


def receipt_rig(live, *, made_ago=timedelta(0), state="live", missing=0, row=True, title=PICK_TITLE,
                start=None, on_gmail=True, wanted=True):
    """A receipt read back as found ('new'), the block record it is for, and the block on Gmail."""
    now = live.clock()
    start = start or now + timedelta(days=3)
    made = (now - made_ago).isoformat()
    if on_gmail:
        on_fake(live, RECEIPT_UID, title, start, start + timedelta(minutes=45))
    with live.ledger.tx() as db:
        db.execute("INSERT INTO meaning_receipts(id, gmail_key, title, said, start, end, features, state, action,"
                   " created_at, updated_at) VALUES(?,?,?,?,?,?,?,'new','',?,?)",
                   ("k" * 24 + ".0", "k" * 32, title, "School Day", start.isoformat(),
                    (start + timedelta(minutes=45)).isoformat(), json.dumps({"said": "School Day"}), made, made))
        if row:
            db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state,"
                       " missing, created_at, updated_at, place, rewritten, seen)"
                       " VALUES(?,?,0,'',?,?,?,?,?,?,?,'',0,1)",
                       ("k" * 32, RECEIPT_UID, title, start.isoformat(),
                        (start + timedelta(minutes=45)).isoformat(), state, missing, made, made))
    live.ledger.db.execute("DELETE FROM outbox")
    if wanted:                                                           # the latest read of Family means it
        live.gm._wanted = {"k" * 32: (title, start, start + timedelta(minutes=45))}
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
                       (key, f"hb{n:02d}" + "e" * 30, PICK_TITLE, start.isoformat(),
                        (start + timedelta(minutes=45)).isoformat(), now.isoformat(), now.isoformat()))
            on_fake(live, f"hb{n:02d}" + "e" * 30, PICK_TITLE, start, start + timedelta(minutes=45))
            live.gm._wanted = {**(live.gm._wanted or {}), key: (PICK_TITLE, start, start + timedelta(minutes=45))}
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


# -- round 1 ---------------------------------------------------------------------------------------------

def shipped_options(tmp_path):
    """options.json as Home Assistant writes it from config.yaml's defaults, with school days on."""
    import yaml
    from pathlib import Path
    cfg = yaml.safe_load((Path(__file__).resolve().parents[1] / "harness" / "config.yaml").read_text())
    (tmp_path / "options.json").write_text(json.dumps({**cfg["options"], "family_school": "School Day"}))


def test_the_shipped_default_end_to_end(school, tmp_path):
    shipped_options(tmp_path)
    made_ahead_before(school)
    school.gm.runs_fn = lambda: runs_ahead_from_options(str(tmp_path))
    go(school)
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]
    assert count(school, RUNS_CLEARED) == 9
    assert "School runs ahead: Friday pickup (no end date set)." in school.gm.status_line()


@pytest.mark.parametrize("options", [None, "{not json", json.dumps(["a list"])])
def test_no_options_file_or_an_unreadable_one_makes_none_and_takes_nothing_off(school, tmp_path, options):
    made_ahead_before(school)
    if options is not None:
        (tmp_path / "options.json").write_text(options)
    school.gm.runs_fn = lambda: runs_ahead_from_options(str(tmp_path))
    for d in range(MON + 7, FRI + 8):                                   # the week after: nothing new for it
        seed(school, "School Day", when(school, days=d, hour=8, minute=30), hours=6.75)
    school.google.calls.clear()
    go(school)
    go(school)
    assert len(school.google.live()) == 10
    assert [c for c in school.google.calls if c[0] in ("DELETE", "POST")] == []
    assert count(school, RUNS_CLEARED) == 0 and count(school, RUNS_LEFT) == 0
    assert "can't be read" in school.gm.status_line()


def test_the_option_missing_from_the_options_makes_his_rule_but_takes_nothing_off(school, tmp_path):
    made_ahead_before(school)
    (tmp_path / "options.json").write_text(json.dumps({"family_school": "School Day"}))
    school.gm.runs_fn = lambda: runs_ahead_from_options(str(tmp_path))
    seed(school, "School Day", when(school, days=FRI + 7, hour=8, minute=30), hours=6.75)
    school.google.calls.clear()
    go(school)
    go(school)
    assert [c for c in school.google.calls if c[0] == "DELETE"] == []
    assert count(school, RUNS_CLEARED) == 0
    assert (PICK_TITLE, "Fri 15:00") in on_gmail(school) and len(school.google.live()) == 11   # the new Friday's pickup
    assert "nothing made before is taken off until it is" in school.gm.status_line()


def test_an_unreadable_option_with_blocks_present_takes_nothing_off(school):
    made_ahead_before(school)
    school.gm.runs_fn = lambda: parse_runs_ahead("Friday pickup; every day")
    school.google.calls.clear()
    go(school)
    go(school)
    assert len(school.google.live()) == 10
    assert [c for c in school.google.calls if c[0] == "DELETE"] == []
    assert count(school, RUNS_CLEARED) == 0 and count(school, RUNS_LEFT) == 0
    assert "can't be read" in school.gm.status_line() and "Nothing was taken off" in school.gm.status_line()
    assert ("School runs on Gmail: the school_runs_ahead setting can't be read, so no school run is blocked "
            "ahead and nothing was taken off.") in school.gm.digest_line()


def test_an_emptied_option_takes_them_all_off(school):
    made_ahead_before(school)
    school.gm.runs_fn = lambda: parse_runs_ahead("")
    go(school)
    assert school.google.live() == {}
    assert "(none ahead now)" in school.gm.digest_line()


def test_a_block_starting_within_the_hour_is_kept(school):
    made_ahead_before(school)
    monday_drop = when(school, days=MON, hour=8)                         # 30 minutes before school
    school.advance(seconds=(monday_drop - timedelta(minutes=30) - school.clock()).total_seconds())
    go(school)
    assert sorted(on_gmail(school)) == [(DROP_TITLE, "Mon 08:00"), (PICK_TITLE, "Fri 15:00")]
    assert count(school, RUNS_CLEARED) == 8 and count(school, RUNS_LEFT) == 0
    school.advance(minutes=20)                                           # 10 minutes to go: still kept
    go(school)
    assert (DROP_TITLE, "Mon 08:00") in on_gmail(school)


def test_a_row_not_in_the_listing_is_read_by_its_id_and_taken_off(school, monkeypatch):
    made_ahead_before(school)
    [hidden] = [uid for uid, v in school.google.live().items() if v["summary"] == DROP_TITLE
                and datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).strftime("%a") == "Tue"]
    listed = school.gm.google.list_ours

    def short(address, start, end):
        blocks, why = listed(address, start, end)
        return ([b for b in blocks if b.id != hidden] if blocks is not None else None), why
    monkeypatch.setattr(school.gm.google, "list_ours", short)
    go(school)
    assert hidden not in school.google.live()
    assert count(school, RUNS_CLEARED) == 9


@pytest.mark.parametrize("failure", [503, 403, "drop"])
def test_a_failed_removal_is_not_a_change_and_is_tried_for_a_day(school, failure):
    made_ahead_before(school)
    school.google.fail["DELETE"] = failure
    for _ in range(6):                                                   # many syncs, under a day
        go(school)
        school.advance(hours=3)
        assert len(school.google.live()) == 10
        assert count(school, RUNS_LEFT) == 0                             # never taken as his change
        assert count(school, RUNS_STUCK) == 0
        assert school.ledger.db.execute("SELECT COUNT(*) FROM family_gmail WHERE state='hands_off'"
                                        ).fetchone()[0] == 0
    school.google.calls.clear()
    go(school)                                                           # 18 hours on: still tried
    assert [c for c in school.google.calls if c[0] == "DELETE"]
    school.advance(hours=6, minutes=1)                                   # a day from the first failure
    school.google.calls.clear()
    go(school)
    assert [c for c in school.google.calls if c[0] == "DELETE"] == []    # left as it is
    stuck = count(school, RUNS_STUCK)
    assert stuck >= 1 and count(school, RUNS_LEFT) == 0
    go(school)
    assert count(school, RUNS_STUCK) == stuck                            # named once
    assert "Gmail didn't answer for a day" in school.gm.digest_line()


def test_failed_reads_for_a_day_are_left_then_a_good_read_takes_it_up_again(school, monkeypatch):
    made_ahead_before(school)
    read = school.gm.google.read_back
    uid = monday_drop(school)
    monkeypatch.setattr(school.gm.google, "read_back",
                        lambda address, u: ("unknown", None) if u == uid else read(address, u))
    go(school)
    assert uid in school.google.live() and count(school, RUNS_CLEARED) == 8
    school.advance(hours=25)
    go(school)                                                           # past a day: named, left
    assert uid in school.google.live() and count(school, RUNS_STUCK) == 1
    assert "Mon Oct 26 8:00 drop-off, Gmail didn't answer for a day" in school.gm.digest_line()
    monkeypatch.setattr(school.gm.google, "read_back", read)
    go(school)                                                           # a good read, still as written
    assert uid not in school.google.live() and count(school, RUNS_CLEARED) == 9


def test_retries_count_time_not_syncs(school):
    """Many syncs in a few minutes never use up the tries (round 1 counted three syncs)."""
    made_ahead_before(school)
    school.google.fail["DELETE"] = 503
    for _ in range(10):
        go(school)
        school.advance(minutes=1)
    assert count(school, RUNS_STUCK) == 0
    del school.google.fail["DELETE"]
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]


def test_a_failed_read_by_id_is_tried_again_and_then_taken_off(school, monkeypatch):
    made_ahead_before(school)
    read = school.gm.google.read_back
    monkeypatch.setattr(school.gm.google, "read_back", lambda address, uid: ("down", None))
    go(school)
    assert len(school.google.live()) == 10 and count(school, RUNS_LEFT) == 0
    monkeypatch.setattr(school.gm.google, "read_back", read)
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]


def monday_drop(rig):
    [uid] = [uid for uid, v in rig.google.live().items() if v["summary"] == DROP_TITLE
             and datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).strftime("%a") == "Mon"]
    return uid


@pytest.mark.parametrize("edit", [dict(description="Grandma takes them"),
                                  dict(attendees=[{"email": "grandma@example.com"}]),
                                  dict(colorId="5"), dict(location="1 Elm St"),
                                  dict(reminders={"useDefault": True}), dict(visibility="default"),
                                  dict(summary="Busy (school run, Grandma)"),
                                  dict(recurrence=["RRULE:FREQ=WEEKLY"])])
def test_an_owner_change_of_any_part_leaves_it_alone(school, edit):
    made_ahead_before(school)
    uid = monday_drop(school)
    school.google.hand_edit(uid, **edit)
    go(school)
    assert school.google.events[uid]["status"] == "confirmed"
    assert count(school, RUNS_LEFT) == 1 and count(school, RUNS_CLEARED) == 8


def test_times_written_another_way_are_no_change(school):
    made_ahead_before(school)
    uid = monday_drop(school)
    e = school.google.events[uid]
    utc = {side: {"dateTime": datetime.fromisoformat(e[side]["dateTime"]).astimezone(
        timezone.utc).isoformat().replace("+00:00", "Z")} for side in ("start", "end")}
    school.google.hand_edit(uid, **utc)
    go(school)
    assert school.google.events[uid]["status"] == "cancelled"
    assert count(school, RUNS_LEFT) == 0 and count(school, RUNS_CLEARED) == 9


@pytest.mark.parametrize("edit", [dict(summary=f"  {DROP_TITLE} "), dict(description="  "),
                                  dict(transparency="transparent"), dict(recurringEventId="abc"),
                                  dict(start={"date": "2026-10-26"}, end={"date": "2026-10-27"}),
                                  dict(extendedProperties={"private": {**google_cal.MARK, "his": "1"}}),
                                  dict(extendedProperties={"private": dict(google_cal.MARK),
                                                           "shared": {"x": "1"}}),
                                  dict(reminders={"useDefault": False,
                                                  "overrides": [{"method": "popup", "minutes": 10}]}),
                                  dict(location=" ")])
def test_nothing_is_trimmed_any_difference_leaves_it_alone(school, edit):
    """The fresh read must equal the body sent on every part he can edit: no trimming, no loose reading."""
    made_ahead_before(school)
    uid = monday_drop(school)
    school.google.hand_edit(uid, **edit)
    go(school)
    assert school.google.events[uid]["status"] == "confirmed"
    assert count(school, RUNS_LEFT) == 1 and count(school, RUNS_CLEARED) == 8
    assert "Mon Oct 26 8:00 drop-off, changed on Gmail" in school.gm.digest_line()


def test_cleanup_uses_at_most_half_the_days_writes(school):
    made_ahead_before(school)
    with school.ledger.tx() as db:
        for _ in range(family_gmail.RUNS_MAX_WRITES - 3):
            school.ledger.event(RUNS_CLEARED, {"key": "earlier"}, db=db)
    go(school)
    assert count(school, RUNS_CLEARED) == family_gmail.RUNS_MAX_WRITES
    assert len(school.google.live()) == 7                                # 3 off today, the rest wait
    line = school.gm.digest_line()
    assert ("Still to come off, past the day's limit on writes: Tue Oct 27 3:00 pickup; Wed Oct 28 8:00 drop-off; Wed Oct 28 3:00 "
            "pickup; Thu Oct 29 8:00 drop-off; Thu Oct 29 3:00 pickup; Fri Oct 30 8:00 drop-off.") in line


def test_until_is_inclusive_across_the_change_of_clocks(school):
    """Clocks go back on Sunday Nov 1, 2026: Fri Nov 6 is the rule's last day, in standard time."""
    school.gm.runs_fn = lambda: parse_runs_ahead("Friday pickup until 2026-11-06")
    for d in (FRI, FRI + 7, FRI + 14):                                  # Oct 30, Nov 6, Nov 13
        seed(school, "School Day", when(school, days=d, hour=8, minute=30), hours=6.75)
    go(school)
    days = sorted(datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).strftime("%b %d %H:%M")
                  for v in school.google.live().values())
    assert days == ["Nov 06 15:00", "Oct 30 15:00"]


def test_no_receipt_for_a_block_removed_on_gmail_since_the_last_read(live):
    receipt_rig(live)
    live.google.events[RECEIPT_UID]["status"] = "cancelled"
    assert live.live.send_receipts() == 0 and sent_added(live) == []


def test_no_receipt_for_a_block_changed_on_gmail_since_the_last_read(live):
    receipt_rig(live)
    live.google.hand_edit(RECEIPT_UID, summary="Lunch")
    assert live.live.send_receipts() == 0 and sent_added(live) == []


def test_no_receipt_for_a_block_the_rule_no_longer_allows(live):
    receipt_rig(live)
    live.gm.runs_fn = lambda: parse_runs_ahead("")
    assert live.live.send_receipts() == 0 and sent_added(live) == []


def test_no_receipt_for_a_block_cleaned_in_the_same_sync(live):
    receipt_rig(live, title=DROP_TITLE)
    live.gm.runs_fn = his_rule
    live.gm.writes = 0
    live.gm._clear_runs(family_gmail_address(live), {}, live.clock())
    assert live.google.events[RECEIPT_UID]["status"] == "cancelled"
    assert live.live.send_receipts() == 0 and sent_added(live) == []


def family_gmail_address(rig):
    return rig.gm._address()


# -- round 2 ---------------------------------------------------------------------------------------------

def rows(rig):
    return {r["event_id"]: r for r in rig.ledger.db.execute("SELECT * FROM family_gmail")}


def test_each_run_keeps_its_kind_day_and_the_exact_body_sent(school):
    made_ahead_before(school)
    for uid, r in rows(school).items():
        sent = json.loads(r["sent"])
        start = datetime.fromisoformat(r["start"])
        assert r["run"] == ("drop" if r["title"] == DROP_TITLE else "pick")
        assert r["run_day"] == start.astimezone(NY).date().isoformat()
        assert sent == google_cal.block_body(uid, r["title"], start, datetime.fromisoformat(r["end"]))
        assert google_cal.as_written(school.google.events[uid], sent)   # as Google has it, offsets and all


def test_a_model_judged_run_is_written_then_cleaned_by_its_stored_kind(live):
    """Event meaning's runs: written with the fixed titles, their kind and day kept, and cleaned by those
    alone (the row's title is changed here, and nothing reads it)."""
    live.gm.runs_fn = lambda: EVERY_RUN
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
    written = rows(live)
    assert len(written) == 4 and {r["title"] for r in written.values()} <= family_gmail._RUN_TITLES
    kinds = sorted((r["run"], r["run_day"]) for r in written.values())
    assert kinds == sorted((k, days[d].date().isoformat()) for d in (MON, FRI) for k in ("drop", "pick"))
    with live.ledger.tx() as db:                                         # nothing goes by the title any more
        db.execute("UPDATE family_gmail SET title='Busy (something else)'")
    live.gm.runs_fn = his_rule
    go(live)
    assert on_gmail(live) == [(PICK_TITLE, "Fri 15:00")]
    assert count(live, RUNS_CLEARED) == 3


def legacy(rig, **cols):
    """Rows as an earlier version kept them: no kind, no day, no body."""
    with rig.ledger.tx() as db:
        db.execute("UPDATE family_gmail SET run=NULL, run_day=NULL, sent=''")
        for uid, title in cols.items():
            db.execute("UPDATE family_gmail SET title=? WHERE event_id=?", (title, uid))


def test_a_legacy_row_with_no_baseline_is_rebuilt_and_cleaned(school):
    made_ahead_before(school)
    legacy(school)
    go(school)
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]
    assert count(school, RUNS_CLEARED) == 9 and count(school, RUNS_LEFT) == 0


@pytest.mark.parametrize("title", ["Busy (school drop-off) ", "busy (school drop-off)", "Busy (drive there)",
                                   "School drop-off"])
def test_a_legacy_row_without_one_of_the_fixed_titles_is_never_a_candidate(school, title):
    made_ahead_before(school)
    uid = monday_drop(school)
    legacy(school, **{uid: title})
    school.google.calls.clear()
    go(school)
    assert school.google.events[uid]["status"] == "confirmed"
    assert [c for c in school.google.calls if c[1].endswith("/" + uid)] == []   # not even read by its id
    assert count(school, RUNS_CLEARED) == 8


def test_the_hour_is_checked_again_on_the_fresh_read_just_before_the_removal(school, monkeypatch):
    made_ahead_before(school)
    uid = monday_drop(school)
    start = when(school, days=MON, hour=8)
    school.advance(seconds=(start - timedelta(minutes=70) - school.clock()).total_seconds())
    read = school.gm.google.read_back

    def slow(address, u):
        out = read(address, u)
        if u == uid:
            school.clock.advance(minutes=15)                             # the read itself takes time
        return out
    monkeypatch.setattr(school.gm.google, "read_back", slow)
    go(school)
    assert school.google.events[uid]["status"] == "confirmed"
    assert DELETE_OF(school, uid) == [] and count(school, RUNS_LEFT) == 0


def test_a_row_on_page_two_of_the_listing_is_found(school, monkeypatch):
    made_ahead_before(school)
    school.google.page_size = 2
    listed = school.gm.google.list_ours
    seen = []

    def spy(address, start, end):
        blocks, why = listed(address, start, end)
        seen.append(blocks)
        return blocks, why
    monkeypatch.setattr(school.gm.google, "list_ours", spy)
    [friday] = [uid for uid, v in school.google.live().items() if v["summary"] == PICK_TITLE
                and datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).strftime("%a") == "Fri"]
    order = list(school.google.live())
    assert order.index(friday) >= 2                                      # past the first page
    school.google.calls.clear()
    go(school)
    assert friday in {b.id for b in seen[-1]}
    assert any("pageToken" in q for m, q in school.google.queries if m == "GET")
    assert on_gmail(school) == [(PICK_TITLE, "Fri 15:00")]
    assert count(school, RUNS_CLEARED) == 9
    assert [c for c in school.google.calls if c[0] in ("POST", "PUT")] == []   # never taken as missing
    assert rows(school)[friday]["missing"] == 0


def late_school(rig):
    """A school day starting at 0:15 on Friday: its drop-off starts at 23:45 on Thursday, local time."""
    rig.gm.runs_fn = lambda: EVERY_RUN
    seed(rig, "School Day", when(rig, days=FRI, hour=0, minute=15), hours=6)
    go(rig)
    [uid] = [u for u, r in rows(rig).items() if r["title"] == DROP_TITLE]
    start = datetime.fromisoformat(rows(rig)[uid]["start"]).astimezone(NY)
    assert (f"{start:%a %H:%M}", rows(rig)[uid]["run_day"]) == ("Thu 23:45", when(rig, days=FRI).date().isoformat())
    return uid


@pytest.mark.parametrize("old", [False, True])
@pytest.mark.parametrize("rule, stays", [("Friday drop-off", True), ("Thursday drop-off", False)])
def test_the_school_day_across_midnight_is_its_own_local_date(school, old, rule, stays):
    uid = late_school(school)
    if old:
        legacy(school)                                                   # its day from its stored start
    school.gm.runs_fn = lambda: parse_runs_ahead(rule)
    go(school)
    assert (school.google.events[uid]["status"] == "confirmed") == stays


def test_a_day_of_run_he_asked_cain_for_is_never_cleaned(school):
    """A run he decides that day is his own request to Cain, an ordinary calendar add: not in the
    school-run record, so the cleanup never reads or removes it, however it's titled."""
    made_ahead_before(school)
    start = when(school, days=MON, hour=15)
    uid = "requested0monday0pickup"
    school.google.events[uid] = {
        "id": uid, "status": "confirmed", "summary": PICK_TITLE, "etag": '"r"',
        "start": {"dateTime": start.isoformat()}, "end": {"dateTime": (start + timedelta(minutes=45)).isoformat()},
        "visibility": "private", "reminders": {"useDefault": True}}
    school.google.calls.clear()
    go(school)
    go(school)
    assert school.google.events[uid]["status"] == "confirmed"
    assert [c for c in school.google.calls if c[1].endswith("/" + uid)] == []
    assert uid not in rows(school)
    assert count(school, RUNS_CLEARED) == 9


@pytest.mark.parametrize("wanted", [None, "gone", "moved", "other"])
def test_no_receipt_unless_the_latest_family_read_still_means_it(live, wanted):
    receipt_rig(live)
    key = "k" * 32
    title, start, end = live.gm._wanted[key]
    live.gm._wanted = {None: None, "gone": {}, "moved": {key: (title, start + timedelta(hours=1), end)},
                       "other": {key: (family_gmail.DROP_TITLE, start, end)}}[wanted]
    assert live.live.send_receipts() == 0 and sent_added(live) == []


@pytest.mark.parametrize("removed", [False, True])
def test_a_receipt_end_to_end_waits_on_the_family_event_still_there(live, removed):
    start = when(live, days=3, hour=10)
    path = seed(live, "Turkey harvest", start)
    eid = answer_ex(live, "Turkey harvest", ["supervision"])
    live.judge.script = [judged(ob("supervision", start, start + timedelta(hours=1)), cites=[eid])]
    go(live)
    go(live)
    go(live)                                                             # found as written
    if removed:
        del live.icloud.events[path]                                     # gone from Family since
        go(live)
    live.ledger.db.execute("DELETE FROM outbox")
    assert live.live.send_receipts() == (0 if removed else 1)
