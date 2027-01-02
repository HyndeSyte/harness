"""0.28.10: a Family card from his mail never proposes what's already on his calendars, and never guesses whose.

The case: the mail reader found "Appt: Session with Dr. X (telehealth)", Thu 8:00 to 9:00, and its card asked
whether it went on Family, guessing the sender "may be the kids' school or a coach". Two days later he put the
appointment on his Gmail calendar himself, with his own Family copy ("Dane - X session"). The card stayed live,
and four days after that he replied to it in words, "It's for me": a second Family event titled from the mail was
added, with its "Busy (family)" block. These replay it through Cain's handover against fake calendars. All names
are invented. Review round 1: "it's for me" is his Leave it (nothing is written anywhere), the check has three
answers (present, absent, unknown: only absent sends a card or adds), the match needs most of the date's name words,
and one decision wins. Review round 2: the match is the same name words exactly; nothing to compare with for good
sends the card with CANT_COMPARE, and a read that keeps failing holds a card at most an hour; a word decision counts
only on the date's live card; an all-day Family item counts by its dates.
"""
from datetime import date, datetime, timedelta, timezone

import pytest

import itertools
import json
from contextlib import contextmanager

from harness import caldav, effects, family_gmail, family_rules, google_cal, ical, mail_dates, runner, site_guard
from harness.handover import Handover
from harness.ledger import iso
from harness.mail_dates import (CANT_COMPARE, CLARIFY, LEFT_OFF, NOT_CURRENT, UNCHECKED, MailDates, says_apply,
                                says_mine)
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor, used
from test_discord_keeper import OWNER
from test_plain_commands import GMAIL, NY, TZ, Morning, plain_prompt  # noqa: F401  (autouse)

WHAT = "Session with Dr. Patel (telehealth)"
DAY = date(2026, 11, 19)                       # a Thursday, a week after the rig's morning


def at(hour, minute=0, day=DAY):
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=NY)


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    md = MailDates(m.ledger, m.gmail, SyncExecutor(), address=lambda: GMAIL, password=lambda: "",
                   engine_fn=lambda: None, writes_on=lambda: True, tz=TZ, family=m.client,
                   sleep=lambda s: None, monotonic=lambda: 0.0, data_dir=str(tmp_path))
    md.bind(int(OWNER))
    md.to_family = m.c._mail_to_family
    md.family_on = lambda: True
    m.c.mail_dates = md
    m.c.callbacks.mail_dates = md
    m.md = md
    return m


def found(m, what=WHAT, day=DAY, hour="08:00", cal=mail_dates.UNCLEAR, key="k" * 32):
    """A date the reader found in a mail, waiting for its card."""
    with m.ledger.tx() as db:
        db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, at, cal)"
                   " VALUES(?,?,?,?,?,?,?,?,?,?)",
                   (key, "<1@mail.example>", what, day.isoformat(), "appointment", "found",
                    mail_dates.note_id(key), iso(m.ledger.now()), hour, cal))
    return key


def state(m, key="k" * 32):
    return m.ledger.db.execute("SELECT state FROM mail_dates WHERE key=?", (key,)).fetchone()[0]


def his_gmail_event(m, title=WHAT, start=None, uid="his-session", **extra):
    start = start or at(8)
    m.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid}@google.com", "etag": '"7"', "status": "confirmed",
                           "summary": title, "organizer": {"email": GMAIL, "self": True},
                           "start": {"dateTime": start.isoformat(), "timeZone": TZ},
                           "end": {"dateTime": (start + timedelta(hours=1)).isoformat(), "timeZone": TZ}, **extra}


def his_all_day(m, title, day=DAY, uid="his-all-day"):
    m.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid}@google.com", "etag": '"7"', "status": "confirmed",
                           "summary": title, "organizer": {"email": GMAIL, "self": True},
                           "start": {"date": day.isoformat()}, "end": {"date": (day + timedelta(days=1)).isoformat()}}


def his_family_copy(m, title="Dane - Patel session", start=None, uid="dane-copy"):
    start = (start or at(8)).astimezone(timezone.utc)
    stamp = "%Y%m%dT%H%M%SZ"
    m.icloud.seed(FAMILY_PATH + uid + ".ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", f"UID:{uid}", "DTSTAMP:20261101T120000Z",
        f"DTSTART:{start.strftime(stamp)}", f"DTEND:{(start + timedelta(hours=1)).strftime(stamp)}",
        f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR", ""]))


def mail_cards(m):
    return [cid for cid in sorted(m.link.cards) if "From your mail" in m.link.cards[cid]["text"]]


def labels_on(m, cid):
    return [c["label"] for r in m.link.cards[cid]["rows"] for c in r["components"]]


def family_titles(m):
    return sorted(ics.split("SUMMARY:", 1)[1].split("\r\n", 1)[0] for _, ics in m.icloud.events.values()
                  if "SUMMARY:" in ics)


def gmail_titles(m):
    return sorted(e.get("summary") for e in m.gmail.events.values() if e.get("status") != "cancelled")


def card_out(m):
    m.c.tick()
    m.c.outbox.flush()
    [cid] = mail_cards(m)
    return cid


def he_replies(m, cid, text, change=None):
    m.link.shown_as["777555"] = cid                     # Cain showed the card as this message
    mid = m.he_says(text, message_reference={"message_id": "777555"})
    return m.send(Handover(paired=OWNER, message=mid, change=change or {}))


def everything(m):
    return gmail_titles(m), family_titles(m)


def gmail_down(m):
    m.gmail.events_between = lambda *a, **k: None


def gmail_up(m):
    del m.gmail.events_between


def live(m, cid):
    """The card still has its buttons."""
    return "Apply" in labels_on(m, cid) and cid not in m.link.edits


# A change Cain might build from his words on the card: a Family event titled from the mail.
FROM_THE_MAIL = {"changes": [{"calendar": "family", "op": "add", "title": "Appt: Session with Dr. Patel",
                              "start": at(8).isoformat(), "end": at(9).isoformat(), "dates": "", "days": "",
                              "until": "", "location": "", "kind": "", "every": ""}]}


# -- 1. already there means no card -------------------------------------------------------------------

def test_the_case_already_on_gmail_and_on_family_as_his_copy_sends_no_card(m):
    his_gmail_event(m)
    his_family_copy(m)
    key = found(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"
    assert m.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='mail_date_known'").fetchone()[0] == 1


def his_name(tmp_path, name="Dane"):
    (tmp_path / "options.json").write_text(json.dumps({"family_copy_name": name}))


def test_his_family_copy_alone_within_fifteen_minutes_is_enough_when_it_names_it(m, tmp_path):
    his_name(tmp_path)
    his_family_copy(m, title="Dane - Patel telehealth", start=at(8, 15))
    found(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == []


def test_a_near_miss_on_another_day_still_sends_its_card(m):
    his_gmail_event(m, start=at(8, day=DAY + timedelta(days=1)))
    his_family_copy(m, start=at(8, day=DAY + timedelta(days=1)))
    key = found(m)
    cid = card_out(m)
    assert labels_on(m, cid)[:2] == ["Apply", "Leave it"] and state(m, key) == "ask"


def test_the_same_time_with_no_name_in_common_still_sends_its_card(m):
    his_gmail_event(m, title="Appointment session with the team")   # only words that don't say which thing
    found(m)
    assert card_out(m)


def test_more_than_fifteen_minutes_away_still_sends_its_card(m):
    his_gmail_event(m, start=at(8, 30))
    found(m)
    assert card_out(m)


# -- 2. a stronger match ----------------------------------------------------------------------------------

def test_one_shared_word_of_three_is_not_the_same_event(m):
    his_gmail_event(m, title="Patel piano lesson")
    found(m, what="Patel dental consultation")
    assert card_out(m)


def test_another_childs_lesson_at_the_same_time_is_not_the_same(m):
    his_gmail_event(m, title="Sam piano lesson")
    key = found(m, what="Alex piano lesson")
    assert card_out(m) and state(m, key) == "ask"


def test_a_one_word_title_inside_a_longer_one_is_not_the_same(m):
    his_gmail_event(m, title="Patel follow up consult")
    key = found(m, what="Patel")
    assert card_out(m) and state(m, key) == "ask"


def test_the_original_case_with_its_appt_lead_still_sends_no_card(m):
    his_gmail_event(m)                                  # "Session with Dr. Patel (telehealth)", 8:00
    key = found(m, what="Appt: " + WHAT)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"


def test_an_all_day_family_item_counts_on_its_day(m):
    m.icloud.seed(FAMILY_PATH + "soccer.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:soccer", "DTSTAMP:20261101T120000Z",
        "DTSTART;VALUE=DATE:20261119", "DTEND;VALUE=DATE:20261120", "SUMMARY:Soccer game", "END:VEVENT",
        "END:VCALENDAR", ""]))
    key = found(m, what="Soccer game", hour="")
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"


def test_an_all_day_family_item_given_as_datetimes_counts_by_its_dates(m):
    start = datetime(2026, 11, 19, tzinfo=NY)
    occ = ical.Occurrence(start, start + timedelta(days=1), True, "Soccer game", "Family", False, "soccer")
    m.client.items_between = lambda *a, **k: caldav.Read([caldav.Item(occ, "h", "e")], 0)
    key = found(m, what="Soccer game", hour="")
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"


def test_another_soccer_event_that_day_is_not_the_same(m):
    his_all_day(m, "Soccer practice")
    found(m, what="Soccer game", hour="")
    assert card_out(m)


def test_the_same_all_day_event_that_day_is(m):
    his_all_day(m, "Soccer game")
    key = found(m, what="Soccer game", hour="")
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"


def test_a_timed_event_on_the_day_of_a_date_with_no_time_is_not_it(m):
    his_gmail_event(m, title="Soccer game", start=at(10))
    found(m, what="Soccer game", hour="")
    assert card_out(m)


def test_a_name_before_a_dash_is_kept_unless_it_is_his(m):
    his_gmail_event(m, title="Patel appointment")
    key = found(m, what="Patel - appointment")
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"     # "Patel" counts: not stripped to nothing
    assert mail_dates._slot_names("Patel - appointment", "Dane") == {"patel"}
    assert mail_dates._slot_names("Dane - Patel session", "Dane") == {"patel"}
    assert mail_dates._slot_names("dane \u2013 Patel session", "Dane") == {"patel"}
    assert mail_dates._slot_names("Pat Lee - dentist", "Dane") >= {"pat", "lee"}


def test_his_own_prefix_is_taken_from_his_setting(m, tmp_path):
    his_name(tmp_path)
    assert m.md._name_option() == "Dane"
    his_family_copy(m, title="Dane - Telehealth with Patel")
    found(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == []


def test_the_dates_own_note_never_counts(m):
    key = "k" * 32
    nid = mail_dates.note_id(key)
    his_gmail_event(m, uid=nid)
    found(m, key=key)
    assert card_out(m)


def test_a_busy_block_never_counts(m):
    his_gmail_event(m, uid=google_cal.event_id("blk"), extendedProperties={"private": dict(google_cal.MARK)})
    his_gmail_event(m, uid="hs" + "0" * 32, start=at(8, 5))       # the sync's mirror of a Family event
    found(m)
    assert card_out(m)


# -- 3. three answers: unknown changes nothing -------------------------------------------------------------

def test_no_card_while_his_gmail_cant_be_read_then_one_when_it_can(m):
    key = found(m)
    gmail_down(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "found"
    gmail_up(m)
    assert card_out(m) and state(m, key) == "ask"


def test_no_card_while_family_cant_be_read(m):
    key = found(m)
    m.client.items_between = lambda *a, **k: None
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "found"


# -- review round 2: never silent. Nothing to compare with for good sends the card, saying so ----------------

def says_it_cant_compare(m, cid):
    return CANT_COMPARE in m.link.cards[cid]["text"].split("\n")         # on its own line


def no_gmail(m):
    m.gmail.configured = lambda: False


def no_address(m):
    m.md.address = lambda: ""


def no_family_client(m):
    m.md.family = None


@pytest.mark.parametrize("why", [no_gmail, no_address, no_family_client])
def test_a_date_that_cant_be_compared_still_gets_its_card_saying_so(m, why):
    his_gmail_event(m)
    why(m)
    key = found(m)
    cid = card_out(m)
    assert says_it_cant_compare(m, cid) and labels_on(m, cid)[:2] == ["Apply", "Leave it"] and state(m, key) == "ask"


def test_a_title_with_no_name_words_gets_its_card_saying_so_and_apply_adds_it(m):
    key = found(m, what="Appointment")
    cid = card_out(m)
    assert says_it_cant_compare(m, cid) and state(m, key) == "ask"
    m.tap("Apply")                                     # his tap, as before this change
    m.c.tick()
    assert state(m, key) == "family" and "Appt: Appointment" in family_titles(m)


def test_apply_on_a_card_that_cant_be_compared_adds_it_as_before(m):
    no_family_client(m)
    key = found(m, what="Bake sale")
    cid = card_out(m)
    assert says_it_cant_compare(m, cid)
    m.tap("Apply")
    m.c.tick()
    assert state(m, key) == "family" and "Appt: Bake sale" in family_titles(m)


def test_a_card_held_by_failed_reads_goes_out_an_hour_after_it_was_due_saying_so(m):
    key = found(m)
    gmail_down(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "found"
    m.clock.t += timedelta(minutes=59)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "found"
    m.clock.t += timedelta(minutes=2)
    cid = card_out(m)
    assert says_it_cant_compare(m, cid) and state(m, key) == "ask"
    before = everything(m)
    m.tap("Apply")                                     # still can't be read: today's behaviour, the card stays up
    m.c.tick()
    m.c.outbox.flush()
    assert UNCHECKED in m.seen() and state(m, key) == "ask" and everything(m) == before and live(m, cid)


def test_a_card_read_in_time_says_nothing_about_comparing(m):
    found(m)
    cid = card_out(m)
    assert CANT_COMPARE not in m.link.cards[cid]["text"]


def test_a_tap_on_apply_that_cant_be_checked_keeps_the_card_live(m):
    key = found(m)
    cid = card_out(m)
    before = everything(m)
    gmail_down(m)
    m.tap("Apply")
    m.c.tick()
    m.c.outbox.flush()
    assert UNCHECKED in m.seen() and state(m, key) == "ask" and everything(m) == before
    assert live(m, cid)
    gmail_up(m)
    m.tap("Apply")                                     # the same card works once it can be read
    m.c.tick()
    assert state(m, key) == "family" and len(family_titles(m)) == len(before[1]) + 1


def test_a_word_apply_that_cant_be_checked_changes_nothing(m):
    key = found(m)
    cid = card_out(m)
    before = everything(m)
    m.client.items_between = lambda *a, **k: None
    out = he_replies(m, cid, "Add it")
    assert out == {"status": "not a change", "said": UNCHECKED}
    m.c.outbox.flush()
    assert state(m, key) == "ask" and everything(m) == before and live(m, cid)


def test_an_apply_that_cant_be_checked_for_an_hour_goes_back_to_its_card_once(m):
    key = found(m, what="Bake sale")
    card_out(m)
    with m.ledger.tx() as db:                          # his Apply went through; then the reads failed
        db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
    gmail_down(m)
    m.c.tick()
    assert state(m, key) == "to_family"
    m.clock.t += timedelta(minutes=61)
    m.c.tick()
    m.c.outbox.flush()
    assert state(m, key) == "ask"
    again = [cid for cid in mail_cards(m) if UNCHECKED in m.seen()[sorted(m.link.cards).index(cid)]]
    assert len(again) == 1 and labels_on(m, again[0])[:2] == ["Apply", "Leave it"]
    m.clock.t += timedelta(minutes=61)
    m.c.tick()
    m.c.outbox.flush()
    assert sum(UNCHECKED in t for t in m.seen()) == 1
    assert "Appt: Bake sale" not in family_titles(m)


def test_his_words_in_discord_count_as_his_whatever_device_tapped_before(m):
    """He taps Apply on his site, the calendars can't be read and the card comes back; that device is taken off. His
    "Add it" in Discord is no device's: it's done."""
    key = found(m, what="Bake sale")
    card_out(m)
    with m.ledger.tx() as db:                          # that tap, from a device nothing is known of any more
        db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
        db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE kind='mail_dates_family'",
                   (iso(m.ledger.now()), 2 ** 52 + 5))
    real = m.client.items_between
    m.client.items_between = lambda *a, **k: None
    m.c.tick()
    m.clock.t += timedelta(minutes=61)
    m.c.tick()
    m.c.outbox.flush()
    assert state(m, key) == "ask"
    m.client.items_between = real
    out = he_replies(m, mail_cards(m)[-1], "Add it")
    assert out["status"] == "ok", out
    m.c.tick()
    assert family_titles(m).count("Appt: Bake sale") == 1 and state(m, key) == "family"


@pytest.mark.parametrize("moved_on", [False, True])
@pytest.mark.parametrize("said", ["Add it", "it's mine"])
def test_his_words_after_his_own_tap_are_the_latest_even_when_a_restart_fell_between(m, said, moved_on):
    """His site tap used the button up; the App stopped right there, or right after the date went on its way. What he then
    says in Discord is what counts, whatever becomes of the device."""
    key = found(m, what="Bake sale")
    card_out(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE kind='mail_dates_family'",
                   (iso(m.ledger.now()), 2 ** 52 + 5))
        if moved_on:
            db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
    out = he_replies(m, mail_cards(m)[-1], said)
    assert "no longer" not in out.get("said", "") and NOT_CURRENT not in out.get("said", ""), out
    m.c.tick()
    m.c.outbox.flush()
    if moved_on and said == "Add it":
        # That tap had sent it on already: whose tap it was stays on record, so a device removed since gets him asked again.
        assert family_titles(m).count("Appt: Bake sale") == 0 and state(m, key) == "ask"
        assert any(site_guard.BACK in t for t in m.seen())
        he_replies(m, mail_cards(m)[-1], said)
        m.c.tick()
    assert family_titles(m).count("Appt: Bake sale") == (said == "Add it")
    assert state(m, key) == ("family" if said == "Add it" else "skipped")
    assert moved_on and said == "Add it" or not any(site_guard.BACK in t for t in m.seen())


def test_his_words_after_his_site_tap_was_handed_on_leave_its_record_and_make_one_event(m, monkeypatch):
    """The App stopped right after the hand-over, before it was saved; he says "Add it"; the App goes on."""
    key = found(m, what="Bake sale")
    card_out(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE kind='mail_dates_family'",
                   (iso(m.ledger.now()), 2 ** 52 + 5))
        db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
    for name in ("why_button", "before", "gone"):
        monkeypatch.setattr(site_guard, name, lambda *a: "")
    record = "SELECT consumed_at, consumed_update_id FROM choices WHERE kind='mail_dates_family' AND target=?"
    tapped, real = tuple(m.ledger.db.execute(record, (key,)).fetchone()), m.md.to_family

    def stops(*a):
        real(*a)
        raise OSError("disk full")
    m.md.to_family = stops
    with pytest.raises(OSError):
        m.md._send_to_family()
    m.md.to_family = real
    he_replies(m, mail_cards(m)[-1], "Add it")
    assert tuple(m.ledger.db.execute(record, (key,)).fetchone()) == tapped
    for _ in range(3):
        m.c.tick()
    assert family_titles(m).count("Appt: Bake sale") == 1 and state(m, key) == "family" and requests(m) == [1]


def test_mine_after_a_tap_in_discord_is_told_the_card_is_settled_as_ever(m):
    """Nothing his site did: a card a Discord tap used up is no longer current, and what he tapped goes on."""
    key = found(m, what="Bake sale")
    card_out(m)
    assert m.md.on_choice(*used(m.ledger, "mail_dates_family", key)).startswith("Putting")
    assert he_replies(m, mail_cards(m)[-1], "it's mine") == {"status": "not a change", "said": NOT_CURRENT}
    m.c.tick()
    assert family_titles(m).count("Appt: Bake sale") == 1 and state(m, key) == "family"


@pytest.mark.parametrize("fails", ["before", "after"])
def test_mine_once_his_site_tap_was_handed_on_says_it_is_on_family(m, fails, monkeypatch):
    """The App stops right after the hand-over: it is on Family by the time he says it. The hand-over itself does:
    nothing went on, so his word leaves it off."""
    key = found(m, what="Bake sale")
    card_out(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE kind='mail_dates_family'",
                   (iso(m.ledger.now()), 2 ** 52 + 5))
        db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
    monkeypatch.setattr(site_guard, "why_button", lambda *a: "")
    monkeypatch.setattr(site_guard, "before", lambda *a: "")
    monkeypatch.setattr(site_guard, "gone", lambda *a: "")
    real = m.md.to_family

    def stops(*a):
        if fails == "after":
            real(*a)
        raise OSError("disk full")
    m.md.to_family = stops
    with pytest.raises(OSError):
        m.md._send_to_family()
    m.md.to_family = real
    assert state(m, key) == ("family" if fails == "after" else "to_family")           # its request and its move are one save
    said = he_replies(m, mail_cards(m)[-1], "it's mine")["said"]
    for _ in range(3):
        m.c.tick()
    if fails == "before":
        assert said == LEFT_OFF and not family_titles(m).count("Appt: Bake sale") and state(m, key) == "skipped"
        return
    assert said == "It's already on its way to Family."
    assert family_titles(m).count("Appt: Bake sale") == 1 and state(m, key) == "family" and requests(m) == [1]


def requests(m):
    """How many cards each request for Family made from a mail card had (proposals), oldest first."""
    return [n for (n,) in m.ledger.db.execute("SELECT (SELECT COUNT(*) FROM proposals WHERE job_id=jobs.id) FROM jobs"
                                              " WHERE kind='mail_family' ORDER BY rowid")]


TOO_LONG = "longer than Discord shows in one message"


@pytest.mark.parametrize("how", ["refused", "on its way", "on Family", "failed"])
def test_a_second_tap_hears_what_became_of_the_request_itself(m, monkeypatch, how):
    key = found(m, what="Bake sale")
    m.md.run(paused=False)
    m.md.on_choice(*used(m.ledger, "mail_dates_family", key))
    if how == "refused":
        monkeypatch.setattr(m.c.runner, "_offer_card", too_long)
    m.md._send_to_family()
    if how == "on Family":
        for _ in range(3):
            m.c.tick()
    elif how == "failed":
        m.ledger.db.execute("UPDATE jobs SET state='failed' WHERE kind='mail_family'")
    assert m.md.on_choice("mail_dates_family", key) == {
        "refused": "Left it off Family; nothing was added.", "on its way": "It's already on its way to Family.",
        "on Family": "It was already added to Family.", "failed": "That one's already settled."}[how]
    assert family_titles(m).count("Appt: Bake sale") == (how == "on Family") and len(requests(m)) == 1


def test_a_date_that_can_never_go_on_family_waits_for_a_chat_to_say_so(m, monkeypatch):
    key = found(m, what="Bake sale")
    m.md.run(paused=False)
    m.md.on_choice(*used(m.ledger, "mail_dates_family", key))
    m.md.to_family = lambda *a: True                                # never a request (effects.ParamError)
    chat, m.md.chat_id = m.md.chat_id, None
    m.md._send_to_family()
    assert state(m, key) == "to_family"
    m.md.chat_id = chat
    m.md._send_to_family()
    m.c.outbox.flush()
    assert state(m, key) == "skipped" and "can't go on the Family calendar" in m.seen()[-1]


def too_long(*a, **k):
    raise runner._CardTooLong


@pytest.mark.parametrize("site,long", [(False, False), (True, False), (False, True)])
@pytest.mark.parametrize("restart", [False, True])
def test_one_apply_is_one_request_at_whichever_save_the_app_stopped(m, monkeypatch, restart, site, long):
    """A walk over every save from his Apply until the date is on its way, each cut off right before it and right after.
    The request, its offer and the date's own move are one save: all of it or nothing, and never a second request. With
    its card too `long` for a message, the request, its end and the words for it are that one save."""
    real, walked, rounds, cards = m.ledger.tx, 0, 0, [int(not long)]
    if long:
        monkeypatch.setattr(m.c.runner, "_offer_card", too_long)
    if site:
        for name in ("why_button", "before", "gone"):
            monkeypatch.setattr(site_guard, name, lambda *a: "")
    for stop_at, kept in ((n, after) for n in itertools.count() for after in (False, True)):
        with real() as db:
            for table in ("mail_dates", "choices"):
                db.execute(f"DELETE FROM {table}")
        key, before = found(m, what=f"Bake {'cake pie bun roll tart scone loaf'.split()[stop_at]} sale "
                                    f"{'outside' if kept else 'inside'}"), len(requests(m))
        m.md.run(paused=False)
        m.md.on_choice(*used(m.ledger, "mail_dates_family", key))
        if site:
            with real() as db:
                db.execute("UPDATE choices SET consumed_update_id=? WHERE kind='mail_dates_family'", (2 ** 52 + 5,))
        n = itertools.count()

        @contextmanager
        def stops():
            here = next(n) == stop_at
            with real() as db:
                yield db
                if here and not kept:
                    raise OSError("disk full")
            if here:
                raise OSError("disk full")
        cut = False
        with monkeypatch.context() as mp:
            mp.setattr(m.ledger, "tx", stops)
            try:
                m.md._send_to_family()
            except OSError:
                cut = True
        made = requests(m)[before:]
        on = "skipped" if long else "family"                        # refused: settled in that save
        assert made == (cards if state(m, key) == on else []), (stop_at, kept, made)
        ended = m.ledger.db.execute("SELECT COUNT(*) FROM jobs WHERE kind='mail_family' AND state='no_action'").fetchone()[0]
        told = [t for (t,) in m.ledger.db.execute("SELECT text FROM outbox") if TOO_LONG in t]
        assert ended == len(told) == (len(requests(m)) if long else 0), (stop_at, kept, told)
        if restart:
            m.c.runner.reconcile_after_restart()
        m.md._send_to_family()
        assert requests(m)[before:] == cards and state(m, key) == on, (stop_at, kept)
        told = [t for (t,) in m.ledger.db.execute("SELECT text FROM outbox")]
        assert not [t for t in told if "Nothing was done" in t or "couldn't finish" in t], told
        walked, rounds = walked + cut, rounds + 1
        if not cut and next(n) <= stop_at:                                     # there is no such save: all are walked
            break
    assert walked >= 2                                                          # before and after the one save, at least
    for _ in range(3):
        m.c.tick()
    assert len([x for x in family_titles(m) if x.startswith("Appt: Bake")]) == (0 if long else rounds)
    assert len([t for (t,) in m.ledger.db.execute("SELECT text FROM outbox") if TOO_LONG in t]) == (rounds if long else 0)


def test_a_date_he_took_back_while_its_card_was_too_long_gets_no_request_and_no_words(m, monkeypatch):
    """His "it's mine" came in after the card was found too long and before that was saved: his word stands."""
    key = found(m, what="Bake sale")
    m.md.run(paused=False)
    m.md.on_choice(*used(m.ledger, "mail_dates_family", key))

    real, long = m.ledger.tx, []

    def tx():
        if long == [True]:
            long.append("said")
            with real() as db:
                db.execute("UPDATE mail_dates SET state='skipped' WHERE key=?", (key,))
        return real()

    def card(*a, **k):
        long.append(True)
        too_long()
    monkeypatch.setattr(m.ledger, "tx", tx)
    monkeypatch.setattr(m.c.runner, "_offer_card", card)
    m.md._send_to_family()
    assert long == [True, "said"] and requests(m) == [] and state(m, key) == "skipped"
    assert not [t for (t,) in m.ledger.db.execute("SELECT text FROM outbox") if TOO_LONG in t]


def test_an_event_he_added_while_a_cut_off_apply_waited_is_seen_and_nothing_is_added(m, tmp_path):
    """Cut off before anything was offered, the date is looked up again: he may have put it on Family himself."""
    key = found(m)
    card_out(m)
    m.md.on_choice(*used(m.ledger, "mail_dates_family", key))
    real, m.c.runner._offer_card = m.c.runner._offer_card, lambda *a, **k: (_ for _ in ()).throw(OSError("disk full"))
    with pytest.raises(OSError):
        m.md._send_to_family()
    m.c.runner._offer_card = real
    his_name(tmp_path)
    his_family_copy(m, title="Dane - Patel telehealth")
    family = family_titles(m)
    for _ in range(3):
        m.c.tick()
    assert family_titles(m) == family and state(m, key) == "known" and requests(m) == []


# -- 4. checked again when it's applied ----------------------------------------------------------------

def test_add_it_on_a_card_whose_event_is_now_on_his_calendars_adds_nothing(m):
    key = found(m)
    cid = card_out(m)
    his_gmail_event(m)                                  # he put it there himself, after the card
    his_family_copy(m)
    before = everything(m)
    out = he_replies(m, cid, "add it")
    assert out["status"] == "not a change"
    assert out["said"] == f"Already on your calendar: {WHAT} on your Gmail calendar, Thu Nov 19 at 8:00 AM. " \
                          "Nothing was added."
    assert everything(m) == before
    m.c.outbox.flush()
    assert cid in m.link.edits and "Apply" not in labels_on(m, cid)       # its buttons are off
    assert state(m, key) == "known"


def test_a_tap_on_apply_after_he_added_it_himself_adds_nothing(m, tmp_path):
    his_name(tmp_path)
    key = found(m)
    card_out(m)
    his_family_copy(m, title="Dane - Patel telehealth")
    family = family_titles(m)
    m.tap("Apply")
    m.c.tick()
    m.c.outbox.flush()
    assert family_titles(m) == family
    assert any(t.startswith("Already on your calendar: Dane - Patel telehealth on Family, Thu Nov 19 at 8:00 AM.")
               for t in m.seen())
    assert state(m, key) == "known"


def test_a_tap_on_apply_with_nothing_there_still_adds_it_to_family(m):
    found(m, what="Bake sale", cal=mail_dates.UNCLEAR)
    card_out(m)
    m.tap("Apply")
    m.c.tick()
    assert "Appt: Bake sale" in family_titles(m)


@pytest.mark.parametrize("said", ["Apply", "add it", "Yes", "put it on Family.", "Add it to Family please"])
def test_a_plain_yes_in_words_adds_it_once(m, said):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    out = he_replies(m, cid, said, change=FROM_THE_MAIL)
    assert out["status"] == "ok" and "on the Family calendar now" in out["said"]
    m.c.tick()
    assert family_titles(m).count("Appt: Bake sale") == 1
    assert not any("Patel" in t for t in family_titles(m))                # Cain's change is never applied
    m.c.outbox.flush()
    assert "Apply" not in labels_on(m, cid) and state(m, key) == "family"


# -- 5. a live card goes stale ----------------------------------------------------------------------------

def test_a_live_card_loses_its_buttons_when_the_event_turns_up(m):
    key = found(m)
    cid = card_out(m)
    his_gmail_event(m)
    m.md._stale_at = None                               # the next check is due
    m.c.tick()
    m.c.outbox.flush()
    assert cid in m.link.edits and "Apply" not in labels_on(m, cid)
    assert m.seen()[-1].startswith(f"Already on your calendar: {WHAT} on your Gmail calendar")
    assert state(m, key) == "known"
    m.md._stale_at = None
    m.c.tick()
    m.c.outbox.flush()
    assert sum(t.startswith("Already on your calendar") for t in m.seen()) == 1     # said once


def test_the_stale_check_leaves_a_card_it_cant_check(m):
    key = found(m)
    cid = card_out(m)
    his_gmail_event(m)
    m.client.items_between = lambda *a, **k: None
    m.md._stale_at = None
    m.c.tick()
    m.c.outbox.flush()
    assert state(m, key) == "ask" and live(m, cid)


# -- 6. no guessing whose ---------------------------------------------------------------------------------

def test_a_card_never_guesses_whose_it_is(m):
    found(m)
    text = m.link.cards[card_out(m)]["text"]
    assert "The email doesn't say whose it is." in text
    assert "school" not in text and "coach" not in text and "may be" not in text


# -- 7. "it's mine" is his Leave it, never a write ----------------------------------------------------------

@pytest.mark.parametrize("said", ["It's for me", "that's mine", "Mine", "it\u2019s for me", "THIS IS FOR ME!",
                                  "That's my appointment.", "my own", "it's mine"])
def test_its_mine_leaves_it_off_family_and_writes_nothing(m, said):
    key = found(m)
    cid = card_out(m)
    before = everything(m)
    out = he_replies(m, cid, said, change=FROM_THE_MAIL)           # whatever Cain built from it
    assert out == {"status": "not a change", "said": LEFT_OFF}
    m.c.tick()
    m.c.tick()
    assert everything(m) == before
    m.c.outbox.flush()
    assert cid in m.link.edits and "Apply" not in labels_on(m, cid) and state(m, key) == "skipped"


def test_its_mine_on_a_card_whose_event_is_already_there_is_still_only_left_off(m):
    key = found(m)
    cid = card_out(m)
    his_gmail_event(m)
    before = everything(m)
    assert he_replies(m, cid, "It's for me")["said"] == LEFT_OFF
    assert everything(m) == before and state(m, key) == "skipped"


@pytest.mark.parametrize("said", ["Is this for me?", "It's my daughter's appointment", "that's my son's recital",
                                  "Don't add this for me", "can you add this to Family for me", "not mine",
                                  "what is this?", "yes?", "no", "don't apply"])
def test_any_other_reply_changes_nothing(m, said):
    key = found(m)
    cid = card_out(m)
    before = everything(m)
    out = he_replies(m, cid, said, change=FROM_THE_MAIL)
    assert out == {"status": "not a change", "said": CLARIFY}
    m.c.tick()
    m.c.tick()
    m.c.outbox.flush()
    assert everything(m) == before and state(m, key) == "ask" and live(m, cid)


def test_words_on_something_else_go_on_as_before(m):
    found(m)
    cid = card_out(m)
    assert m.md.on_words(cid + 1000, "It's for me") is None             # not one of its cards


def test_the_words_for_his_own_and_for_yes():
    for yes in ("It's for me", "it's mine", "That's mine", "mine", "it's my appointment", "That\u2019s for me.",
                "my own", "this is for me!"):
        assert says_mine(yes) and not says_apply(yes), yes
    for no in ("Apply", "add it to family", "It's not for me", "that isn't mine", "it's for the kids", "for me",
               "This is my appointment?", "it's my daughter's appointment", "not mine", "mine?"):
        assert not says_mine(no), no
    for yes in ("Apply", "add it", "Yes", "yes, add it", "Put it on Family!", "add it to the family calendar please"):
        assert says_apply(yes), yes
    for no in ("yes?", "don't add it", "not yet", "add it for me", "can you add this to Family for me", "apply?"):
        assert not says_apply(no), no


# -- 8. one decision wins -----------------------------------------------------------------------------------

def test_a_tap_during_the_stale_check_wins_and_the_check_does_nothing(m):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    his_gmail_event(m, title="Bake sale")
    real = m.md._on_calendars
    tapped = []

    def slow(row):                                     # his tap lands while the stale check reads
        if not tapped:
            tapped.append(1)
            m.md._on_calendars = lambda r: False       # his tap's own read: nothing there yet
            assert m.md.on_choice(*used(m.ledger, "mail_dates_family", key)).startswith("Putting")
            m.md._on_calendars = slow
        return real(row)

    m.md._on_calendars = slow
    m.md._stale_at = None
    m.md._stale_cards()
    m.c.outbox.flush()
    assert state(m, key) == "to_family"
    assert not any(t.startswith("Already on your calendar") for t in m.seen())
    assert m.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='mail_date_known'").fetchone()[0] == 0
    assert cid in m.link.edits


def test_a_reply_during_a_tap_wins_and_the_tap_adds_nothing(m):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    real = m.md._on_calendars

    def slow(row):                                     # he replies "it's mine" while the tap reads
        assert m.md.on_words(cid, "It's mine") == ("not a change", LEFT_OFF)
        return real(row)

    m.md._on_calendars = slow
    said = m.md.on_choice("mail_dates_family", key)
    m.md._on_calendars = real
    assert said == "Left it off Family; nothing was added." and state(m, key) == "skipped"
    m.c.tick()
    assert "Appt: Bake sale" not in family_titles(m)


def test_a_second_tap_after_leave_it_reports_it_left(m):
    key = found(m, what="Bake sale")
    card_out(m)
    assert m.md.on_choice("mail_dates_skip", key).startswith("Left it:")
    assert m.md.on_choice("mail_dates_family", key) == "Left it off Family; nothing was added."
    cid = mail_cards(m)[0]
    assert m.md.on_words(cid, "add it") == ("not a change", NOT_CURRENT)
    m.c.tick()
    assert "Appt: Bake sale" not in family_titles(m)


# -- review round 2: words bind to the live card ------------------------------------------------------------

def replaced(m):
    """A card whose Apply couldn't be checked for an hour went back as a new card: (old card, new card, key)."""
    key = found(m, what="Bake sale")
    old = card_out(m)
    with m.ledger.tx() as db:                          # his Apply went through; then the reads failed
        db.execute("UPDATE mail_dates SET state='to_family' WHERE key=?", (key,))
    gmail_down(m)
    m.c.tick()
    m.clock.t += timedelta(minutes=61)
    m.c.tick()
    m.c.outbox.flush()
    gmail_up(m)
    [new] = [cid for cid in mail_cards(m) if cid != old]
    assert state(m, key) == "ask" and live(m, new)
    return old, new, key


def test_a_yes_on_the_old_card_after_a_new_one_went_out_adds_nothing(m):
    old, new, key = replaced(m)
    before = everything(m)
    out = he_replies(m, old, "yes")
    assert out == {"status": "not a change", "said": NOT_CURRENT}
    m.c.tick()
    m.c.outbox.flush()
    assert everything(m) == before and state(m, key) == "ask" and live(m, new)


def test_mine_on_the_old_card_leaves_the_new_card_up(m):
    old, new, key = replaced(m)
    out = he_replies(m, old, "mine")
    assert out == {"status": "not a change", "said": NOT_CURRENT}
    m.c.outbox.flush()
    assert state(m, key) == "ask" and live(m, new)


def test_a_yes_on_an_expired_card_adds_nothing(m):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE choices SET expires_at=? WHERE target=?", (iso(m.ledger.now() - timedelta(minutes=1)), key))
    before = everything(m)
    assert he_replies(m, cid, "add it") == {"status": "not a change", "said": NOT_CURRENT}
    m.c.tick()
    assert everything(m) == before and state(m, key) == "ask"


# -- review round 2: the ask scan's exemption stays narrow ---------------------------------------------------

@pytest.mark.parametrize("words", ["I couldn't check your calendars; please check them",
                                   "I couldn't check your calendars. Check them by hand",
                                   "Can't check your calendar?", "Can\u2019t check your calendar?"])
def test_the_ask_scan_still_flags_a_check_ask_beside_its_own_couldnt(words):
    from conftest import asks_in
    assert asks_in(words), words


@pytest.mark.parametrize("words", [UNCHECKED, UNCHECKED.replace("'", "\u2019"),
                                   "I can\u2019t check your calendars now, so nothing was added yet."])
def test_the_ask_scan_lets_its_own_couldnt_check_stand(words):
    from conftest import asks_in
    assert asks_in(words) == [], words


# -- the Busy (family) block still follows a Family event added any other way -----------------------------

def test_a_family_event_added_another_way_still_gets_its_busy_block():
    start = datetime(2026, 11, 19, 8, tzinfo=NY)
    occ = ical.Occurrence(start, start + timedelta(hours=1), False, "Appt: Session with Dr. Patel",
                          "Family", False, "added-another-way", "", (), "", "")
    wants = family_gmail.plan([caldav.Item(occ, "h", "e")], (), (family_rules.Rule("Patel", "me"),))
    assert [w.title for w in wants.values()] == ["Busy (family)"]


def test_a_date_that_can_never_be_a_family_change_says_nothing_was_added(m, monkeypatch):
    """His Apply was answered "Putting ... now": when the change itself is turned down as no change at all, he hears it."""
    key = found(m, what="Bake sale")
    card_out(m)

    def no(self, params):
        raise effects.ParamError("a change has the wrong shape")
    monkeypatch.setattr(type(effects.REGISTRY[effects.CALENDAR_CHANGE]), "validate", no)
    before = len(m.seen())
    m.tap("Apply")
    for _ in range(3):
        m.c.tick()
        m.c.outbox.flush()
    assert sum("can't go on the Family calendar as the email has it, so nothing was added." in x for x in m.seen()[before:]) == 1, (m.seen()[before:], state(m, key))
    assert state(m, key) == "skipped" and not family_titles(m).count("Appt: Bake sale")


def test_a_card_too_long_with_no_request_yet_is_refused_in_words_never_split(m, monkeypatch):
    """Splitting needs the request's id: with two different changes and no request made yet, it's refused in words."""
    monkeypatch.setattr(runner.Runner, "_offer_card", too_long)
    changes = [{"calendar": "family", "op": "add", "title": t, "dates": "", "start": "2026-11-13", "end": "2026-11-13",
                "days": "", "until": "", "location": "", "kind": "", "every": ""} for t in ("Bake sale", "Book fair")]
    d = effects.REGISTRY[effects.CALENDAR_CHANGE]

    def made(db, to="family"):
        return m.ledger.job(m.ledger.made_job(OWNER, "From his mail", kind="mail_family", db=db))
    m.c.runner._offer(None, d, d.validate({"changes": changes}), {"source": "mail", "tapped": True}, [], None,
                      may_split=set(), made=made)
    m.c.outbox.flush()
    assert TOO_LONG in m.seen()[-1]
