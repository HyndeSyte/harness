"""His events on Family carry their real name and place, a private one only whose it is (the owner's decision of
Dec 2), and the copies already there are renamed where they are. What never goes there: a note, a guest, a link, a booking code."""
from dataclasses import replace
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from harness import caldav, meaning, sync_engine, sync_plan, sync_write
from harness.sync_model import COPY, TRIP, Want
from fake_caldav import FAMILY_PATH, no_network, props  # noqa: F401
from test_sync_engine import (TOMORROW, TZ, activate, at, classify, copies, copy_key, fam_ics, family_events,  # noqa: F401
                              old_copy, proof_passed, settle, store, tick, timed, uid_at, w as world)
from test_sync_plan import CFG, FLIGHT, STAY, at as on, found, k, mine, run as plan_run

PLACE = "5 Main St, Suite 1200, Boise, ID 83702-1234"


def run(*events, **kw):
    return plan_run(*events, cfg=replace(CFG, name="Alex"), **kw)


@pytest.fixture
def w(world):
    world.opt["name"] = "Alex"
    return world


# -- the words --------------------------------------------------------------------------------------------

def copy(title, place="", **kw):
    src = mine("a", title, on(14, 10), on(14, 11), place, **kw)
    got = run([src]).wants[k(COPY, src)]
    return got.title, got.location


@pytest.mark.parametrize("title, place, kw, want", [
    ("PT at Oakfield", PLACE, {}, ("Alex - PT at Oakfield", PLACE)),
    ("Dentist", "", {}, ("Alex - Dentist", "")),
    ("Alex's dentist", "", {}, ("Alex's dentist", "")),                                 # his name is in it
    ("Dr Reed", PLACE, {"private": True, "marked": True}, ("Alex busy", "")),
    ("Dr Reed", PLACE, {"private": True, "mail": True}, ("Alex - Doctor", "")),         # the sender's title
    ("Dr Reed", PLACE, {"private": True, "mail": True, "marked": True}, ("Alex busy", "")),
    ("  Dr\u200b Reed;\n \\ \u2615 ", "Clinic\n5 Main St,\n\nTown ", {}, ("Alex - Dr Reed; \\ \u2615", "Clinic, 5 Main St, Town")),
    ("Dentist (conf #AB12CD) 540-555-0100", "https://zoom.example/j/8?pwd=x", {}, ("Alex - Dentist", "")),
    ("Dr Reed, booking ref: XKQPLM", "Clinic, gate code 4417, me@clinic.example", {}, ("Alex - Dr Reed", "Clinic")),
    ("Doctor 8841203", "Zoom, Meeting ID: 812 3456 7890, Passcode: 99ab12", {}, ("Alex - Doctor", "Zoom")),
    ("Dr www.clinic.example/x", "Clinic (540) 555-0100", {}, ("Alex - Dr", "Clinic")),
    ("Doctor " + "about the knee " * 4 + "https://clinic.example/a", "", {}, ("Alex - Doctor" + " about the knee" * 4, "")),
])
def test_the_name_and_place_on_family(title, place, kw, want):
    # As the reader gives it: at most 80 characters, so a link cut there goes too.
    assert copy(title[:80], place, **kw) == want


@pytest.mark.parametrize("title, left", [
    ("Dentist, password: bluebird", "Dentist"), ("Dentist password bluebird", "Dentist"),
    ("Dentist \u2013 PIN 42", "Dentist"), ("Dentist PIN42", "Dentist"), ("Dentist, pin - 42", "Dentist"),
    ("Clinic, booking ref: abcdef", "Clinic"), ("Clinic, Gate Code B2, Suite 4", "Clinic, Suite 4"),
    ("Dr Reed (passcode: blue bird) at 3", "Dr Reed at 3"), ("PT - code: abc - bring shoes", "PT - bring shoes"),
    ("Dr Reed, confirmation number: ab cd", "Dr Reed"), ("Dr Reed, door code is bluebird", "Dr Reed"),
    ("Lockbox 4821", "Lockbox"), ("Gate: 1234", "Gate"), ("PT (door #4821)", "PT (door)"), ("Key safe 2580", "Key safe"),
    ("PT, keypad 48-21, floor 2", "PT, keypad, floor 2"), ("Apt 4B, buzzer 221", "Apt 4B, buzzer"), ("Access 99812", "Access"),
    ("PT - garage is 4821 or 5678 - bring shoes", "PT - garage - bring shoes"), ("Door: A1B2", "Door"),
    ("wifi: Guest / hunter2", "wifi"), ("Wi-Fi hunter2", "Wi-Fi"), ("pass: tiger", "pass"), ("OTP 482 913", "OTP"),
    ("SSN 123-45-6789", "SSN"), ("Alarm 1234 then gate", "Alarm then gate"),
    *((t, t) for t in ("Gate 12, Terminal B", "Door County trip", "Access Dental, Suite 210", "Unit 12", "Locker 31",
                       "Safe driving class 10:30", "Doors: 7:30 pm", "Alarm: 730am", "Garage: 3rd floor", "Ski pass renewal",
                       "Garage sale 1234 Elm St", "Pass 10am")),
    *((t, t) for t in ("Code review with Sam", "Pinball night", "Reference check", "Password reset", "Pin the quilt",
                       "Confirmation class", "Zip code party", "Ref 2 soccer games", "Gala, dress code: formal")),
])
def test_what_follows_a_word_for_a_secret_goes_and_ordinary_names_stay(title, left):
    assert copy("PT", title)[1] == left                       # a place, cleaned as a title is
    if left.startswith(("Dentist", "Dr Reed", "PT")):         # the ones a listed word copies
        assert copy(title)[0] == f"Alex - {left}"


def test_a_long_place_is_cut_before_it_is_searched(monkeypatch):
    real, seen = sync_plan._KEPT_BACK, []
    monkeypatch.setattr(sync_plan, "_KEPT_BACK", SimpleNamespace(sub=lambda to, text: (seen.append(len(text)), real.sub(to, text))[1]))
    assert len(copy("PT", "a." * 8000 + " Clinic")[1]) == sync_plan.MAX_PLACE and max(seen) <= 2 * sync_plan.MAX_PLACE


def test_a_trip_keeps_its_own_words_and_a_private_one_none():
    def trip(make=mine, **kw):
        stay, flight = (make(s.uid, s.title, s.start, s.end, PLACE, **kw.get(s.uid, {})) for s in (STAY, FLIGHT))
        got = run([stay, flight]).wants[k(TRIP, stay)]
        assert (got.location, got.start, got.end) == ("", date(2026, 12, 14), date(2026, 12, 17))
        return got.title
    marked = {"private": True, "marked": True}
    assert trip() == trip(found) == "Alex - Denver (out Mon 7:00 AM UA 123)"
    assert trip(stay=marked) == "Alex busy"
    assert trip(fl=marked) == "Alex - away"


def test_the_syncs_copies_are_never_judged_as_family_events():
    from harness import ical
    s = on(14, 10)
    for uid, judged in (("hs-1", 0), ("hx-1", 0), ("theirs", 1)):
        occ = ical.Occurrence(s, s + timedelta(hours=1), False, "Checkup", "Family", uid=uid)
        assert len(meaning.events_of([caldav.Item(occ, FAMILY_PATH + uid, "", "")], TZ, "Alex")) == judged


# -- on the real engine --------------------------------------------------------------------------------------

def before_names(m):
    """The planner as it was before this release: fixed words, times and nothing more."""
    m.setattr(sync_plan, "_copy_words", lambda src, role, fixed, name: (fixed, "", True))


def restart(w):
    w.e = w.make()


def puts(w):
    return [p for m, p, *_ in w.ic.log if m in ("PUT", "DELETE")]


def said(w, path):
    p = props(w.ic.events[path][1])
    return tuple(p[n][0].split(":", 1)[1].replace("\\", "") if n in p else "" for n in ("SUMMARY", "LOCATION"))


def reed(w, **kw):
    w.g.put(timed("reed", "Dr Reed", at(TOMORROW, 15), at(TOMORROW, 16), location=PLACE, **kw))


ADDED = "DESCRIPTION:Bring the forms\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\nEND:VEVENT"


def test_install_renames_each_copy_where_it_is_a_few_at_a_time_then_writes_nothing(w, monkeypatch):
    classify(w, monkeypatch, {})
    theirs = FAMILY_PATH + "theirs.ics"
    w.ic.seed(theirs, fam_ics("theirs", "Robin - Doctor", at(TOMORROW, 15), at(TOMORROW, 16)))
    for n in range(13):
        d = TOMORROW + timedelta(days=n)
        w.g.put(timed(f"e{n}", f"Dr Reed {n}", at(d, 15), at(d, 16), location=PLACE, description="His own note",
                      **({"visibility": "private"} if n == 12 else {})))
    with monkeypatch.context() as m:
        before_names(m)
        m.setattr(sync_engine, "NEW_A_DAY", 20)
        activate(w)
        settle(w)
        was = copies(w.ic)
        first = min(was, key=lambda p: was[p][1])
        w.ic.human_edit(first, "END:VEVENT", "LOCATION:Old place\r\n" + ADDED)
        settle(w)
    assert len(was) == 13 and {t for t, *_ in was.values()} == {"Alex - Doctor"}
    kept = w.ic.events[theirs]
    restart(w)
    n, per = len(puts(w)), []
    for _ in range(12):
        tick(w, 120)
        per.append(len(puts(w)) - n)
        n = len(puts(w))
    # Ten names a cycle, soonest first; the private one goes at once besides. Each once, in place, no time moved.
    assert per == [11, 2] + [0] * 10 and len(set(puts(w)[-13:])) == 13 and "DELETE" not in w.ic.methods()
    now = copies(w.ic)
    assert {p: v[1:] for p, v in now.items()} == {p: v[1:] for p, v in was.items()}
    assert sorted(t for t, *_ in now.values()) == sorted([f"Alex - Dr Reed {i}" for i in range(12)] + ["Alex busy"])
    assert said(w, first) == ("Alex - Dr Reed 0", PLACE)
    text = w.ic.events[first][1]
    assert "TRIGGER:-PT30M" in text and "Bring the forms" in text                # what someone put on it stays
    assert "His own note" not in "".join(ics for _, ics in w.ic.events.values())
    assert w.ic.events[theirs] == kept
    settle(w, 40)
    restart(w)
    settle(w, 5)
    assert len(puts(w)) == n and {h.kind for h in store(w).open_health()} <= {"unplaced"}      # (no drive-time address)


def test_an_event_made_private_later_leaves_nothing_of_it_on_family(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    activate(w)
    [path] = copies(w.ic)
    assert said(w, path) == ("Alex - Dr Reed", PLACE)
    w.ic.human_edit(path, "END:VEVENT", ADDED)
    monkeypatch.setattr(sync_engine, "RENAMES", 0)                                # even with no room for a rename
    reed(w, visibility="private")
    settle(w, 15)
    assert said(w, path) == ("Alex busy", "") and list(copies(w.ic)) == [path]
    assert not any(x in w.ic.events[path][1] for x in ("Reed", "Main St", "forms"))
    monkeypatch.undo()
    reed(w)
    settle(w, 15)
    assert said(w, path) == ("Alex - Dr Reed", PLACE)


def test_each_day_of_a_series_and_one_day_made_private(w, monkeypatch):
    classify(w, monkeypatch, {})
    w.g.put(timed("pt", "PT at Oakfield", at(TOMORROW, 9), at(TOMORROW, 10), location=PLACE,
                  recurrence=["RRULE:FREQ=DAILY;COUNT=3"]))
    s = at(TOMORROW + timedelta(days=1), 9)
    w.g.put(timed("pt_2", "PT at Oakfield", s, s + timedelta(hours=1), location=PLACE, visibility="private",
                  recurringEventId="pt", iCalUID=w.g.events["pt"]["iCalUID"],
                  originalStartTime={"dateTime": s.isoformat(), "timeZone": TZ}))
    activate(w)
    got = sorted(copies(w.ic), key=lambda p: copies(w.ic)[p][1])
    assert [said(w, p) for p in got] == [("Alex - PT at Oakfield", PLACE), ("Alex busy", ""), ("Alex - PT at Oakfield", PLACE)]


def test_a_place_or_name_changed_on_family_goes_back_and_an_answer_lost_mid_rename_is_read(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    with monkeypatch.context() as m:
        before_names(m)
        activate(w)
    [path] = copies(w.ic)
    n = len(puts(w))
    w.ic.drop_response_next = True
    restart(w)
    settle(w)
    assert said(w, path) == ("Alex - Dr Reed", PLACE) and len(puts(w)) == n + 1
    w.ic.human_edit(path, "LOCATION:5 Main St", "LOCATION:9 Side St")
    settle(w)
    assert said(w, path) == ("Alex - Dr Reed", PLACE) and len(puts(w)) == n + 2


def test_a_calendar_that_keeps_other_words_is_not_written_every_cycle(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    with monkeypatch.context() as m:
        before_names(m)
        activate(w)
    [path] = copies(w.ic)
    real = w.ic.request

    def keeps(method, url, **kw):
        got = real(method, url, **kw)
        if method == "PUT":
            etag, ics = w.ic.events[path]
            w.ic.events[path] = (etag, ics.replace("Dr Reed", "Dr. Reed"))
        return got
    monkeypatch.setattr(w.ic, "request", keeps)
    n = len(puts(w))
    restart(w)
    settle(w, 60)
    assert len(puts(w)) == n + sync_engine.RENAME_TRIES and list(copies(w.ic)) == [path]
    w.g.edit("reed", start={"dateTime": at(TOMORROW, 17).isoformat(), "timeZone": TZ},       # a move still goes
             end={"dateTime": at(TOMORROW, 18).isoformat(), "timeZone": TZ})
    settle(w, 15)
    assert copies(w.ic)[path][1] == at(TOMORROW, 17)


@pytest.mark.parametrize("shows, place, hides", [
    ("Alex - Dr Reed", "", True), ("Alex - \U0001f382", "", True), ("Alex busy", "5 Main St", True),
    ("ALEX: Busy", "", False)])
def test_what_counts_as_still_showing_a_private_event(shows, place, hides):
    when = at(TOMORROW, 9), at(TOMORROW, 10), False
    want = Want("family", "copy|x", COPY, "Alex busy", *when, private=True)
    assert sync_write._hides(SimpleNamespace(cal="family"), want, sync_write.Block(shows, *when, location=place)) is hides


def test_one_made_private_is_sent_until_nothing_of_it_shows(w, monkeypatch):
    monkeypatch.setattr(sync_engine, "ROLLBACK_FAILS", 99)              # only its first day hands back
    classify(w, monkeypatch, {})
    reed(w)
    activate(w)
    [path] = copies(w.ic)
    real, left = w.ic.request, [5]

    def slow(method, url, **kw):
        had = w.ic.events.get(path)
        got = real(method, url, **kw)
        if method == "PUT" and left[0]:
            left[0] -= 1
            w.ic.events[path] = (w.ic.events[path][0], had[1])         # it says yes, and keeps the old words
        return got
    monkeypatch.setattr(w.ic, "request", slow)
    reed(w, visibility="private")
    settle(w, 30)
    assert left == [0] and said(w, path) == ("Alex busy", "")


def test_the_same_words_as_the_calendar_writes_them_are_not_sent_for_ever(w, monkeypatch):
    classify(w, monkeypatch, {})
    real = w.ic.request

    def loud(method, url, **kw):
        got = real(method, url, **kw)
        for p, (etag, ics) in list(w.ic.events.items()) if method == "PUT" else ():
            w.ic.events[p] = (etag, ics.replace("Alex busy", "ALEX BUSY"))
        return got
    reed(w)
    activate(w)
    monkeypatch.setattr(w.ic, "request", loud)
    n = len(puts(w))
    reed(w, visibility="private")
    settle(w, 60)
    assert len(puts(w)) == n + sync_engine.RENAME_TRIES


def test_what_hides_a_private_event_is_written_before_everything_else(w, monkeypatch):
    classify(w, monkeypatch, {"Recital": "attend", "Play": "attend"})
    w.ic.seed(FAMILY_PATH + "play.ics", fam_ics("play", "Play", at(TOMORROW, 18), at(TOMORROW, 19)))
    for n in range(4):
        w.g.put(timed(f"e{n}", f"Dr Reed {n}", at(TOMORROW + timedelta(days=n), 15), at(TOMORROW + timedelta(days=n), 16)))
    activate(w)
    sent = []
    for cls in (sync_engine.GoogleWriter, sync_engine.CalDavWriter):
        monkeypatch.setattr(cls, "apply", lambda self, op, fence, real=cls.apply: (
            sent.append((op.cal, op.want.title)), real(self, op, fence))[1])
    # In one cycle: a new block on Gmail, his other events renamed, and the last one made private.
    w.ic.seed(FAMILY_PATH + "recital.ics", fam_ics("recital", "Recital", at(TOMORROW, 18), at(TOMORROW, 19)))
    real = w.e._cycle
    monkeypatch.setattr(w.e, "_cycle", lambda now: None)
    for n in range(4):
        w.g.edit(f"e{n}", summary=f"Dr Oak {n}", visibility="private" if n == 3 else "default")
    settle(w, 6)
    monkeypatch.setattr(w.e, "_cycle", real)
    w.e._dirty = True
    settle(w)
    assert sent[0] == ("family", "Alex busy") and {"personal", "family"} == {c for c, _ in sent[1:]} and len(sent) >= 5


def test_a_write_that_reads_back_right_clears_what_failed_before(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    activate(w)
    [path] = copies(w.ic)
    real, odd = w.ic.request, [True]

    def keeps(method, url, **kw):
        got = real(method, url, **kw)
        if method == "PUT" and odd[0]:
            etag, ics = w.ic.events[path]
            w.ic.events[path] = (etag, ics.replace("Dr Oak", "Dr. Oak"))
        return got
    monkeypatch.setattr(w.ic, "request", keeps)
    w.g.edit("reed", summary="Dr Oak")
    settle(w, 15)
    odd[0] = False
    w.g.edit("reed", summary="Dr Elm")
    settle(w, 15)
    w.g.edit("reed", summary="Dr Oak")                  # the name it was stopped on before
    settle(w, 15)
    assert said(w, path)[0] == "Alex - Dr Oak"


def test_a_note_stays_through_two_new_names_before_family_is_read_again(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    activate(w)
    [path] = copies(w.ic)
    w.ic.human_edit(path, "END:VEVENT", ADDED)
    settle(w)
    monkeypatch.setattr(sync_engine, "FAMILY_EVERY", timedelta(hours=1))
    for name in ("Dr Oak", "Dr Elm", "Dr Ash"):
        w.g.edit("reed", summary=name)
        settle(w, 6)
        assert said(w, path)[0] == f"Alex - {name}" and "Bring the forms" in w.ic.events[path][1]


TYPED = "LOCATION:The blue door\r\nURL:https://forms.example/a\r\nDESCRIPTION:Ask about the knee\r\nEND:VEVENT"


def typed(w, monkeypatch, title="Alex - Doctor"):
    """An event someone typed on Family for his appointment, which the old copier took for its copy."""
    classify(w, monkeypatch, {})
    reed(w)
    proof_passed(w)
    tick(w)
    path = FAMILY_PATH + "typed.ics"
    w.ic.seed(path, fam_ics("typed", title, at(TOMORROW, 15), at(TOMORROW, 16)).replace("END:VEVENT", TYPED))
    with w.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing, created_at,"
                   " updated_at) VALUES(?,'typed',?,1,'','Doctor','Alex - Doctor',?,?,'live',0,'','')",
                   (copy_key(w, "Dr Reed"), path, at(TOMORROW, 15).isoformat(), at(TOMORROW, 16).isoformat()))
    activate(w)
    return path


def test_handing_back_leaves_an_event_someone_typed(w, monkeypatch):
    path = typed(w, monkeypatch)
    was = w.ic.events[path]
    w.e.roll_back("a test", w.clock())
    assert w.ic.events[path] == was


@pytest.mark.parametrize("title", ["Alex - Doctor", "Alex knee doctor"])
def test_an_event_someone_typed_is_never_renamed_and_keeps_its_words_through_a_move(w, monkeypatch, title):
    path = typed(w, monkeypatch, title)
    was = w.ic.events[path]
    assert "The blue door" in was[1]
    for change in ({}, {"summary": "Dr Oak"}, {"visibility": "private"}, {"visibility": "default"}):
        w.g.edit("reed", **change)
        settle(w, 20)
        assert w.ic.events[path] == was and family_events(w.ic).keys() == {path} and puts(w) == []
    w.ic.human_edit(path, "Ask about the knee", "Ask about the other knee")            # and theirs to change
    w.g.edit("reed", start={"dateTime": at(TOMORROW, 17).isoformat(), "timeZone": TZ},
             end={"dateTime": at(TOMORROW, 18).isoformat(), "timeZone": TZ})
    settle(w, 20)
    assert family_events(w.ic) == {path: ("Alex - Dr Oak", at(TOMORROW, 17), at(TOMORROW, 18))}
    text = w.ic.events[path][1]
    assert text.count("LOCATION:") == 1 and all(x in text for x in (
        "The blue door", "https://forms.example/a", "the other knee", "UID:typed")) and len(puts(w)) == 1
    assert [r["state"] for r in w.ledger.db.execute("SELECT state FROM sync_journal WHERE cal='family'")] == ["readback"]


def test_the_old_copiers_copy_is_kept_and_renamed_in_place(w, monkeypatch):
    classify(w, monkeypatch, {})
    reed(w)
    proof_passed(w)
    tick(w)
    path = old_copy(w, 1, "Alex - Doctor", at(TOMORROW, 15), at(TOMORROW, 16), key=copy_key(w, "Dr Reed"))
    activate(w)
    assert family_events(w.ic).keys() == {path} and said(w, path) == ("Alex - Dr Reed", PLACE)
    assert uid_at(w, path) == f"hx-{1:032d}" and "DELETE" not in w.ic.methods()
