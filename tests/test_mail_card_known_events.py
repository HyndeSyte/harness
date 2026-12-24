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
from zoneinfo import ZoneInfo

import pytest

import json

from harness import calendar_change, caldav, family_gmail, family_rules, google_cal, ical, mail_dates
from harness.handover import Handover
from harness.ledger import iso
from harness.mail_dates import (CANT_COMPARE, CLARIFY, DUE, LEFT_OFF, NEWER_CARD, NO_APPLY, NO_LEAVE, NOT_CURRENT,
                                UNCHECKED, MailDates, says_apply, says_mine)
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor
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


def test_a_date_he_taps_onto_family_is_known_as_from_his_mail(m):
    """So its block on Gmail shows no name (sync_engine.plan_now)."""
    found(m)
    before = set(m.icloud.events)
    card_out(m)
    m.tap("Apply")
    m.c.tick()
    [path] = set(m.icloud.events) - before
    assert calendar_change.mail_uids(m.ledger) == {path.rsplit("/", 1)[1].removesuffix(".ics")}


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


@pytest.mark.parametrize("day, state_after", [(19, "known"), (20, "ask")])
def test_an_all_day_family_item_given_in_utc_counts_on_its_day_in_the_calendars_zone(m, day, state_after):
    m.md.tz = "Europe/Berlin"                          # east of UTC: its midnight is the day before in UTC
    start = datetime(2026, 11, day - 1, 23, tzinfo=timezone.utc)
    occ = ical.Occurrence(start, start + timedelta(days=1), True, "Soccer game", "Family", False, "soccer")
    m.client.items_between = lambda *a, **k: caldav.Read([caldav.Item(occ, "h", "e")], 0)
    key = found(m, what="Soccer game", hour="")
    m.c.tick()
    assert state(m, key) == state_after


@pytest.mark.parametrize("start, state_after", [
    (datetime(2026, 11, 19, tzinfo=timezone.utc), "known"),           # midnight UTC: its UTC date
    (datetime(2026, 11, 19, 8, tzinfo=timezone.utc), "known"),        # his midnight, written in UTC
    (datetime(2026, 11, 19, tzinfo=ZoneInfo("Europe/Berlin")), "known"),  # midnight Berlin: its own date
    (datetime(2026, 11, 20, tzinfo=timezone.utc), "ask")])
def test_an_all_day_family_item_west_of_utc_counts_on_the_day_it_names(m, start, state_after):
    m.md.tz = "America/Los_Angeles"
    occ = ical.Occurrence(start, start + timedelta(days=1), True, "Soccer game", "Family", False, "soccer")
    m.client.items_between = lambda *a, **k: caldav.Read([caldav.Item(occ, "h", "e")], 0)
    key = found(m, what="Soccer game", hour="")
    m.c.tick()
    assert state(m, key) == state_after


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


def let_go(m, key):
    m.clock.t += timedelta(days=30)                    # its day has passed


def not_an_event(m, key):
    with m.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET what='No class' WHERE key=?", (key,))


def already_there(m, key):
    gmail_up(m)
    his_gmail_event(m)


def new_rules(m, key):
    m.ledger.set_meta("mail_rules", "0")
    m.md._rules()


@pytest.mark.parametrize("leaves", [let_go, not_an_event, already_there, new_rules])
def test_a_date_that_leaves_the_found_list_takes_its_due_time_with_it(m, leaves):
    key = found(m)
    gmail_down(m)
    m.c.tick()
    assert m.ledger.get_meta(DUE + key)
    leaves(m, key)
    m.md._ask_calendar()
    assert m.ledger.db.execute("SELECT COUNT(*) FROM mail_dates WHERE state='found'").fetchone()[0] == 0
    assert not m.ledger.get_meta(DUE + key)


def test_a_date_found_again_under_new_rules_waits_its_own_hour(m):
    key = found(m)
    gmail_down(m)
    m.c.tick()
    m.clock.t += timedelta(minutes=30)
    new_rules(m, key)
    m.clock.t += timedelta(hours=2)
    found(m)                                           # the same mail read again
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "found"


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


def test_his_apply_in_words_asks_google_again(m, monkeypatch):
    """Google said no a moment ago and says yes now: he isn't told his calendar can't be read."""
    key = found(m)
    cid = card_out(m)
    gmail_down(m)
    asked = []
    monkeypatch.setattr(m.gmail, "ask_again", lambda *a: asked.append(1) or gmail_up(m))
    assert he_replies(m, cid, "Add it")["status"] == "ok" and asked and state(m, key) != "ask"


def test_a_tap_asks_google_again_whatever_the_button(m, monkeypatch):
    found(m)
    card_out(m)
    asked = []
    monkeypatch.setattr(m.gmail, "ask_again", lambda *a: asked.append(1))
    m.tap("Leave it")
    assert asked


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


def test_a_posted_card_is_found_by_its_message_in_his_chat(m):
    # The guard that keeps Cain's change off a card reply rests on this match: the card goes out through the real
    # path (_post_card, the outbox, the link, the bind), and nothing here writes the row by hand.
    key = found(m)
    cid = card_out(m)
    rows = m.ledger.db.execute("SELECT chat_id, message_id, typeof(chat_id) AS t FROM choices WHERE target=?",
                               (key,)).fetchall()
    assert [(r["chat_id"], r["message_id"], r["t"]) for r in rows] == [(int(OWNER), cid, "integer")] * 2
    assert m.md.card_row(cid)["key"] == key
    m.md.on_choice("mail_dates_skip", key)
    assert m.md.card_row(cid)["key"] == key            # settled, it's still that date's card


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
            assert m.md.on_choice("mail_dates_family", key).startswith("Putting")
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
    assert m.md.on_choice("mail_dates_family", key) == "That one's already settled."
    cid = mail_cards(m)[0]
    said = f"{NOT_CURRENT} Left it off Family; nothing was added."
    assert m.md.on_words(cid, "add it") == ("not a change", said)
    m.c.tick()
    assert "Appt: Bake sale" not in family_titles(m)


@pytest.mark.parametrize("stands, outcome", [
    ("known", "It's already on your calendar, so nothing was added."),
    ("skipped", "Left it off Family; nothing was added."),
    ("to_family", "It's going on Family now."),
    ("family", "It's already on Family."),
])
@pytest.mark.parametrize("said", ["mine", "add it"])
def test_an_answer_to_a_settled_card_names_what_became_of_the_date(m, stands, outcome, said):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    with m.ledger.tx() as db:
        db.execute("UPDATE mail_dates SET state=? WHERE key=?", (stands, key))
        m.md._retire_card(key, db)
    before = everything(m)
    assert m.md.on_words(cid, said) == ("not a change", f"{NOT_CURRENT} {outcome}")
    assert state(m, key) == stands and everything(m) == before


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
    assert out == {"status": "not a change", "said": f"{NOT_CURRENT} {NEWER_CARD}"}
    m.c.tick()
    m.c.outbox.flush()
    assert everything(m) == before and state(m, key) == "ask" and live(m, new)


def test_mine_on_the_old_card_leaves_the_new_card_up(m):
    old, new, key = replaced(m)
    out = he_replies(m, old, "mine")
    assert out == {"status": "not a change", "said": f"{NOT_CURRENT} {NEWER_CARD}"}
    m.c.outbox.flush()
    assert state(m, key) == "ask" and live(m, new)


def test_a_yes_on_a_live_card_sent_with_no_apply_button_names_no_other_card(m):
    m.md.family_on = lambda: False
    key = found(m, what="Bake sale")
    cid = card_out(m)
    m.md.family_on = lambda: True                      # turned on after the card went out
    before = everything(m)
    assert he_replies(m, cid, "add it") == {"status": "not a change", "said": NO_APPLY}
    m.c.tick()
    assert everything(m) == before and m.md.on_words(cid, "mine") == ("not a change", LEFT_OFF)     # Leave it works


def test_a_yes_on_a_card_with_no_apply_says_so_while_his_calendars_cant_be_read(m):
    m.md.family_on = lambda: False
    key = found(m, what="Bake sale")
    cid = card_out(m)
    m.md.family_on = lambda: True
    gmail_down(m)
    assert m.md.on_words(cid, "add it") == ("not a change", NO_APPLY) and state(m, key) == "ask"


def test_mine_on_a_card_with_no_leave_it_says_so_and_points_at_no_other_card(m):
    key = found(m, what="Bake sale")
    cid = card_out(m)
    with m.ledger.tx() as db:
        db.execute("DELETE FROM choices WHERE target=? AND kind='mail_dates_skip'", (key,))
    assert m.md.on_words(cid, "mine") == ("not a change", NO_LEAVE) and state(m, key) == "ask"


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
                                   "Can't check your calendar?", "Can\u2019t check your calendar?",
                                   "can't check your calendar?", "So you can\u2019t  check your calendar today?",
                                   "I can't check it, so can't\ncheck your calendar?"])
def test_the_ask_scan_still_flags_a_check_ask_beside_its_own_couldnt(words):
    from conftest import asks_in
    assert asks_in(words), words


@pytest.mark.parametrize("words", [UNCHECKED, UNCHECKED.replace("'", "\u2019"),
                                   "I can\u2019t check your calendars now, so nothing was added yet.",
                                   "I couldn't  check your calendars.", "I couldn't\ncheck your calendars.",
                                   "I CAN'T check your calendars now. Is that all right?"])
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
