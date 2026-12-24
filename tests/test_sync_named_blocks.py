"""The one sync's blocks on Gmail are named for their events (the owner's decision), and those already there are renamed
in place, a few at a time (the real engine). A private event's name and place never leave Family. Names invented."""
import json
import re
from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import pytest

from harness import calendar_change, google_cal, sync_engine, sync_plan, sync_read, sync_write
from harness.net import HttpResponse, TransportError
from harness.sync_model import ATTEND, DRIVE_BACK, DRIVE_THERE, FAMILY, KIDS, MAYBE, PERSONAL, SCHOOL_DROP, SCHOOL_PICK
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from fake_google_sync import ADDRESS
from test_sync_asked_for_adds import HALL, wire
from test_sync_engine import (TOMORROW, activate, at, classify, fam_ics, old_block, settle, store,  # noqa: F401
                              tick, timed, w)
from test_sync_followups import _blind_ics, _unreadable_ics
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
    assert named("Swim", "Pool \n 5 Main St,\n\nTown,  OH ").location == "Pool, 5 Main St, Town, OH"
    for none in ("(no title)", "   ", "\u200b"):
        got = named(none, GYM)
        assert (got.title, got.location, got.private) == ("Busy (family)", "", True)


TOLD = json.loads((Path(__file__).parent / "fixtures" / "names_told.json").read_text(encoding="utf-8"))
PLAIN = ("Busy (family)", "", True)


def bare(text):
    return re.sub(r"[\s,:;|-]+", "", text)


def test_a_name_that_tells_a_secret_is_never_shown_and_never_cut():
    """The cases reviewers wrote, each beside what a filter that cuts the secret out left of it: here one is shown
    whole, when all that filter cut was a mark at its end, or not at all."""
    assert len(TOLD) > 100
    for text, left in TOLD.items():
        got = sync_plan._shared(text)
        assert not got or got == sync_plan._tidy(text) and bare(got) == bare(left), text


def test_ordinary_names_with_such_a_word_or_a_plain_number_are_shown_and_a_doubtful_one_is_not():
    for title in ("Order pizza", "Card game", "Code club", "Kids code club", "Gate repair", "Lunch @ Kit's", "Garage sale 9am-12pm",
                  "Class of 2031 dinner", "Flight ZZ 101 to Springfield", "Camping Mar 3-5", "Forty two owls concert", "U12 game 7:30 pm",
                  "Pay Acme $2,300", "Visa interview, Room 1204", "Garage door repair", "Card show 10:30", "Safe driving class",
                  "Garage: 3rd floor", "Side gate", "Reference check", "Zip code party", "Pin the quilt", "Dress code dinner", "Code review",
                  "Code review 10:30", "Pinning workshop at 5", "Pick up PIN pad", "Dentist door code", "Gate duty 3/14",
                  "Swim, gate 10:30", "Garage sale, 9-12", "Code fair in the old hall, 12 Elm St", "Gate bluebird"):
        assert named(title).title == title
    for title in ("Card pickup 1400", "Meeting 1030", "Dress code: black tie", "Garage sale 9-12", "Fair, door prizes"):    # busy, at worst
        assert named(title).title == PLAIN[0]


@pytest.mark.parametrize("word", ["gate", "front door", "lockbox", "key safe", "alarm", "PIN", "code", "door code", "wifi", "password",
                                  "login", "combo", "booking ref", "confirmation", "order", "ticket", "acct", "card", "visa"])
def test_a_code_beside_such_a_word_hides_the_name_however_it_is_written(word):
    codes = ("4417", "44 17", "4-4-1-7", "4,4,1,7", "*4417#", "A1B2", "9x1", "x7k2", "four four one seven", "XKQPLM", "ab12cd", "331", "04/28",
             "2027", "\uff14\uff14\uff11\uff17", "4\ufe0f\u20e34\ufe0f\u20e31\ufe0f\u20e37\ufe0f\u20e3")
    ways = ("{w} {c}", "Cabin, {w} {c}", "Cabin {w}: {c}", "{w} is {c}", "Cabin ({w} {c})", "{c} {w}", "{c} is the {w}", "The {w}'s {c}",
            "Swim 10:30, {w} no. {c}", "Cabin - {w} {c} - bring shoes", "12 Elm St, {w} {c}")
    assert [x for x in (way.format(w=word, c=c) for way in ways for c in codes) if named(x).title != PLAIN[0]] == []


def test_a_secret_hides_all_of_a_name_and_a_place_goes_when_the_two_might_tell_one():
    for title in ("Cabin, door code bluebird", "bluebird is the door code", "Dentist, password bluebird", "Dentist password bluebird",
                  "Password reset", "Password Bluebird!", "pw Bluebird!", "Passcode bluebird", "Passwd bluebird", "Login mara / Bluebird!",
                  "PIN Bluebird!", "PIN blueBird", "Code Bluebird!",
                  "zoom.us/j/8", "bit.ly/abc", "ask kit@x", "Call 555-555-0100", "Cabin 4417", "PIN: bluebird", "PIN is bluebird",
                  "PIN=bluebird", "Code: bluebird", "Wifi pw bluebird", "Wifi: bluebird", "Alarm word is bluebird", "Gate word bluebird",
                  "gate code: bluebird", "Garage door opener: bluebird", "Garage door opener is bluebird", "Alarm: bluebird",
                  "Cabin, gate bluebird", "Cabin (door bluebird)", "Cabin - lock box bluebird", "Cabin, wi-fi bluebird",
                  "Door code 4417", "PIN 0000 locker", "Lockbox 12", "Gate 22", "Entry 12#", "PIN 42", "Code 7", "Room 12 code", "Gate 04/28"):
        got = named(title, "Pool")
        assert (got.title, got.location, got.private) == PLAIN, title
    for place in ("12 Elm St #4471", "12 Elm St #4", "12 Elm St, gate bluebird", "12 Elm St gate, Springfield", "12 Elm St, lockbox 7"):
        got = named("Swim", place)
        assert (got.title, got.location) == ("Swim", ""), place
    for place in ("Cabin, gate code 5521", "12.3456789, -98.7654321", "https://x.example/a", "4417", "Pool " * 61):
        got = named("Swim", place)
        assert (got.title, got.location, got.private) == ("Swim", "", False), place
    assert named("Gate duty", "Hall 4 of 17").location == "" and named("Swim", "Hall 4").location == "Hall 4"
    for place in ("5 Main St, Suite 1200, Springfield, ID 83000-1234", "1200 Oak City Blvd, Springfield, OH 44000, USA", "1200 Broad St, Rivertown, NY 10000"):
        assert named("Order pizza", place).location == place


@pytest.mark.parametrize("size, shown", [(79, True), (80, False), (81, False), (106, False)])
@pytest.mark.parametrize("told", ["", "start", "end"])
def test_a_name_the_reader_cuts_short_is_not_shown(size, shown, told):
    """What was cut off may be the word that says the rest is a code: read as both calendars' readers do."""
    code = {"": "", "start": "Gate code pelican ", "end": " pelican is the gate code"}[told]
    fill = ("Kites and boats at the lake " * 5)[:size - len(code)].rstrip().ljust(size - len(code), "s")
    title = code + fill if told == "start" else fill + code
    assert len(title) == size
    start, end = at(TOMORROW, 10), at(TOMORROW, 11)
    [f] = sync_read.expand_family({"/a.ics": fam_ics("a", title, start, end)}, start - timedelta(days=1), end, "America/New_York")
    [g] = sync_read.expand_personal({"a": json.dumps(timed("a", title, start, end, iCalUID="a@x"))}, ADDRESS, start - timedelta(days=1), end,
                                    "America/New_York")
    for src in (f, g):
        assert src.title == title[:80] and named(src.title).title == (title if shown and not told else PLAIN[0])


def test_a_name_that_reads_like_a_maybe_is_still_busy():
    for odd in ("Maybe busy bees picnic", *google_cal.FREE_TITLES):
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


def test_his_own_private_mark_on_a_named_block_stays(w, monkeypatch):
    bid = one(w, monkeypatch)
    w.g.edit(bid, visibility="private")
    n = len(writes(w))
    settle(w, 40)
    assert look(w, bid) == ("Swim", "Pool", "private", "opaque") and len(writes(w)) == n
    restart(w)
    w.ic.seed(SWIM, swim(place="Lake", hour=13))                # it moves with its event, his mark untouched
    settle(w)
    assert look(w, bid) == ("Swim", "Lake", "private", "opaque") and len(writes(w)) == n + 1
    w.g.edit(bid, summary="Else")                               # its words are still the sync's
    settle(w, 40)
    assert look(w, bid) == ("Swim", "Lake", "private", "opaque") and len(writes(w)) == n + 2


def test_his_own_private_mark_stays_through_two_quick_moves(w, monkeypatch):
    bid = one(w, monkeypatch)
    w.g.edit(bid, visibility="private")
    settle(w)
    n = len(writes(w))
    monkeypatch.setitem(w.e._next, PERSONAL, w.clock() + timedelta(hours=1))      # Gmail isn't read again between them
    for i, hour in enumerate((13, 15), 1):
        w.ic.seed(SWIM, swim(hour=hour))
        w.e._next.pop(FAMILY)
        w.e._dirty = True
        tick(w, 5, 2)
        assert len(writes(w)) == n + i and w.g.events[bid]["start"]["dateTime"].startswith(at(TOMORROW, hour).isoformat()[:16])
        assert look(w, bid) == ("Swim", "Pool", "private", "opaque")
    w.e._next.pop(PERSONAL)
    settle(w, 20)
    assert look(w, bid) == ("Swim", "Pool", "private", "opaque") and len(writes(w)) == n + 2


@pytest.mark.parametrize("how", ["", "refused", "lost", "landed"])
def test_a_block_the_sync_made_private_opens_when_its_event_does(w, monkeypatch, how):
    bid = one(w, monkeypatch)
    make_private(w)
    settle(w)
    assert look(w, bid) == HIDDEN
    if how:
        answer(w, how, 1)
    w.ic.seed(SWIM, swim())
    settle(w, 20)
    assert look(w, bid) == ("Swim", "Pool", "default", "opaque")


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


# -- what never shows a name -----------------------------------------------------------------------------------

def mail_row(w, key, state="fam_live"):
    with w.ledger.tx() as db:
        db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at)"
                   " VALUES(?,'m','Recital','2026-12-11','event',?,'e','')", (key, state))


def tapped_on(w):
    """The Family uids of a mail date he tapped on, and of an Add anyway of one, as their changes' records make them."""
    cc, params = calendar_change, {"changes": []}
    with w.ledger.tx() as db:
        first = w.ledger.made_job(1, "From his mail", kind="mail_family", db=db)
        tapped = cc._create(w.ledger, first, params, "1", db)
        again = w.ledger.made_job(1, "Add anyway", kind="add_anyway", db=db)
        w.ledger.set_meta(f"job_parent:{again}", first, db)
        second, key = cc._create(w.ledger, again, params, "1", db), cc.add_anyway_key(tapped, 0)
        w.ledger.set_meta(f"calendar_change_keys:{second}", json.dumps([key]), db)
        asked = w.ledger.made_job(1, "Kestrel on Friday", kind="message", db=db)
        cc._create(w.ledger, asked, params, "1", db)
    uid = lambda k: cc.CalendarChange._uid(None, k, "hm-")                  # noqa: E731
    assert cc.mail_uids(w.ledger) == {uid(f"{tapped}:0"), uid(key)}         # not the one he asked for: that is named
    return uid(f"{tapped}:0"), uid(key)


def test_private_events_and_ones_from_his_mail_never_show_a_name_on_gmail(w, monkeypatch):
    """Marked private on either calendar, found by Google in his mail, put on Gmail by this App from it, or put on
    Family from a school's mail or on his tap: each block says only busy, before and after its event moves."""
    wire(w)
    classify(w, monkeypatch, {"Kestrel": "attend"})
    school = "a" * 32
    mail_row(w, school)
    uids = ("hm-" + school, *tapped_on(w))

    def put(h):
        for n, line in enumerate(("CLASS:PRIVATE", "CLASS:CONFIDENTIAL", "CLASS:X-ODD")):
            d = TOMORROW + timedelta(days=n)
            w.ic.seed(FAMILY_PATH + f"p{n}.ics", fam_ics(f"p{n}", "Kestrel", at(d, h), at(d, h + 1)).replace("SUMMARY", line + "\r\nSUMMARY"))
        for n, uid in enumerate(uids):
            d = TOMORROW + timedelta(days=8 + n)
            w.ic.seed(FAMILY_PATH + uid + ".ics", fam_ics(uid, "Kestrel", at(d, h), at(d, h + 1)))
        for n, more in enumerate(({"visibility": "private"}, {"visibility": "confidential"}, {"eventType": "fromGmail"})):
            d = TOMORROW + timedelta(days=4 + n)
            w.g.put(timed(f"g{n}", "Kestrel", at(d, h), at(d, h + 1), location=HALL, **more))
        d = TOMORROW + timedelta(days=7)
        w.g.put(timed("hb" + "b" * 32, "Appt: Kestrel", at(d, h), at(d, h + 1), location=HALL,
                      extendedProperties={"private": dict(google_cal.NOTE_MARK)}))
    for h in (10, 14):
        put(h)
        activate(w) if h == 10 else settle(w)
        ours = list(w.g.ours().values())
        assert sorted(e["summary"] for e in ours) == ["Busy (drive back)"] * 3 + ["Busy (drive there)"] * 3 + ["Busy (family)"] * 6
        assert all(e["visibility"] == "private" and not e["location"] for e in ours) and "Kestrel" not in json.dumps(ours)


def test_blocks_go_to_his_gmail_alone_and_nothing_is_written_for_work(w, monkeypatch):
    """This App writes on no work calendar: what work shows is made from Gmail's times by his own script, always as
    "Busy". A maybe is still written free, so that script passes it over."""
    classify(w, monkeypatch, {"Swim": "attend"})
    seen, real = [], w.g.request
    w.g.request = lambda m, u, **kw: (seen.append((m, u)), real(m, u, **kw))[1]
    w.ic.seed(SWIM, swim())
    activate(w)
    assert look(w, next(iter(w.g.ours())))[0] == "Swim"
    assert {u.split("/calendars/")[1].split("/")[0].split("%40")[0] for m, u in seen if m != "GET"} == {ADDRESS.split("@")[0]}
    assert all(x.free for x in all_blocks().values() if x.role == MAYBE)


# -- a name made private after it was shown ----------------------------------------------------------------------

HIDDEN = ("Busy (family)", "", "private", "opaque")


def make_private(w):
    w.ic.seed(SWIM, swim(more="CLASS:PRIVATE\r\n"))


def test_a_name_made_private_goes_before_any_other_write(w, monkeypatch):
    bid = one(w, monkeypatch)
    classify(w, monkeypatch, {t: "attend" for t in ("Swim", "Aardvark", "Bake sale")})
    for n, t in enumerate(("Aardvark", "Bake sale")):
        w.ic.seed(FAMILY_PATH + f"{n}.ics", fam_ics(f"{n}", t, at(TOMORROW, 7 + n), at(TOMORROW, 8 + n)))
    make_private(w)
    n = len(writes(w))
    settle(w)
    assert writes(w)[n:][0] == ("PATCH", bid) and len(writes(w)) == n + 3 and look(w, bid) == HIDDEN


def answer(w, how, times):
    """The next `times` PATCHes: denied for good, refused, lost before Google has them, or done and the answer lost."""
    real, left = w.g.request, [times]

    def request(m, u, **kw):
        if m == "PATCH" and left[0]:
            left[0] -= 1
            if how == "denied":
                return HttpResponse(403, {}, b'{"error": {"errors": [{"reason": "forbidden"}]}}')
            if how == "refused":
                return HttpResponse(503, {}, b"{}")
            if how == "landed":
                real(m, u, **kw)
            raise TransportError("timeout")
        return real(m, u, **kw)
    w.g.request = request
    return left


@pytest.mark.parametrize("restarted", [False, True])
@pytest.mark.parametrize("how, times", [("refused", 1), ("refused", 3), ("lost", 1), ("lost", 3), ("landed", 1)])
def test_a_name_that_should_go_is_tried_again_soon_until_it_is_gone(w, monkeypatch, how, times, restarted):
    bid = one(w, monkeypatch)
    make_private(w)
    left = answer(w, how, times)
    for _ in range(12):                                         # past the read that brings the change
        tick(w, 20)
        if left[0] < times:
            break
    assert left[0] == times - 1
    if restarted:
        restart(w)
    settle(w, 2 + 4 * times)                                    # a plan with nothing new comes only every 15 minutes
    assert look(w, bid) == HIDDEN and list(w.g.ours()) == [bid] and not w.e._hiding
    n = len(writes(w))
    settle(w, 40)
    assert len(writes(w)) == n


@pytest.mark.parametrize("how", ["denied", "refused"])
def test_a_hide_google_keeps_refusing_is_tried_more_and_more_slowly_then_lands(w, monkeypatch, how):
    bid = one(w, monkeypatch)
    make_private(w)
    left = answer(w, how, 100)
    settle(w, 30)
    assert 5 <= 100 - left[0] <= 11 and look(w, bid)[0] == "Swim"      # a minute apart at first, five at most
    n = left[0]
    for _ in range(20):                                                 # just tried again
        if left[0] == n:
            tick(w)
    w.e._dirty = True                                                   # a plan between two tries
    tick(w, 5)
    assert left[0] == n - 1 and store(w).health("write|any") is not None         # not taken for over
    left[0] = 0
    settle(w, 7)
    assert look(w, bid) == HIDDEN and store(w).health("write|any") is None


def test_a_hide_that_read_back_undone_is_still_due_after_a_plan_made_before_the_next_read(w, monkeypatch):
    bid = one(w, monkeypatch)
    make_private(w)
    left = answer(w, "lost", 1)
    while left[0]:
        tick(w, 5)
    w.e._dirty = True                                           # his words, a judgment: a plan before Gmail is read again
    tick(w, 5)
    settle(w, 3)
    assert look(w, bid) == HIDDEN


def test_an_unreadable_event_stops_every_write_but_the_one_that_hides_a_name(w, monkeypatch):
    bid = one(w, monkeypatch)
    w.ic.seed(FAMILY_PATH + "odd.ics", _blind_ics())
    classify(w, monkeypatch, {"Swim": "attend", "Bake sale": "attend"})
    w.ic.seed(FAMILY_PATH + "b.ics", fam_ics("b", "Bake sale", at(TOMORROW, 7), at(TOMORROW, 8)))
    settle(w)
    assert w.e.last_plan.blind and look(w, bid)[0] == "Swim" and len(w.g.ours()) == 1
    make_private(w)
    settle(w)
    assert look(w, bid) == HIDDEN and len(w.g.ours()) == 1


def test_an_event_that_cant_be_read_and_is_marked_private_shows_no_name_either(w, monkeypatch):
    bid = one(w, monkeypatch)
    w.ic.seed(SWIM, _unreadable_ics("swim", "Swim"))
    settle(w)
    n = len(writes(w))
    assert look(w, bid)[0] == "Swim" and w.e.last_plan.held      # not private: left as it is
    w.ic.seed(SWIM, _unreadable_ics("swim", "Swim").replace("SUMMARY", "CLASS:PRIVATE\r\nSUMMARY"))
    answer(w, "lost", 1)
    settle(w, 6)
    assert look(w, bid) == HIDDEN and len(writes(w)) == n + 1    # the lost one never reached Google
    settle(w, 40)
    assert len(writes(w)) == n + 1
    w.ic.seed(SWIM, swim())
    settle(w)
    assert look(w, bid)[0] == "Swim" and list(w.g.ours()) == [bid]


def test_a_name_that_comes_to_hold_a_code_goes_too_and_one_new_name_replaces_another(w, monkeypatch):
    bid = one(w, monkeypatch)
    sync_classes_any(monkeypatch)
    w.ic.seed(SWIM, swim("Swim, gate code 4417"))
    settle(w)
    assert look(w, bid) == HIDDEN
    w.ic.seed(SWIM, swim("Dive"))
    settle(w)
    assert look(w, bid) == ("Dive", "Pool", "default", "opaque")


def sync_classes_any(monkeypatch):
    monkeypatch.setattr(sync_engine.sync_classes, "classes", lambda ledger, family, *a, **k: {s.key: "attend" for s in family})


# -- a rename that fails, and going back ---------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["refused", "lost", "landed"])
def test_a_rename_that_fails_or_is_cut_off_ends_named_once_in_place(w, monkeypatch, how):
    with monkeypatch.context() as m:
        before_names(m)
        bid = one(w, monkeypatch)
    restart(w)
    answer(w, how, 1)
    tick(w, 20)
    restart(w)                                                  # cut off there
    settle(w, 20)
    assert look(w, bid) == ("Swim", "Pool", "default", "opaque") and list(w.g.ours()) == [bid]
    n = len(writes(w))
    settle(w, 40)
    assert len(writes(w)) == n


def test_going_back_to_the_version_before_puts_the_old_words_back_and_forward_again_names(w, monkeypatch):
    bid = one(w, monkeypatch)
    w.g.edit(bid, colorId="5")
    with monkeypatch.context() as m:
        before_names(m)                                         # 0.29.8: old words, no pacing, any difference is written
        m.setattr(sync_engine, "paced", lambda ops, limit: ops)
        m.setattr(sync_write, "_his_look", lambda row, block: False)
        restart(w)
        settle(w)
        assert look(w, bid) == HIDDEN and w.g.events[bid]["colorId"] == "5" and list(w.g.ours()) == [bid]
        n = len(writes(w))
        settle(w, 40)
        assert len(writes(w)) == n
    restart(w)
    settle(w)
    assert look(w, bid) == ("Swim", "Pool", "default", "opaque") and list(w.g.ours()) == [bid]
