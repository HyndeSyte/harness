"""0.29.18: a return deadline found in his mail goes on the Family calendar by itself, not his Gmail calendar.

His words: new return deadlines from his mail go on the Family calendar from now on. The whole road runs here, as in
test_school_dates.py: raw emails over a fake IMAP, a fake iCloud and a fake Google, the model's reading a table by
subject. All items and addresses are invented; the stores' domains are real ones, since only a known store's order mail
counts (STORE_SENDERS). Today is Wed Oct 21, 2026, 9 AM."""
import json

import pytest

from harness import caldav, mail_dates
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import family, get, item, options, raw, s, tap, tick, told  # noqa: F401

SHOP = "orders@walmart.com"
AMAZON = "returns@amazon.com"
RETURN = item("Walmart return window: Lamp", "2026-11-20", kind="window_closes", school=False)
DROP_OFF = item("Amazon return drop-off: Desk lamp", "2026-11-25", kind="window_closes", school=False)
ON_FAMILY = ["20261120 Last day: Walmart return window: Lamp"]


# v2: a store's order mail shows its order number in its own text: a return window goes on Family only with that.
ORDER_TEXT = "Thanks for your order.\nOrder number: 200-5551234-0001\nItems in your order: Lamp"


def order(s, subject, *items, frm=SHOP, text=ORDER_TEXT):
    # A day to come at the top of its text (above a sign-off), or the mail gate keeps it on the Pi (main's 0.29.17).
    get(s, subject, f"The date to keep: Nov 20, 2026.\n\n{text}", *items, frm=frm, name="Shop", hello="")


def rows(s):
    return {r["what"]: (r["cal"], r["state"]) for r in s.ledger.db.execute("SELECT what, cal, state FROM mail_dates")}


def test_a_return_window_from_an_order_lands_on_family_with_its_receipt_and_undo(s):
    order(s, "Your Walmart order", RETURN)
    assert family(s) == ON_FAMILY and s.google.live() == {}      # nothing on Gmail
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>\nFri Nov 20: Last day: Walmart return window: Lamp")
    assert "Gmail" not in text and buttons == ["Undo these"]
    [(_, ics)] = s.icloud.events.values()
    assert "TRANSP:TRANSPARENT" in ics and "VALARM" not in ics and "DTSTART;VALUE=DATE:20261120" in ics
    assert "UID:hm-" in ics                                        # ours, as school_dates writes its own
    assert rows(s) == {"Walmart return window: Lamp": (mail_dates.FAMILY_AUTO, "live")}


def test_a_drop_off_window_goes_on_family_by_its_own_title_never_by_its_subject(s):
    order(s, "Your return drop-off code", item("Drop-off window", "2026-11-24", kind="window_closes", school=False), frm=AMAZON)
    assert family(s) == [] and s.google.titles() == ["Last day: Drop-off window"]       # the cut: no subject fallback
    order(s, "Your Amazon order", DROP_OFF, frm=AMAZON)
    assert family(s) == ["20261125 Last day: Amazon return drop-off: Desk lamp"]


def test_an_ordinary_delivery_date_and_a_renewal_still_land_on_gmail(s):
    order(s, "Your Walmart order has shipped",
          item("Walmart delivery: Lamp", "2026-11-12", kind="event", school=False))
    order(s, "Your streaming plan renews soon",
          item("Streaming plan", "2026-11-30", kind="renewal", school=False), frm="billing@stream.example")
    assert family(s) == []
    assert s.google.titles() == ["On: Walmart delivery: Lamp", "Renews: Streaming plan"]
    assert all("on your Gmail calendar" in text for text, _ in told(s))


def test_undo_takes_the_family_entry_off(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    assert tap(s, "Undo these").startswith("Taking those off")
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone"


def test_undo_leaves_one_he_changed(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    path = next(iter(s.icloud.events))
    s.icloud.human_edit(path, "END:VEVENT", "DESCRIPTION:Receipt in the drawer\r\nEND:VEVENT")
    tap(s, "Undo these")
    assert family(s) == ON_FAMILY and rows(s)["Walmart return window: Lamp"][1] == "hands_off"


def test_a_return_date_already_on_family_is_not_added_twice(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    order(s, "Your Walmart return window closes soon", RETURN)    # a second mail says it again
    assert family(s) == ON_FAMILY and told(s) == []


def test_one_he_put_on_family_himself_gets_nothing_new(s):
    s.icloud.seed(FAMILY_PATH + "his.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "BEGIN:VEVENT", "UID:his", "DTSTAMP:20261001T120000Z",
        "DTSTART;VALUE=DATE:20261120", "DTEND;VALUE=DATE:20261121", "SUMMARY:Return the lamp", "END:VEVENT",
        "END:VCALENDAR", ""]))
    order(s, "Your Walmart order", RETURN)
    assert family(s) == ["20261120 Return the lamp"] and s.google.live() == {} and told(s) == []


def test_one_already_on_gmail_gets_nothing_new(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Lamp return", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    order(s, "Your Walmart order", RETURN)
    assert family(s) == [] and told(s) == []


def test_with_mail_dates_off_nothing_is_written(s):
    s.md.writes_on = lambda: False
    order(s, "Your Walmart order", RETURN)
    assert family(s) == [] and s.google.live() == {}
    assert s.engine.asked == []            # main's change: with the option off, no mail is read at all


def test_without_family_writes_it_takes_the_old_route_to_gmail(s):
    s.md.family_on = lambda: False                                 # calendar_changes off
    order(s, "Your Walmart order", RETURN)
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on your Gmail calendar:</b>\nFri Nov 20: Last day: Walmart return")
    assert buttons == ["Undo these"]
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.GMAIL_CAL, "live")
    s.md.family_on = lambda: True
    tick(s, minutes=2)
    assert family(s) == [] and len(s.google.live()) == 1           # nothing moves, nothing is added


def test_kids_mail_about_a_return_keeps_its_family_card():
    sent = mail_dates.datetime(2026, 10, 20)
    f = mail_dates.Found("Permission slip return", mail_dates.date(2026, 11, 2), "window_closes")
    school = mail_dates.Message(1, "<1@x>", "Maple <office@maple.example>", "Return your school form", sent)
    hint = mail_dates.Message(2, "<2@x>", "Maple School <office@maple.example>", "Return your form", sent)
    assert mail_dates.calendar_for(f, school) == mail_dates.FAMILY_CAL      # its card, as before
    assert mail_dates.calendar_for(f, hint) == mail_dates.UNCLEAR           # Family or nothing, as before


def test_only_a_return_window_is_a_return():
    assert mail_dates.is_return("window_closes", "Your order", "Walmart return window: Lamp")
    assert not mail_dates.is_return("window_closes", "Refund request received", "Last day")    # the cut: no subject
    assert not mail_dates.is_return("window_closes", "Refund request received", "Last day", alone=False)
    assert mail_dates.is_return("window_closes", "Your order", "Last day to return")
    assert not mail_dates.is_return("window_closes", "Your order", "Last day to return", alone=False)
    assert not mail_dates.is_return("window_closes", "Your order", "Walmart return: Lamp")    # no plain shape
    assert not mail_dates.is_return("window_closes", "Refund request received", "Lamp")    # not generic
    assert not mail_dates.is_return("deadline", "Your return", "Ship it back")
    assert not mail_dates.is_return("window_closes", "Your order", "Amazon price match: PC parts")


def test_one_mail_with_both_is_told_in_one_message_with_one_undo(s):
    order(s, "Your Walmart order", RETURN,
          item("Walmart delivery: Rug", "2026-11-12", kind="event", school=False))
    assert family(s) == ON_FAMILY and s.google.titles() == ["On: Walmart delivery: Rug"]
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on your Gmail calendar:</b>\nThu Nov 12: On: Walmart delivery: Rug\n"
                           "<b>On the Family calendar:</b>\nFri Nov 20: Last day: Walmart return window: Lamp")
    assert buttons == ["Undo these"]
    tap(s, "Undo these")
    assert family(s) == [] and s.google.live() == {}


def waiting(s, what):
    key = s.ledger.db.execute("SELECT key FROM mail_dates WHERE what=?", (what,)).fetchone()[0]
    return json.loads(s.ledger.get_meta(mail_dates.WAITING + key) or "{}")


def path_of(s, word):
    return next(p for p, (_, ics) in s.icloud.events.items() if word in ics)


# -- review fixes ------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("subject, what", [
    ("Your 2026 tax return", "Tax return filing"),
    ("Your Lisbon booking", "Return flight check-in"),
    ("Important: back to the office", "Return to office: enrollment closes"),
    ("Your hotel reservation", "Hotel non-refundable booking offer"),
    ("Returns and refunds", "Amazon price match: PC parts"),
])
def test_only_a_real_return_deadline_goes_to_family(s, subject, what):
    order(s, subject, item(what, "2026-11-20", kind="window_closes", school=False))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]
    assert rows(s)[what] == ("", "live")


def test_an_email_with_a_return_and_another_window_sends_only_the_return(s):
    order(s, "Your Walmart order", RETURN,
          item("Walmart rebate claim", "2026-11-22", kind="window_closes", school=False))
    assert family(s) == ON_FAMILY and s.google.titles() == ["Last day: Walmart rebate claim"]
    order(s, "Returns and refunds", item("Return window", "2026-11-26", kind="window_closes", school=False),
          item("Refund window", "2026-11-27", kind="window_closes", school=False))
    assert family(s) == ON_FAMILY                                   # a generic title only when it's the only one


def moved(day):
    return item("Walmart return window: Lamp", day, kind="window_closes", school=False, moved=True)


def test_a_moved_return_on_gmail_asks_and_moves_it_there(s):
    s.md.family_on = lambda: False
    order(s, "Your Walmart order", RETURN)                          # before: on his Gmail
    told(s)
    s.md.family_on = lambda: True
    order(s, "Your Walmart return window changed", moved("2026-11-27"))
    [(text, buttons)] = told(s)
    assert "Apply moves it on your Gmail calendar now" in text and buttons == ["Apply", "Leave it"]
    assert family(s) == [] and len(s.google.live()) == 1            # nothing added
    tap(s, "Apply")
    assert family(s) == [] and [e["start"]["date"] for e in s.google.live().values()] == ["2026-11-27"]


def reschedule_off_family(s, before):
    """The cut: a reschedule is never written to Family by itself, nor matched against an entry there. Family is
    left as it was, no message says Family still shows the old date, and the new date takes the Gmail route."""
    assert s.icloud.events == before
    assert all("still shows" not in text for text, _ in told(s))
    assert s.google.titles() == ["Last day: Walmart return window: Lamp"]
    assert sorted(r[:] for r in s.ledger.db.execute("SELECT cal, state FROM mail_dates")) == \
        [("", "live"), (mail_dates.FAMILY_AUTO, "live")]


def test_a_moved_return_on_family_is_never_written_to_family_by_itself(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    before = dict(s.icloud.events)
    order(s, "Your Walmart return window changed", moved("2026-11-27"))
    reschedule_off_family(s, before)
    tick(s, minutes=2)
    tick(s, hours=1)
    assert s.icloud.events == before and len(s.google.live()) == 1


def test_a_moved_return_on_family_with_family_down_is_never_written_to_family(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    before = dict(s.icloud.events)
    s.icloud.down = True
    order(s, "Your Walmart return window changed", moved("2026-11-27"))
    s.icloud.down = False
    tick(s, minutes=2)
    reschedule_off_family(s, before)


def test_a_moved_return_whose_family_entry_he_edited_is_never_written_to_family(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    s.icloud.human_edit(next(iter(s.icloud.events)), "END:VEVENT", "DESCRIPTION:Receipt in the drawer\r\nEND:VEVENT")
    before = dict(s.icloud.events)
    order(s, "Your Walmart return window changed", moved("2026-11-27"))
    reschedule_off_family(s, before)


def test_a_reschedule_of_another_item_from_the_same_shop_never_names_the_family_one(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    before = dict(s.icloud.events)
    rug = item("Walmart return window: Rug", "2026-11-27", kind="window_closes", school=False, moved=True)
    order(s, "Your Walmart return window changed", rug)
    said = told(s)
    assert all("Lamp" not in text for text, _ in said)
    assert rows(s)["Walmart return window: Rug"][1] != "skipped"
    assert rows(s)["Walmart return window: Rug"][0] != mail_dates.FAMILY_AUTO
    assert s.icloud.events == before and family(s) == ON_FAMILY       # Lamp's Family entry unchanged


@pytest.mark.parametrize("subject, what", [
    ("Your Walmart order", "Refundable fare upgrade offer"),
    ("Your return and your Plus trial", "Walmart Plus free trial"),
    ("Your Walmart order", "Tax refund claim"),
    ("Your Walmart order", "File 2025 federal return"),
    ("Your Walmart order", "Amended return filing"),
    ("Your 2025 tax return", "Return filing window"),
])
def test_without_positive_evidence_of_a_purchase_return_it_goes_to_gmail(s, subject, what):
    order(s, subject, item(what, "2026-11-20", kind="window_closes", school=False))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]
    assert rows(s)[what] == ("", "live")


@pytest.mark.parametrize("what", ["Return to Amazon: headphones", "Return to Target: lamp"])
def test_a_return_to_somewhere_is_no_longer_a_return(s, what):
    order(s, "Your order", item(what, "2026-11-20", kind="window_closes", school=False))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]         # the cut: goes to Gmail as before


@pytest.mark.parametrize("subject, what", [
    ("Your appointment", "Return to clinic: follow-up paperwork"),
    ("Important: back to work", "Return to your office"),
    ("Return to the office", "Return deadline"),
    ("Return trip", "Return window"),
    ("Your settlement: action needed", "Return signed settlement papers"),
    ("Your records request: action needed", "Return medical release form"),
    ("Your Walmart order", "Walmart return: Lamp"),                 # no plain purchase-return shape: accepted narrowing
])
def test_the_cut_keeps_these_off_family(s, subject, what):
    order(s, subject, item(what, "2026-11-20", kind="window_closes", school=False))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]
    assert rows(s)[what] == ("", "live")


@pytest.mark.parametrize("what", ["Walmart return window: Lamp", "Last day to return: Lamp", "Return by: Lamp"])
def test_the_cut_still_sends_these_to_family(s, what):
    order(s, "Your Walmart order", item(what, "2026-11-20", kind="window_closes", school=False))
    assert family(s) == [f"20261120 Last day: {what}"] and s.google.live() == {}


def test_a_put_with_no_answer_is_read_again_and_found(s):
    s.icloud.drop_response_next = True                              # stored, then the answer is lost
    order(s, "Your Walmart order", RETURN)
    assert family(s) == ON_FAMILY
    [(text, _)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>")


def test_a_put_with_no_answer_and_no_read_says_it_may_be_there(s, monkeypatch):
    soon = item("Walmart return window: Lamp", "2026-10-23", kind="window_closes", school=False)

    def lost(href, ics):
        s.icloud.down = True                                        # and then nothing answers
        return caldav.Outcome("unknown")
    monkeypatch.setattr(s.md.family, "put_new", lost)
    order(s, "Your Walmart order", soon)
    [(text, _)] = told(s)
    assert "Fri Oct 23: Last day: Walmart return window: Lamp" in text and "didn't answer" in text
    assert "can't tell yet whether it's on the Family calendar or not" in text and "isn't on any calendar" not in text
    assert waiting(s, "Walmart return window: Lamp")["maybe"] is True


def test_two_emails_with_the_same_return_in_one_pass_write_it_once(s):
    mails = [("Your Walmart order", [item("Rug delivery", "2026-11-20", kind="event", school=False), RETURN]),
             ("Return your lamp soon", [item("Lamp return", "2026-11-20", kind="deadline", school=False)])]
    for subject, items in mails:
        n = len(s.inbox.mail) + 1
        s.inbox.mail[n] = raw(n, subject, "Return by Nov 20, 2026.\n\n" + ORDER_TEXT, SHOP, name="Shop", hello="")      # v2: order evidence in its text
        s.engine.answers[subject] = items
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)
    assert family(s) == ON_FAMILY and s.google.titles() == ["On: Rug delivery"]
    [(text, buttons)] = told(s)
    assert text.count("Lamp") == 1 and buttons == ["Undo these"]


def test_a_write_whose_answer_was_lost_is_told_on_the_next_pass(s):
    s.icloud.status_after_write = 500                               # stored, then the answer is an error
    order(s, "Your Walmart order", RETURN)
    assert family(s) == ON_FAMILY
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>\nFri Nov 20: Last day: Walmart return")
    assert buttons == ["Undo these"] and rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "live")
    tap(s, "Undo these")
    assert family(s) == []


def test_family_reads_failing_wait_then_tell_him_once(s):
    s.icloud.down = True
    order(s, "Your Walmart order", RETURN)
    assert family(s) == [] and s.google.live() == {} and told(s) == []
    assert waiting(s, "Walmart return window: Lamp")["why"] == "The Family calendar can't be read right now"
    tick(s, hours=24)
    [(text, _)] = told(s)
    assert "waiting for the Family calendar" in text and "Fri Nov 20: Last day: Walmart return window: Lamp" in text
    tick(s, hours=2)
    assert told(s) == []                                            # once
    s.icloud.down = False
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == ON_FAMILY
    [(text, _)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>")
    assert waiting(s, "Walmart return window: Lamp") == {}


def test_a_refused_put_close_to_its_day_tells_him_at_once(s, monkeypatch):
    soon = item("Walmart return window: Lamp", "2026-10-23", kind="window_closes", school=False)
    monkeypatch.setattr(s.md.family, "put_new", lambda href, ics: caldav.Outcome("failed", 403))
    order(s, "Your Walmart order", soon)
    [(text, _)] = told(s)
    assert "Fri Oct 23: Last day: Walmart return window: Lamp" in text and "turned the entry down" in text
    assert family(s) == [] and s.google.live() == {}
    monkeypatch.undo()
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == ["20261023 Last day: Walmart return window: Lamp"]
    [(text, _)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>")


def test_undo_waits_while_family_writes_are_off(s):
    order(s, "Your Walmart order", RETURN,
          item("Walmart return window: Rug", "2026-11-21", kind="window_closes", school=False))
    told(s)
    s.md.family_on = lambda: False
    assert "the Family calendar entries come off once they're back on" in tap(s, "Undo these")
    assert len(family(s)) == 2 and {v[1] for v in rows(s).values()} == {"undo"}
    s.icloud.human_edit(path_of(s, "Rug"), "END:VEVENT", "DESCRIPTION:Box in the garage\r\nEND:VEVENT")
    s.md.family_on = lambda: True
    tick(s, minutes=2)
    assert family(s) == ["20261121 Last day: Walmart return window: Rug"]
    assert rows(s)["Walmart return window: Lamp"][1] == "undone" and rows(s)["Walmart return window: Rug"][1] == "hands_off"


def test_undo_of_a_mixed_batch_with_google_down_still_takes_the_family_row_off(s):
    order(s, "Your Walmart order", item("Walmart delivery: Rug", "2026-11-12", kind="event", school=False), RETURN)
    told(s)
    s.google.fail.update(GET=503, DELETE=503)
    tap(s, "Undo these")
    assert family(s) == [] and len(s.google.live()) == 1
    s.google.fail.clear()
    tick(s, minutes=2)
    assert s.google.live() == {}


# -- v2: the purchase-evidence gate and the document refusal list ------------------------------------------------

def window(what, day="2026-11-20"):
    return item(what, day, kind="window_closes", school=False)


def test_a_generic_return_deadline_from_a_clinic_stays_on_gmail(s):
    order(s, "Return to clinic: follow-up paperwork", window("Return deadline"), frm="frontdesk@clinic.example",
          text="Please bring your follow-up paperwork back to the front desk by the date below.")
    assert family(s) == [] and s.google.titles() == ["Last day: Return deadline"]
    assert rows(s)["Return deadline"] == ("", "live")


def test_signed_settlement_papers_stay_on_gmail_even_beside_an_order_number(s):
    what = "Last day to return signed settlement papers"
    order(s, "Your settlement: action needed", window(what), frm="paralegal@firm.example")   # ORDER_TEXT, still no
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]
    assert rows(s)[what] == ("", "live")


@pytest.mark.parametrize("subject, what, text", [
    ("Your appointment", "Return to clinic", "See you at your follow-up."),
    ("Your Denver booking", "Return trip", "Your itinerary is below."),
    ("Your Denver booking", "Return window", "Your itinerary is below."),
    ("Your rental reservation", "Last day to return rental car", ORDER_TEXT),
    ("Your rental order", "Return by: rental skis", ORDER_TEXT),
])
def test_a_clinic_a_trip_and_a_rental_stay_on_gmail(s, subject, what, text):
    order(s, subject, window(what), frm="desk@rentals.example", text=text)
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]


@pytest.mark.parametrize("frm, subject, what, text", [
    (SHOP, "Your Walmart order", "Walmart return window: Lamp", "Order number: 200-5551234-0001"),
    (SHOP, "Your Walmart order", "Last day to return: Lamp", "Thanks!\nOrder # 4471-2290\nQty 1 Lamp"),
    (AMAZON, "Your Amazon.com order", "Return by: Desk lamp", "Order #112-7654321-7654321"),
    (AMAZON, "Your Amazon return", "Amazon return drop-off: Desk lamp", "Items in your order:\nDesk lamp"),
])
def test_a_store_return_email_with_an_order_number_goes_on_family(s, frm, subject, what, text):
    order(s, subject, window(what), frm=frm, text=text)
    assert family(s) == [f"20261120 Last day: {what}"] and s.google.live() == {}
    assert rows(s)[what] == (mail_dates.FAMILY_AUTO, "live")


@pytest.mark.parametrize("frm, subject, text", [
    (SHOP, "Your Walmart order", "Thanks for your order."),                         # no order number at all
    (SHOP, "Your Walmart order #200-5551234-0001", "Thanks for your order."),       # the subject alone never counts
    (SHOP, "Your Walmart order", "Order #: see your account"),                      # an order word with no number
    (SHOP, "Your Walmart order", "See below.\n\n---------- Forwarded message ---------\n" + ORDER_TEXT),  # forwarded
    ("a.friend@gmail.com", "Your Walmart order", ORDER_TEXT),                       # a person at a mail service
    (SHOP, "Re: Your Walmart order", ORDER_TEXT),                                   # a reply
])
def test_the_same_title_with_no_order_evidence_stays_on_gmail(s, frm, subject, text):
    order(s, subject, window("Walmart return window: Lamp"), frm=frm, text=text)
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]
    assert rows(s)["Walmart return window: Lamp"] == ("", "live")


@pytest.mark.parametrize("what", ["Return by: signed agreement", "Return window: application form", "Return by: keys",
                                  "Last day to return library books", "Return by: badge", "Return by: equipment",
                                  "Last day to return: contract documents", "Return deadline: paperwork"])
def test_a_returned_document_or_borrowed_thing_is_never_a_return(what):
    assert not mail_dates.is_return("window_closes", "Your Walmart order", what)


def test_shows_purchase_reads_only_the_emails_own_text():
    def m(text, frm=SHOP, subject="Your order"):
        return mail_dates.Message(1, "<1@x>", f"Shop <{frm}>", subject, None, text=text)
    assert mail_dates.shows_purchase(m("Order number: 200-5551234-0001"))
    assert mail_dates.shows_purchase(m("Items in your order: Lamp"))
    assert not mail_dates.shows_purchase(m("Thanks for your order.", subject="Order #200-5551234-0001"))
    assert not mail_dates.shows_purchase(m("Order number: pending"))
    assert not mail_dates.shows_purchase(m("> Order number: 200-5551234-0001"))
    assert not mail_dates.shows_purchase(m(ORDER_TEXT, frm="someone@outlook.com"))


# -- fix round: the first outside review of pull request 552 ---------------------------------------------------------

STORE = "orders@walmart.com"


@pytest.mark.parametrize("subject, what, text", [
    ("Your textbook rental is due back", "Last day to return: Calculus", ORDER_TEXT),
    ("Your order", "Return deadline", "Order No. 24-1187\nPlease return the signed settlement papers."),
    ("Your order", "Return by: Calculus", ORDER_TEXT + "\nThis rental is due back by the date below."),
])
def test_fix1_refusal_words_in_the_subject_or_the_emails_own_text_keep_it_on_gmail(s, subject, what, text):
    order(s, subject, window(what), frm=STORE, text=text)
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]
    assert rows(s)[what] == ("", "live")


def msg(subject, text, frm=STORE, **kw):
    return mail_dates.Message(1, "<1@x>", f"Shop <{frm}>", subject, None, lines=text, **kw)


@pytest.mark.parametrize("subject, what, text", [
    ("Your signed settlement papers", "Return deadline", "Order No. 24-1187\nPlease see the date below."),
    ("Your textbook rental is due back", "Last day to return: Calculus", ORDER_TEXT),
    ("Your order", "Return deadline", "Order No. 24-1187\nPlease return the signed settlement papers."),
])
def test_fix1_calendar_for_reads_the_subject_and_the_emails_own_text(subject, what, text):
    f = mail_dates.Found(what, mail_dates.date(2026, 11, 20), "window_closes")
    assert mail_dates.calendar_for(f, msg(subject, text)) == ""
    assert mail_dates.calendar_for(f, msg("Your order", "Order # 4471-2290")) == mail_dates.FAMILY_AUTO


def test_fix1_is_return_reads_the_refusal_words_in_the_text_too():
    assert mail_dates.is_return("window_closes", "Your order", "Return by: Lamp", text="Order # 4471-2290")
    assert not mail_dates.is_return("window_closes", "Your order", "Return by: Lamp", text="Sign the agreement.")
    assert not mail_dates.is_return("window_closes", "Your flight", "Return by: Lamp")


@pytest.mark.parametrize("what", [
    "Return by: census questionnaire", "Return by: absentee ballot", "Return by: permission slip",
    "Return by: enrollment packet", "Last day to return: Calculus textbook", "Return by: modem", "Return by: router",
    "Return by: cable box", "Return by: school laptop", "Return by: tablet device", "Return by: team uniform",
    "Last day to return: concert tickets", "Return by: event pass", "Return window: online course",
    "Return by: class kit", "Return by: camp gear", "Return window: tuition deposit", "Return window: booking",
    "Return window: reservation", "Last day to return: hotel robe", "Return by: jury summons",
    "Return by: court exhibit", "Return by: parking permit", "Return by: license plates",
])  # tax and fare were refused already (_VETO): they join the list too
def test_fix2_the_wider_refusal_list(what):
    assert not mail_dates.is_return("window_closes", "Your order", what)
    assert not mail_dates.is_return("window_closes", f"About your {what[11:]}.", "Return by: Lamp")    # round 2: subject


@pytest.mark.parametrize("text", [
    "Court Order No. 24-1187", "Work Order #55123", "Service Order Number: SO-77812", "Job Order ID 4410-22",
    "Protective Order No. 2026-118", "Standing Order #8812", "Restraining order no. 26-0042",
    "Purchase Order No. 4500012345", "PO order # 77120", "Re: your court case\nCourt order number 24-1187",
    "Thanks for your order.\nItems in your order: Lamp\nService order #55123",
])
def test_fix3_an_order_number_must_be_a_stores(text):
    assert not mail_dates.shows_purchase(msg("Your order", text))


def test_fix3_a_stores_order_number_still_counts():
    assert mail_dates.shows_purchase(msg("Your order", "Your order number: 200-5551234-0001"))
    assert mail_dates.shows_purchase(msg("Your order", "Thanks!\nOrder # 4471-2290"))


def test_fix3_a_work_order_with_a_return_date_stays_on_gmail(s):
    order(s, "Your order", window("Return deadline"), frm=STORE, text="Work Order #55123\nSee the date below.")
    assert family(s) == [] and s.google.titles() == ["Last day: Return deadline"]


@pytest.mark.parametrize("frm", [
    "pat@acme-corp.example", "registrar@state-university.example", "me@my-own-name.example", "a.friend@yahoo.co.uk",
    "a.friend@hotmail.co.uk", "a.friend@rocketmail.com", "a.friend@cox.net", "orders@walmart.com.evil.example",
    "orders@notwalmart.com", "orders@small-shop.example",
])
def test_fix4_only_a_known_stores_own_address_counts(s, frm):
    order(s, "Your order", window("Walmart return window: Lamp"), frm=frm)
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]


@pytest.mark.parametrize("frm", ["orders@walmart.com", "auto-confirm@amazon.com", "ship@email.bestbuy.com",
                                 "noreply@oe.target.com", "orders@em.homedepot.com"])
def test_fix4_a_known_store_and_its_mail_subdomains_count(frm):
    assert mail_dates.store_sender(f"Store <{frm}>")
    assert mail_dates.shows_purchase(msg("Your order", ORDER_TEXT, frm=frm))


@pytest.mark.parametrize("subject", ["AW: Your order", "WG: Your order", "SV: Your order", "VS: Your order",
                                     "Antw: Your order", "RV: Your order", "TR: Your order", "[Fwd: Your order]",
                                     "Re[2]: Your order", "[EXT] Re: Your order"])
def test_fix4_a_reply_or_forward_by_its_subject_never_counts(subject):
    assert not mail_dates.shows_purchase(msg(subject, ORDER_TEXT))


@pytest.mark.parametrize("text", [
    ORDER_TEXT + "\n\nBegin forwarded message:\nFrom: Walmart\nSubject: Your order",
    ORDER_TEXT + "\n\nFrom: Pat <pat@acme-corp.example>\nSent: Monday\nTo: you",
])
def test_fix4_a_forward_marker_anywhere_in_its_text_never_counts(text):
    assert not mail_dates.shows_purchase(msg("Your order", text))


def test_fix4_a_reply_by_its_headers_never_counts(s):
    assert not mail_dates.shows_purchase(msg("Your order", ORDER_TEXT, reply=True))
    get(s, "Your order", f"The date to keep: Nov 20, 2026.\n\n{ORDER_TEXT}", window("Walmart return window: Lamp"),
        frm=SHOP, name="Shop", hello="", extra="In-Reply-To: <9@mail.example>\r\n")
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]


@pytest.mark.parametrize("what", ["Refund deadline", "Last day for refund", "Refund window", "Refund request"])
def test_fix5_a_refund_only_generic_title_is_no_return(s, what):
    assert not mail_dates.is_return("window_closes", "Your order", what)
    order(s, "Your order", window(what))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]


def test_fix5_a_generic_title_that_says_return_still_counts():
    assert mail_dates.is_return("window_closes", "Your order", "Return refund window")


def two_mails(s, *mails):
    """Two emails read in one pass."""
    for subject, items in mails:
        n = len(s.inbox.mail) + 1
        s.inbox.mail[n] = raw(n, subject, "Return by Nov 20, 2026.\n\n" + ORDER_TEXT, AMAZON, name="Shop", hello="")
        s.engine.answers[subject] = items
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)


LAMP, SHOES = window("Amazon return window: Lamp"), window("Amazon return window: Shoes")


def test_fix6_two_returns_from_one_store_on_one_day_both_land_on_family(s):
    two_mails(s, ("Your Amazon order", [LAMP]), ("Your other Amazon order", [SHOES]))
    assert family(s) == ["20261120 Last day: Amazon return window: Lamp", "20261120 Last day: Amazon return window: Shoes"]
    said = "\n".join(text for text, _ in told(s))
    assert "Amazon return window: Lamp" in said and "Amazon return window: Shoes" in said
    assert {v[1] for v in rows(s).values()} == {"live"}


def test_fix6_two_returns_from_one_store_on_one_day_both_land_on_gmail_too(s):
    s.md.family_on = lambda: False
    two_mails(s, ("Your Amazon order", [LAMP]), ("Your other Amazon order", [SHOES]))
    assert s.google.titles() == ["Last day: Amazon return window: Lamp", "Last day: Amazon return window: Shoes"]


def test_fix6_one_already_on_family_from_another_day_pass_still_lands(s):
    order(s, "Your Amazon order", LAMP, frm=AMAZON)
    order(s, "Your other Amazon order", SHOES, frm=AMAZON)
    assert len(family(s)) == 2


def test_fix6_two_gmail_dates_of_one_pass_with_a_name_in_common_both_land_as_before(s):
    two_mails(s, ("Your Amazon card statement", [item("Amazon card payment", "2026-11-20", kind="deadline", school=False)]),
              ("Your Amazon delivery", [item("Amazon delivery: Rug", "2026-11-20", kind="event", school=False)]))
    assert s.google.titles() == ["Due: Amazon card payment", "On: Amazon delivery: Rug"]


def test_fix6_the_same_return_named_twice_is_still_one():
    assert mail_dates._same_item("Last day: Walmart return window: Lamp", "Return the lamp")
    assert mail_dates._return_item("Lamp return")[1] == frozenset({"lamp"})


def test_fix7_family_undo_works_without_gmail_or_google(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    s.md.address = lambda: ""                                       # no Gmail address now
    tap(s, "Undo these")
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone"


def test_fix7_family_undo_works_while_google_isnt_configured(s, monkeypatch):
    order(s, "Your Walmart order", RETURN)
    told(s)
    monkeypatch.setattr(s.md.google, "configured", lambda: False)
    tap(s, "Undo these")
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone"


def test_fix7_a_family_undo_that_keeps_failing_tells_him_once_it_is_still_there(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    s.icloud.down = True
    assert tap(s, "Undo these").startswith("Taking those off")
    assert tap(s, "Undo these") == "Still taking those off your calendar."      # not "already off"
    for _ in range(6):
        tick(s, minutes=2)
    said = told(s)
    assert len(said) == 1 and "couldn't take this off the Family calendar" in said[0][0]
    assert "Fri Nov 20: Last day: Walmart return window: Lamp" in said[0][0] and "still there" in said[0][0]
    assert rows(s)["Walmart return window: Lamp"][1] == "live"
    for _ in range(6):
        tick(s, minutes=2)
    assert told(s) == []                                            # once
    s.icloud.down = False
    assert family(s) == ON_FAMILY


def test_fix7_a_refused_family_undo_tells_him_at_once(s, monkeypatch):
    order(s, "Your Walmart order", RETURN)
    told(s)
    monkeypatch.setattr(s.md.family, "remove_at", lambda href, etag: caldav.Outcome("auth", 403))
    tap(s, "Undo these")
    [(text, _)] = told(s)
    assert "turned the change down" in text and "still there" in text
    assert family(s) == ON_FAMILY and rows(s)["Walmart return window: Lamp"][1] == "live"


def lost_then_down(s, monkeypatch):
    """The write lands on Family, its answer is lost, and then Family can't be read."""
    put = s.md.family.put_new

    def lost(href, ics):
        put(href, ics)
        s.icloud.down = True
        return caldav.Outcome("unknown")
    monkeypatch.setattr(s.md.family, "put_new", lost)
    order(s, "Your Walmart order", RETURN)
    assert waiting(s, "Walmart return window: Lamp")["maybe"] is True and s.google.live() == {}
    monkeypatch.undo()


def test_fix8_a_write_that_may_have_landed_is_read_before_the_gmail_route(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.md.family_on = lambda: False                                  # the old route would be his Gmail now
    s.icloud.down = False
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert family(s) == ON_FAMILY and s.google.live() == {}          # never on both
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "live")
    said = [text for text, _ in told(s)]
    assert any(t.startswith("<b>From your mail, on the Family calendar:</b>") for t in said)


def test_fix8_while_family_cant_be_read_nothing_goes_on_gmail(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.md.family_on = lambda: False
    for _ in range(3):
        tick(s, minutes=2)
    assert s.google.live() == {} and rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "found")


def test_fix8_only_once_it_reads_as_empty_does_it_go_on_gmail(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.icloud.events.clear()                                         # it never landed after all
    s.md.family_on = lambda: False
    s.icloud.down = False
    tick(s, minutes=2)
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]


def waited_and_told(s):
    s.icloud.down = True
    order(s, "Your Walmart order", RETURN)
    tick(s, hours=24)
    [(text, _)] = told(s)
    assert "I'll keep trying and tell you when it's on" in text


def test_fix9_a_waiting_date_found_already_on_a_calendar_says_so_once(s):
    waited_and_told(s)
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Lamp return", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    s.icloud.down = False
    tick(s, minutes=2)
    tick(s, minutes=2)
    [(text, buttons)] = told(s)
    assert "Fri Nov 20: Last day: Walmart return window: Lamp" in text and "already on a calendar" in text
    assert buttons == [] and family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "skipped"
    tick(s, minutes=2)
    assert told(s) == []


def test_fix9_a_waiting_date_he_changed_on_family_says_it_was_left(s):
    waited_and_told(s)
    s.icloud.down = False
    key = s.ledger.db.execute("SELECT key FROM mail_dates").fetchone()[0]
    s.icloud.seed(FAMILY_PATH + mail_dates.family_uid(key) + ".ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "BEGIN:VEVENT", f"UID:{mail_dates.family_uid(key)}",
        "DTSTAMP:20261001T120000Z", "DTSTART;VALUE=DATE:20261121", "DTEND;VALUE=DATE:20261122",
        "SUMMARY:Lamp back to Walmart", "END:VEVENT", "END:VCALENDAR", ""]))
    tick(s, minutes=2)
    [(text, _)] = told(s)
    assert "left it as you changed it" in text and rows(s)["Walmart return window: Lamp"][1] == "skipped"


def test_fix9_a_skipped_date_he_was_never_told_about_says_nothing(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Lamp return", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    order(s, "Your Walmart order", RETURN)
    assert told(s) == []


@pytest.mark.parametrize("what", ["Return to clinic by", "Last day to return: clinic sample kit",
                                  "Return by: doctor's referral", "Return by: dentist night guard",
                                  "Return window: appointment"])
def test_fix10_a_clinic_a_doctor_a_dentist_or_an_appointment_is_no_return(what):
    assert not mail_dates.is_return("window_closes", "Your order", what)
    assert not mail_dates.is_return("window_closes", f"Re your {what[10:]}", "Return by: Lamp")       # round 2: subject


# -- round 2: the second outside review of pull request 552 ----------------------------------------------------------

TARGET = "orders@target.com"


def in_one_pass(s, *mails):
    """Emails read in one pass, each (subject, items, sender)."""
    for subject, items, frm in mails:
        n = len(s.inbox.mail) + 1
        s.inbox.mail[n] = raw(n, subject, "Return by Nov 20, 2026.\n\n" + ORDER_TEXT, frm, name="Shop", hello="")
        s.engine.answers[subject] = items
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)


def lands_twice(s, a, b):
    assert family(s) == sorted([f"20261120 Last day: {a}", f"20261120 Last day: {b}"])
    said = "\n".join(text for text, _ in told(s))
    assert render_escape(a) in said and render_escape(b) in said
    assert {v[1] for v in rows(s).values()} == {"live"}


def render_escape(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


@pytest.mark.parametrize("a, fa, b, fb", [
    ("Amazon return window: Lamp: Black", AMAZON, "Amazon return window: Shoes: Black", AMAZON),
    ("Return window", AMAZON, "Return window", TARGET),
    ("Amazon return window: Lamp", AMAZON, "Target return window: Lamp", TARGET),
])
def test_round2_fix1_two_different_returns_on_one_day_both_land(s, a, fa, b, fb):
    in_one_pass(s, ("Your Amazon order", [window(a)], fa), ("Your Target order", [window(b)], fb))
    if a == b:
        assert family(s) == ["20261120 Last day: Return window"] * 2
        assert {v[1] for v in rows(s).values()} == {"live"} and len(told(s)) >= 1
        assert s.ledger.db.execute("SELECT COUNT(*) FROM mail_dates WHERE state='live'").fetchone()[0] == 2
    else:
        lands_twice(s, a, b)


@pytest.mark.parametrize("a, fa, b, fb", [
    ("Amazon return window: Lamp: Black", AMAZON, "Amazon return window: Shoes: Black", AMAZON),
    ("Return window", AMAZON, "Return window", TARGET),
    ("Amazon return window: Lamp", AMAZON, "Target return window: Lamp", TARGET),
])
def test_round2_fix1_the_same_on_separate_passes_both_land(s, a, fa, b, fb):
    order(s, "Your Amazon order", window(a), frm=fa)
    order(s, "Your Target order", window(b), frm=fb)
    assert len(family(s)) == 2
    assert s.ledger.db.execute("SELECT COUNT(*) FROM mail_dates WHERE state='live'").fetchone()[0] == 2


def test_round2_fix1_an_entry_that_is_no_return_never_matches_by_item(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Paint: Black", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    order(s, "Your Amazon order", window("Amazon return window: Paint: Black"), frm=AMAZON)
    assert family(s) == ["20261120 Last day: Amazon return window: Paint: Black"]
    [(text, _)] = told(s)
    assert "Amazon return window: Paint: Black" in text


def test_round2_fix1_an_entry_naming_another_store_never_matches(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Target return: Lamp", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    order(s, "Your Amazon order", window("Amazon return window: Lamp"), frm=AMAZON)
    assert family(s) == ["20261120 Last day: Amazon return window: Lamp"]


def test_round2_fix1_the_same_amazon_lamp_from_its_order_and_shipping_mail_lands_once(s):
    in_one_pass(s, ("Your Amazon order", [LAMP], AMAZON), ("Your Amazon order has shipped", [LAMP], AMAZON))
    assert family(s) == ["20261120 Last day: Amazon return window: Lamp"]
    [(text, _)] = told(s)
    assert text.count("Lamp") == 1


def test_round2_fix1_the_item_keeps_its_later_colons():
    assert mail_dates._return_item("Amazon return window: Lamp: Black")[0] == "lamp: black"
    assert mail_dates._return_item("Last day: Amazon  return window: Lamp:  Black")[0] == "lamp: black"
    assert not mail_dates._same_item("Amazon return window: Lamp: Black", "Amazon return window: Shoes: Black")
    assert mail_dates._same_item("Last day: Walmart return window: Lamp", "Return the lamp")
    assert mail_dates._same_item("Amazon return window: Lamp", "Amazon return window: Desk lamp")   # a subset


def test_round2_fix2_an_ordinary_gmail_date_keeps_mains_matching(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Tax return", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    get(s, "Reminder from your accountant", "The date to keep: Nov 20, 2026.\n\nPlease file by then.",
        item("File tax return", "2026-11-20", kind="deadline", school=False), frm="desk@accounting.example",
        name="Desk", hello="")
    assert s.google.titles() == ["Tax return"] and family(s) == []          # his own, and nothing new
    assert rows(s)["File tax return"] == ("", "skipped")
    assert not mail_dates.MailDates._strict({"cal": "", "what": "File tax return"})
    assert mail_dates.MailDates._strict({"cal": "", "what": "Amazon return window: Lamp"})


@pytest.mark.parametrize("first", ["family", "gmail"])
def test_round2_fix3_a_lagging_day_listing_never_lets_one_return_be_written_twice_in_one_pass(s, monkeypatch, first):
    """Neither calendar's day listing shows what this pass wrote: the pass's own list still does."""
    listed, events = s.md.family.items_between, s.md.google.events_between

    def family_lags(*a, **k):
        read = listed(*a, **k)
        return read and caldav.Read([i for i in read.items if "UID:hm-" not in i.data], read.unreadable)
    monkeypatch.setattr(s.md.family, "items_between", family_lags)
    monkeypatch.setattr(s.md.google, "events_between",
                        lambda *a, **k: [e for e in events(*a, **k) or [] if e.get("id") == "his"])
    ret = ("Your Walmart order", [RETURN], SHOP)
    deadline = ("Return your lamp soon", [item("Lamp return", "2026-11-20", kind="deadline", school=False)], SHOP)
    in_one_pass(s, *([ret, deadline] if first == "family" else [deadline, ret]))
    assert len(family(s)) + len(s.google.titles()) == 1
    [(text, _)] = told(s)
    assert text.count("Lamp") == 1


REAL_ORDER = ("Hello,\nThanks for shopping with us. Your order is confirmed.\nOrder #112-7654321-7654321\n\n"
              "Desk lamp   Qty 1   $34.99\nItem subtotal: $34.99\nShipping: FREE\nEstimated tax: $2.89\n"
              "Order total: $37.88\n\nReturn or replace items: eligible through the date above.\n\n"
              "Members get free two-day delivery. See our membership offer for new members.\n\n"
              "Unsubscribe | Privacy Notice | Conditions of Use\n\u00a9 2026 Amazon.com, Inc. or its affiliates.")


def test_round2_fix4_a_full_order_mail_with_tax_a_membership_offer_and_a_footer_lands_on_family(s):
    order(s, "Your Amazon.com order of Desk lamp", window("Return by: Desk lamp"), frm=AMAZON, text=REAL_ORDER)
    assert family(s) == ["20261120 Last day: Return by: Desk lamp"] and s.google.live() == {}
    assert rows(s)["Return by: Desk lamp"] == (mail_dates.FAMILY_AUTO, "live")


@pytest.mark.parametrize("subject, what, text", [
    ("Your order", "Last day to return", REAL_ORDER + "\nPlease return the signed settlement papers."),
    ("Your order", "Return by: Calculus", REAL_ORDER + "\nYour textbook rental is due back by the date above."),
    ("Your textbook rental is due back", "Last day to return: Calculus", REAL_ORDER),
])
def test_round2_fix4_the_round1_examples_still_stay_on_gmail(s, subject, what, text):
    order(s, subject, window(what), frm=AMAZON, text=text)
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]


@pytest.mark.parametrize("word", ["papers", "paperwork", "documents", "signed", "signature", "settlement", "agreement",
                                  "contract", "application", "library", "rental", "rented", "loaner", "borrowed",
                                  "court", "jury", "tuition", "permit", "questionnaire", "ballot"])
def test_round2_fix4_the_text_refuses_by_document_rental_and_legal_words_only(word):
    assert not mail_dates.is_return("window_closes", "Your order", "Return by: Lamp", text=f"About the {word}.")
    for ordinary in ("Estimated tax: $2.89", "See our membership offer.", "Start your free trial.", "Flights and fares"):
        assert mail_dates.is_return("window_closes", "Your order", "Return by: Lamp", text=ordinary)


def test_round2_fix5_a_person_at_a_store_domain_never_counts(s):
    text = "Hi,\nOrder #4471, return the projector by Friday.\nThanks, Jordan"
    order(s, "Return your projector", window("Return by: projector"), frm="jordan.lee@apple.com", text=text)
    assert family(s) == [] and s.google.titles() == ["Last day: Return by: projector"]
    assert not mail_dates.shows_purchase(msg("Return your projector", text, frm="jordan.lee@apple.com"))


@pytest.mark.parametrize("frm", ["orders@walmart.com", "no-reply@amazon.com", "do_not_reply@apple.com",
                                 "shipment-tracking@amazon.com", "auto-confirm@amazon.com"])
def test_round2_fix5_a_stores_automated_mail_still_lands(s, frm):
    order(s, "Your order", window("Return by: Lamp"), frm=frm)
    assert family(s) == ["20261120 Last day: Return by: Lamp"] and s.google.live() == {}


def test_round2_fix5_a_machine_header_counts_beside_the_store_domain(s):
    assert not mail_dates.shows_purchase(msg("Your order", ORDER_TEXT, frm="help@walmart.com"))
    assert mail_dates.shows_purchase(msg("Your order", ORDER_TEXT, frm="help@walmart.com", automated=True))
    get(s, "Your order", f"The date to keep: Nov 20, 2026.\n\n{ORDER_TEXT}", window("Return by: Lamp"),
        frm="help@walmart.com", name="Shop", hello="", extra="List-Unsubscribe: <https://walmart.com/u>\r\n")
    assert family(s) == ["20261120 Last day: Return by: Lamp"]


@pytest.mark.parametrize("text", ["Service\nOrder #55123", "Thanks!\nWork\nOrder number 77812",
                                  "Court\n\nOrder No. 24-1187"])
def test_round2_fix5_the_word_before_the_order_number_is_read_across_a_line_break(text):
    assert not mail_dates.shows_purchase(msg("Your order", text))


def test_round2_fix6_a_maybe_write_past_its_day_is_read_and_marked_live(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.clock.advance(days=31)                                        # Nov 20 has passed
    s.icloud.down = False
    tick(s, minutes=2)
    tick(s, minutes=2)
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "live")
    assert all("Its day has passed" not in text for text, _ in told(s))


def test_round2_fix6_a_maybe_write_is_read_before_it_is_taken_for_a_copy(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.ledger.db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, sender,"
                        " cal) SELECT 'f' || substr(key, 2), 'other', what, day, kind, 'live', event_id, created_at,"
                        " sender, cal FROM mail_dates")               # a copy of it, live from another email
    s.icloud.down = False
    tick(s, minutes=2)
    tick(s, minutes=2)
    key = s.ledger.db.execute("SELECT key FROM mail_dates WHERE message_id<>'other'").fetchone()[0]
    assert s.ledger.db.execute("SELECT state FROM mail_dates WHERE key=?", (key,)).fetchone()[0] == "live"


def test_round2_fix6_a_maybe_write_that_reads_as_empty_is_skipped_as_before(s, monkeypatch):
    lost_then_down(s, monkeypatch)
    s.icloud.events.clear()
    s.clock.advance(days=31)
    s.icloud.down = False
    tick(s, minutes=2)
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "skipped")


def test_round2_fix6_a_non_event_has_its_own_reason_and_words(s, monkeypatch):
    waited_and_told(s)                                              # he was told it's waiting for Family
    s.ledger.db.execute("UPDATE mail_dates SET what='Walmart return window closed'")    # read under an older rule
    seen = []
    put = s.md._set
    monkeypatch.setattr(s.md, "_set", lambda key, state, why="": (seen.append((state, why)), put(key, state, why))[1])
    s.icloud.down = False
    tick(s, minutes=2)
    assert seen == [("skipped", "non_event")] and family(s) == [] and s.google.live() == {}
    [(text, _)] = told(s)
    assert "closed or off" in text and "already on a calendar" not in text


def undo_unanswered(s, monkeypatch, last):
    """His Undo, each delete unanswered (nothing removed) until the last try, which does `last` first."""
    order(s, "Your Walmart order", RETURN)
    told(s)
    remove, tries = s.md.family.remove_at, []

    def unanswered(href, etag):
        tries.append(href)
        if len(tries) == mail_dates.UNDO_GIVE_UP:
            last(remove, href, etag)
        return caldav.Outcome("unknown")
    monkeypatch.setattr(s.md.family, "remove_at", unanswered)
    tap(s, "Undo these")
    for _ in range(8):
        tick(s, minutes=2)
    assert len(tries) == mail_dates.UNDO_GIVE_UP


def test_round2_fix7_a_last_unanswered_delete_that_took_it_off_is_undone(s, monkeypatch):
    undo_unanswered(s, monkeypatch, lambda remove, href, etag: remove(href, etag))
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone"
    assert all("still there" not in text for text, _ in told(s))


def test_round2_fix7_a_last_unanswered_delete_then_no_read_cant_tell(s, monkeypatch):
    def down(remove, href, etag):
        s.icloud.down = True
    undo_unanswered(s, monkeypatch, down)
    [(text, _)] = told(s)
    assert "can't tell whether it came off" in text and "still there" not in text
    assert "Fri Nov 20: Last day: Walmart return window: Lamp" in text


def test_round2_fix7_a_last_unanswered_delete_that_left_it_says_still_there(s, monkeypatch):
    undo_unanswered(s, monkeypatch, lambda remove, href, etag: None)
    [(text, _)] = told(s)
    assert "still there" in text and family(s) == ON_FAMILY
