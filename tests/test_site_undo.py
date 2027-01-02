"""Undo of a calendar change typed on his site (site_change.py, the kind "undo"): his signed tap on one finished change,
once, or none where all of it can't be shown to go back. Cain's link, Discord, his calendar and his device are fakes. All
names, keys and ids are invented."""
import itertools
import json
from datetime import date, timedelta

import pytest

from harness import caldav, choices, effects, site_change, site_taps
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, correct_haircut, seed_haircut
from test_handover_round17_taps import restart
from test_plain_commands import PT_ID
from test_site_change import DENTIST, HOME, LUNCH, PT, at, change, nonce_of, s  # noqa: F401  (s: the fixture)
from test_site_end import done, ends, later, silent_after, start
from test_site_press import SITE_ID, site_press
from test_site_words import Device

pytestmark = pytest.mark.cain_builds


def undo(s, id, **kw):
    site = kw.pop("site", None) or next(site for _, site in reversed(ends(s, id)) if site)
    return s.hands(s.tap(kind="undo", id=site["id"], answer="undo", strings=site["strings"], **kw))


def writes(s, monkeypatch):
    """Every write to the calendar from here on."""
    out = []
    for name in ("change", "drop", "insert"):
        real = getattr(s.m.gmail, name)
        monkeypatch.setattr(s.m.gmail, name, lambda *a, _r=real, _n=name, **kw: (out.append(_n), _r(*a, **kw))[1])
    ask = s.m.icloud.request
    monkeypatch.setattr(s.m.icloud, "request", lambda method, *a, **kw: (
        out.append("family") if method in ("PUT", "DELETE") else None, ask(method, *a, **kw))[1])
    return out


def test_the_outcome_reaches_his_site_with_undo_and_his_signed_tap_puts_it_back_once(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    assert start(s) == "10:30"
    (text, site), = ends(s, id)
    assert text.startswith("Done.") and "Haircut" in text
    assert (site["kind"], site["answers"]) == ("undo", ["undo"])
    # What he signs: what Undo comes to, first; the receipt, the change to the letter and when he said yes.
    assert site["strings"][0] == 'Put "Haircut" back to Wednesday, Nov 11, 10:00 to 10:30 AM. Gmail calendar.', site
    assert text in "\n".join(site["strings"]) and "changed since, all of it is left as it is." in site["strings"][-2]
    assert ('The change was: Move "Haircut" on Wednesday, Nov 11, from 10:00 to 10:30 AM. Gmail calendar. '
            "30 minutes, as before.") in site["strings"], site
    assert any(x.startswith("You said yes to it on Wednesday, Nov 11, at ") for x in site["strings"])
    sent = writes(s, monkeypatch)
    out = undo(s, id)
    assert out["status"] == "sending", out
    again = s.last
    later(s)
    assert start(s) == "10:00" and len(sent) == 1
    text, offer = ends(s, id)[-1]
    assert text.startswith("Undone.") and "Haircut" in text and offer is None      # names the change, and no more Undo
    # Tapped twice, sent late, or the same tap handed over again: nothing more is written, and each hears what came of it.
    assert s.m.handover(paired=OWNER, message=again)["status"] == "undone"
    s.turn(400)
    assert undo(s, id)["status"] == undo(s, id, ago=400)["status"] == "undone"
    later(s, 2)
    assert start(s) == "10:00" and len(sent) == 1


def test_another_device_without_his_thumbs_up_or_other_lines_undo_nothing(s, monkeypatch):
    id = done(s, DENTIST)
    site, sent = ends(s, id)[-1][1], writes(s, monkeypatch)
    assert undo(s, id, dev=Device(0xBAD))["status"] == "refused"
    assert undo(s, id, site={**site, "strings": site["strings"][:-1]})["status"] == "nothing"
    # A yes to the card is no Undo, and an Undo is no yes: each kind takes only its own id and answer.
    assert s.hands(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))["status"] == "nothing"
    assert s.hands(s.tap(kind="undo", id=id, answer="undo", strings=site["strings"]))["status"] == "nothing"
    later(s)
    assert not sent and len(s.events()) == 1
    assert undo(s, id)["status"] == "sending"                                      # and it is still open for him


def test_undo_in_discord_and_on_his_site_come_to_one_undo_both_ways_round(s, monkeypatch):
    kind = s.m.c.site_taps.kinds["undo"]
    # His signed tap first: from the write that keeps its id, the button in Discord and a second tap lose.
    id = done(s, DENTIST)
    site, sent = ends(s, id)[-1][1], writes(s, monkeypatch)
    first, second = (site_taps.read(s.tap(kind="undo", id=site["id"], answer="undo", strings=site["strings"], nonce=n * 16))
                     for n in ("66", "77"))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(first, db).startswith(site_change.UNDO_LINE)
    out = s.m.tap("Undo")
    assert (out["press"], out["said"]) == ("refused", site_change.HELD), out
    with s.m.c.ledger.tx() as db:
        assert kind.claim(second, db) == site_taps.Word("sending")
    assert kind.act(first, lambda: "") == site_taps.Word("sending")
    later(s, 2)
    assert not s.events() and len(sent) == 1
    # The button in Discord first: the tap finds nothing open, and his site hears what came of it all the same.
    id = done(s, LUNCH)
    del sent[:]
    assert s.m.tap("Undo")["press"] == "ok"
    assert undo(s, id)["status"] == "undone"                                       # told what came of it, never undone twice
    later(s, 2)
    assert not s.events("Lunch") and len(sent) == 1 and ends(s, id)[-1][0].startswith("Undone.")


def test_undone_by_his_words_to_cain_the_undo_on_his_site_does_nothing_more(s, monkeypatch):
    id = done(s, DENTIST)
    sent = writes(s, monkeypatch)
    s.m.undo()
    later(s)
    assert not s.events() and ends(s, id)[-1][0].startswith("Undone.")
    assert undo(s, id)["status"] == "undone"
    later(s)
    assert len(sent) == 1


def partly(s):
    """Only the Gmail part of it goes through."""
    s.m.icloud.force_status = 403
    id = done(s, PT)
    later(s, 2)
    s.m.icloud.force_status = None
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30") and site_change.NO_UNDO_PART in ends(s, id)[-1][0]
    return id


def asked_which(s, ref="last"):
    """He says "undo that", which undoes nothing, and gets a message with buttons: as he sees it."""
    out = s.m.asks_undo(ref)
    assert out["status"] == "which" and "Nothing is undone yet" in out["said"], out
    later(s, 2)
    return s.m.seen()[-1]


def left_alone(s, *which, days=8):
    """Those of his changes, counted from the first, were last touched that long ago."""
    from harness.ledger import iso
    with s.m.c.ledger.tx() as db:
        rows = [row[0] for row in db.execute("SELECT rowid FROM calendar_changes ORDER BY rowid")]
        for n in which:
            db.execute("UPDATE calendar_changes SET updated_at=? WHERE rowid=?",
                       (iso(s.m.c.ledger.now() - timedelta(days=days)), rows[n]))


@pytest.mark.parametrize("old", [0, 1])
def test_an_older_one_still_open_is_asked_about_too_and_the_one_of_this_week_comes_first(s, old):
    partly(s)
    s.m.clock.advance(seconds=5)
    done(s, DENTIST)
    left_alone(s, old)
    _, first, second, _ = asked_which(s).splitlines()
    assert ("Dentist" in first and "PT" in second) if old == 0 else ("PT" in first and "Dentist" in second)


def family_event(s, title="Recital"):
    """An event added to Family for him by the Family calendar add, not by a calendar change."""
    from harness.ledger import iso
    led, fa = s.m.c.ledger, s.m.fa
    now = led.now()
    params = {"title": title, "start": at(17).isoformat(), "end": at(18).isoformat(), "location": "", "notes": ""}
    uid = caldav.uid_for(title)
    etag = s.m.icloud.seed(s.m.copy_path.rsplit("/", 1)[0] + f"/{uid}.ics", caldav.build_ics(uid, params, now))
    with led.tx() as db:
        job = led.made_job(fa.chat_id, title, kind="mail_family", db=db)
        db.execute("INSERT INTO proposals(id, job_id, effect_type, params_json, params_hash, policy_version, state,"
                   " created_at, expires_at) VALUES(?,?,?,?,'h','p1','done',?,?)",
                   (title, job, effects.FAMILY_ADD, json.dumps(params), iso(now), iso(now)))
        db.execute("INSERT INTO family_adds(proposal_id, job_id, uid, state, etag, undo_state, created_at, updated_at)"
                   " VALUES(?,?,?,'done',?,'open',?,?)", (title, job, uid, etag, iso(now), iso(now)))
    return lambda: uid in "".join(s.m.icloud.events)


OPEN = ("done", "part", "old")
STATES = ("sending", *OPEN, "asked", "deleting", "settling", "undone", "refused")


def put(s, rows, states):
    """His changes, oldest first, each in the state it is to be in."""
    from harness.ledger import iso
    now = s.m.c.ledger.now()
    with s.m.c.ledger.tx() as db:
        for n, (row, state) in enumerate(zip(rows, states)):
            undo_state = {"sending": "none", "asked": "requested", "refused": "none"}.get(state, state)
            made = iso(now - timedelta(minutes=9 - n, days=8 if state == "old" else 0))
            db.execute("UPDATE calendar_changes SET state=?, undo_state=?, created_at=?, updated_at=? WHERE proposal_id=?",
                       ({"sending": "sending", "part": "failed"}.get(state, "done"),
                        "open" if state in OPEN else undo_state, iso(now - timedelta(minutes=9 - n)), made, row))


@pytest.mark.parametrize("many", [0, 1, 2, 3])
def test_words_alone_never_undo_anything_whatever_the_state(s, monkeypatch, many):
    """A walk: no change, one, two (from one message) and three, each in every state it can be in, and "undo that" said
    twice, with no message named and with one. No undo is ever asked for and nothing is written. He gets a button for
    each change that is open, and for no other."""
    for each in (LUNCH, PT, DENTIST)[:many]:
        done(s, each)
        s.m.clock.advance(seconds=5)
    led, cc, sent = s.m.c.ledger, s.m.cc, writes(s, monkeypatch)
    ids, jobs = [[row[n] for row in led.db.execute("SELECT proposal_id, job_id FROM calendar_changes ORDER BY rowid")]
                 for n in (0, 1)]
    with led.tx() as db:
        if many > 1:
            led.set_meta(f"job_parent:{jobs[1]}", jobs[0], db)                      # as Add anyway on the first leaves it
        named = str(db.execute("SELECT message_id FROM jobs WHERE id=?", (jobs[0],)).fetchone()[0]) if many else "123"
    monkeypatch.setattr(cc, "_ask_undo", None)                                     # nothing in the words' way calls it
    all_of = lambda: [tuple(r) for r in led.db.execute("SELECT * FROM calendar_changes ORDER BY rowid")]    # noqa: E731
    count = lambda table: led.db.execute(f"SELECT COALESCE(MAX(rowid),0) FROM {table}").fetchone()[0]       # noqa: E731
    for states in itertools.product(STATES, repeat=many):
        put(s, ids, states)
        before = all_of()
        for ref, mine in (("last", range(many)), (named, range(min(many, 2)))) * 2:
            can = sorted((n for n in mine if states[n] in OPEN), key=lambda n: (states[n] != "old", n), reverse=True)
            n, told = count("choices"), count("outbox")
            status, words = cc.undo_by_words(ref)
            offered = [tuple(r) for r in led.db.execute("SELECT kind, target FROM choices WHERE rowid>? ORDER BY rowid", (n,))]
            assert offered == [("calendar_change_undo", ids[n]) for n in can], (states, ref, offered)
            assert count("outbox") - told == bool(can), (states, ref)
            on = any(states[n] in ("asked", "deleting", "settling") for n in mine)
            assert status == ("which" if can else "undoing" if on else "nothing"), (states, ref, words)
            assert all_of() == before and not sent, (states, ref)


@pytest.mark.parametrize("order", list(itertools.permutations(("Lunch", "Dentist", "Recital"))))
def test_each_button_undoes_exactly_the_change_on_its_line_and_the_same_words_again_undo_nothing(s, monkeypatch, order):
    family = family_event(s)
    for each in (LUNCH, DENTIST):
        s.m.clock.advance(seconds=5)
        done(s, each)
    there = lambda: {t for t in ("Lunch", "Dentist") if s.events(t)} | ({"Recital"} if family() else set())   # noqa: E731
    left, sent = set(order), writes(s, monkeypatch)
    for pick in order:
        before, lines = len(sent), asked_which(s).splitlines()
        assert len(sent) == before and there() == left
        mine, = [line for line in lines if pick in line]
        if len(left) > 1:
            assert lines[0] == "Undo which? Nothing is undone until you tap.", lines
            assert lines[-1] == 'One button is one undo. For another one, say "undo that" again.' and len(lines) == len(left) + 2
        else:
            assert lines == ["Undo this? Nothing is undone until you tap.", mine], lines
        s.m.tap(f"Undo {mine.split('.')[0]}" if len(left) > 1 else "Undo")
        for _ in range(3):                                                         # said at every step until it is undone
            s.m.asks_undo()
            later(s)
        left.discard(pick)
        assert there() == left and len(sent) == before + 1, (pick, sent)
    out = s.m.asks_undo()
    assert out["status"] == "nothing" and len(sent) == 3, out


def test_the_one_he_picked_is_named_as_being_undone_and_an_older_message_undoes_nothing_more(s, monkeypatch):
    partly(s)
    s.m.clock.advance(seconds=5)
    done(s, DENTIST)
    asked_which(s)
    asked_which(s)
    s.m.tap("Undo 1")
    later(s, 2)
    sent = writes(s, monkeypatch)
    s.m.tap("Undo 1")                                                              # on the message before
    later(s, 2)
    assert not s.events() and not sent and s.m.gmail_times(PT_ID) == ("11:30", "12:30")
    with s.m.c.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='settling' WHERE undo_state='undone'")
    assert s.m.cc.undo_by_words("last")[0] == "which"
    s.m.c.outbox.flush()
    card = s.m.seen()[-1]
    assert "Dentist" in card.splitlines()[0] and "is already being undone. Nothing is undone until you tap." in card, card
    assert len(card.splitlines()) == 2 and "PT" in card.splitlines()[1] and "only part of it was written" in card, card
    with s.m.c.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='none' WHERE undo_state='open'")
    status, said = s.m.cc.undo_by_words("last")
    s.m.c.outbox.flush()
    assert status == "undoing" and "Dentist" in said and s.m.seen()[-1] == card, said


@pytest.mark.parametrize("stop", ["before the save", "after it"])
def test_a_stop_while_his_words_are_answered_sends_one_message_and_keeps_what_it_was_about(s, monkeypatch, stop):
    """The message and the record of his words are one save: taken again, they never mean a change made since."""
    done(s, LUNCH)
    led, which, key = s.m.c.ledger, s.m.he_says("undo that"), "undo_for:"
    real = led.set_meta

    def stops(name, *a, **kw):
        if name.startswith(key):
            raise RuntimeError("stopped")
        return real(name, *a, **kw)
    with monkeypatch.context() as mp:
        if stop == "before the save":
            mp.setattr(led, "set_meta", stops)
            with pytest.raises(RuntimeError):
                s.m.cc.undo_by_words("last", None, key + which)
        else:
            s.m.cc.undo_by_words("last", None, key + which)
    asked = lambda: [r[0] for r in led.db.execute("SELECT text FROM outbox WHERE text LIKE '%Undo this?%'")]  # noqa: E731
    assert len(asked()) == (stop == "after it")
    s.m.clock.advance(seconds=5)
    if stop == "after it":
        done(s, DENTIST)
    for _ in range(2):
        assert s.m.handover(paired=OWNER, message=which, undo="last")["status"] == "which"
    assert len(asked()) == 1 and "Lunch" in asked()[0] and s.events("Lunch"), asked()


def test_lines_that_read_the_same_say_what_tells_them_apart_and_what_a_button_undoes(s):
    for each in (LUNCH, DENTIST, PT):
        done(s, each)
    with s.m.c.ledger.tx() as db:                                                  # two that read the same, asked at once
        first, second, third = [row[0] for row in db.execute("SELECT proposal_id FROM calendar_changes ORDER BY rowid")]
        db.execute("UPDATE proposals SET params_json=(SELECT params_json FROM proposals WHERE id=?) WHERE id=?",
                   (second, first))
        db.execute("UPDATE proposals SET params_json=? WHERE id=?", (json.dumps({"changes": [PT, LUNCH]}), third))
        db.execute("UPDATE jobs SET created_at=(SELECT MIN(created_at) FROM jobs)")
    lines = asked_which(s).splitlines()[1:-1]
    assert len(lines) == 3 and "(2 changes; its button undoes all of them)" in lines[0], lines
    assert "(asked " in lines[1] and lines[1].endswith("number 2 of 2") and lines[2].endswith("number 1 of 2"), lines
    with s.m.c.ledger.tx() as db:
        db.execute("UPDATE jobs SET created_at=? WHERE id=(SELECT job_id FROM calendar_changes ORDER BY rowid LIMIT 1)",
                   ("2020-01-01T00:00:00+00:00",))
    lines = asked_which(s).splitlines()[1:-1]
    assert lines[1].split("(asked ")[1] != lines[2].split("(asked ")[1] and "number" not in "".join(lines), lines


@pytest.mark.parametrize("before", [True, False])
def test_undo_both_with_one_already_undone_says_which_is_and_which_was(s, before):
    done(s, LUNCH)
    s.m.clock.advance(seconds=5)
    done(s, DENTIST)
    cc = s.m.c.calendar_change
    with s.m.c.ledger.tx() as db:
        both = " ".join(r[0] for r in db.execute("SELECT proposal_id FROM calendar_changes ORDER BY rowid"))
        buttons, binds = cc._undo_button(db, both, "Undo both")
        cc._say(db, cc.chat_id, None, "Both?", buttons=buttons, binds=binds)
    s.m.c.outbox.flush()
    if before:
        s.m.tap("Undo")                                                            # the newest receipt's own: the dentist
        later(s, 2)
        assert s.events("Lunch") and not s.events()
    s.m.tap("Undo both")
    later(s)
    said = next(t for t in reversed(s.m.seen()) if t.startswith("Undoing"))
    later(s, 2)
    assert not s.events() and not s.events("Lunch")
    if not before:
        assert "Undoing it now." in said
        return
    now, was = said.split("No longer open to undo")
    assert "Lunch" in now and "Dentist" not in now and "Dentist" in was and "Lunch" not in was, said


def test_a_used_button_that_asked_for_nothing_says_it_didnt_start(s, monkeypatch):
    id = done(s, DENTIST)
    with monkeypatch.context() as mp:
        mp.setattr(site_change.commands, "is_paused", lambda ledger: True)
        s.m.tap("Undo")
    out = undo(s, id)
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_NOT_BEGUN), out


def test_an_event_changed_since_is_left_as_it_is_and_undo_isnt_offered_again(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    correct_haircut(s.m)                                                           # moved on his phone since
    sent = writes(s, monkeypatch)
    assert undo(s, id)["status"] == "sending"
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert start(s) == "09:30" and not sent and offer is None and "Undone" not in text and "Haircut" in text, text
    out = undo(s, id)                                                              # the old Undo: what came of it
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_FAILED) and not sent, out


def test_an_event_and_its_copy_go_back_together_with_a_line_for_each(s, monkeypatch):
    id = done(s, PT)
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30")
    strings = ends(s, id)[-1][1]["strings"]
    assert strings[0] == 'Put "PT \u2014 Example Clinic" back to Wednesday, Nov 11, 12:00 to 1:00 PM. Gmail calendar.'
    assert strings[1].startswith('Put "') and strings[1].endswith("12:00 to 1:00 PM. Family calendar."), strings
    assert strings[2] == "Its block on your work calendar follows in a few minutes, where there is one."
    sent = writes(s, monkeypatch)
    assert undo(s, id)["status"] == "sending"
    later(s, 2)
    assert s.m.gmail_times(PT_ID) == ("12:00", "13:00") and ends(s, id)[-1][0].startswith("Undone.")
    assert sorted(sent) == ["change", "family"]


@pytest.mark.parametrize("which", ["gmail", "family"])
def test_a_copy_changed_since_leaves_all_of_it_as_it_is(s, monkeypatch, which):
    id = done(s, PT)
    if which == "gmail":
        s.m.gmail.events[PT_ID]["location"] = "Somewhere else"
        s.m.gmail._bump(PT_ID)
    else:
        s.m.icloud.human_edit(s.m.copy_path, "SUMMARY:", "SUMMARY:New ")
    sent = writes(s, monkeypatch)
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30") and not sent and offer is None and "Undone" not in text, text


def test_an_event_taken_off_goes_back_and_the_line_says_where(s):
    seed_haircut(s.m)
    id = done(s, change("gmail", "remove", "Haircut"))
    assert s.m.gmail.events[HAIRCUT]["status"] == "cancelled"
    assert ends(s, id)[-1][1]["strings"][0] == \
        'Put "Haircut" back to Wednesday, Nov 11, 10:00 to 10:30 AM. Gmail calendar.'
    undo(s, id)
    later(s, 2)
    assert s.m.gmail.events[HAIRCUT]["status"] == "confirmed" and start(s) == "10:00"


def test_undo_says_all_of_what_it_puts_back_or_takes_off():
    off, add = change("family", "remove", "Trip", dates="2027-01-05"), {
        "op": "add", "calendar": "family", "title": "Trip", "start": "2027-01-05", "end": "2027-01-09"}
    b = {"calendar": "family", "title": "Trip", "start": "2027-01-05", "op": "remove", "scope": "event",
         "print": {"start": "2027-01-05", "end": "2027-01-10"}}
    say = lambda c, *bound: site_change._put_back(c, list(bound), HOME, date(2027, 1, 2))   # noqa: E731
    assert say(off, b) == ['Put "Trip" back to Tuesday, Jan 5 to Saturday, Jan 9, all day. Family calendar.']
    assert say(add) == ['Take "Trip" off Tuesday, Jan 5 to Saturday, Jan 9, all day. Family calendar.']
    assert say({**add, "end": "2027-01-05"}) == ['Take "Trip" off Tuesday, Jan 5, all day. Family calendar.']
    with pytest.raises(site_change.Unshown):                                       # no end known: no button
        say(off, {**b, "print": {"start": "2027-01-05"}})


def test_undo_keeps_events_apart_and_says_the_night_the_clocks_change_as_it_is():
    say = lambda c, *bound: site_change._put_back(c, list(bound), HOME, date(2026, 10, 30))   # noqa: E731
    def b(calendar, start, end, title="Shift"):
        return {"calendar": calendar, "title": title, "start": start, "op": "remove", "scope": "event",
                "print": {"start": start, "end": end}}
    off = change("gmail", "remove", "Shift", dates="2026-11-01")
    first, second, end = "2026-11-01T01:30:00-04:00", "2026-11-01T01:30:00-05:00", "2026-11-01T03:00:00-05:00"
    # In the fall 1:30 comes twice: an hour apart, so never one line.
    both = say(off, b("gmail", first, end), b("family", second, end))
    assert len(both) == 2 and "EDT" in both[0] and "EST" in both[1], both
    assert len(say(off, b("gmail", first, end), b("family", "2026-11-01T05:30:00+00:00", end))) == 1
    # In the spring 2:00 never comes.
    spring = say(off, b("gmail", "2027-03-14T01:30:00-05:00", "2027-03-14T03:30:00-04:00"))
    assert spring == ['Put "Shift" back to Sunday, Mar 14, 2027, 1:30 to 3:30 AM. Gmail calendar.']
    with pytest.raises(site_change.Unshown):                     # two of one name at one time on one calendar
        say(off, b("gmail", first, end), b("gmail", first, end))
    # A title can't close its quotes and read as more of the card.
    odd = 'A" back to noon.\nPut "B'
    add = {"op": "add", "calendar": "gmail", "title": odd, "start": "2026-11-12", "end": "2026-11-12"}
    for c, bound in ((off, [b("gmail", second, end, odd)]), (add, [])):
        with pytest.raises(site_change.Unshown, match="mark"):
            say(c, *bound)
    assert say({**add, "title": "A\nB \u2014 C"}) == ['Take "A B \u2014 C" off Thursday, Nov 12, all day. Gmail calendar.']


def back_otherwise(s, uid, **fields):
    """Put back from another app since, and changed there."""
    s.m.gmail.events[uid].update({"status": "confirmed", **fields})
    s.m.gmail._bump(uid)


OTHERWISE = [{"summary": "Haircut and color", "end": {"dateTime": at(12, 30).isoformat()}},
             {"end": {"dateTime": at(12, 30).isoformat()}}, {"summary": "Trim"}, {"location": "Elm Street"},
             {"description": "Bring a photo"}, {"start": {"dateTime": at(9, 30).isoformat()}}]


@pytest.mark.parametrize("fields", OTHERWISE)
def test_an_event_put_back_elsewhere_and_changed_is_never_called_undone(s, monkeypatch, fields):
    seed_haircut(s.m)
    id = done(s, change("gmail", "remove", "Haircut"))
    back_otherwise(s, HAIRCUT, **fields)
    sent, was = writes(s, monkeypatch), dict(s.m.gmail.events[HAIRCUT])
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert not sent and s.m.gmail.events[HAIRCUT] == was and offer is None
    assert text.startswith("Not undone:") and "Nothing changed." in text, text
    assert s.m.c.ledger.db.execute("SELECT undo_state FROM calendar_changes").fetchone()[0] == "open"


def test_an_event_put_back_elsewhere_just_as_it_was_is_undone_with_nothing_written(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, change("gmail", "remove", "Haircut"))
    back_otherwise(s, HAIRCUT)
    sent = writes(s, monkeypatch)
    undo(s, id)
    later(s, 2)
    assert not sent and ends(s, id)[-1][0].startswith("Undone.")


@pytest.mark.parametrize("which", ["gmail", "family"])
def test_a_copy_never_goes_back_beside_an_event_that_was_changed(s, monkeypatch, which):
    body = s.m.icloud.events[s.m.copy_path][1]
    done(s, change("gmail", "remove", "PT"))
    assert s.m.gmail.events[PT_ID]["status"] == "cancelled" and s.m.copy_path not in s.m.icloud.events
    if which == "gmail":
        back_otherwise(s, PT_ID, summary="PT and massage", end={"dateTime": at(15).isoformat()})
    else:
        s.m.icloud.seed(s.m.copy_path, body.replace("SUMMARY:", "SUMMARY:New "))
    sent = writes(s, monkeypatch)
    s.m.tap("Undo")
    later(s)
    assert not sent and (s.m.copy_path in s.m.icloud.events) == (which == "family")
    assert (s.m.gmail.events[PT_ID]["status"] == "cancelled") == (which == "family")
    assert s.m.seen()[-1].startswith("Not undone:"), s.m.seen()[-1]


def test_a_family_event_is_the_same_by_what_he_sees_of_it_however_the_server_wrote_it():
    was = caldav.build_copy_ics("u1", "Trip", at(12), at(13), at(8))
    same = was.replace("SUMMARY:Trip", "SUMMARY:Trip\r\nLOCATION:\r\nX-SERVER:1")
    assert caldav.reads_as(same, was) and not caldav.reads_as("", "") and not caldav.reads_as("", was)
    for old, new in (("SUMMARY:Trip", "SUMMARY:Trip two"), ("SUMMARY:Trip", "SUMMARY:Trip\r\nLOCATION:Elm Street"),
                     ("SUMMARY:Trip", "SUMMARY:Trip\r\nDESCRIPTION:Bring a coat"), ("DTEND", "DTSTAMP"),
                     ("SUMMARY:Trip", "SUMMARY:Trip\r\nRRULE:FREQ=DAILY")):
        assert old in was and not caldav.reads_as(was.replace(old, new), was), new


def test_an_undo_that_reads_back_otherwise_is_not_kept_as_undone_and_undo_reads_it_again(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, change("gmail", "remove", "Haircut"))
    real = s.m.gmail.change

    def slow(address, uid, *a, **kw):                                              # it shows another end at first
        out = real(address, uid, *a, **kw)
        s.m.gmail.events[uid]["end"] = {"dateTime": at(12, 30).isoformat()}
        return out
    monkeypatch.setattr(s.m.gmail, "change", slow)
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    row = s.m.c.ledger.db.execute("SELECT undo_state, undo_json FROM calendar_changes").fetchone()
    assert text.startswith("Not confirmed:") and offer["answers"] == ["undo"], text
    assert row["undo_state"] == "open" and [st["id"] for st in json.loads(row["undo_json"])] == [HAIRCUT]
    sent = writes(s, monkeypatch)
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert not sent and text.startswith("Not confirmed: I put ") and offer is None, text     # still otherwise: left as it is
    s.m.gmail.events[HAIRCUT]["end"] = {"dateTime": at(10, 30).isoformat()}
    s.m.undo()                                                                     # by his words to Cain
    later(s)
    assert not sent and ends(s, id)[-1][0].startswith("Undone.")


def test_his_undo_tap_is_never_told_undone_before_a_read_shows_it(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    down = silent_after(s, monkeypatch)
    undo(s, id)
    first = s.last
    later(s)
    text, offer = ends(s, id)[-1]
    assert start(s) == "10:00" and text.startswith("Not confirmed: I put ") and offer is None, text
    assert s.m.handover(paired=OWNER, message=first)["status"] == "sending"
    down.clear()
    s.turn(90)
    s.m.c.outbox.flush()
    assert ends(s, id)[-1][0].startswith("Undone.") and not down
    assert s.m.handover(paired=OWNER, message=first)["status"] == "undone"


def test_an_undo_too_long_for_the_link_is_left_to_discord_and_his_site_says_so(s, monkeypatch):
    seed_haircut(s.m)
    s.types("a change for today", MOVE_HAIRCUT)
    id = nonce_of(s.card()["site"])
    monkeypatch.setattr(site_change, "LINES_MAX", 3)                               # its card fitted, its Undo doesn't
    s.taps()
    later(s)
    text, offer = ends(s, id)[-1]
    assert text.startswith("Done.") and offer is None and text.endswith(site_change.IN_DISCORD), text
    s.m.tap("Undo")
    later(s)
    assert start(s) == "10:00"


def test_an_undo_that_worked_with_its_answer_lost_is_told_to_the_same_tap_and_not_written_again(s, monkeypatch):
    id = done(s, DENTIST)
    assert ends(s, id)[-1][1]["strings"][0] == 'Take "Dentist" off Wednesday, Nov 11, 3:00 to 4:00 PM. Gmail calendar.'
    real, sent = s.m.gmail.drop, []

    def lost(*a, **kw):
        sent.append(real(*a, **kw).kind)
        return caldav.Outcome("unknown")
    monkeypatch.setattr(s.m.gmail, "drop", lost)
    assert undo(s, id)["status"] == "sending"
    first = s.last
    for _ in range(4):
        s.turn(90)
        s.m.c.outbox.flush()
    assert s.m.handover(paired=OWNER, message=first)["status"] == "undone"
    assert undo(s, id, ago=400)["status"] == "undone"
    assert not s.events() and sent == ["ok"]


def test_only_part_of_a_change_went_through_and_no_undo_is_offered(s):
    s.types("PT moved to 11:30 today", PT)
    id = nonce_of(s.card()["site"])
    s.m.icloud.force_status = 403                                                  # the copy's write is refused
    assert s.taps()["status"] == "sending"
    later(s, 2)
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30")
    assert ends(s, id) and not any(offer for _, offer in ends(s, id)), ends(s, id)
    assert site_change.NO_UNDO_PART in ends(s, id)[-1][0]                          # and it says why


def test_a_finished_change_that_cant_be_put_back_on_his_site_says_why(s, monkeypatch):
    monkeypatch.setattr(site_change, "undoable", lambda *a: False)
    id = done(s, DENTIST)
    (text, offer), = ends(s, id)
    assert len(s.events()) == 1 and text.startswith("Done.") and offer is None and site_change.NO_UNDO in text


@pytest.mark.parametrize("front,can,says", [(False, True, False), (False, False, False), (True, True, False), (True, False, True)])
def test_a_change_confirmed_later_blames_itself_for_no_undo_only_when_that_is_why(s, monkeypatch, front, can, says):
    id = done(s, DENTIST)
    monkeypatch.setattr(site_change, "undoable", lambda *a: can)
    cc = s.m.c.calendar_change
    row = s.m.c.ledger.db.execute("SELECT * FROM calendar_changes").fetchone()
    cc.taps_off = front
    cc._confirmed(row, json.loads(row["settle_json"]), [{"will": "Dentist added"}])
    s.m.c.outbox.flush()
    text = ends(s, id)[-1][0]
    assert "Confirmed." in text and (site_change.NO_UNDO in text) == says, text


def test_undo_is_offered_only_when_every_write_of_it_can_be_put_back(s):
    done(s, PT)
    led = s.m.c.ledger
    pid, steps = led.db.execute("SELECT proposal_id, undo_json FROM calendar_changes").fetchone()
    assert site_change.undoable(led, pid)
    one, two = json.loads(steps)
    for bad in ([], [one], [one, two, two], [{**one, "etag": None}, two], [one, {**two, "etag": ""}],
                [one, {**two, "changed_since": True}], [one, {**two, "rows": [{"ended": True}]}],
                [one, {**two, "was": "another"}], [one, {**two, "href": "/x/another.ics"}],     # not what the card showed
                [{**one, "id": "another"}, two], [one, {"cal": "rule", "etag": "x"}]):
        with led.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_json=?", (json.dumps(bad),))
        assert not site_change.undoable(led, pid), bad
    for state in ("none", "requested", "undoing", "undone"):
        with led.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_json=?, undo_state=?", (steps, state))
        assert not site_change.undoable(led, pid), state
    with led.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='open'")
        db.execute("UPDATE proposals SET params_json=? WHERE id=?", (json.dumps({"changes": [PT, PT]}), pid))
    assert not site_change.undoable(led, pid)                                      # wider than one change on one day


@pytest.mark.parametrize("calendar", ["gmail", "family"])
def test_undo_of_an_event_he_added_takes_off_that_very_event_and_no_other(s, calendar):
    id = done(s, {**DENTIST, "calendar": calendar})
    assert ends(s, id)[-1][1]["kind"] == "undo"
    led = s.m.c.ledger
    pid, steps = led.db.execute("SELECT proposal_id, undo_json FROM calendar_changes").fetchone()
    step, = json.loads(steps)
    for other in ({**step, "id": "another"}, {**step, "href": "/x/another.ics"}, {**step, "id": "", "href": ""}):
        if (calendar == "gmail") == (other.get("id") == step.get("id")):
            continue                                                               # the other calendar's own way
        with led.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_json=?", (json.dumps([other]),))
        assert not site_change.undoable(led, pid), other


def test_a_copy_edited_then_taken_off_since_leaves_both_as_they_are(s, monkeypatch):
    id = done(s, PT)
    s.m.icloud.human_edit(s.m.copy_path, "SUMMARY:", "SUMMARY:New ")
    s.m.icloud.remove(s.m.copy_path)
    sent = writes(s, monkeypatch)
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30") and not sent and "Undone" not in text, text


def test_a_stop_right_after_the_button_is_used_still_undoes_it(s, monkeypatch):
    id, sent = done(s, DENTIST), writes(s, monkeypatch)

    def stops(*a):
        raise RuntimeError("stopped")
    with monkeypatch.context() as mp:
        mp.setattr(s.m.c.calendar_change, "on_choice", stops)                      # used and asked for are one write
        undo(s, id)
    later(s, 2)
    assert s.m.handover(paired=OWNER, message=s.last)["status"] == "undone"
    assert not s.events() and sent == ["drop"]


def test_an_undo_taken_with_no_word_of_its_own_is_never_called_declined(s):
    id = done(s, DENTIST)
    kind = s.m.c.site_taps.kinds["undo"]
    press, kind.press = kind.press, lambda p: ("ok", "")
    assert undo(s, id)["status"] == "sending"
    kind.press = press


def test_an_unsigned_press_from_his_site_on_undo_is_refused_and_discord_works(s):
    done(s, DENTIST)
    out = s.m.send(Handover(kind="press", press=site_press(s.m, "Undo", uid=SITE_ID + 7)))
    assert (out["press"], out["said"]) == ("refused", site_change.UNDO_UNSIGNED), out
    later(s)
    assert len(s.events()) == 1
    assert s.m.tap("Undo")["press"] == "ok"
    later(s)
    assert not s.events()


def test_while_changes_are_stopped_the_undo_is_kept_open(s, monkeypatch):
    id = done(s, DENTIST)
    with monkeypatch.context() as mp:
        mp.setattr(site_change.commands, "is_paused", lambda ledger: True)
        out = undo(s, id)
        assert (out["status"], out["him"]) == ("refused", site_change.UNDO_STOPPED), out
    later(s)
    assert len(s.events()) == 1
    assert undo(s, id)["status"] == "sending"
    later(s)
    assert not s.events()


def test_a_tap_cut_off_is_settled_by_what_the_records_say(s, monkeypatch):
    id = done(s, DENTIST)
    kind = s.m.c.site_taps.kinds["undo"]
    press = kind.press

    def stops(p):
        raise RuntimeError("stopped")
    kind.press = stops                                                             # before the button is used
    assert undo(s, id)["status"] != "sending"
    kind.press = press
    out = s.m.handover(paired=OWNER, message=s.last)
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_NOT_DONE), out
    later(s)
    assert len(s.events()) == 1

    def used_only(p):                                       # used before it was kept what a button asked for
        with s.m.c.ledger.tx() as db:
            db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE nonce=?",
                       (site_change_now(s), int(p["id"]), choices.parse(p["custom_id"][2:])))
        raise RuntimeError("stopped")
    kind.press = used_only
    s.m.clock.advance(seconds=5)
    undo(s, id)
    kind.press = press
    with s.m.c.ledger.tx() as db:                                                  # the change was looked at since
        db.execute("UPDATE calendar_changes SET updated_at=?", (site_change_now(s),))
    out = s.m.handover(paired=OWNER, message=s.last)
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_UNSURE), out
    later(s)
    assert len(s.events()) == 1


def site_change_now(s):
    from harness.ledger import iso
    return iso(s.m.c.ledger.now())


def test_a_stop_after_the_button_is_used_loses_nothing(s, monkeypatch):
    id = done(s, DENTIST)
    kind, sent = s.m.c.site_taps.kinds["undo"], writes(s, monkeypatch)
    press = kind.press

    def lost(p):
        press(p)
        raise RuntimeError("stopped before the answer")
    kind.press = lost
    undo(s, id)
    kind.press = press
    restart(s.m)
    assert s.m.handover(paired=OWNER, message=s.last)["status"] == "undone"     # already, by then
    later(s, 2)
    assert not s.events() and len(sent) == 1 and ends(s, id)[-1][0].startswith("Undone.")
