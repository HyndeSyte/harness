"""0.29.18: a store return deadline found in his mail goes on the shared Family calendar by itself.

His words (Dec 29): new store return deadlines found in his mail go on Family from now on. Promise, in order: no real
return is lost without a word; nothing but a plain store purchase return goes to Family by itself; few duplicates.
When in doubt the date takes the old route, his Gmail calendar. The whole road runs here, as in test_school_dates.py:
raw emails over a fake IMAP, a fake iCloud and a fake Google, the model's reading a table by subject. Items, order
numbers and people are invented; the stores' domains are real ones, since only a known store counts. Today is
Wed Oct 21, 2026, 9 AM."""
import json

import pytest

from harness import mail_dates
from harness.caldav import Outcome
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import family, get, item, options, raw, s, tap, tick, told  # noqa: F401

SHOP = "orders@walmart.com"
ORDER = "Order number: 200-5551234-0001"
TEXT = f"Thanks for shopping with us.\n{ORDER}\nItems: Lamp"


def ret(what, day="2026-11-20", **kw):
    return item(what, day, kind="window_closes", school=False, **kw)


def order(s, subject, *items, frm=SHOP, text=TEXT, extra=""):
    # A day to come at the top (main's mail gate sends only such mail to be read).
    get(s, subject, f"The date to keep: Nov 20, 2026.\n\n{text}", *items, frm=frm, name="Shop", hello="", extra=extra)


def rows(s):
    return {r["what"]: (r["cal"], r["state"]) for r in s.ledger.db.execute("SELECT what, cal, state FROM mail_dates")}


LAMP = ret("Walmart return window: Lamp")
ON_FAMILY = ["20261120 Last day: Walmart return window: Lamp"]


# -- 1: only a plain store purchase return, by positive evidence ----------------------------------------------------

def test_a_store_return_lands_on_family_alone_with_one_line_and_undo(s):
    order(s, "Your Walmart order", LAMP)
    assert family(s) == ON_FAMILY and s.google.live() == {}
    [(text, buttons)] = told(s)
    assert text == ("On the Family calendar, from your mail: Fri Nov 20: Last day: Walmart return window: Lamp. "
                    "It's free, with no reminder.") and buttons == ["Undo these"]
    [(_, ics)] = s.icloud.events.values()
    assert "TRANSP:TRANSPARENT" in ics and "VALARM" not in ics and "UID:hm-" in ics
    [r] = s.ledger.db.execute("SELECT cal, state, ret FROM mail_dates").fetchall()
    assert (r["cal"], r["state"]) == (mail_dates.FAMILY_AUTO, "live")
    assert json.loads(r["ret"]) == {"store": "walmart.com", "order": "200-5551234-0001", "item": "lamp"}


@pytest.mark.parametrize("kw", [
    {"frm": "orders@shop.example"},                                        # not a known store
    {"frm": "jane.doe@walmart.com"},                                       # a person at the store, no machine sign
    {"extra": "In-Reply-To: <1@walmart.com>\r\n"},                         # a reply by its headers
    {"subject": "AW: Your Walmart order"},                                 # a reply by its subject
    {"subject": "Fwd: Your Walmart order"},
    {"text": f"{TEXT}\n\n---------- Forwarded message ---------\nFrom: x"},  # a forward marker anywhere
    {"text": "Thanks for shopping with us.\nItems: Lamp"},                 # no order number
    {"text": "Your work\nOrder # 55512\nItems: Lamp"},                     # a work order, across a line break
    {"text": "Court order number 55512\nItems: Lamp"},
    {"what": "Walmart return: Lamp"},                                      # the title isn't a return window
    {"what": "Refund deadline"},
    {"moved": True},                                                       # a rescheduled one: left as on main
])
def test_anything_else_takes_the_old_route_to_gmail(s, kw):
    what = kw.pop("what", "Walmart return window: Lamp")
    subject = kw.pop("subject", "Your Walmart order")
    order(s, subject, ret(what, moved=kw.pop("moved", False)), **kw)
    assert family(s) == []
    assert rows(s)[what][0] != mail_dates.FAMILY_AUTO


def test_a_store_box_with_list_unsubscribe_counts(s):
    order(s, "Your Walmart order", LAMP, frm="jane.doe@email.walmart.com", extra="List-Unsubscribe: <https://x.example/u>\r\n")
    assert family(s) == ON_FAMILY


# -- 2: refusal words over the title, the subject and the email's own text --------------------------------------------

RECEIPT = (f"Thanks for shopping with us.\n{ORDER}\nItems: Lamp\nSubtotal: $40.00\nShipping: FREE\n"
           "Estimated tax: $3.20\nOrder total: $43.20\nJoin Walmart+ membership and save on every order with a free trial.\n"
           "{extra}\nUnsubscribe | Privacy notice | Terms of use\nWalmart, 702 SW 8th St, Bentonville, AR")


def test_an_ordinary_receipt_lands_but_a_clinic_return_in_its_text_stays_on_gmail(s):
    order(s, "Your Walmart order", LAMP, text=RECEIPT.format(extra=""))
    assert family(s) == ON_FAMILY
    order(s, "Your Walmart order", ret("Return by: Projector"),
          text=RECEIPT.format(extra="Please return the projector to the clinic by Friday."))
    assert family(s) == ON_FAMILY and s.google.titles() == ["Last day: Return by: Projector"]


@pytest.mark.parametrize("what, subject, extra", [
    ("Return by: Signed papers", "Your Walmart order", ""),
    ("Return window: Chemistry book", "Your textbook rental order", ""),
    ("Return by: Chemistry book", "Your Walmart order", "Return your textbook rental by then."),
    ("Return by: Lamp", "Your Walmart order", "Bring it to your appointment."),
])
def test_papers_rentals_and_appointments_stay_on_gmail(s, what, subject, extra):
    order(s, subject, ret(what), text=RECEIPT.format(extra=extra))
    assert family(s) == [] and s.google.titles() == [f"Last day: {what}"]


# -- 3: duplicates never by guess --------------------------------------------------------------------------------

def test_lamp_and_desk_lamp_from_one_store_both_land(s):
    order(s, "Your Walmart order", ret("Return by: Lamp"), ret("Return by: Desk lamp"))
    assert family(s) == ["20261120 Last day: Return by: Desk lamp", "20261120 Last day: Return by: Lamp"]


def test_two_stores_same_title_both_land_and_the_store_is_the_senders(s):
    order(s, "Your Amazon order", ret("Return by: Target lamp"), frm="orders@amazon.com")
    order(s, "Your Target order", ret("Return by: Target lamp"), frm="orders@target.com")
    assert len(family(s)) == 2
    order(s, "Your Amazon order 2", ret("Return by: Shoes"), frm="orders@amazon.com")
    order(s, "Your Target order 2", ret("Return by: Shoes"), frm="orders@target.com")
    assert len(family(s)) == 4


def test_an_order_and_its_shipping_mail_land_once(s):
    order(s, "Your Walmart order", LAMP)
    told(s)
    order(s, "Your Walmart order has shipped", ret("Return by: lamp"), frm="shipping@walmart.com")
    assert family(s) == ON_FAMILY and told(s) == []


def test_two_amazon_orders_both_titled_return_window_both_land(s):
    order(s, "Your Amazon order", ret("Return window"), frm="orders@amazon.com")
    order(s, "Your other Amazon order", ret("Return window"), frm="orders@amazon.com",
          text="Thanks for shopping with us.\nOrder # 113-7777777-0002\nItems: Rug")
    assert family(s) == ["20261120 Last day: Return window"] * 2


def test_his_own_entry_with_a_name_in_common_is_no_duplicate(s):
    s.google.events["his"] = {"id": "his", "status": "confirmed", "summary": "Lamp return", "etag": '"1"',
                              "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    order(s, "Your Walmart order", LAMP)
    assert family(s) == ON_FAMILY


# -- 4: lost writes ------------------------------------------------------------------------------------------------

def test_a_write_whose_answer_is_lost_is_read_back_and_counted_added(s):
    s.icloud.drop_response_next = True                     # and calendar changes go off as it's sent: no second try
    s.icloud.before_write = lambda: setattr(s.md, "family_on", lambda: False)
    order(s, "Your Walmart order", LAMP)
    assert family(s) == ON_FAMILY and s.google.live() == {}
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "live")
    [(text, _)] = told(s)
    assert "On the Family calendar" in text


def test_an_unanswered_write_is_read_before_it_falls_back_to_gmail(s):
    s.icloud.drop_response_next = True
    real = s.md._family_read
    s.md._family_read = lambda row: "down"                 # the read after it can't tell either
    order(s, "Your Walmart order", LAMP)
    assert family(s) == ON_FAMILY and rows(s)["Walmart return window: Lamp"][1] == "found"
    s.md._family_read = real
    s.md.family_on = lambda: False                         # calendar changes off now: Gmail only once it's read
    tick(s, minutes=2)
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.FAMILY_AUTO, "live") and s.google.live() == {}


def test_two_mails_for_one_return_in_one_read_land_once(s):
    for n, frm in ((1, SHOP), (2, "shipping@walmart.com")):
        s.inbox.mail[n] = raw(
            n, f"Your Walmart order {n}", f"The date to keep: Nov 20, 2026.\n\n{TEXT}", frm, name="Shop", hello="")
        s.engine.answers[f"Your Walmart order {n}"] = [LAMP]
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)
    assert family(s) == ON_FAMILY


# -- 5: he is told; Undo on Family alone ----------------------------------------------------------------------------

def test_undo_works_without_gmail_or_google(s):
    order(s, "Your Walmart order", LAMP)
    told(s)
    s.md.address = lambda: None
    s.google.fail = {m: "drop" for m in ("GET", "POST", "PUT", "PATCH", "DELETE")}
    tap(s, "Undo these")
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone"


def undo_with_deletes_unanswered(s, last):
    order(s, "Your Walmart order", LAMP)
    told(s)
    calls = []

    def remove_at(href, etag):                             # no answer, and the last one as `last` says
        calls.append(href)
        if len(calls) == mail_dates.UNDO_GIVE_UP:
            last()
        return Outcome("unknown")
    s.md.family.remove_at = remove_at
    tap(s, "Undo these")
    for _ in range(mail_dates.UNDO_GIVE_UP):
        tick(s, minutes=2)
    assert len(calls) == mail_dates.UNDO_GIVE_UP


def test_an_unanswered_last_delete_that_landed_is_undone(s):
    undo_with_deletes_unanswered(s, lambda: s.icloud.remove(next(iter(s.icloud.events))))
    assert family(s) == [] and rows(s)["Walmart return window: Lamp"][1] == "undone" and told(s) == []


def test_an_unanswered_last_delete_that_cant_be_read_says_it_cant_tell(s):
    undo_with_deletes_unanswered(s, lambda: setattr(s.icloud, "down", True))
    [(text, _)] = told(s)
    assert "can't tell whether it came off" in text and "still there" not in text
    assert rows(s)["Walmart return window: Lamp"][1] == "live"


def test_an_undo_refused_says_it_is_still_there(s):
    order(s, "Your Walmart order", LAMP)
    told(s)
    s.md.family.remove_at = lambda href, etag: Outcome("failed", 403)
    tap(s, "Undo these")
    [(text, _)] = told(s)
    assert "It's still there" in text and family(s) == ON_FAMILY


def test_a_return_he_was_told_is_waiting_that_isnt_added_gets_one_line(s):
    s.md.family.put_new = lambda href, ics: Outcome("failed", 403)
    order(s, "Your Walmart order", ret("Walmart return window: Lamp", "2026-10-23"))
    [(text, _)] = told(s)
    assert "waiting for the Family calendar" in text and "turned it down" in text and family(s) == []
    tick(s, days=3)
    [(text, _)] = told(s)
    assert "isn't on it" in text and "Its day has passed." in text
    assert rows(s)["Walmart return window: Lamp"][1] == "skipped"


# -- 6: Family can't be written at all ------------------------------------------------------------------------------

@pytest.mark.parametrize("off", ["changes", "icloud", "signed_out"])
def test_without_family_writes_it_goes_to_gmail_as_on_main(s, off):
    if off == "changes":
        s.md.family_on = lambda: False
    elif off == "icloud":
        s.md.family = None
    else:
        s.md.family.credentials = lambda: ("", "", "")
    order(s, "Your Walmart order", LAMP)
    assert family(s) == [] and s.google.titles() == ["Last day: Walmart return window: Lamp"]
    [(text, buttons)] = told(s)
    assert text.startswith("<b>From your mail, on your Gmail calendar:</b>") and buttons == ["Undo these"]
    assert rows(s)["Walmart return window: Lamp"] == (mail_dates.GMAIL_CAL, "live")
