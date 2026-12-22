"""The one sync's blocks on Gmail are named for their events (Dane, Dec 2), and those already there are renamed
in place, a few at a time (the real engine). A private event's name and place never leave Family. Names invented."""
from dataclasses import replace
from datetime import timedelta

from harness import calendar_change, google_cal, sync_engine, sync_plan
from harness.sync_model import ATTEND, DRIVE_BACK, DRIVE_THERE, KIDS, MAYBE, PERSONAL, SCHOOL_DROP, SCHOOL_PICK
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_sync_asked_for_adds import HALL, wire
from test_sync_engine import (TOMORROW, activate, at, classify, fam_ics, old_block, settle, store,  # noqa: F401
                              tick, timed, w)
from test_sync_plan import DEC_14, GYM, SCHOOL, at as on, fam, k, mine, run

WAS = sync_plan.PLAIN_TITLES


# -- the names ------------------------------------------------------------------------------------------

def all_blocks(**kw):
    """One of each kind of block, from Family events with these fields: role -> Want."""
    swim, sitter, lunch = (fam(u, "Swim lesson", s, e, GYM, **kw) for u, s, e in (
        ("a", on(15, 18), on(15, 19)), ("b", on(14, 10), on(14, 11)), ("c", on(16, 12), on(16, 13))))
    school = fam("d", "Maple Room", on(17, 8, 30), on(17, 15), SCHOOL, **kw)
    got = run(family=[swim, sitter, lunch, school],
              classes={swim.key: "attend", sitter.key: "kids", school.key: "school"}, now=DEC_14).wants.values()
    return {x.role: x for x in got if x.cal == PERSONAL}


def test_each_block_reads_as_its_event_with_its_place():
    got = all_blocks()
    assert {r: x.title for r, x in got.items()} == {
        ATTEND: "Swim lesson", KIDS: "Watching kids (Swim lesson)", MAYBE: "Maybe busy: Swim lesson",
        DRIVE_THERE: "Drive to Swim lesson", DRIVE_BACK: "Drive back from Swim lesson",
        SCHOOL_DROP: "School drop-off", SCHOOL_PICK: "School pickup"}
    assert {r for r, x in got.items() if x.location} == {ATTEND, KIDS, MAYBE} and got[ATTEND].location == GYM
    assert not any(x.private for x in got.values())
    assert [r for r, x in got.items() if x.free] == [MAYBE]


def test_a_request_knows_a_drive_block_by_the_words_the_planner_gives_it():
    """calendar_change._fits takes an event's name for the event and a drive for the drive, by these titles."""
    assert calendar_change._LEGS == {role: WAS[role] for role in (DRIVE_THERE, DRIVE_BACK)}
    for role, x in all_blocks().items():
        assert calendar_change.exact_title(x.title).split().count("drive") == (role in calendar_change._LEGS)


def test_a_private_event_gives_only_what_it_always_did():
    got = all_blocks(private=True)
    assert {r: x.title for r, x in got.items()} == WAS
    assert all(x.private and not x.location for x in got.values())
    assert [r for r, x in got.items() if x.free] == [MAYBE]
    # So do the drives to his own private appointment, one from his mail among them.
    own = mine("p", "Checkup", on(15, 10), on(15, 11), GYM, private=True)
    assert {x.title for x in run(personal=[own]).wants.values() if x.cal == PERSONAL} == {
        "Busy (drive there)", "Busy (drive back)"}


def named(title, location=""):
    src = fam("a", title, on(15, 18), on(15, 19), location)
    return run(family=[src], classes={src.key: "attend"}).wants[k(ATTEND, src)]


def test_the_name_and_place_are_tidied():
    assert named("  Swim \n lesson\t ").title == "Swim lesson"
    assert named("Swim\u200b\u202e lesson\x07").title == "Swim lesson"
    assert named("Family \U0001f468\u200d\U0001f467 day").title == "Family \U0001f468\u200d\U0001f467 day"
    assert named("Swim", "Pool \n 5 Main St,\n\nTown,  VA ").location == "Pool, 5 Main St, Town, VA"
    for none in ("(no title)", "   ", "\u200b"):
        got = named(none, GYM)
        assert (got.title, got.location, got.private) == ("Busy (family)", "", True)


def test_a_name_that_reads_like_a_maybe_is_still_busy():
    for odd in ("Maybe busy bees picnic", "Busy for travel (farm)"):
        assert google_cal.shown_free(odd) and named(odd).free is False


def test_a_copy_never_starts_the_way_the_work_holds_script_widens():
    """It holds half an hour more each side of a title starting with "PT"; the drives have blocks of their own."""
    src = fam("a", "PT at the clinic", on(15, 10), on(15, 11), GYM)
    titles = {x.title for x in run(family=[src], classes={src.key: "attend"}).wants.values()}
    assert titles == {"Family: PT at the clinic", "Drive to PT at the clinic", "Drive back from PT at the clinic"}
    assert named("PTA night").title == "PTA night" and named("pt").title == "pt"


# -- the move-over, on the real engine ---------------------------------------------------------------------

def writes(w):
    return [x for x in w.g.writes if x[1].startswith(("hs", "hb"))]


def before_names(monkeypatch):
    """The planner as it was before this release: every block in the old words."""
    now = sync_plan._block
    monkeypatch.setattr(sync_plan, "_block", lambda out, src, *a: now(out, replace(src, private=True), *a))


def restart(w):
    """The update: the App starts again."""
    w.e = w.make()


def test_old_blocks_are_renamed_in_place_a_few_a_minute_then_nothing_is_written(w, monkeypatch):
    wire(w)
    for n in range(13):
        d = TOMORROW + timedelta(days=n)
        w.ic.seed(FAMILY_PATH + f"s{n}.ics", fam_ics(f"s{n}", f"Swim {n}", at(d, 18), at(d, 19)).replace(
            "SUMMARY", f"LOCATION:{HALL}\r\nSUMMARY".replace(",", "\\,")))
    classify(w, monkeypatch, {f"Swim {n}": "attend" for n in range(13)})
    with monkeypatch.context() as m:
        before_names(m)
        activate(w)
        settle(w)
    old = {i: (e["start"], e["end"]) for i, e in w.g.ours().items()}
    assert len(old) == 39 and all(e["summary"].startswith("Busy (") for e in w.g.ours().values())
    restart(w)
    wire(w)
    n, per = len(writes(w)), []
    for _ in range(20):
        tick(w, 60)
        per.append(len(writes(w)) - n)
        n = len(writes(w))
        if len(per) == 1:                                   # the soonest go first
            assert w.g.events[min(old, key=lambda i: old[i][0]["dateTime"])]["summary"] == "Drive to Swim 0"
    assert max(per) == sync_engine.RENAMES == 10 and sum(per) == 39 and per[5:] == [0] * 15
    # The same events, each once, in place, no time moved.
    assert {m for m, _ in writes(w)[-39:]} == {"PATCH"} and len({i for _, i in writes(w)[-39:]}) == 39
    assert {i: (e["start"]["dateTime"], e["end"]["dateTime"]) for i, e in w.g.ours().items()} == {
        i: (s["dateTime"], f["dateTime"]) for i, (s, f) in old.items()}
    assert {e["summary"] for e in w.g.ours().values()} == {
        t.format(n) for n in range(13) for t in ("Swim {}", "Drive to Swim {}", "Drive back from Swim {}")}
    assert {e["visibility"] for e in w.g.ours().values()} == {"default"}
    settle(w, 40)
    restart(w)
    wire(w)
    settle(w, 5)
    assert len(writes(w)) == n and not store(w).open_health()


def one(w, monkeypatch):
    """Swim on Family tomorrow at 10, and its block, both settled."""
    classify(w, monkeypatch, {"Swim": "attend"})
    w.ic.seed(SWIM, swim())
    activate(w)
    settle(w)
    [(bid, _)] = w.g.ours().items()
    return bid


SWIM = FAMILY_PATH + "swim.ics"


def swim(title="Swim", place="Pool", more="", hour=10):
    return fam_ics("swim", title, at(TOMORROW, hour), at(TOMORROW, hour + 1)).replace(
        "SUMMARY", f"LOCATION:{place}\r\n{more}SUMMARY")


def look(w, bid):
    e = w.g.events[bid]
    return e["summary"], e["location"], e["visibility"], e["transparency"]


def test_name_and_place_follow_the_event_and_a_name_made_private_goes_at_once(w, monkeypatch):
    bid = one(w, monkeypatch)
    assert look(w, bid) == ("Swim", "Pool", "default", "opaque")
    w.ic.seed(SWIM, swim(place="Lake"))
    settle(w)
    assert look(w, bid) == ("Swim", "Lake", "default", "opaque")
    monkeypatch.setattr(sync_engine, "RENAMES", 0)              # even with no room for another rename
    w.ic.seed(SWIM, swim(place="Lake", more="CLASS:PRIVATE\r\n"))
    settle(w)
    assert look(w, bid) == ("Busy (family)", "", "private", "opaque")
    assert [m for m, i in writes(w) if i == bid] == ["POST", "PATCH", "PATCH"] and list(w.g.ours()) == [bid]
    w.ic.seed(SWIM, swim())                                     # not private now: its name waits for room
    settle(w)
    assert look(w, bid)[0] == "Busy (family)"
    w.ic.seed(SWIM, swim(hour=13))                              # a move never does
    settle(w)
    assert look(w, bid)[0] == "Swim"


def test_a_maybe_block_stays_free_through_the_move_over(w, monkeypatch):
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda *a, **k: {})      # not judged yet
    w.ic.seed(SWIM, swim())
    with monkeypatch.context() as m:
        before_names(m)
        activate(w)
        settle(w)
        [bid] = w.g.ours()
        assert look(w, bid) == ("Maybe busy (family)", "", "private", "transparent")
    seen = []
    real = w.g.request
    w.g.request = lambda m, u, **kw: (seen.append((m, kw.get("body"))), real(m, u, **kw))[1]
    restart(w)
    settle(w)
    assert look(w, bid) == ("Maybe busy: Swim", "Pool", "default", "transparent")
    assert [b"transparent" in b for m, b in seen if m == "PATCH"] == [True]


def test_what_he_set_by_hand_on_an_old_block_is_left(w, monkeypatch):
    with monkeypatch.context() as m:
        before_names(m)
        bid = one(w, monkeypatch)
    w.g.edit(bid, location="Side gate", transparency="transparent")
    n = len(writes(w))
    restart(w)
    settle(w, 10)
    assert look(w, bid) == ("Busy (family)", "Side gate", "private", "transparent") and len(writes(w)) == n
    # The event moves: its block must follow, so then it is the sync's again.
    w.ic.seed(SWIM, swim(hour=13))
    settle(w)
    assert look(w, bid) == ("Swim", "Pool", "default", "opaque")


def test_the_old_copiers_blocks_are_kept_and_renamed_in_place(w, monkeypatch):
    classify(w, monkeypatch, {"Swim": "attend"})
    w.ic.seed(SWIM, swim())
    kept = old_block(w, 1, "Busy (family)", at(TOMORROW, 10), at(TOMORROW, 11))
    w.g.edit(kept, location="1 Old Rd", visibility="private")     # a place that copier wrote itself
    activate(w)
    settle(w)
    assert look(w, kept)[:3] == ("Swim", "Pool", "default") and w.g.ours() == {}
    assert [m for m, i in writes(w)] == ["PATCH"]
    n = len(writes(w))
    settle(w, 20)
    assert len(writes(w)) == n
