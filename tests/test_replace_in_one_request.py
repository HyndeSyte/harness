"""One request takes an event off and adds one of the same name at the same time.

The add was judged "already there" against the very event about to come off, and then that came off: he had neither.
Now the new one goes on first and the old one comes off only then. All names are invented.
"""
import pytest

from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from harness import caldav
from test_second_correction import (Morning, TZ, add, at, change, family, gmail, hand, m, move, off,  # noqa: F401
                                    plain_prompt, put, swims, told, written)

pytestmark = pytest.mark.cain_builds
BOTH = pytest.mark.parametrize("cal", ["gmail", "family"])
ROOM = "12 Example Rd"


def on(m, cal, title="Dentist"):
    """Each one of that name on that calendar: where it is, or "" for none given."""
    if cal == "gmail":
        return [e.get("location", "") for e in m.gmail.events.values()
                if e.get("summary") == title and e.get("status") != "cancelled"]
    return [next((x[9:] for x in ics.split("\r\n") if x.startswith("LOCATION:")), "") for ics in family(m, title)]


def ics(m, uid, title, day, start, end, *extra):
    m.icloud.seed(f"{FAMILY_PATH}{uid}.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", f"UID:{uid}", "DTSTAMP:20261101T120000Z",
        f"DTSTART;TZID={TZ}:202611{day:02}T{start}0000", f"DTEND;TZID={TZ}:202611{day:02}T{end}0000",
        f"SUMMARY:{title}", *extra, "END:VEVENT", "END:VCALENDAR", ""]))


def seed(m, cal, extra=""):
    """The old one, as he made it himself: 2 to 3 today."""
    if cal == "gmail":
        put(m, "old", "Dentist", 14, 15)
        m.gmail.events["old"].update({"description": extra} if extra else {})
        return
    ics(m, "old", "Dentist", 11, 14, 15, *([f"DESCRIPTION:{extra}"] if extra else []), "BEGIN:VALARM", "ACTION:NONE",
        "TRIGGER;VALUE=DATE-TIME:19760401T005545Z", "X-APPLE-DEFAULT-ALARM:TRUE", "END:VALARM")


def new(cal, **kw):
    return {**add("Dentist", 14, 15, cal=cal), "location": ROOM, **kw}


def ask(m, *changes, words="the dentist at 2 is wrong, put it in again"):
    return hand(m, m.he_says(words), *changes)


def weekly(m, cal, uid="swim", title="Swim", h=17):
    """Wednesdays, an hour from `h`, since last week."""
    if cal == "family":
        return ics(m, uid, title, 4, f"{h:02}", f"{h + 1:02}", "RRULE:FREQ=WEEKLY")
    put(m, uid, title, h, h + 1, day=4)
    m.gmail.events[uid]["recurrence"] = ["RRULE:FREQ=WEEKLY"]
    days = [f"{uid}_202611{day}T{h + 5}0000Z" for day in (11, 18)]
    for one in days:
        m.gmail.look("", one)
    change_ = m.gmail.change

    def ends(address, x, fields, etag):                      # as Google does: an ended series has no later days
        got = change_(address, x, fields, etag)
        if x == uid and "UNTIL" in str(fields.get("recurrence")):
            for one in days:
                m.gmail.events[one]["status"] = "cancelled"
        return got
    m.gmail.change = ends


def times(m, cal, title="Swim"):
    """The starts of that name from today on for two weeks."""
    return sorted(f.start.astimezone(at(1).tzinfo).strftime("%d %H") for f in m.cc._read(
        cal, [at(1).date(), at(1, day=25).date()])[0] if f.title == title)


@BOTH
@pytest.mark.parametrize("order", [1, -1])
def test_the_old_one_goes_and_the_new_one_is_there(m, cal, order):
    seed(m, cal)
    out = ask(m, *[off("Dentist", cal=cal), new(cal)][::order])
    assert out["status"] == "executed" and on(m, cal) == [ROOM], out
    assert "Added Dentist" in out["said"] and "Took off" in out["said"], out
    assert "still" not in out["said"] and "lready" not in out["said"], out


@BOTH
def test_the_same_event_in_every_way_is_left_and_that_is_said(m, cal):
    seed(m, cal)
    was = written(m)
    out = ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal))
    assert written(m) == was and out["said"].startswith("Nothing changed. Nothing to change: “Dentist”"), out


@BOTH
@pytest.mark.parametrize("more, same", [({}, True), ({"kind": ""}, True), ({"kind": "off"}, False),
                                        ({"made_up_later": "x"}, False)])
def test_an_add_carrying_anything_more_is_never_the_same_event(m, cal, more, same):
    seed(m, cal)
    parts, _ = m.cc._plan_all({"changes": [off("Dentist", cal=cal), {**add("Dentist", 14, 15, cal=cal), **more}]}, "p")
    assert parts[0].will.startswith("Nothing to change") == same
    assert [bool(p.steps) for p in parts] == ([False] if same else [True, True])


@BOTH
def test_one_with_a_note_of_its_own_is_replaced_and_undo_brings_it_back(m, cal):
    def notes():
        return str([e for e in m.gmail.events.values() if e["status"] != "cancelled"] + family(m, "Dentist"))
    seed(m, cal, extra="bring the forms")
    ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal))
    assert on(m, cal) == [""] and "bring the forms" not in notes()
    assert m.undo()["status"] == "undone" and on(m, cal) == [""] and "bring the forms" in notes()


@pytest.mark.parametrize("cal, other", [("gmail", "family"), ("family", "gmail")])
def test_from_one_calendar_to_the_other(m, cal, other):
    seed(m, cal)
    out = ask(m, off("Dentist", cal=cal), new(other))
    assert out["status"] == "executed" and (on(m, cal), on(m, other)) == ([], [ROOM]), out


@BOTH
def test_one_day_of_a_series(m, cal):
    weekly(m, cal)
    out = ask(m, off("Swim", cal=cal), {**add("Swim", 17, 18, cal=cal), "location": ROOM}, words="swim today is odd")
    assert out["status"] == "executed" and ROOM in on(m, cal, "Swim"), out
    assert times(m, cal)[:2] == ["11 17", "18 17"]
    assert m.undo()["status"] == "undone" and times(m, cal)[:2] == ["11 17", "18 17"]
    assert ROOM not in on(m, cal, "Swim")


@BOTH
@pytest.mark.parametrize("works", [True, False])
def test_a_series_ended_and_put_in_again(m, cal, works, monkeypatch):
    weekly(m, cal)
    if not works:
        monkeypatch.setattr(m.gmail, "insert", lambda *a: caldav.Outcome("denied", 403))
        m.icloud.force_status = 403
    out = ask(m, change(cal, "end_series", "Swim", dates="2026-11-11"),
              {**add("Swim", 17, 18, cal=cal), "op": "add_series", "days": "WE", "location": ROOM},
              words="put swim in again every week from now on")
    assert (ROOM in on(m, cal, "Swim")) is works, out
    if works:
        assert out["status"] == "executed" and times(m, cal)[0] == "11 17"
    else:
        assert times(m, cal)[:2] == ["11 17", "18 17"] and "isn't on the calendar, so I left the old one" in out["said"]


@BOTH
def test_a_new_one_that_is_refused_leaves_the_old_one(m, cal, monkeypatch):
    seed(m, cal)
    was = written(m)
    if cal == "gmail":
        monkeypatch.setattr(m.gmail, "insert", lambda *a: caldav.Outcome("denied", 403))
    else:
        m.icloud.force_status = 403
    out = ask(m, off("Dentist", cal=cal), new(cal))
    assert written(m) == was and "the new one isn't on the calendar, so I left the old one on" in out["said"], out
    assert "Nothing changed" in out["said"], out


@BOTH
def test_an_old_one_that_will_not_go_leaves_both_and_undo_the_old_one(m, cal, monkeypatch):
    seed(m, cal)
    with monkeypatch.context() as mp:
        mp.setattr(m.gmail if cal == "gmail" else m.client, "drop" if cal == "gmail" else "remove_at",
                   lambda *a: caldav.Outcome("denied", 403))
        out = ask(m, off("Dentist", cal=cal), new(cal))
    assert sorted(on(m, cal)) == ["", ROOM] and "Not done: Take off" in out["said"], out
    m.undo()
    assert on(m, cal) == [""]


@pytest.mark.parametrize("lands", [True, False])
def test_an_answer_lost_on_the_new_one_is_read_before_the_old_one_goes(m, lands):
    seed(m, "family")
    put_new = m.client.put_new

    def lost(href, ics):
        m.client.put_new = put_new
        if lands:
            put_new(href, ics)
        return caldav.Outcome("unknown")
    m.client.put_new = lost
    ask(m, off("Dentist", cal="family"), new("family"))
    assert "" in on(m, "family")                             # never off while the new one isn't known
    for _ in range(4):
        m.clock.advance(seconds=120)
        m.c.tick()
    assert on(m, "family") == [ROOM]


def test_one_changed_at_that_moment_is_read_again_and_replaced(m):
    seed(m, "gmail")
    real, drop = m.gmail.insert, m.gmail.drop

    def edited(address, event):
        got = real(address, event)
        m.gmail.drop = lambda a, uid, etag: (setattr(m.gmail, "drop", drop), m.gmail._bump("old"),
                                             m.gmail.events["old"].update(description="new note"),
                                             drop(a, uid, etag))[-1]
        return got
    m.gmail.insert = edited
    ask(m, off("Dentist"), new("gmail"))
    for _ in range(3):
        m.c.tick()
    assert on(m, "gmail") == [ROOM], m.seen()


def test_a_place_an_event_is_moved_from_is_free_for_a_new_one(m):
    seed(m, "gmail")
    out = ask(m, move("Dentist", 16, 17), new("gmail"))
    assert out["status"] == "executed" and gmail(m, "Dentist") == [("11 14", "11 15"), ("11 16", "11 17")], out


def test_one_that_stays_is_still_already_there(m):
    seed(m, "gmail")
    put(m, "vet", "Vet", 9, 10)
    out = ask(m, off("Vet"), add("Dentist", 14, 15))
    assert "Already there, nothing added" in out["said"] and on(m, "gmail") == [""] and not gmail(m, "Vet"), out


def test_a_new_one_that_waits_for_his_tap_keeps_the_old_one_until_then(m):
    seed(m, "gmail")
    seed(m, "family")                                        # one like it on the other calendar: his to decide
    out = ask(m, off("Dentist"), new("gmail"))
    assert on(m, "gmail") == [""] and "an event like it is already at that time" in out["said"], out
    m.tap("Add anyway")
    for _ in range(3):
        m.c.tick()
    assert on(m, "gmail") == [ROOM] and on(m, "family") == [""], m.seen()


def refuse(m, monkeypatch, cal, which=0):
    """The calendar refuses new events: each of them, or the nth only."""
    owner, name = (m.gmail, "insert") if cal == "gmail" else (m.client, "put_new")
    real, tried = getattr(owner, name), []

    def write(*a):
        tried.append(a)
        return caldav.Outcome("denied", 403) if which in (0, len(tried)) else real(*a)
    monkeypatch.setattr(owner, name, write)


def once(m, cal, title, day, start, end, uid):
    if cal == "gmail":
        put(m, uid, title, start, end, day=day)
    else:
        ics(m, uid, title, day, f"{start:02}", f"{end:02}")


@BOTH
@pytest.mark.parametrize("works", [True, False])
def test_a_series_from_an_earlier_day_takes_the_place_of_a_later_one(m, cal, works, monkeypatch):
    once(m, cal, "Swim", 18, 17, 18, "one")
    if not works:
        refuse(m, monkeypatch, cal)
    out = ask(m, off("Swim", cal=cal, dates="2026-11-18"), {**swims(cal), "location": ROOM},
              words="swim is every week, not only on the 18th")
    assert on(m, cal, "Swim") == ([ROOM] if works else [""]), out


@BOTH
def test_a_series_that_is_over_by_then_takes_no_place_of_a_later_one(m, cal):
    once(m, cal, "Swim", 18, 9, 10, "one")
    c = m.cc
    weekly_, gone = {**swims(cal, until="2026-11-12"), "every": ""}, c._day_of({"start": at(9, day=18).isoformat()})
    assert not c._has_day(weekly_, gone) and c._has_day({**weekly_, "until": ""}, gone)
    assert not c._has_day({**weekly_, "until": "", "every": "2"}, gone)


@BOTH
def test_an_old_one_goes_when_its_new_one_was_there_already(m, cal):
    seed(m, cal)
    once(m, cal, "Dentist", 12, 17, 18, "own")
    out = ask(m, off("Dentist", cal=cal), add("Dentist", 17, 18, day=12, cal=cal))
    assert times(m, cal, "Dentist") == ["12 17"] and "lready there" in out["said"], out


def new_one(m, cal):
    """The new one's place: Google's id, or its iCloud address."""
    if cal == "gmail":
        return next(k for k, e in m.gmail.events.items() if e.get("location") == ROOM)
    return next(k for k, (_, text) in m.icloud.events.items() if ROOM in text)


def taken_off(m, cal):
    if cal == "gmail":
        m.gmail.events[new_one(m, cal)]["status"] = "cancelled"
    else:
        del m.icloud.events[new_one(m, cal)]


@BOTH
def test_a_new_one_that_cannot_be_read_keeps_the_old_one(m, cal, monkeypatch):
    seed(m, cal)
    real = m.cc._there_by_id
    monkeypatch.setattr(m.cc, "_there_by_id", lambda *a: real(*a) and "unread")
    out = ask(m, off("Dentist", cal=cal), new(cal))
    assert sorted(on(m, cal)) == ["", ROOM] and "I couldn't check that the new one is on" in out["said"], out


class Killed(BaseException):
    pass


@BOTH
@pytest.mark.parametrize("stays", [True, False])
def test_a_run_cut_short_reads_the_new_one_again_before_the_old_one_goes(m, cal, stays, monkeypatch):
    seed(m, cal)
    with monkeypatch.context() as mp:
        def die(*a, real=m.cc._held_back):
            if a[1]["after"]:
                raise Killed()
            return real(*a)
        mp.setattr(m.cc, "_held_back", die)
        with pytest.raises(Killed):
            ask(m, off("Dentist", cal=cal), new(cal))
    assert sorted(on(m, cal)) == ["", ROOM]
    if not stays:
        taken_off(m, cal)
    for _ in range(4):
        m.clock.advance(seconds=120)
        m.c.tick()
    assert on(m, cal) == ([ROOM] if stays else [""])


@BOTH
@pytest.mark.parametrize("refused", [1, 2])
@pytest.mark.parametrize("order", [1, -1])
def test_two_of_one_name_each_go_with_their_own_new_one(m, cal, refused, order, monkeypatch):
    once(m, cal, "Swim lesson", 11, 9, 10, "a")
    once(m, cal, "Swim team", 11, 17, 18, "b")
    refuse(m, monkeypatch, cal, refused)
    news = [{**add("Swim", h, h + 1, cal=cal), "location": ROOM} for h in (9, 17)][::order]
    ask(m, off("Swim lesson", cal=cal), off("Swim team", cal=cal), *news, words="both swims, put in again as swim")
    kept = ["Swim lesson", "Swim team"][::order][refused - 1]
    assert [t for t in ("Swim lesson", "Swim team") if on(m, cal, t)] == [kept]
    assert sum(ROOM in where for where in on(m, cal, "Swim")) == 1


@BOTH
def test_two_series_of_one_name_each_end_with_their_own_new_one(m, cal, monkeypatch):
    weekly(m, cal, "a", "Swim lesson", 9)
    weekly(m, cal, "b", "Swim team", 17)
    refuse(m, monkeypatch, cal, 2)
    out = ask(m, *(change(cal, "end_series", t, dates="2026-11-11") for t in ("Swim lesson", "Swim team")),
              *({**swims(cal, h=h), "location": ROOM} for h in (9, 17)),
              words="put both swims in again every week from now on")
    assert "Ended Swim lesson" in out["said"] and "Not done: End Swim team" in out["said"], out


@BOTH
def test_the_same_event_put_in_again_with_another_that_day_is_left(m, cal):
    seed(m, cal)
    out = ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal), new(cal, **{
        "start": at(17).isoformat(), "end": at(18).isoformat()}), words="the dentist stays at 2, and one more at 5")
    assert sorted(on(m, cal)) == ["", ROOM] and "Nothing to change" in out["said"] and "Took off" not in out["said"], out


@pytest.mark.parametrize("day", [11, 12])
@pytest.mark.parametrize("second", [False, True])
def test_no_half_of_a_swap_runs_while_the_other_waits_on_a_card(m, day, second):
    """Asked at first or as a correction, on its own day or another: both wait, and his tap does both."""
    if second:
        mid = told(m, "dentist at 2", add("Dentist", 14, 15))
    else:
        seed(m, "gmail")
        mid = m.he_says("the dentist is wrong, put it in again")
    ics(m, "like", "Dentist", day, 14, 15)                   # one like the new one, on the other calendar
    out = hand(m, mid, off("Dentist"), {**add("Dentist", 14, 15, day=day), "location": ROOM})
    assert out["status"] == "waiting for his tap" and on(m, "gmail") == [""], out
    m.tap("Add anyway")
    for _ in range(3):
        m.c.tick()
    assert on(m, "gmail") == [ROOM] and on(m, "family") == [""], m.seen()


@BOTH
def test_a_change_before_them_does_not_shift_what_a_removal_waits_for(m, cal, monkeypatch):
    seed(m, cal)
    once(m, cal, "Vet", 11, 9, 10, "vet")
    refuse(m, monkeypatch, cal, 2)
    out = ask(m, off("Vet", cal=cal), add("Lunch", 12, 13, cal=cal), off("Dentist", cal=cal), new(cal),
              words="no vet, lunch at 12, and the dentist at 2 is wrong")
    assert (on(m, cal), on(m, cal, "Vet"), on(m, cal, "Lunch")) == ([""], [], [""]), out


@BOTH
def test_add_anyway_adds_only_and_leaves_what_the_receipt_said_stays(m, cal):
    seed(m, cal)
    once(m, cal, "Vet", 11, 9, 10, "vet")
    ask(m, off("Dentist", cal=cal), add("Dentist", 14, 15, cal=cal), add("Vet", 9, 10, cal=cal),
        words="the dentist at 2 is wrong, put it in again, and the vet at 9")
    pid = m.ledger.db.execute("SELECT proposal_id FROM calendar_changes").fetchone()[0]
    assert [c["title"] for c in m.cc.add_anyway_op(pid)["changes"]] == ["Vet"]
    m.cc.add_anyway(pid)
    for _ in range(3):
        m.c.tick()
    assert on(m, cal) == [""] and on(m, cal, "Vet") == ["", ""]


def test_a_removal_held_back_midway_keeps_what_landed_of_it_to_put_back(m):
    landed = {"status": "landed", "entry": {"cal": "gmail", "id": "old"}, "kind": "", "words": ""}
    plan = {"parts": [{"steps": [], "change": {"calendar": "gmail"}, "at": "gone", "expect": []},
                      {"after": [0], "steps": [dict(landed), {"status": "before", "kind": "", "words": ""}]}]}
    assert m.cc._held_back(plan, plan["parts"][1]) == "unreplaced"
    assert [x["status"] for x in plan["parts"][1]["steps"]] == ["landed", "failed"]


@BOTH
@pytest.mark.parametrize("lands", [True, False])
def test_an_add_known_only_after_its_second_try_still_takes_the_old_ones_place(m, cal, lands, monkeypatch):
    seed(m, cal)
    owner, name = (m.gmail, "insert") if cal == "gmail" else (m.client, "put_new")
    real, tried = getattr(owner, name), []

    def lost(*a):
        tried.append(a)
        if lands and len(tried) == 2:
            real(*a)
        return caldav.Outcome("unknown")
    monkeypatch.setattr(owner, name, lost)
    ask(m, off("Dentist", cal=cal), new(cal))
    for _ in range(6):
        m.clock.advance(seconds=120)
        m.c.tick()
        assert on(m, cal)
    assert on(m, cal) == ([ROOM] if lands else [""]) and len(tried) == 2
    assert ("so I left the old one on" in m.seen()[-1]) is not lands, m.seen()


def test_two_days_off_and_one_like_the_new_one_there_gives_the_true_reason(m):
    seed(m, "gmail")
    put(m, "next", "Dentist", 14, 15, day=12)
    ics(m, "like", "Dentist", 11, 14, 15)
    out = ask(m, off("Dentist", dates="2026-11-11,2026-11-12"), new("gmail"))
    assert out["status"] == "waiting for his tap" and "an event like it is already at that time" in out["said"], out
