"""Harness 0.24.8: his blocks on Gmail are written at the calendar's default visibility, not private.

Dane, Dec 2: his personal Gmail calendar is shared with his own work login (see event details only), so
that he sees his blocks there by name. A private event shows that viewer only "Busy", so every block
Harness writes there (Family copies, watching kids, school runs, drives, maybes, and the timed
appointments from his mail) is written at default visibility. A block from a Family event marked
private or confidential stays private, with its "Busy" words. Blocks already on Gmail are patched in
place once, read back, never removed and added again. A block is still known by its id and its mark,
whatever its visibility.

All names, titles and addresses are invented. No network.
"""
from datetime import datetime, timedelta, timezone

from harness import google_cal
from harness.family_copy import plan as copy_plan
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ, when
from test_family_gmail import g, go as go_g, only, sit  # noqa: F401
from test_gmail_copy_titles import goes
from test_mail_dates import DEALER, VAN, appt_of, msg, read, rig_mail, RETURN
from test_meaning_live import CLINIC, _ics, blocks, drives, go, live, wipe_state, M  # noqa: F401
from test_drive_round5 import his_feed_shows_gmail


def shown(rig):
    """Each block on Gmail: its title and its visibility as Google answers it (None: the default)."""
    return sorted((e["summary"], e.get("visibility")) for e in rig.google.live().values())


def private_col(rig):
    return {r["title"]: r["private"] for r in rig.ledger.db.execute("SELECT title, private FROM family_gmail")}


def dentist(rig, extra=()):
    start = when(rig, days=3, hour=10)
    goes(rig, "Dentist checkup", start, "Bright Smiles, " + CLINIC, extra=extra)
    go(rig)
    go(rig)
    return start


# -- 1. a normal Family event: its block and drives at the default ---------------------------------

def test_a_block_from_a_normal_family_event_and_its_drives_are_written_at_the_default(drives):
    dentist(drives)
    assert shown(drives) == [("Dentist checkup", None), ("Drive back from Dentist checkup", None),
                             ("Drive to Dentist checkup", None)]
    assert set(private_col(drives).values()) == {0}


def test_a_title_rule_block_is_written_at_the_default(g):
    sit(g)
    go_g(g)
    assert "visibility" not in only(g)


# -- 2. a private or confidential Family event: private, and "Busy" ------------------------------

def test_a_block_from_a_private_family_event_stays_private(drives):
    dentist(drives, extra=("CLASS:PRIVATE",))
    assert shown(drives) == [("Busy (drive back)", "private"), ("Busy (drive there)", "private"),
                             ("Busy (family)", "private")]
    writes = len(drives.google.writes())
    go(drives)
    go(drives)
    assert len(drives.google.writes()) == writes           # settled: nothing patched every read


def test_a_block_from_a_confidential_family_event_stays_private(g):
    sit(g, extra=["CLASS:CONFIDENTIAL"])
    go_g(g)
    e = only(g)
    assert e["visibility"] == "private" and e["summary"] == "Busy (watching kids)"


def test_a_family_event_made_private_later_has_its_blocks_patched_to_private_in_place(drives):
    start = dentist(drives)
    ids = set(drives.google.live())
    calls = len(drives.google.calls)
    text = _ics("goes-dentist-checkup", "Dentist checkup", start, 1, "Bright Smiles, " + CLINIC)
    drives.icloud.seed(f"{FAMILY_PATH}goes-dentist-checkup.ics",
                       text.replace("END:VEVENT", "CLASS:PRIVATE\r\nEND:VEVENT"))
    go(drives)
    assert set(drives.google.live()) == ids
    assert not [c for c in drives.google.calls[calls:] if c[0] in ("POST", "DELETE")]
    assert shown(drives) == [("Busy (drive back)", "private"), ("Busy (drive there)", "private"),
                             ("Busy (family)", "private")]


# -- 3. blocks already on Gmail, written private before: patched once, in place --------------------

def as_before(rig):
    """As every block stood before this update: private on Gmail, and recorded as written private."""
    for uid in list(rig.google.live()):
        rig.google.hand_edit(uid, visibility="private")
    with rig.ledger.tx() as db:
        db.execute("UPDATE family_gmail SET private=1")


def test_an_old_private_block_from_a_normal_event_is_patched_once_in_place(drives):
    dentist(drives)
    as_before(drives)
    ids = set(drives.google.live())
    calls = len(drives.google.calls)
    go(drives)
    assert set(drives.google.live()) == ids                # the same events, none added or removed
    done = [c for c in drives.google.calls[calls:] if c[0] != "GET"]
    assert done and all(c[0] == "PUT" for c in done) and len(done) == 3
    assert shown(drives) == [("Dentist checkup", None), ("Drive back from Dentist checkup", None),
                             ("Drive to Dentist checkup", None)]
    assert set(private_col(drives).values()) == {0}        # recorded as written
    writes = len(drives.google.writes())
    for _ in range(3):
        go(drives)
    assert len(drives.google.writes()) == writes           # once, not every read


def test_an_old_private_block_from_a_private_event_is_left_as_it_is(drives):
    dentist(drives, extra=("CLASS:CONFIDENTIAL",))
    as_before(drives)
    writes = len(drives.google.writes())
    for _ in range(3):
        go(drives)
    assert len(drives.google.writes()) == writes
    assert {v for _, v in shown(drives)} == {"private"}


def test_a_block_he_made_private_himself_stays_his(drives):
    dentist(drives)
    [uid] = [u for u, e in drives.google.live().items() if e["summary"] == "Dentist checkup"]
    drives.google.hand_edit(uid, visibility="private")
    go(drives)
    go(drives)
    assert drives.google.live()[uid]["visibility"] == "private"
    state = drives.ledger.db.execute("SELECT state FROM family_gmail WHERE event_id=?", (uid,)).fetchone()[0]
    assert state == "hands_off"


def test_after_the_state_is_lost_old_private_blocks_are_taken_back_and_patched_in_place(drives):
    dentist(drives)
    for uid in list(drives.google.live()):
        drives.google.hand_edit(uid, visibility="private")
    wipe_state(drives)
    ids = set(drives.google.live())
    calls = len(drives.google.calls)
    for _ in range(3):
        go(drives)
    assert set(drives.google.live()) == ids
    assert not [c for c in drives.google.calls[calls:] if c[0] in ("POST", "DELETE")]
    assert {v for _, v in shown(drives)} == {None}


# -- 4. a block is known by its id and its mark, whatever its visibility ---------------------------

def test_a_block_is_still_known_after_its_visibility_changes(drives):
    start = dentist(drives)
    as_before(drives)
    go(drives)                                             # patched to the default
    events = drives.google.live()
    assert events and all("visibility" not in e for e in events.values())
    for uid, e in events.items():
        assert google_cal.made_here(uid, e["summary"], False)          # by its id
        assert google_cal._ours(e)                                     # by its id and the private mark
        assert google_cal._plain(e)                                    # still only what Harness wrote
    listed, why = drives.gm.google.list_ours(GMAIL, start - timedelta(hours=2), start + timedelta(hours=3))
    assert why is None and {b.id for b in listed} == set(events)
    assert all(b.plain and not b.private for b in listed)
    # On his feed by their ids: never copied to Family, never his own, never given drives of their own.
    his_feed_shows_gmail(drives)
    before, writes = blocks(drives), len(drives.google.writes())
    for _ in range(2):
        go(drives)
    assert blocks(drives) == before and len(drives.google.writes()) == writes
    assert copy_plan(drives.feeds.window.occurrences, "Lee", TZ) == {}
    assert not drives.live.drive_cards.own_rows()


def test_public_or_confidential_set_on_a_block_makes_it_his():
    base = {"id": "hb" + "0" * 32, "summary": "Swim lesson", "transparency": "opaque",
            "extendedProperties": {"private": dict(google_cal.MARK)}}
    assert google_cal._plain(base) and google_cal._plain({**base, "visibility": "default"})
    assert google_cal._plain({**base, "visibility": "private"})
    assert not google_cal._plain({**base, "visibility": "public"})
    assert not google_cal._plain({**base, "visibility": "confidential"})


def test_what_is_written():
    at = datetime(2026, 11, 10, 9, tzinfo=timezone.utc)
    assert google_cal._body("hb" + "0" * 32, "Swim lesson", at, at + M)["visibility"] == "default"
    assert google_cal._body("hb" + "0" * 32, "Busy (family)", at, at + M, private=True)["visibility"] == "private"
    day = at.date()
    assert google_cal._note_body("hb" + "1" * 32, "Appt: Checkup", day, at, busy=True)["visibility"] == "default"
    assert google_cal._note_body("hb" + "1" * 32, "Last day: return", day)["visibility"] == "private"


# -- 5. the timed appointments from his mail ------------------------------------------------------

def test_a_timed_appointment_from_his_mail_is_written_at_the_default_and_a_free_date_stays_private(g):
    rig_mail(g, [msg(1, "Your service appointment", sender=DEALER), msg(2, "Your order of PC parts")],
             {"Your service appointment": VAN, "Your order of PC parts": RETURN})
    read(g)
    _, ev = appt_of(g)
    assert "visibility" not in ev and ev["transparency"] == "opaque"
    [free] = [e for e in g.google.live().values() if not e["summary"].startswith("Appt:")]
    assert free["visibility"] == "private"


def test_an_old_private_appointment_from_his_mail_is_patched_once_and_read_back(g):
    rig_mail(g, [msg(1, "Your service appointment", sender=DEALER)], {"Your service appointment": VAN})
    read(g)
    uid, _ = appt_of(g)
    g.google.hand_edit(uid, visibility="private")          # as written before this update
    g.ledger.set_meta("mail_visible", "")
    calls = len(g.google.calls)
    g.md.run(paused=False)
    done = g.google.calls[calls:]
    assert [c[0] for c in done if c[0] != "GET"] == ["PATCH"]
    patch_at = next(i for i, c in enumerate(done) if c[0] == "PATCH")
    assert any(c[0] == "GET" and c[1].endswith(uid) for c in done[patch_at + 1:])    # read back
    assert "visibility" not in g.google.live()[uid] and uid in g.google.live()
    assert g.ledger.get_meta("mail_visible") == "1"
    writes = len(g.google.writes()) + len([c for c in g.google.calls if c[0] == "PATCH"])
    for _ in range(3):
        g.md.run(paused=False)
    assert len(g.google.writes()) + len([c for c in g.google.calls if c[0] == "PATCH"]) == writes


def test_an_appointment_he_changed_is_left_private(g):
    rig_mail(g, [msg(1, "Your service appointment", sender=DEALER)], {"Your service appointment": VAN})
    read(g)
    uid, _ = appt_of(g)
    g.google.hand_edit(uid, visibility="private", summary="Van service")
    g.ledger.set_meta("mail_visible", "")
    g.md.run(paused=False)
    assert g.google.live()[uid]["visibility"] == "private"
    assert not [c for c in g.google.calls if c[0] == "PATCH" and c[1].endswith(uid)]
