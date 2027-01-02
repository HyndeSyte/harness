"""What must always be true when a device of his may no longer change his calendar from his site (site_guard.py):
- A change tapped on his site is written only when the App can read which device's tap it was. His tap in Discord is not held up.
- A thumbs up counts for changes only when the App itself asked for that, never because of what a label says.
- A device he removed never comes back, whatever was being looked at when he did it.
- Removing finishes, also after the App stopped halfway, and it says the same.
- What may have landed counts toward the pause, whatever became of it, and what can't be read counts as one.
- What he already has on his calendar can still be undone.
Cain's link, Discord, his calendar and his devices are fakes. All names, keys and ids are invented."""
import json
import re
from datetime import timedelta
from pathlib import Path

import pytest

from harness import calendar_change, choices, invites, site_guard, site_words
from harness.cain_relay import CainLink
from harness.ledger import iso
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import MOVE_PT, ask
from test_site_change import DENTIST, LUNCH
from test_site_guard import adds, g  # noqa: F401
from test_site_guard_pause import full
from test_site_press import SITE_ID, dentist_card
from test_site_press_device import on_site, restart
from test_site_words import Device, rig  # noqa: F401

pytestmark = pytest.mark.cain_builds


def newest(g):
    return g.m.c.ledger.db.execute("SELECT id, job_id FROM proposals ORDER BY created_at DESC, rowid DESC").fetchone()


# -- whose tap it was ---------------------------------------------------------------------------

def tapped(g):
    g.does(DENTIST)
    L, pid = g.m.c.ledger, newest(g)["id"]
    by = json.loads(L.get_meta(f"site_change_by:{pid}"))
    assert site_guard.why(L, pid) == "" and len(g.events()) == 1
    return L, pid, by


@pytest.mark.parametrize("how", ["no row", "null", "a list", "no press", "wrong press", "press in words", "no device",
                                 "half a device", "a device in capitals", "not a device"])
def test_a_tap_on_his_site_whose_mark_isnt_whole_counts_as_not_allowed(g, how):
    L, pid, by = tapped(g)
    key = f"site_change_by:{pid}"
    # A row for the odd device, so that only its form stands between it and his calendar.
    for odd in (by["device"][:8], by["device"].upper(), "x" * 16):
        L.set_meta(f"site_device:{odd}", L.get_meta(f"site_device:{by['device']}"))
    if how == "no row":
        L.db.execute("DELETE FROM meta WHERE key=?", (key,))
    else:
        L.set_meta(key, {"null": "null", "a list": "[1]"}.get(how) or json.dumps({
            "no press": {k: v for k, v in by.items() if k != "press"}, "wrong press": {**by, "press": by["press"] + 1},
            "press in words": {**by, "press": str(by["press"])}, "no device": {k: v for k, v in by.items() if k != "device"},
            "half a device": {**by, "device": by["device"][:8]}, "a device in capitals": {**by, "device": by["device"].upper()},
            "not a device": {**by, "device": "x" * 16}}[how]))
    assert site_guard.why(L, pid) == site_guard.UNKNOWN


def test_a_tap_on_his_site_with_no_card_taken_for_it_counts_as_not_allowed(g):
    L, pid, _ = tapped(g)
    L.db.execute("UPDATE approvals SET consumed_update_id=NULL WHERE proposal_id=?", (pid,))
    assert site_guard.why(L, pid) == site_guard.UNKNOWN


@pytest.mark.parametrize("mark", [None, "null", "{torn", "{}"])
def test_his_tap_in_discord_is_never_held_up_by_a_mark(g, mark):
    """A tap on his site took hold of the card and came no further; he then tapped it in Discord."""
    L, pid, by = tapped(g)
    g.removes()
    assert site_guard.why(L, pid) == site_guard.REMOVED
    L.db.execute("UPDATE approvals SET consumed_update_id=1300000000000000009 WHERE proposal_id=?", (pid,))
    if mark is not None:
        L.set_meta(f"site_change_by:{pid}", mark)
    assert site_guard.why(L, pid) == ""


@pytest.mark.card_only
def test_a_press_whose_device_cant_be_read_counts_as_not_allowed(g):
    dentist_card(g.m)
    assert on_site(g, "Add anyway")["press"] == "ok"
    g.turn(5)
    L, p = g.m.c.ledger, newest(g)
    key = f"site_press:{SITE_ID + 1}"
    at = g.m.c.ledger.now().isoformat()
    good = {"device": g.dev.id, "label": "x", "counts": True}
    L.set_meta(f"site_device:{'x' * 16}", L.get_meta(f"site_device:{g.dev.id}"))
    L.db.execute("UPDATE approvals SET consumed_update_id=NULL WHERE proposal_id=?", (p["id"],))
    L.set_meta(f"site_press_job:{p['job_id']}", str(SITE_ID + 1))
    L.set_meta(key, f"{at} {json.dumps(good)}")
    assert site_guard.why(L, p["id"]) == ""
    for bad in (f"{at} null", f"{at} [1]", at, f"{at} {json.dumps({**good, 'device': 'x' * 16})}", f"{at} {{}}"):
        L.set_meta(key, bad)
        assert site_guard.why(L, p["id"]) == site_guard.UNKNOWN, bad
    # And what a job keeps instead of a card of its own.
    for bad in ("garbled", "of:", "of:no such change"):
        L.set_meta(f"site_press_job:{p['job_id']}", bad)
        assert site_guard.why(L, p["id"]) == site_guard.UNKNOWN, bad
    L.set_meta(f"site_press_job:{p['job_id']}", "")               # his tap in Discord, as before
    assert site_guard.why(L, p["id"]) == ""


# -- what he was asked --------------------------------------------------------------------------

def test_a_thumbs_up_counts_for_changes_only_when_the_app_asked_for_that(rig):
    ledger, d, devices = rig
    s = Device(0x61).signed(label=f"a phone. {site_words.GIVES}")
    assert not devices.cleared(s)
    key = f"site_device:{s.device}"
    row = json.loads(ledger.meta[key])
    ledger.meta[key] = json.dumps({k: v for k, v in row.items() if k != "gives"})      # asked before the App kept what it asked
    d.thumbs_up()
    assert site_words.GIVES in d.sent[0]["content"]
    assert devices.cleared(s) and devices.stands(s.device, s.key)                       # an answer to an invitation
    assert not devices.stands(s.device, s.key, changes=True)
    ledger.at += timedelta(minutes=20)
    assert not devices.cleared(s, changes=True) and len(d.sent) == 2                    # asked once more
    d.thumbs_up()
    assert devices.cleared(s, changes=True) and devices.stands(s.device, s.key, changes=True) and len(d.sent) == 2


# -- where a request was typed ------------------------------------------------------------------

def test_the_link_names_a_device_only_by_its_whole_id(monkeypatch):
    link = CainLink.__new__(CainLink)
    for got, device in (("0123456789abcdef", "0123456789abcdef"), ("0123456789ABCDEF", None), ("0123456789abcdeg", None),
                        ("0123456789abcdef\n", None), (" 123456789abcdef", None), ("0123", None), ("", None), (None, None),
                        (1234567890123456, None), (["0"] * 16, None)):
        monkeypatch.setattr(link, "_call", lambda *a, _got=got: {"device": _got}, raising=False)
        assert link.site_from("1") == device, got


def test_a_request_is_closed_with_any_device_when_its_own_row_says_nothing(g):
    L, guard, mine, other = g.m.c.ledger, g.m.c.site_guard, g.dev.id, g.other.id
    L.set_meta("job_parent:part", "whole")
    L.set_meta("site_from:whole", other)
    assert guard._from("part") == other                            # a part with no row of its own: where the whole was typed
    for own in ("", "garbled", other.upper(), "x" * 16):
        L.set_meta("site_from:part", own)
        assert guard._from("part") == "", own
    L.set_meta("site_from:part", mine)
    assert guard._from("part") == mine
    L.set_meta("site_from:whole", "garbled")
    assert guard._from("whole") == "" and guard._from("nowhere") == ""


def test_what_the_link_said_wrongly_is_kept_as_not_known(g):
    class Link:
        def site_from(self, copy):
            return "X" * 16
    g.m.c.site_guard.typed("job", "1", Link())
    assert g.m.c.ledger.get_meta("site_from:job") == ""


# -- a removal cut off --------------------------------------------------------------------------

class Stop(BaseException):
    """The App is stopped right there."""


@pytest.mark.parametrize("where", ["after it is off", "between two cards", "before the buttons go", "before he is told"])
def test_a_removal_cut_off_is_finished_at_the_next_start_and_says_the_same(g, where):
    g.types("add the dentist 3 to 4 today", DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    g.does(MOVE_PT)
    L = g.m.c.ledger
    L.set_meta(f"site_pause:{g.dev.id}", json.dumps({"id": "ab" * 8, "n": 20, "label": "x", "told": "2026-11-11T00:00:00"}))
    guard, real, closed = g.m.c.site_guard, L.transition, []

    def stop(*a, **kw):
        raise Stop
    if where == "after it is off":
        guard._close = stop
    elif where == "between two cards":
        def second(*a, **kw):
            closed.append(1)
            if len(closed) == 2:
                raise Stop
            return real(*a, **kw)
        L.transition = second
    elif where == "before the buttons go":
        guard.strip = stop
    else:
        guard._say = stop
    with pytest.raises(Stop):
        guard._remove(g.dev.id)
    L.__dict__.pop("transition", None)
    before = len(g.m.seen())
    L.__dict__.pop("pauses_told", None)
    restart(g)
    g.turn(5)
    g.turn(5)
    g.m.c.outbox.flush()
    assert not L.jobs_in("proposed") and L.get_meta(f"site_pause:{g.dev.id}") is None
    assert [x for x in g.m.seen()[before:] if "Removed." in x or "already off" in x] == [
        f"Removed. {site_guard._name(g.dev.id, 'Chrome on Windows')} can't change your calendar or answer invitations any more. "
        "The 2 changes still waiting for your tap are closed too. Your other devices work as before. It can't ask for your "
        "thumbs up again. It can still open your site: to end that too, ask me here to forget it. After that you can add it "
        "again, as a new device."]
    cards = [c for c in g.m.link.cards.values() if any(t in str(c.get("site")) for t in ("Dentist", "Lunch"))]
    assert len(cards) == 2 and all(c["rows"] == [] for c in cards)
    again = len(g.m.seen())
    restart(g)
    g.turn(5)
    g.turn(5)
    g.m.c.outbox.flush()
    assert not any("Removed." in x for x in g.m.seen()[again:])   # once, however often it starts


def test_his_tap_on_remove_taken_again_after_a_stop_doesnt_call_it_off_already(g):
    g.types("add the dentist 3 to 4 today", DENTIST)
    guard, close = g.m.c.site_guard, g.m.c.site_guard._close

    def stop(*a, **kw):
        raise Stop
    guard._close = stop
    with pytest.raises(Stop):
        guard._remove(g.dev.id)
    guard._close = close
    guard._remove(g.dev.id)
    g.m.c.outbox.flush()
    assert g.seen_last().startswith("Removed. ") and "The change still waiting for your tap is closed too." in g.seen_last()


def test_one_that_cant_be_finished_is_tried_again_and_holds_up_nothing_else(g):
    L, guard = g.m.c.ledger, g.m.c.site_guard
    close, tries = guard._close, []

    def broken(*a, **kw):
        tries.append(1)
        raise RuntimeError("no")
    guard._close = broken
    guard._remove(g.dev.id)
    assert len(tries) == 1 and g.m.c.site_taps.devices().is_off(g.dev.id)
    L.set_meta(f"site_pause:{g.other.id}", json.dumps({"id": "ab" * 8, "n": 20, "label": "A phone", "told": None}))
    g.turn(70)                                                     # tried again a minute on, and the other pause is told
    assert len(tries) == 2 and "so I paused it" in g.d.sent[-1]["content"]
    g.turn(5)
    assert len(tries) == 2
    guard._close = close
    g.turn(70)
    g.m.c.outbox.flush()
    assert g.seen_last().startswith("Removed. ")


def test_a_card_whose_job_has_ended_already_closes_still_and_he_hears_it_once(g):
    g.does(MOVE_PT)
    g.types("add the dentist 3 to 4 today", DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    L = g.m.c.ledger
    L.db.execute("UPDATE jobs SET state='failed' WHERE id=?", (newest(g)["job_id"],))
    g.removes()
    for _ in range(3):
        g.turn(70)
    g.m.c.outbox.flush()
    said = [x for x in g.m.seen() if "Removed." in x or "already off" in x]
    assert len(said) == 1 and "The 2 changes still waiting for your tap are closed too." in said[0]
    assert not L.db.execute("SELECT 1 FROM proposals WHERE state='proposed'").fetchone()
    assert "closing" not in L.get_meta(f"site_device:{g.dev.id}")


def test_a_card_that_cant_be_closed_yet_holds_back_neither_the_others_nor_what_he_hears(g, monkeypatch):
    g.does(MOVE_PT)
    g.types("add the dentist 3 to 4 today", DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    L, guard, real = g.m.c.ledger, g.m.c.site_guard, g.m.c.site_guard._from
    bad = L.db.execute("SELECT job_id FROM proposals WHERE state='proposed' ORDER BY created_at, rowid").fetchone()[0]

    def broken(job):
        if job == bad:
            raise OSError("no")
        return real(job)
    monkeypatch.setattr(guard, "_from", broken)
    g.removes()
    g.turn(70)
    g.turn(70)
    g.m.c.outbox.flush()
    said = [x for x in g.m.seen() if "Removed." in x or "already off" in x]
    assert len(said) == 1 and "The change still waiting for your tap is closed too." in said[0]
    monkeypatch.undo()
    g.turn(70)
    g.m.c.outbox.flush()
    assert not L.db.execute("SELECT 1 FROM proposals WHERE state='proposed'").fetchone()
    assert [x for x in g.m.seen() if "Removed." in x or "already off" in x] == said
    late = f"{site_guard._name(g.dev.id, 'Chrome on Windows')} is removed. The change still waiting for your tap is closed too."
    assert g.seen_last() == late
    g.turn(70)
    g.m.c.outbox.flush()
    assert g.m.seen().count(late) == 1
    assert "closing" not in L.get_meta(f"site_device:{g.dev.id}")


@pytest.mark.parametrize("fails", [False, True], ids=["finished at once", "fails once first"])
def test_a_second_remove_finishes_the_firsts_words_and_is_answered_itself(g, monkeypatch, fails):
    g.types("add the dentist 3 to 4 today", DENTIST)
    guard, L = g.m.c.site_guard, g.m.c.ledger

    def stops(how):
        def stop(*a, **kw):
            raise how
        return stop
    with monkeypatch.context() as m:
        m.setattr(guard, "_finish", stops(Stop))
        with pytest.raises(Stop):
            guard._remove(g.dev.id, "1300000000000000901|x")
    before, second = len(g.m.seen()), {"custom_id": site_guard.OFF + g.dev.id, "id": "1300000000000000902"}
    guard.tapped(second)
    if fails:
        with monkeypatch.context() as m:
            m.setattr(guard, "_finish", stops(RuntimeError("no")))
            with pytest.raises(RuntimeError):
                guard._remove(g.dev.id, "1300000000000000902|x")
        assert L.removing and not guard._said("1300000000000000902|x")
    guard._remove(g.dev.id, "1300000000000000902|x")
    g.m.c.outbox.flush()
    removed, answered = g.m.seen()[before:]
    assert removed.startswith("Removed. ") and "The change still waiting for your tap is closed too." in removed
    assert answered.endswith(" was already off: it can't change your calendar.")
    assert all(guard._said(f"130000000000000090{n}|x") for n in (1, 2)) and not L.removing
    assert site_guard._devices(L)._row(g.dev.id)["by"] == "1300000000000000901|x"


@pytest.mark.parametrize("which", ["Remove this device", "Go on"])
def test_the_same_tap_taken_twice_says_it_once(g, monkeypatch, which):
    L = g.m.c.ledger
    full(g, monkeypatch)
    g.types("add lunch 12 to 1 today", LUNCH)
    g.taps()
    g.turn(5)
    button = [b for b in g.buttons(which) if b[1].endswith(g.dev.id) or g.dev.id in b[1]][-1]
    before = len(g.m.seen())
    for _ in range(3):
        g.m.c.site_guard.press({"id": "1300000000000000077", "app": "999", "custom_id": button[1]})
        g.m.c.outbox.flush()
    assert len(g.m.seen()) == before + 1
    assert g.seen_last().startswith("Removed. ") if which != "Go on" else "again. What it was" in g.seen_last()
    assert not L.removing


# -- off is the end -----------------------------------------------------------------------------

def test_a_removal_while_his_thumbs_up_is_looked_at_stands(rig):
    ledger, d, devices = rig
    s = Device(0x71).signed()
    devices.cleared(s)
    d.thumbs_up()
    real = d.message

    def then_off(*a):
        devices.turn_off(s.device)
        return real(*a)
    was = ledger.meta[f"site_device:{s.device}"]
    d.message = then_off
    assert not devices.cleared(s, changes=True) and devices.is_off(s.device)             # as it would have been listed
    d.message = real
    for gone in (False, True):                                                           # taken off, or its message deleted
        ledger.meta[f"site_device:{s.device}"] = was
        ledger.meta.pop(f"site_device_off:{s.device}")
        d.reacted.clear()
        d.thumbs_up()
        assert devices.cleared(s, changes=True)
        d.reacted.clear()
        sent = d.sent[:]
        if gone:
            del d.sent[:]
        d.message = then_off
        assert not devices.stands(s.device, s.key, changes=True) and devices.is_off(s.device), gone
        d.message, d.sent[:] = real, sent
    devices.drop(s.device, ask="")
    devices.removed(s.device)
    assert devices.is_off(s.device)


def test_a_removal_while_the_question_goes_out_stands(rig):
    ledger, d, devices = rig
    s, send = Device(0x72).signed(), d.send

    def then_off(*a, **kw):
        devices.turn_off(s.device)
        return send(*a, **kw)
    d.send = then_off
    assert not devices.cleared(s) and devices.is_off(s.device)
    d.thumbs_up()
    ledger.at += timedelta(days=2)
    assert not devices.cleared(s) and devices.is_off(s.device) and len(d.sent) == 1


@pytest.mark.parametrize("row", [None, "{torn", "asked"])
def test_a_device_removed_before_the_mark_was_kept_gets_it_at_the_start(g, row):
    L, pid, _ = tapped(g)
    devices, key, off = g.m.c.site_taps.devices(), f"site_device:{g.dev.id}", f"site_device_off:{g.dev.id}"
    was = L.get_meta(key)
    g.removes()
    L.db.execute("DELETE FROM meta WHERE key=?", (off,))                        # as the version before left it
    site_guard.Guard(L, lambda: OWNER, lambda *a: None, lambda m: None, g.m.c.site_taps.devices).tick()
    assert L.get_meta(off) and L.get_meta(f"site_device_off:{g.other.id}") is None
    if row is None:
        L.db.execute("DELETE FROM meta WHERE key=?", (key,))
    else:
        L.set_meta(key, was if row == "asked" else row)
    assert devices.is_off(g.dev.id) and site_guard.why(L, pid) == site_guard.REMOVED


@pytest.mark.parametrize("press", [[], {}, [1], None, "1"])
@pytest.mark.parametrize("field", ["press", "device"])
def test_a_torn_record_of_who_tapped_a_change_stops_it_and_raises_nothing(g, field, press):
    L, pid, _ = tapped(g)
    key = f"site_change_by:{pid}"
    L.set_meta(key, json.dumps({**json.loads(L.get_meta(key)), field: press}))
    assert site_guard.why(L, pid) and site_guard.before(L, pid)


@pytest.mark.parametrize("row", [None, "{torn", "null", "{}", "as it was"])
@pytest.mark.parametrize("mark", ["as it was", "", "null", "{torn"])
def test_a_device_he_removed_stays_off_when_its_row_is_lost_or_set_back(g, row, mark):
    L, pid, _ = tapped(g)
    devices, key, off = g.m.c.site_taps.devices(), f"site_device:{g.dev.id}", f"site_device_off:{g.dev.id}"
    was = L.get_meta(key)
    g.removes()
    if row is None:
        L.db.execute("DELETE FROM meta WHERE key=?", (key,))
    else:
        L.set_meta(key, was if row == "as it was" else row)
    if mark != "as it was":
        L.set_meta(off, mark)
    sent = len(g.d.sent)
    assert devices.is_off(g.dev.id) and site_guard.why(L, pid) == site_guard.REMOVED
    assert g.does(LUNCH)["status"] == "refused" and len(g.events()) == 1
    assert len(g.d.sent) == sent and not devices.stands(g.dev.id, g.dev.key, changes=True)       # and he isn't asked about it again


@pytest.mark.parametrize("key", [None, "", "another device's", 7])
def test_a_device_whose_kept_key_isnt_its_own_writes_nothing(g, key):
    L, pid, _ = tapped(g)
    row = json.loads(L.get_meta(f"site_device:{g.dev.id}"))
    row.pop("key")
    if key is not None:
        row["key"] = json.loads(L.get_meta(f"site_device:{g.other.id}") or "{}").get("key") or Device(0x77).signed().key \
            if key == "another device's" else key
    L.set_meta(f"site_device:{g.dev.id}", json.dumps(row))
    assert site_guard.why(L, pid) == site_guard.REMOVED


# -- undo ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("how", ["his words", "the button"])
def test_what_a_device_did_can_still_be_undone_once_it_is_removed(g, how):
    g.does(DENTIST)
    g.removes()
    assert len(g.events()) == 1 and site_guard.why(g.m.c.ledger, newest(g)["id"]) == site_guard.REMOVED
    if how == "his words":
        g.m.undo()
    else:
        assert g.m.tap("Undo")["press"] == "ok"
    g.turn(5)
    g.turn(5)
    assert not g.events()


def test_both_parts_of_a_change_go_back_once_the_device_is_removed(g):
    copy = repr(g.m.icloud.events[g.m.copy_path][1])
    g.does(MOVE_PT)
    assert repr(g.m.icloud.events[g.m.copy_path][1]) != copy
    g.removes()
    g.m.undo()
    g.turn(5)
    g.turn(5)
    assert repr(g.m.icloud.events[g.m.copy_path][1]) == copy


# -- a change or an Undo that has begun ---------------------------------------------------------

def test_a_button_whose_tap_is_not_found_counts_as_no_devices_and_is_logged(g, caplog):
    L = g.m.c.ledger
    assert site_guard.why_button(L, "drive_remove", "nobody tapped this") == site_guard.UNKNOWN
    assert "no tap is found" in caplog.text
    nonce = choices.mint(L, kind="drive_remove", target="t", chat_id=int(OWNER), ttl_s=60)
    L.db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=5 WHERE nonce=?", (iso(L.now()), nonce))
    assert site_guard.why_button(L, "drive_remove", "t") == ""     # his tap in Discord
    caplog.clear()
    L.db.execute("UPDATE choices SET consumed_update_id=? WHERE nonce=?", (SITE_ID + 9, nonce))
    assert site_guard.why_button(L, "drive_remove", "t") == site_guard.UNKNOWN and "is not found" in caplog.text


# -- what counts toward a pause -----------------------------------------------------------------

# What isn't proven to have written nothing counts, and so do the words an Undo can end in, which a change never does.
COUNTS = {"series_gone", "legacy", "changed_since", "not_made", "sending", "settling", "unverified", "lapsed",
          "absent", "landed_late", "done", "interrupted", "reset", "put_back", "read_back", "unknown", "as_asked"}
ELSEWHERE = {"approved", "auto_approved", "cancelled", "dead", "executed", "executing", "expired", "live", "proposed",
             "superseded"}                                          # of proposals, jobs and messages


def test_every_state_a_change_can_end_in_is_placed_on_purpose(g):
    src = Path(calendar_change.__file__).read_text(encoding="utf-8")
    found = set(calendar_change.WORDS) | {
        k for p in (r"(?<!undo_)\bstate='(\w+)'", r'Stopped\("(\w+)"') for k in re.findall(p, src)}
    assert found - ELSEWHERE == COUNTS | site_guard.NOTHING_LANDED and not COUNTS & site_guard.NOTHING_LANDED
    g.does(DENTIST)
    L = g.m.c.ledger
    for kind in sorted(found - ELSEWHERE) + ["one nobody thought of"]:
        for hours, n in ((0, kind not in site_guard.NOTHING_LANDED), (3, kind in site_guard.UNDER_WAY)):
            old = iso(L.now() - timedelta(hours=hours))
            L.db.execute("UPDATE calendar_changes SET state=?, undo_state='none', undo_json='[]', settle_json='{}', created_at=?,"
                         " updated_at=?", (kind, old, old))
            assert site_guard.written(L, g.dev.id) == n, (kind, hours)


def test_one_asked_long_ago_and_written_just_now_counts(g):
    g.does(DENTIST)
    L = g.m.c.ledger
    L.db.execute("UPDATE calendar_changes SET created_at=?", (iso(L.now() - timedelta(hours=5)),))
    assert site_guard.written(L, g.dev.id) == 1


def test_go_on_starts_the_count_over_for_all_it_did_whatever_the_clock(g, monkeypatch):
    full(g, monkeypatch)
    L = g.m.c.ledger
    L.set_meta(f"site_tap:{g.dev.id}:old",
               f"{L.now().isoformat()} " + json.dumps({"tap": {"kind": "invitation"}, "word": "sending"}))
    L.set_meta(f"site_press:{SITE_ID + 5}", f"{L.now().isoformat()} " + json.dumps({"device": g.dev.id, "label": "x"}))
    L.set_meta(f"site_press:{SITE_ID + 6}", f"{L.now().isoformat()} {{torn")
    L.set_meta(f"site_tap:{g.dev.id}:torn", f"{L.now().isoformat()} null")
    pid = newest(g)["id"]
    by = json.loads(L.get_meta(f"site_change_by:{pid}"))
    del by["counts"]                                               # kept before the App wrote it: it counts
    L.set_meta(f"site_change_by:{pid}", json.dumps(by))
    assert site_guard.written(L, g.dev.id) == site_guard.LIMIT + 4     # a missing word counts, and one that can't be read is one
    assert g.does(DENTIST)["status"] == "refused"
    g.m.clock.advance(hours=3)
    assert g.press(g.buttons("Go on")[0])["press"] == "ok"
    for hours, n in ((0, 0), (-2, 0), (-3, 1), (4, 0)):            # also once the clock is set back
        g.m.clock.advance(hours=hours)
        assert site_guard.written(L, g.dev.id) == n, hours         # only the press that can't be read: it may be another's


def test_an_answer_cut_off_between_its_claim_and_its_word_counts_once(g):
    L = g.m.c.ledger
    L.set_meta(f"site_tap:{g.dev.id}:n1",
               f"{L.now().isoformat()} " + json.dumps({"tap": {"kind": "invitation"}, "word": "claimed"}))
    assert site_guard.written(L, g.dev.id) == 1 and site_guard.written(L, g.dev.id, but="n1") == 0


@pytest.mark.parametrize("kept, n", [
    ({"tap": {}, "word": "sending"}, 1), ({"tap": {"kind": "invitation"}}, 1),
    ({"tap": {"kind": "invitation"}, "word": None}, 1),
    ({"tap": {"kind": "invitation"}, "word": "sent"}, 1), ({"tap": {"kind": "invitation"}, "word": ["refused"]}, 1),
    ({"tap": {"kind": "invitations"}, "word": "sending"}, 1), ({"tap": {"kind": "dinner"}, "word": "refused"}, 0),
    ({"tap": {"kind": "invitation"}, "word": "error", "him": invites.NOT_KNOWN.him}, 1),       # it may have gone
    ({"tap": {"kind": "invitation"}, "word": "error", "him": invites.NOT_WRITTEN.him}, 0),
    ({"tap": {"kind": "invitation"}, "word": "error"}, 1), ({"tap": {"kind": "change"}, "word": "error"}, 0),
    ({"tap": {"kind": ["change"]}, "word": "sending"}, 1),
    ({"tap": {}, "word": "refused"}, 1), ({"tap": {"kind": "change"}}, 1), ({"word": "refused"}, 1), ({}, 1), ([], 1),
    ({"tap": {"kind": "invitation"}, "word": "sending"}, 1), ({"tap": {"kind": "invitation"}, "word": "claimed"}, 1),
    ({"tap": {"kind": "invitation"}, "word": "sending", "counts": None}, 1),
    ({"tap": {"kind": "invitation"}, "word": "sending", "counts": False}, 0),
    ({"tap": {"kind": "invitation"}, "word": "refused"}, 0), ({"tap": {"kind": "invitation"}, "word": "nothing"}, 0),
    ({"tap": {"kind": "invitation"}, "word": "same"}, 0), ({"tap": {"kind": "change"}, "word": "sending"}, 0),
    ({"tap": {"kind": "change"}, "word": "claimed"}, 0), ({"tap": {"kind": "undo"}, "word": "sending"}, 0)])
def test_a_tap_is_left_out_of_the_count_only_when_its_row_says_it_sent_nothing(g, kept, n):
    L = g.m.c.ledger
    L.set_meta(f"site_tap:{g.dev.id}:n1", f"{L.now().isoformat()} {json.dumps(kept)}")
    assert site_guard.written(L, g.dev.id) == n and site_guard.written(L, g.other.id) == 0


def test_a_torn_answer_at_the_limit_doesnt_let_one_more_through(g, monkeypatch):
    full(g, monkeypatch)
    L = g.m.c.ledger
    pid = newest(g)["id"]
    L.db.execute("UPDATE calendar_changes SET state='refused', undo_state='none', undo_json='[]', settle_json='{}' "
                 "WHERE proposal_id=?", (pid,))
    L.set_meta(f"site_tap:{g.dev.id}:n1", f'{L.now().isoformat()} {{"tap": {{}}, "word": "sending"}}')
    assert g.does(DENTIST)["status"] == "refused" and g.buttons("Go on")


@pytest.mark.parametrize("what", ["a tap with no time", "a press with no time", "a press with half a device",
                                  "2026-", "2026-0", "2026-01-01", "2026-01-01T10:00:00.0000"])
def test_a_row_with_no_time_or_no_whole_device_counts(g, what):
    L, now = g.m.c.ledger, g.m.c.ledger.now().isoformat()
    L.set_meta(*{what: (f"site_tap:{g.dev.id}:n1", what),                      # its time is cut short
                 "a tap with no time": (f"site_tap:{g.dev.id}:n1", "null"),
                 "a press with no time": (f"site_press:{SITE_ID + 1}", "{torn"),
                 "a press with half a device": (f"site_press:{SITE_ID + 1}",
                                                f"{now} " + json.dumps({"device": g.dev.id[:8], "counts": True}))}[what])
    assert site_guard.written(L, g.dev.id) == 1


def test_a_change_the_app_put_forward_again_counts_once_when_it_lands(g):
    L, dev = g.m.c.ledger, g.dev.id
    g.does(LUNCH)
    from_site = newest(g)["id"]
    g.m.tells("lunch at noon", ask(LUNCH))                                     # said in Discord, so it needs no card
    p = L.db.execute("SELECT * FROM proposals ORDER BY rowid DESC").fetchone()
    L.set_meta(f"site_change_by:{p['id']}", L.get_meta(f"site_change_by:{from_site}"))    # its own card, used on his site
    used = dict(L.db.execute("SELECT * FROM approvals WHERE proposal_id=?", (from_site,)).fetchone(), nonce="n2", proposal_id=p["id"])
    L.db.execute(f"INSERT INTO approvals ({', '.join(used)}) VALUES ({', '.join('?' * len(used))})", tuple(used.values()))
    before = site_guard.written(L, dev)
    assert g.m.c.runner.recard(p, [DENTIST], "the event changed")              # by the App itself: no card of its own
    g.turn(5)
    g.turn(5)
    new = newest(g)["id"]
    assert any("Dentist" in str(e) for e in g.events()) and new != p["id"] and L.get_meta(f"site_change_by:{new}") is None
    assert site_guard.written(L, dev) == before + 1 and site_guard.written(L, g.other.id) == 0


@pytest.mark.parametrize("mark", [None, "null", "{torn", '{"press": 5}'])
def test_a_landed_change_whose_device_cant_be_read_may_be_any_devices_for_its_hour(g, mark):
    L, pid, _ = tapped(g)
    if mark is None:
        L.db.execute("DELETE FROM meta WHERE key=?", (f"site_change_by:{pid}",))
    else:
        L.set_meta(f"site_change_by:{pid}", mark)
    assert site_guard.written(L, g.dev.id) == site_guard.written(L, g.other.id) == 1
    old = iso(L.now() - timedelta(days=50))                                    # never for good
    L.db.execute("UPDATE calendar_changes SET state='unverified', created_at=?, updated_at=?", (old, old))
    assert site_guard.written(L, g.dev.id) == site_guard.written(L, g.other.id) == 0


@pytest.mark.parametrize("turned", [False, True])
def test_every_card_used_for_a_change_is_read_whatever_their_order(g, turned):
    """The ledger keeps one card a change. Should it hold two, the one from outside never hides the one from his site."""
    L, pid, by = tapped(g)
    L.db.execute("PRAGMA foreign_keys=OFF")
    cols = [r[1] for r in L.db.execute("PRAGMA table_info(approvals)")]
    L.db.execute("CREATE TABLE two AS SELECT * FROM approvals")
    L.db.execute("DROP TABLE approvals")
    L.db.execute("ALTER TABLE two RENAME TO approvals")
    row = L.db.execute("SELECT * FROM approvals WHERE proposal_id=?", (pid,)).fetchone()
    L.db.execute("DELETE FROM approvals")

    def used(*presses):
        L.db.execute("DELETE FROM approvals")
        for i, press in enumerate(reversed(presses) if turned else presses):
            kept = {**dict(zip(cols, tuple(row))), "consumed_update_id": press, "nonce": f"n{i}"}
            L.db.execute(f"INSERT INTO approvals VALUES ({','.join('?' * len(cols))})", [kept[c] for c in cols])
        return site_guard._by(L, pid)
    outside = 1300000000000000009
    assert used(outside, by["press"]) == by and used(outside, outside + 1) == {}
    assert used(outside, by["press"] + 1)["device"] == "" and used(by["press"] + 1, by["press"] + 2)["device"] == ""


def test_a_clock_that_jumps_ahead_lets_at_most_one_more_hours_worth_through(g, monkeypatch):
    full(g, monkeypatch)
    g.m.clock.advance(hours=2)
    done = [g.does(*adds(i + 10, 1))["status"] for i in range(site_guard.LIMIT + 1)]
    assert done == ["sending"] * site_guard.LIMIT + ["refused"] and g.buttons("Go on")
