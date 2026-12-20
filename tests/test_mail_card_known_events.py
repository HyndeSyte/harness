"""0.28.10: a Family card from his mail never proposes what's already on his calendars, and never guesses whose.

The case: the mail reader found "Appt: Session with Dr. X (telehealth)", Thu 8:00 to 9:00, and its card asked
whether it went on Family, guessing the sender "may be the kids' school or a coach". Two days later he put the
appointment on his Gmail calendar himself, with his own Family copy ("Dane - X session"). The card stayed live,
and four days after that he replied to it in words, "It's for me": a second Family event titled from the mail was
added, with its "Busy (family)" block. These replay it through Cain's handover against fake calendars. All names
are invented.
"""
from datetime import date, datetime, timedelta, timezone

import pytest

from harness import caldav, family_gmail, family_rules, ical, mail_dates
from harness.ledger import iso
from harness.mail_dates import MailDates, says_mine, short_title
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


def his_gmail_event(m, title=WHAT, start=None, uid="his-session"):
    start = start or at(8)
    m.gmail.events[uid] = {"id": uid, "iCalUID": f"{uid}@google.com", "etag": '"7"', "status": "confirmed",
                           "summary": title, "organizer": {"email": GMAIL, "self": True},
                           "start": {"dateTime": start.isoformat(), "timeZone": TZ},
                           "end": {"dateTime": (start + timedelta(hours=1)).isoformat(), "timeZone": TZ}}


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


def he_replies(m, cid, text):
    m.link.shown_as["777555"] = cid                     # Cain showed the card as this message
    mid = m.he_says(text, message_reference={"message_id": "777555"})
    return m.send(__import__("harness.handover", fromlist=["Handover"]).Handover(paired=OWNER, message=mid))


# -- 1. already there means no card -------------------------------------------------------------------

def test_the_case_already_on_gmail_and_on_family_as_his_copy_sends_no_card(m):
    his_gmail_event(m)
    his_family_copy(m)
    key = found(m)
    m.c.tick()
    m.c.outbox.flush()
    assert mail_cards(m) == [] and state(m, key) == "known"
    assert m.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='mail_date_known'").fetchone()[0] == 1


def test_his_family_copy_alone_within_fifteen_minutes_is_enough(m):
    his_family_copy(m, start=at(8, 15))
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


# -- 2. checked again when it's applied ----------------------------------------------------------------

def test_its_for_me_on_a_card_whose_event_is_now_on_both_calendars_adds_nothing(m):
    key = found(m)
    cid = card_out(m)
    his_gmail_event(m)                                  # he put it there himself, after the card
    his_family_copy(m)
    gmail, family = gmail_titles(m), family_titles(m)
    out = he_replies(m, cid, "It's for me")
    assert out["status"] == "not a change"
    assert out["said"] == f"Already on your calendar: {WHAT} on your Gmail calendar, Thu Nov 19 at 8:00 AM. " \
                          "Nothing was added."
    assert gmail_titles(m) == gmail and family_titles(m) == family
    m.c.outbox.flush()
    assert cid in m.link.edits and "Apply" not in labels_on(m, cid)       # its buttons are off
    assert state(m, key) == "known"


def test_a_tap_on_apply_after_he_added_it_himself_adds_nothing(m):
    key = found(m)
    card_out(m)
    his_family_copy(m)
    family = family_titles(m)
    m.tap("Apply")
    m.c.tick()
    m.c.outbox.flush()
    assert family_titles(m) == family
    assert any(t.startswith("Already on your calendar: Dane - Patel session on Family, Thu Nov 19 at 8:00 AM.")
               for t in m.seen())
    assert state(m, key) == "known"


def test_a_tap_on_apply_with_nothing_there_still_adds_it_to_family(m):
    found(m, what="Bake sale", cal=mail_dates.UNCLEAR)
    card_out(m)
    m.tap("Apply")
    m.c.tick()
    assert "Appt: Bake sale" in family_titles(m)


# -- 3. a live card goes stale ----------------------------------------------------------------------------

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


# -- 4. no guessing whose ---------------------------------------------------------------------------------

def test_a_card_never_guesses_whose_it_is(m):
    found(m)
    text = m.link.cards[card_out(m)]["text"]
    assert "The email doesn't say whose it is." in text
    assert "school" not in text and "coach" not in text and "may be" not in text


# -- 5. "it's mine" is not Apply for Family ---------------------------------------------------------------

@pytest.mark.parametrize("said", ["It's for me", "that's mine", "Mine", "it\u2019s for me"])
def test_its_mine_makes_his_own_appointment_and_never_a_family_event_titled_from_the_mail(m, said):
    key = found(m)
    cid = card_out(m)
    out = he_replies(m, cid, said)
    assert out["status"] not in ("refused", "error", "not a change"), out
    assert WHAT in gmail_titles(m)
    e = next(e for e in m.gmail.events.values() if e.get("summary") == WHAT)
    assert datetime.fromisoformat(e["start"]["dateTime"]) == at(8)
    family = family_titles(m)
    assert "Dane - Session with Dr. Patel" in family
    assert not any("Appt" in t or t == WHAT for t in family)
    m.c.outbox.flush()
    assert "Apply" not in labels_on(m, cid) and state(m, key) == "his"


def test_other_words_on_the_card_go_on_as_before(m):
    found(m)
    cid = card_out(m)
    assert m.md.on_words(cid, "what is this?") is None
    assert m.md.on_words(cid + 1000, "It's for me") is None             # not one of its cards


def test_the_words_for_his_own():
    for yes in ("It's for me", "it's mine", "That's mine", "mine", "This is my appointment", "for me"):
        assert says_mine(yes), yes
    for no in ("Apply", "add it to family", "It's not for me", "that isn't mine", "it's for the kids"):
        assert not says_mine(no), no
    assert short_title(WHAT) == "Session with Dr. Patel"


# -- the Busy (family) block still follows a Family event added any other way -----------------------------

def test_a_family_event_added_another_way_still_gets_its_busy_block():
    start = datetime(2026, 11, 19, 8, tzinfo=NY)
    occ = ical.Occurrence(start, start + timedelta(hours=1), False, "Appt: Session with Dr. Patel",
                          "Family", False, "added-another-way", "", (), "", "")
    wants = family_gmail.plan([caldav.Item(occ, "h", "e")], (), (family_rules.Rule("Patel", "me"),))
    assert [w.title for w in wants.values()] == ["Busy (family)"]
