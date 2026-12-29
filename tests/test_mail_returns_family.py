"""0.29.17: a return deadline found in his mail goes on the Family calendar by itself, not his Gmail calendar.

His words: new return deadlines from his mail go on the Family calendar from now on. The whole road runs here, as in
test_school_dates.py: raw emails over a fake IMAP, a fake iCloud and a fake Google, the model's reading a table by
subject. All shops, items and addresses are invented. Today is Wed Oct 21, 2026, 9 AM."""
from harness import mail_dates
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import family, get, item, options, s, tap, told  # noqa: F401

SHOP = "orders@walmart.example"
AMAZON = "returns@amazon.example"
RETURN = item("Walmart return: Lamp", "2026-11-20", kind="window_closes", school=False, sure=False)
DROP_OFF = item("Amazon return drop-off: Desk lamp", "2026-11-25", kind="window_closes", school=False, sure=False)
ON_FAMILY = ["20261120 Last day: Walmart return: Lamp"]


def order(s, subject, *items, frm=SHOP, text="Thanks for your order."):
    get(s, subject, text, *items, frm=frm, name="Shop", running=True)


def rows(s):
    return {r["what"]: (r["cal"], r["state"]) for r in s.ledger.db.execute("SELECT what, cal, state FROM mail_dates")}


def test_a_return_window_from_an_order_lands_on_family_with_its_receipt_and_undo(s):
    order(s, "Your Walmart order", RETURN)
    assert family(s) == ON_FAMILY and s.google.live() == {}      # nothing on Gmail
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on the Family calendar:</b>\nFri Nov 20: Last day: Walmart return: Lamp")
    assert "Gmail" not in text and buttons == ["Undo these"]
    [(_, ics)] = s.icloud.events.values()
    assert "TRANSP:TRANSPARENT" in ics and "VALARM" not in ics and "DTSTART;VALUE=DATE:20261120" in ics
    assert "UID:hm-" in ics                                        # ours, as school_dates writes its own
    assert rows(s) == {"Walmart return: Lamp": (mail_dates.FAMILY_AUTO, "live")}


def test_a_drop_off_window_by_its_subject_goes_on_family_too(s):
    order(s, "Your return drop-off code", item("Desk chair", "2026-11-24", kind="window_closes", school=False,
                                               sure=False), frm=AMAZON)
    assert family(s) == ["20261124 Last day: Desk chair"] and s.google.live() == {}
    order(s, "Your Amazon order", DROP_OFF, frm=AMAZON)
    assert "20261125 Last day: Amazon return drop-off: Desk lamp" in family(s)


def test_an_ordinary_delivery_date_and_a_renewal_still_land_on_gmail(s):
    order(s, "Your Walmart order has shipped",
          item("Walmart delivery: Lamp", "2026-11-12", kind="event", school=False, sure=False))
    order(s, "Your streaming plan renews soon",
          item("Streaming plan", "2026-11-30", kind="renewal", school=False, sure=False), frm="billing@stream.example")
    assert family(s) == []
    assert s.google.titles() == ["On: Walmart delivery: Lamp", "Renews: Streaming plan"]
    assert all("on your Gmail calendar" in text for text, _ in told(s))


def test_undo_takes_the_family_entry_off(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    assert tap(s, "Undo these").startswith("Taking those off")
    assert family(s) == [] and rows(s)["Walmart return: Lamp"][1] == "undone"


def test_undo_leaves_one_he_changed(s):
    order(s, "Your Walmart order", RETURN)
    told(s)
    path = next(iter(s.icloud.events))
    s.icloud.human_edit(path, "END:VEVENT", "DESCRIPTION:Receipt in the drawer\r\nEND:VEVENT")
    tap(s, "Undo these")
    assert family(s) == ON_FAMILY and rows(s)["Walmart return: Lamp"][1] == "hands_off"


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
    assert "found but not on your calendar yet" in s.md.digest_line()


def test_without_family_writes_it_waits_and_never_goes_on_gmail(s):
    s.md.family_on = lambda: False                                 # calendar_changes off
    order(s, "Your Walmart order", RETURN)
    assert family(s) == [] and s.google.live() == {}
    assert rows(s)["Walmart return: Lamp"] == (mail_dates.FAMILY_AUTO, "found")
    s.md.family_on = lambda: True
    s.md.run(paused=False)
    assert family(s) == ON_FAMILY


def test_kids_mail_about_a_return_keeps_its_family_card():
    sent = mail_dates.datetime(2026, 10, 20)
    f = mail_dates.Found("Permission slip return", mail_dates.date(2026, 11, 2), "window_closes")
    school = mail_dates.Message(1, "<1@x>", "Maple <office@maple.example>", "Return your school form", sent)
    hint = mail_dates.Message(2, "<2@x>", "Maple School <office@maple.example>", "Return your form", sent)
    assert mail_dates.calendar_for(f, school) == mail_dates.FAMILY_CAL      # its card, as before
    assert mail_dates.calendar_for(f, hint) == mail_dates.UNCLEAR           # Family or nothing, as before


def test_only_a_return_window_is_a_return():
    assert mail_dates.is_return("window_closes", "Your order", "Walmart return: Lamp")
    assert mail_dates.is_return("window_closes", "Refund request received", "Claim")
    assert not mail_dates.is_return("deadline", "Your return", "Ship it back")
    assert not mail_dates.is_return("window_closes", "Your order", "Amazon price match: PC parts")


def test_one_mail_with_both_is_told_in_one_message_with_one_undo(s):
    order(s, "Your Walmart order", RETURN,
          item("Walmart delivery: Rug", "2026-11-12", kind="event", school=False, sure=False))
    assert family(s) == ON_FAMILY and s.google.titles() == ["On: Walmart delivery: Rug"]
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on your Gmail calendar:</b>\nThu Nov 12: On: Walmart delivery: Rug\n"
                           "<b>On the Family calendar:</b>\nFri Nov 20: Last day: Walmart return: Lamp")
    assert buttons == ["Undo these"]
    tap(s, "Undo these")
    assert family(s) == [] and s.google.live() == {}
