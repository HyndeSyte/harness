"""The one live test of whether this App can answer an invitation by itself (invite_test.py), against a stand-in iCloud
and Google: nothing starts without his tap, only a whole yes is a proof, and whatever happens nothing is left behind
unsaid. All names and addresses are invented."""
import base64
import email.utils
import json
import logging
import re
import sys
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest

from harness import caldav, choices, google_cal, handover, invite_test, invites
from harness.handover import Handover
from harness.invite_test import OWN, InviteTest, Stop, Transport
from harness.net import HttpResponse as R, TransportError
from test_plain_commands import Morning
from fake_caldav import no_network  # noqa: F401  (autouse)

ME, HOST, ROOT, OWNER = "guest@example.com", "host@icloud.com", "https://p1-caldav.icloud.com", 4242


class World:
    """iCloud (`request`) and Google (`google`). `x` bends one thing."""

    def __init__(self, ledger, clock, **x):
        self.ledger, self.clock, self.x, self.cals, self.events, self.wrote, self.mail = ledger, clock, x, {}, {}, [], "untold"
        self.client = caldav.FamilyCalDav(self, lambda: ("id@example.net", "pass-word", ROOT + "/7/calendars/fam/"))
        self.key, self.me, self.secret = "key", ME, "own"
        self.gc = google_cal.GoogleCalendar(SimpleNamespace(request=self.google), lambda: self.key, clock)
        self.gc._access = lambda: ("token", None)
        self.sync = SimpleNamespace(ledger=ledger, google=self.gc, address_fn=lambda: self.me, tz="America/Chicago",
                                    invites=SimpleNamespace(mark=lambda *what: json.dumps([self.secret, hash(json.dumps(what))])))
        self.start()

    def start(self):
        """As the App starts: nothing in memory but the ledger."""
        self.t = InviteTest(self.sync, self.client, self)
        self.t.cloud.mailed = lambda *a: self.mail

    def request(self, method, url, *, headers=None, body=None, timeout=0):
        path, body, own = urlsplit(url).path, (body or b"").decode(), "/7/calendars/" + OWN
        if self.x.get("down"):
            raise TransportError("timeout")
        if method not in ("PROPFIND", "OPTIONS", "GET"):
            assert path.startswith(own), "wrote outside the test's own calendar"
            self.wrote.append(method)
            if self.x.get("breaks") == method:
                raise TransportError("timeout")
            if self.x.get("dies") == method:
                self.x["dies"] = ""
                raise KeyboardInterrupt                                  # the App stops right here
            if self.x.get("stuck") and method == "DELETE":
                return R(503)
        ms = lambda inner: R(207, {}, f'<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">{inner}</multistatus>'.encode())  # noqa: E731
        if "current-user-principal" in body:
            return ms("<current-user-principal><href>/7/principal/</href></current-user-principal>")
        if "calendar-home-set" in body:
            return ms(f"<c:calendar-home-set><href>{self.x.get('home', '/7/calendars/')}</href></c:calendar-home-set><c:calendar-user-address-set>"
                      + "".join(f"<href>mailto:{a}</href>" for a in self.x.get("mine", ["id@example.net", HOST])) + "</c:calendar-user-address-set>")
        if method == "OPTIONS":
            return R(200, {"dav": self.x.get("dav", "1, calendar-access, calendar-auto-schedule")})
        if method == "PROPFIND":
            return ms("".join(f"<response><href>{p}</href></response>" for p in [own, *self.cals[own]])) if own in self.cals else R(404)
        if method == "MKCALENDAR":
            self.cals[own] = {}
            return R(201)
        if method == "PUT":
            assert "TRANSP:TRANSPARENT" in body and body.count("ATTENDEE") == 2 and "DTSTART:20" in body
            self.cals[own][path] = body
            if self.x.get("arrives", True):
                self.events["g1"] = {"id": "g1", "etag": '"1"', "iCalUID": re.search(r"UID:(\S+)", body)[1], "summary": "Test, ignore",
                                     "status": "confirmed", "transparency": "transparent", "organizer": {"email": HOST},
                                     "creator": {"email": HOST}, "attendees": [
                                         {"email": HOST}, {"email": ME, "self": True, "responseStatus": "needsAction"}], **self.x.get("event", {})}
            return R(201)
        if method == "GET":
            return R(200, {}, self.cals[own][path].encode())
        if path == own:
            del self.cals[own]
        else:
            del self.cals[own][path]
            if self.x.get("calls_off", True):
                self.events.clear()
        return R(204)

    def google(self, method, url, *, headers=None, body=None, timeout=0):
        if method == "GET":
            assert "iCalUID=heycain-test-" in url
            return R(200, {}, json.dumps({"items": list(self.events.values())}).encode())
        assert url.startswith(f"{google_cal.API}/guest%40example.com/events/g1?"), "wrote to another calendar or event"
        self.wrote.append(method)
        if method == "DELETE":
            assert url.endswith("sendUpdates=none")
            self.events.clear()
            return R(204)
        said, status = json.loads(body), self.x.get("status", 200)
        assert headers["If-Match"] == '"1"' and url.endswith("sendUpdates=all") and said["attendeesOmitted"]
        assert [a["email"] for a in said["attendees"]] == [ME]
        if self.x.get("moved"):
            self.x["moved"] -= 1
            return R(412)                                                # it changed since it was read
        if status == 200:
            self.events["g1"]["attendees"][1] = said["attendees"][0]
            self.events["g1"]["attendees"][0].update(self.x.get("host", {}))
            if self.x.get("told", True):
                for cal in self.cals.values():
                    cal.update({p: b.replace(*self.x.get("copy", ("NEEDS-ACTION", "TENTATIVE"))) for p, b in cal.items()})
        if self.x.get("dies") == "PATCH":
            self.x["dies"] = ""
            raise KeyboardInterrupt
        return R(status, {}, json.dumps({"error": {"errors": [{"reason": self.x.get("reason", "forbidden")}]}}).encode())

    # -- his side
    def texts(self):
        return [r["text"] for r in self.ledger.db.execute("SELECT text FROM outbox WHERE kind='notice' ORDER BY id")]

    def tap(self, do="run"):
        row = self.ledger.db.execute("SELECT target FROM choices WHERE kind='invite_test' AND target LIKE ? ORDER BY rowid DESC",
                                     (do + " %",)).fetchone()
        return self.t.on_choice(row["target"])

    def turn(self, minutes=0, times=1):
        for _ in range(times):
            self.clock.advance(minutes=minutes, seconds=0 if minutes else 21)
            try:
                self.t.tick()
            except KeyboardInterrupt:
                self.start()

    def run(self, minutes=40):
        assert self.t.offer(OWNER)[0] == "ok"
        self.tap()
        self.turn(0, 6)
        self.turn(1, minutes)
        return self.texts()[-1]

    def proof(self):
        """"yes" only for the key and the calendar that he has."""
        kept = self.ledger.get_meta(invites.PROOF)
        return "yes" if kept == invites.proven(self.gc, self.me) else kept


@pytest.fixture
def world(ledger, clock):
    return lambda **x: World(ledger, clock, **x)


def test_nothing_starts_without_his_tap(world):
    w = world()
    assert w.t.offer(OWNER)[0] == "ok"
    card, = w.texts()
    assert HOST in card and ME in card and "about three emails" in card and "Test, ignore" in card
    w.turn(1, 30)
    assert w.wrote == [] and w.tap("leave") == "Left. No test was run."
    w.turn(1, 5)
    assert w.wrote == [] and w.proof() is None


def test_asked_twice_he_has_one_card(world):
    w = world()
    assert w.t.offer(OWNER)[1].startswith("He has a card") and w.t.offer(OWNER) == (
        "ok", "He has the card for the test already, and it waits for his tap. No second one was sent.")
    assert len(w.texts()) == 1
    w.tap("leave")
    assert w.tap("run").startswith("That card isn't the current one")     # both buttons are done with
    assert w.t.offer(OWNER)[1].startswith("He has a card") and len(w.texts()) == 2
    w.clock.advance(hours=25)                                             # its buttons are too old to work
    assert w.t.offer(OWNER)[1].startswith("He has a card") and len(w.texts()) == 3


def test_a_whole_yes_is_the_proof_and_nothing_is_left(world, caplog):
    w = world()
    caplog.set_level(logging.DEBUG)
    said = w.run(5)
    assert said.startswith("It works") and said.endswith("The test meeting is deleted.") and w.proof() == "yes"
    assert not w.cals and not w.events and w.wrote == ["MKCALENDAR", "PUT", "PATCH", "DELETE", "DELETE"]
    kept = caplog.text + "".join(str(tuple(r)) for t in ("meta", "events") for r in w.ledger.db.execute(f"SELECT * FROM {t}"))
    assert not re.search(r"example|icloud\.com|Test, ignore|pass-word", kept)
    n = len(w.texts())
    w.turn(1, 30)
    assert len(w.texts()) == n and len(w.wrote) == 5                     # once
    assert w.t.on_choice("run 0123456789ab").startswith("That card isn't the current one")
    assert w.t.offer(OWNER)[0] == "ok" and len(w.wrote) == 5             # a second run needs a second card, and its tap


@pytest.mark.parametrize("x, says, proof", [
    ({"status": 403}, "It doesn't work: Google doesn't let", "no"),
    ({"status": 400}, "It doesn't work: Google doesn't let", "no"),
    ({"status": 403, "reason": "rateLimitExceeded"}, "Google gave no clear answer", None),
    ({"status": 500}, "Google gave no clear answer", None),
    ({"told": False, "mail": "untold"}, "whoever invited you is told, in your name", "no"),
    ({"told": False, "mail": "name"}, "not in your name", "no"),
    ({"told": False, "mail": "yes"}, "It works", "yes"),
    ({"arrives": False}, "didn't reach your Gmail calendar", None),
    ({"event": {"transparency": "opaque"}}, "in another shape", None),
    ({"event": {"creator": {}}}, "It works", "yes"),
    ({"calls_off": False}, "It works", "yes"),
    ({"copy": ("NEEDS-ACTION", 'TENTATIVE;SENT-BY="mailto:app@example.org"')}, "not in your name", "no"),
    ({"copy": ("NEEDS-ACTION;RSVP=TRUE:mailto:" + ME, f'TENTATIVE;CN="{ME}":mailto:other@example.com')}, "is told, in your name", "no"),
    ({"copy": ("=ACCEPTED", "=TENTATIVE")}, "is told, in your name", "no"),         # the other guest's Maybe, not his
    ({"copy": ("PARTSTAT=ACCEPTED:mailto:" + HOST + "\r\nATTENDEE;PARTSTAT=NEEDS-ACTION",
               "PARTSTAT=DECLINED:mailto:" + HOST + "\r\nATTENDEE;PARTSTAT=TENTATIVE")}, "another guest's entry", "no"),
    ({"mine": ["id@example.net", HOST, "alias@me.com"], "copy": ("PARTSTAT=ACCEPTED:mailto:" + HOST + "\r\nATTENDEE;PARTSTAT=NEEDS-ACTION",
               "CN=A;PARTSTAT=ACCEPTED:MAILTO:Alias@me.com\r\nATTENDEE;PARTSTAT=TENTATIVE")}, "It works", "yes"),    # himself, by another address
    ({"copy": (";PARTSTAT=ACCEPTED:mailto:" + HOST + "\r\nATTENDEE;PARTSTAT=NEEDS-ACTION",
               ":mailto:" + HOST + "\r\nATTENDEE;PARTSTAT=TENTATIVE")}, "It works", "yes"),       # with no word on him
    ({"host": {"responseStatus": "declined"}}, "another guest's entry", "no")])
def test_what_each_result_says(world, x, says, proof):
    w = world(**x)
    w.mail = x.get("mail", "untold")
    said = w.run()
    assert says in said and said.endswith("The test meeting is deleted.") and w.proof() == proof
    assert not w.cals and not w.events


@pytest.mark.parametrize("x, why", [
    ({"mine": [ME, HOST]}, "counts your Gmail as your own"), ({"mine": ["id@example.net"]}, "no iCloud mail address"),
    ({"dav": "1, calendar-access"}, "doesn't send invitations"), ({"home": "https://p2-caldav.icloud.com/7/calendars/"}, "a server"),
    ({"down": True}, "couldn't be reached")])
def test_no_card_when_it_couldnt_run_anyway(world, x, why):
    w = world(**x)
    status, said = w.t.offer(OWNER)
    assert status == "refused" and why in said and w.texts() == [] and w.wrote == []


@pytest.mark.parametrize("dies", ["MKCALENDAR", "PUT", "PATCH", "DELETE"])
def test_a_stop_in_the_middle_is_cleaned_up_at_the_next_start(world, dies):
    w = world(dies=dies)
    said = w.run()
    assert ("It works" if dies == "DELETE" else "Harness restarted in the middle") in said and "deleted" in said
    assert not w.cals and not w.events and w.wrote.count("PATCH") <= 1
    assert w.proof() == ("yes" if dies == "DELETE" else None)


def test_what_an_earlier_test_left_is_deleted_first(world):
    w = world()
    w.cals["/7/calendars/" + OWN] = {"/7/calendars/" + OWN + "old.ics": ""}
    assert "from an earlier test" in w.run() and not w.cals and "PUT" not in w.wrote


def test_no_word_for_a_while_is_no_result(world):
    w = world()
    w.t.offer(OWNER)
    w.tap()
    w.turn(0, 3)                                                         # answered; now neither side can be read
    w.x["down"] = True
    w.turn(1, 5)
    assert len(w.texts()) == 1
    w.x["down"] = False
    w.turn(1, 5)
    assert "It works" in w.texts()[-1]


def test_a_side_that_never_answers_ends_the_test(world):
    w = world()
    w.t.offer(OWNER)
    w.tap()
    w.turn(0, 3)
    w.x["down"] = True
    w.turn(1, 25)
    w.x["down"] = False
    w.turn(1, 5)
    assert "couldn't be reached" in w.texts()[-1] and w.proof() is None and not w.cals and not w.events


def test_an_invitation_that_couldnt_be_written_ends_the_test(world):
    w = world(breaks="PUT")
    assert "iCloud didn't take the test meeting" in w.run() and w.wrote.count("PUT") == 1 and "PATCH" not in w.wrote and not w.cals


def test_a_meeting_that_changed_in_between_is_read_again(world):
    w = world(moved=2)
    assert "It works" in w.run() and w.wrote.count("PATCH") == 3


def test_a_meeting_that_goes_on_changing_ends_the_test(world):
    w = world(moved=99)
    assert "went on changing" in w.run() and w.wrote.count("PATCH") == 3 and w.proof() is None and not w.cals


@pytest.mark.parametrize("which", ["gmail", "icloud", "key", "secret"])
@pytest.mark.parametrize("turns", [0, 1, 2, 3])
def test_it_runs_only_between_the_two_addresses_the_card_named(world, which, turns):
    """Changed before the tap, before the answer, before it is read back, and before the other side is read."""
    w = world(told=False)
    w.mail = "yes"

    def other():
        if which == "gmail":
            w.me = "other@example.com"
        elif which == "key":
            w.key = "another"
        elif which == "secret":
            w.secret = "another"
        else:
            w.x["mine"] = ["else@icloud.com"]
    w.t.offer(OWNER)
    w.tap()
    w.turn(0, turns)
    assert w.t._row()["step"] == ["asked", "wait", "sent", "told"][turns]
    other()
    w.turn(1, 40)
    assert "changed since the card" in w.texts()[-1] and w.ledger.get_meta(invites.PROOF) is None
    assert ("PUT" in w.wrote, "PATCH" in w.wrote) == (turns > 0, turns > 1) and not w.cals


def test_a_test_with_no_clear_answer_never_turns_the_buttons_on(world):
    for before in (None, "no", "yes of another key"):
        w = world(status=500)
        if before:
            w.ledger.set_meta(invites.PROOF, before)
        assert "no clear answer" in w.run() and w.proof() == before


def test_another_key_or_calendar_has_no_proof(world):
    w = world()
    w.run()
    assert w.proof() == "yes"
    w.key = "a new key"
    assert w.proof() != "yes"
    w.key, w.me = "key", "other@example.com"
    assert w.proof() != "yes"


def test_a_tap_is_one_write_and_starts_nothing_while_a_test_runs(world, monkeypatch):
    w = world()
    w.t.offer(OWNER)
    real = w.ledger.set_meta

    def breaks(key, value, db=None):
        if key == invite_test.ROW:
            raise RuntimeError("cut off")
        real(key, value, db)
    with monkeypatch.context() as m, pytest.raises(RuntimeError):
        m.setattr(w.ledger, "set_meta", breaks)
        w.tap()
    assert w.ledger.get_meta("invite_test_card") and w.t._row() == {}    # the card still counts
    w.t._put({"id": "x", "uid": "x", "chat": OWNER}, step="wait")
    assert w.tap() == "The test before this one isn't over yet, so no other was started." and w.t._row()["id"] == "x"


def test_a_restart_between_two_steps_goes_on(world):
    w = world(told=False)
    w.mail = "yes"
    w.t.offer(OWNER)
    w.tap()
    for _ in range(4):
        w.turn()
        w.start()
    w.turn(1, 20)
    assert "It works" in w.texts()[-1] and w.wrote.count("PATCH") == 1 and not w.cals


def test_what_cant_be_deleted_is_said_once_and_tried_again(world):
    w = world(stuck=True)
    said = w.run(45)
    assert "may still be on your iCloud and on your Gmail calendar" in said and len(w.texts()) == 2
    w.turn(1, 60)
    assert len(w.texts()) == 2 and w.t.offer(OWNER)[0] == "refused"
    w.x["stuck"] = False
    w.start()
    w.turn(11, 2)
    assert w.texts()[-1].startswith("What was left") and not w.cals and not w.events


def test_a_refused_write_while_cleaning_up_keeps_the_result(world, monkeypatch):
    w = world()
    real, times = invite_test.Cloud.clean, []

    def clean(cloud):
        times.append(1)
        if len(times) == 1:
            raise invite_test.Stop("server")                             # iCloud named a file outside the test's calendar
        return real(cloud)
    monkeypatch.setattr(invite_test.Cloud, "clean", clean)
    assert "It works" in w.run() and len(times) > 1 and not w.cals


def test_while_calendar_work_is_stopped_nothing_moves(world):
    w = world()
    w.t.offer(OWNER)
    w.tap()
    w.ledger.set_meta("paused", "1")
    n = len(w.wrote)
    w.turn(1, 10)
    assert len(w.wrote) == n and w.t.offer(OWNER)[0] == "refused"


def test_a_tap_starts_it_within_ten_minutes_or_not_at_all_and_only_once(world):
    w = world()
    w.t.offer(OWNER)
    w.tap()
    w.ledger.set_meta("paused", "1")                                     # calendar work is stopped
    w.turn(1, 11)
    w.ledger.set_meta("paused", "")
    w.turn(1, 3)
    assert "within 10 minutes of your tap" in w.texts()[-1] and w.wrote == [] and w.proof() is None
    assert w.tap().startswith("That card isn't the current one")
    w.turn(1, 30)
    w.start()
    w.turn(1, 30)
    assert w.wrote == [] and w.t._row()["step"] == "done"


def test_the_transport_writes_only_in_the_tests_own_calendar():
    t = Transport(lambda: "p1-caldav.icloud.com")
    for method, path in (("PUT", "/7/calendars/fam/x.ics"), ("DELETE", "/7/calendars/fam/"), ("MKCALENDAR", "/7/calendars/new/"),
                         ("PUT", f"/7/calendars/fam/x.ics?/{OWN}"), ("REPORT", "/7/calendars/fam/")):
        with pytest.raises(TransportError):
            t.request(method, ROOT + path)


class Box:
    """The iCloud inbox: opened read-only, nothing in it marked as read."""

    def __init__(self, *mails): self.mails, self.opened = mails, []       # noqa: E704
    def __call__(self, host, **k): return self                           # noqa: E704
    def __enter__(self): return self                                     # noqa: E704
    def __exit__(self, *a): pass                                         # noqa: E704
    def login(self, user, password): assert (user, password) == (HOST, "pass-word")     # noqa: E704
    def select(self, name, readonly): assert readonly                    # noqa: E704

    def search(self, *a):
        assert '"Test, ignore"' in a
        who = a[a.index("FROM") + 1].lower().strip('"').encode()         # as a server looks: any part of the line
        return "OK", [b" ".join(str(n).encode() for n, m in enumerate(self.mails) if who in m.lower().split(b"\r\n")[0])]

    def fetch(self, n, what):
        assert what.startswith("(BODY.PEEK[")
        if "HEADER" in what:
            return "OK", [(b"1", self.mails[int(n)].split(b"\r\n\r\n")[0] + b"\r\n\r\n"), b")"]
        self.opened.append(int(n))
        return "OK", [(b"1", self.mails[int(n)]), b")"]


UID = "heycain-test-0123456789ab"


def answer(at, sender=ME, uid=UID, date=None, plain=False, method="REPLY", his=f"PARTSTAT=TENTATIVE:mailto:{ME}"):
    """The mail that says how he answered. Its calendar part names the meeting, folded and in base64 as they come."""
    part = f"BEGIN:VCALENDAR\r\nMETHOD:{method}\r\nBEGIN:VEVENT\r\nUID:{uid[:20]}\r\n {uid[20:]}\r\nATTENDEE;{his}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    head = f"From: A <{sender}>\r\nSubject: Tentatively Accepted: Test, ignore\r\n" + (
        f"Date: {email.utils.format_datetime(at)}\r\n" if date is None else date)
    if plain:
        return (head + "\r\nA mail with the title and nothing more.\r\n").encode()
    return (head + 'Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nMaybe\r\n--b\r\n'
            'Content-Type: text/calendar; method=REPLY\r\nContent-Transfer-Encoding: base64\r\n\r\n'
            + base64.encodebytes(part.encode()).decode() + "\r\n--b--\r\n").encode()


def test_only_the_mail_of_this_very_run_counts(world, clock):
    w = world()
    cloud = invite_test.Cloud(w.client, w)
    cloud.ready(ME)
    asked = clock()
    after, before = asked + timedelta(minutes=2), asked - timedelta(minutes=2)
    true = answer(after)
    stale = [answer(before, uid="heycain-test-ba9876543210"), answer(after, uid="heycain-test-ba9876543210"),   # an earlier run's
             answer(after, plain=True), answer(before), answer(after, date=""), answer(after, date="Date: soon\r\n"),
             answer(after, uid=UID + "-2"), answer(after, uid="x" + UID),
             answer(after, method="REQUEST"), answer(after, his=f"PARTSTAT=ACCEPTED:mailto:{ME}"),              # not his Maybe
             answer(after, his=f"PARTSTAT=TENTATIVE:mailto:{HOST}")]
    for mail in stale:
        assert cloud.mailed(ME, UID, asked, Box(mail)) == "untold"
    assert cloud.mailed(ME, UID, asked, Box(*stale)) == cloud.mailed(ME, UID, asked, Box()) == "untold"
    assert cloud.mailed(ME, UID, asked, Box(*stale, true)) == "yes"
    assert cloud.mailed(ME, UID, asked, Box(*stale, answer(after, his=f'PARTSTAT=TENTATIVE;SENT-BY="mailto:a@b.org":mailto:{ME}'))) == "name"
    assert cloud.mailed(ME, UID.upper(), asked, Box(true)) == cloud.mailed(ME, UID, asked, Box(answer(after, uid=UID.upper()))) == "yes"
    both = answer(after, his=f"PARTSTAT=TENTATIVE:mailto:{ME}\r\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:x@example.org")
    assert cloud.mailed(ME, UID, asked, Box(both)) == "yes"              # his own line only: a reply has no word on others
    others = Box(answer(after, HOST), answer(after, "x@example.org"), answer(before))
    assert cloud.mailed(ME.upper(), UID, asked, Box(true)) == "yes" and cloud.mailed(ME, UID, asked, others) == "untold"
    assert others.opened == []                                           # nobody else's mail is opened, nor an old one
    w.x["mine"] = []
    with pytest.raises(Stop):
        cloud.ready(ME)


GM, OLD = "@".join(("guest", "gmail.com")), "@".join(("Guest", "GoogleMail.com"))      # one mailbox, by both its names


@pytest.mark.parametrize("sender", [GM, OLD])
@pytest.mark.parametrize("his", [
    f"PARTSTAT=TENTATIVE:MAILTO:{OLD}", f"PARTSTAT=TENTATIVE:mailto:{GM}?subject=x", f"PARTSTAT=TENTATIVE:mailto:{GM};X-A=1",
    f"PARTSTAT=TENTATIVE:mailto:{GM} ", f"CN=A;PARTSTAT=TENTA\r\n TIVE:mai\r\n\tlto:{GM[:8]}\r\n {GM[8:]}",
    f"PARTSTAT=TENTATIVE:mailto:{GM[:8]}\n {GM[8:]}"])
def test_his_line_in_a_reply_is_found_however_it_is_written(world, clock, his, sender):
    w = world()
    cloud = invite_test.Cloud(w.client, w)
    cloud.ready(GM)
    for gmail in (GM, OLD):
        assert cloud.mailed(gmail, UID, clock(), Box(answer(clock() + timedelta(minutes=2), sender, his=his))) == "yes"
        said = f"ATTENDEE;{his}\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:{HOST}?x=1\r\n".encode()      # and on iCloud's own copy
        assert invite_test._says(invite_test._lines(said), gmail, cloud.mine) == "yes"
        assert invite_test._says(invite_test._lines(said.replace(b"ACCEPTED", b"DECLINED")), gmail, cloud.mine) == "guests"
    other = invite_test._lines(b"ATTENDEE;PARTSTAT=TENTATIVE:mailto:a@example.org\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:" + OLD.encode())
    assert invite_test._says(other, "a@example.org", {OLD.lower()}) == invite_test._says(other, "a@example.org", {GM}) == "yes"


@pytest.mark.parametrize("his", [
    "PARTSTAT=TENTATIVE:mailto:", "PARTSTAT=TENTATIVE:mailto:?x=1", "PARTSTAT=TENTATIVE", f"PARTSTAT=TENTATIVE:mailto:{GM[:-1]}",
    f"PARTSTAT=TENTATIVE:mailto:x{GM}", f"PARTSTAT=TENTATIVE:mailto:{GM}.example.org",
    f"PARTSTAT=TENTATIVE:mailto:{GM}\r\nATTENDEE;PARTSTAT=DECLINED:mailto:{OLD}",          # two entries of his that differ
    f"PARTSTAT=DECLINED:mailto:{OLD}\r\nATTENDEE;PARTSTAT=TENTATIVE:mailto:{GM}"])
def test_no_match_is_never_it_works(world, clock, his):
    w = world()
    cloud = invite_test.Cloud(w.client, w)
    cloud.ready(GM)
    assert cloud.mailed(GM, UID, clock(), Box(answer(clock() + timedelta(minutes=2), GM, his=his))) == "untold"
    for gmail in (GM, "", "?"):                                          # nor when there is no address to look for
        for mine in (None, cloud.mine):
            assert invite_test._says(invite_test._lines(f"ATTENDEE;{his}\r\n".encode()), gmail, mine) in ("", "guests")
            assert invite_test._says([], gmail, mine) == ""


def test_an_earlier_runs_late_mail_never_proves_a_second_run(world):
    """The whole way: the first run ended untold, its answer came to the inbox later, and the second one is told nothing."""
    w = world(told=False)
    assert "is told, in your name" in w.run() and w.proof() == "no"
    first, late = w.t._row()["uid"], w.clock()
    box, asked = Box(answer(late, uid=first)), []
    real = invite_test.Cloud.mailed
    w.t.cloud.mailed = lambda gmail, uid, since: asked.append((uid, since)) or real(w.t.cloud, gmail, uid, since, box)
    assert "is told, in your name" in w.run() and w.proof() == "no"
    assert asked[0][0] != first and asked[0][1] >= late


def test_cain_can_only_ask_for_the_card(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    w = World(ledger, clock)
    assert m.send(Handover(kind="fastpath", state="invite-test"))["status"] == "off"
    m.c.callbacks.invite_test = w.t
    out = m.send(Handover(kind="fastpath", state="invite-test"))
    assert out["status"] == "ok" and "only on his tap" in out["said"] and w.wrote == []
    assert "invite_test" in choices.STRONG_KINDS


def test_the_app_as_it_is_built_has_the_test_behind_the_card_and_in_its_loop(tmp_path, clock, monkeypatch):
    """The App's own build(): a name that isn't there would show only here."""
    if sys.platform == "win32":
        monkeypatch.setitem(sys.modules, "fcntl", SimpleNamespace(LOCK_EX=2, LOCK_NB=4, LOCK_UN=8, flock=lambda *a: None))
        monkeypatch.setattr(handover, "check_local", lambda path: None)      # it knows Linux file systems only
    from harness import __main__ as program
    from test_mail_judge_page import _shut
    controller, _, _ = program.build(str(tmp_path), port=0, family_port=0)
    try:
        controller._bind_owner(OWNER)
        t = controller.sync.invite_test
        assert controller.callbacks.invite_test is t and t.google is controller.sync.google
        assert t.offer(OWNER)[0] == "refused"                               # no calendar is set up in an empty folder
        t._put({"id": "x", "uid": "x", "chat": OWNER, "looked": "2020-01-01T00:00:00+00:00"}, step="asked")
        t.tick()
        assert not t._row()["looked"].startswith("2020") and "wrote" not in t._row()   # it ran, and with no iCloud wrote nothing
        for url in (ROOT + "/7/calendars/fam/x.ics", "https://example.com/" + OWN + "x.ics"):
            with pytest.raises(TransportError):
                t.cloud.transport.request("PUT", url)
    finally:
        _shut(controller)
