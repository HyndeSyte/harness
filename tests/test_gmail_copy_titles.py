"""Harness 0.24.8: his Gmail copies of Family events carry the event's own title and place.

A copy reads as the Family event does, a watching-kids block "Watching kids (<title>)", the school runs
"School drop-off" and "School pickup", and drives "Drive to <event>" and "Drive back from <event>". A
provisional one keeps "Maybe busy". A Family event marked private or confidential still gives "Busy".
Once titles are real words, a block is known only by its id or its mark, never by its words: a renamed
copy is never copied back to Family, never taken for his own appointment, never given drives of its own
and never counted twice. A block written under the old wording is renamed in place.

All names, titles and addresses are invented. No network.
"""
from datetime import datetime, timedelta

from harness import caldav, family_gmail, family_rules, google_cal, ical, meaning_live
from harness.family_copy import plan as copy_plan
from harness.family_gmail import _is_real, _ties_him_up, copy_name, shown_title
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ, occ, seed, when
from test_family_gmail import g  # noqa: F401
from test_meaning_live import (CLINIC, _ics, answer_ex, blocks, drives, go, judged, live, ob,  # noqa: F401
                               old_receipt, wipe_state, M)
from test_drive_round5 import his_feed_shows_gmail

HB = "hb" + "0123456789abcdef" * 2          # the form of id only Harness gives a block


def block(title, start=None, hours=1, n=0):
    """One of Harness's blocks as his Gmail feed shows it: its id, "@google.com"."""
    return occ(title, start, hours=hours, uid=f"{HB[:-1]}{n}@google.com")


# -- 1. the hazard: a block is known by its id, never by its words ---------------------------------

def test_a_renamed_copy_is_never_copied_back_to_family():
    for title in ("Dentist checkup", "Watching kids (Dentist checkup)", "Drive to Dentist checkup",
                  "Drive back from PT at the clinic", "Stay at the lake house", "School pickup"):
        assert copy_plan([block(title)], "Sam", TZ) == {}, title
    # His own appointment with the same words is still copied, as before.
    assert copy_plan([occ("Dentist checkup")], "Sam", TZ)


def test_an_appointment_from_his_mail_is_still_his_and_still_copied():
    appt = occ(google_cal.APPT + "Dentist checkup", uid=f"{HB}@google.com")
    assert copy_plan([appt], "Sam", TZ)


def test_a_renamed_copy_is_not_a_real_event_of_his(g):
    for title in ("Swim lesson", "Watching kids (Swim lesson)", "Drive to Swim lesson", "School drop-off",
                  "Maybe busy: Drive back from Swim lesson"):
        o = block(title)
        assert not _is_real(o), title
        g.gm._ours = set()                 # the record lost: still known by its id
        assert not g.gm._his_own(o), title


def test_a_renamed_copy_never_takes_the_school_run_from_him():
    start = datetime(2026, 11, 10, 8, tzinfo=family_gmail.ZoneInfo(TZ))
    run = family_gmail.Want("k", family_gmail.DROP_TITLE, start - timedelta(minutes=30), start + timedelta(minutes=15))
    assert not _ties_him_up(block("Swim lesson", start - timedelta(minutes=30)), run, TZ)
    assert _ties_him_up(occ("Swim lesson", start - timedelta(minutes=30)), run, TZ)     # a real one still does


def test_an_old_wording_block_is_still_known():
    for title in ("Busy (family)", "Busy (watching kids)", "Busy (drive there)", "Maybe busy (drive back)",
                  "Busy (school drop-off)"):
        o = block(title)
        assert not _is_real(o) and copy_plan([o], "Sam", TZ) == {}


# -- 2. the titles -------------------------------------------------------------------------------

def test_each_block_reads_as_its_event():
    assert shown_title("Busy (family)", "Swim lesson") == "Swim lesson"
    assert shown_title("Busy (watching kids)", "Swim lesson") == "Watching kids (Swim lesson)"
    assert shown_title("Busy (drive there)", "Swim lesson") == "Drive to Swim lesson"
    assert shown_title("Busy (drive back)", "Swim lesson") == "Drive back from Swim lesson"
    assert shown_title(family_gmail.DROP_TITLE, "") == "School drop-off"
    assert shown_title(family_gmail.PICK_TITLE, "") == "School pickup"
    # Provisional ones keep a clear maybe, and stay shown free.
    for maybe in ("Maybe busy (watching kids)", "Maybe busy (drive there)", "Maybe busy (school pickup)"):
        title = shown_title(maybe, "Swim lesson")
        assert title.startswith("Maybe busy: ") and google_cal.shown_free(title), title
    # No name (a private event, his own appointment, an option's own title): as before.
    for kept in ("Busy (family)", "Busy (watching kids)", "Busy (drive there)", "Maybe busy (drive back)",
                 "Busy for travel (farm)", "Busy (harness test, safe to delete)", "Busy (sitting)"):
        assert shown_title(kept, "") == kept or kept in (family_gmail.DROP_TITLE, family_gmail.PICK_TITLE)
    assert shown_title("Busy for travel (farm)", "Swim lesson") == "Busy for travel (farm)"


def fam(summary, private=False):
    return ical.Occurrence(datetime(2026, 11, 10, 9), datetime(2026, 11, 10, 10), False, summary, "Family",
                           private=private)


def test_the_name_is_cleaned_and_kept_short():
    assert copy_name(fam("  Swim \n lesson\t ")) == "Swim lesson"
    assert copy_name(fam("Swim​ lesson\x07")) == "Swim lesson"
    long = copy_name(fam("Swim " * 40))
    assert len(long) <= family_gmail.MAX_NAME and long.endswith("…")
    assert copy_name(fam("(no title)")) == "" and copy_name(fam("   ")) == ""
    assert copy_name(fam("Swim lesson", private=True)) == ""
    # Never a title that would read as something else of Harness's: a mail appointment, or a free maybe.
    for odd in (google_cal.APPT + "Swim", "Maybe busy swim", "Busy for travel (farm)"):
        title = shown_title("Busy (family)", copy_name(fam(odd)))
        assert not title.startswith(google_cal.APPT) and not google_cal.shown_free(title), title


def test_private_and_confidential_are_read_from_the_feed():
    text = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:a", "DTSTART:20261110T140000Z",
                        "DTEND:20261110T150000Z", "SUMMARY:One", "CLASS:PRIVATE", "END:VEVENT",
                        "BEGIN:VEVENT", "UID:b", "DTSTART:20261110T160000Z", "DTEND:20261110T170000Z",
                        "SUMMARY:Two", "CLASS:CONFIDENTIAL", "END:VEVENT",
                        "BEGIN:VEVENT", "UID:c", "DTSTART:20261110T180000Z", "DTEND:20261110T190000Z",
                        "SUMMARY:Three", "CLASS:PUBLIC", "END:VEVENT", "END:VCALENDAR"]) + "\r\n"
    w = ical.window(text, start=datetime(2026, 11, 9, tzinfo=family_gmail.timezone.utc),
                    end=datetime(2026, 11, 12, tzinfo=family_gmail.timezone.utc), tz=TZ)
    assert {o.summary: o.private for o in w.occurrences} == {"One": True, "Two": True, "Three": False}


def test_the_title_rules_name_the_event():
    start = datetime(2026, 11, 10, 9, tzinfo=family_gmail.ZoneInfo(TZ))
    o = ical.Occurrence(start, start + timedelta(hours=1), False, "Swim lesson", "Family", uid="s1")
    items = [caldav.Item(o, "/s1.ics", '"1"')]
    said = (family_rules.Rule("swim lesson", "kids"),)
    [want] = family_gmail.plan(items, (), said).values()
    assert family_gmail.display(want) == "Watching kids (Swim lesson)"
    hidden = ical.Occurrence(start, start + timedelta(hours=1), False, "Swim lesson", "Family", uid="s1",
                             private=True)
    [want] = family_gmail.plan([caldav.Item(hidden, "/s1.ics", '"1"')], (), said).values()
    assert family_gmail.display(want) == "Busy (watching kids)"


# -- 3. end to end, in live mode with drives --------------------------------------------------------

def goes(rig, title, start, place, extra=()):
    uid = "goes-" + title.replace(" ", "-").lower()
    text = _ics(uid, title, start, 1, place)
    if extra:
        text = text.replace("END:VEVENT", "\r\n".join(extra) + "\r\nEND:VEVENT")
    rig.icloud.seed(f"{FAMILY_PATH}{uid}.ics", text)
    eid = answer_ex(rig, title, ["presence"])
    rig.judge.by[title] = judged(ob("presence", start, start + timedelta(hours=1), place="event_location"),
                                 cites=[eid])


def test_a_copy_and_its_drives_read_as_the_event(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    assert blocks(drives) == [
        ("Drive to Dentist checkup", start - 30 * M, start, ""),
        ("Dentist checkup", start, start + 60 * M, CLINIC),
        ("Drive back from Dentist checkup", start + 60 * M, start + 90 * M, "")]


def test_renamed_blocks_on_his_feed_are_never_his_and_never_counted_twice(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    before = blocks(drives)
    # His Gmail feed now shows the three blocks, by their ids, under their new words, with the place.
    his_feed_shows_gmail(drives)
    for o in list(drives.feeds.window.occurrences):
        if o.summary == "Dentist checkup":
            drives.feeds.window.occurrences.remove(o)
            drives.feeds.window.occurrences.append(occ(o.summary, o.start, uid=o.uid, location=CLINIC))
    writes = len(drives.google.writes())
    for _ in range(3):
        go(drives)
    assert blocks(drives) == before                       # no drive of its own, no second copy
    assert len(drives.google.writes()) == writes          # nothing written again
    assert copy_plan(drives.feeds.window.occurrences, "Lee", TZ) == {}    # nothing to copy to Family
    assert not drives.live.drive_cards.own_rows()          # never taken for his own appointment


def test_a_private_family_event_still_reads_busy(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC, extra=("CLASS:PRIVATE",))
    go(drives)
    go(drives)
    assert [b[0] for b in blocks(drives)] == ["Busy (drive there)", "Busy (family)", "Busy (drive back)"]


def test_an_old_wording_block_is_renamed_in_place(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    # As it stood before this update: the old words on Gmail, and no record of what was written.
    old = {"Dentist checkup": "Busy (family)", "Drive to Dentist checkup": "Busy (drive there)",
           "Drive back from Dentist checkup": "Busy (drive back)"}
    for uid, e in drives.google.live().items():
        drives.google.hand_edit(uid, summary=old[e["summary"]])
    with drives.ledger.tx() as db:
        db.execute("UPDATE family_gmail SET shown=''")
    ids = set(drives.google.live())
    calls = len(drives.google.calls)
    go(drives)
    assert set(drives.google.live()) == ids                # the same events, none added or removed
    assert [b[0] for b in blocks(drives)] == ["Drive to Dentist checkup", "Dentist checkup",
                                             "Drive back from Dentist checkup"]
    done = drives.google.calls[calls:]
    assert not [c for c in done if c[0] in ("POST", "DELETE")]
    assert {r["shown"] for r in drives.ledger.db.execute("SELECT shown FROM family_gmail")} == set(old)
    writes = len(drives.google.writes())
    go(drives)
    go(drives)
    assert len(drives.google.writes()) == writes           # settled: read back as written


def test_a_block_he_retitled_himself_stays_his(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    [uid] = [u for u, e in drives.google.live().items() if e["summary"] == "Dentist checkup"]
    drives.google.hand_edit(uid, summary="Teeth")
    go(drives)
    assert drives.google.live()[uid]["summary"] == "Teeth"
    state = drives.ledger.db.execute("SELECT state FROM family_gmail WHERE event_id=?", (uid,)).fetchone()[0]
    assert state == "hands_off"


def test_after_the_state_is_lost_renamed_blocks_are_taken_back_and_nothing_is_written(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    before, writes = blocks(drives), len(drives.google.writes())
    wipe_state(drives)
    for _ in range(3):
        go(drives)
    assert blocks(drives) == before and len(drives.google.writes()) == writes   # no duplicates, no rewrite
    rows = drives.ledger.db.execute("SELECT title, shown FROM family_gmail").fetchall()
    assert {(r["title"], r["shown"]) for r in rows} == {
        ("Busy (family)", "Dentist checkup"), ("Busy (drive there)", "Drive to Dentist checkup"),
        ("Busy (drive back)", "Drive back from Dentist checkup")}


def test_after_the_state_is_lost_old_wording_blocks_are_taken_back_and_renamed_in_place(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    old = {"Dentist checkup": "Busy (family)", "Drive to Dentist checkup": "Busy (drive there)",
           "Drive back from Dentist checkup": "Busy (drive back)"}
    for uid, e in drives.google.live().items():
        drives.google.hand_edit(uid, summary=old[e["summary"]])
    wipe_state(drives)
    ids = set(drives.google.live())
    calls = len(drives.google.calls)
    for _ in range(3):
        go(drives)
    assert set(drives.google.live()) == ids
    assert not [c for c in drives.google.calls[calls:] if c[0] in ("POST", "DELETE")]
    assert sorted(b[0] for b in blocks(drives)) == sorted(old)


def test_undo_takes_a_renamed_copy_and_its_drives_off(drives):
    start = when(drives, days=3, hour=10)
    goes(drives, "Dentist checkup", start, "Bright Smiles, " + CLINIC)
    go(drives)
    go(drives)
    [row] = drives.ledger.db.execute("SELECT key, generation FROM family_gmail WHERE title='Busy (family)'").fetchall()
    old_receipt(drives, meaning_live.receipt_id(row["key"], row["generation"]), row["key"], "removing",
                action="not_mine")
    drives.tick()
    assert drives.google.live() == {}


def test_a_far_run_block_is_kept_under_the_words_it_was_written_in():
    row = {"key": "k", "title": family_gmail.PICK_TITLE, "shown": ""}
    assert family_gmail._written(row) == family_gmail.PICK_TITLE                 # before 0.24.8: the old words
    want = family_gmail.Want("k", family_gmail.PICK_TITLE, datetime(2026, 11, 10), datetime(2026, 11, 10),
                             shown=family_gmail._written(row))
    assert family_gmail.display(want) == family_gmail.PICK_TITLE                 # held as written, not renamed
