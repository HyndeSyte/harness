"""One live test, on his tap: can this App itself answer an invitation for him, and is whoever invited him told?

It never starts by itself. Cain asks for the card (keeper.sh fastpath invite-test), the card says what mail goes between
which two of his own addresses, and only his Go ahead starts it, once and within 10 minutes, or not at all: a long stop, or
records put back from a copy, never start it later. A second run needs a second card. It runs only between the two addresses
that its own card named.

From his own iCloud account it makes a calendar shared with no one, with one meeting on it: "Test, ignore", ten days
ahead at 3:00 AM, shown as free (so it is copied nowhere), his Gmail the only guest. iCloud mails that invitation. Once
it is on his Gmail calendar this App answers Maybe, with the very write a tap on his site would use (invites.py), and
the answer is read back on both sides. Then the meeting and its calendar are deleted, whatever happened before.

Each step is written down before it is done. A stop in the middle of one that writes ends the test and cleans up; a
stop in between goes on where it was. Only a whole yes is a proof (invites.PROOF), for the key, the calendar and the way of
writing it was made with: his own answer changed, no other guest's did, and it reached whoever invited him, in his name.
Then his site gets its buttons.
The log and the ledger hold no title, name or address. While calendar work is stopped, this waits too.
"""
from __future__ import annotations

import base64
import email
import email.utils
import hashlib
import imaplib
import json
import logging
import re
import ssl
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from urllib.parse import urljoin, urlsplit
from zoneinfo import ZoneInfo

from . import __version__, choices, invites, render
from .commands import is_paused
from .ledger import iso
from .net import CalDavTransport, TransportError, deadline

log = logging.getLogger("harness.invite_test")

ROW = "invite_test"
TITLE, OWN = "Test, ignore", "heycain-invitation-test/"
D, C = "{DAV:}", "{urn:ietf:params:xml:ns:caldav}"
EVERY = timedelta(seconds=20)
STEP = timedelta(minutes=10)                 # for the invitation to arrive, and for the answer to be seen
GONE = timedelta(minutes=3)                  # for iCloud's call-off to reach Gmail; then it is taken off there, no mail
LEFT = timedelta(minutes=30)                 # still there after this: he is told what is left, and it goes on trying
AGAIN = timedelta(minutes=10)
CARD_S = 24 * 3600
TRIES = 3                                    # when the meeting changed between the read and the write

NOT_RUN = {
    "late": "it couldn't start within 10 minutes of your tap, so no mail was sent",
    "other": "one of your two addresses, or Harness's Google key, changed since the card",
    "moving": "the meeting went on changing while Harness answered",
    "server": "iCloud named a server Harness doesn't use",
    "unread": "iCloud or Google couldn't be reached",
    "same": "iCloud counts your Gmail as your own address, so it would invite no one",
    "nomail": "your iCloud account has no iCloud mail address",
    "nosend": "iCloud doesn't send invitations for a program",
    "earlier": "something was still there from an earlier test",
    "make": "iCloud didn't take the test meeting",
    "absent": "the invitation didn't reach your Gmail calendar in 10 minutes",
    "shape": "the invitation came to your calendar in another shape",
    "broke": "Harness restarted in the middle",
    "unclear": "Google gave no clear answer"}
SAYS = {
    "yes": "It works: Harness can answer invitations for you, and whoever invited you is told. Your site shows Yes, Maybe "
           "and No on invitations from now on.",
    "no": "It doesn't work: Google doesn't let Harness answer for you. Your site goes on showing invitations without "
          "buttons.",
    "untold": "It doesn't work well enough: Harness set the answer, but nothing shows that whoever invited you is told, in "
              "your name. Your site goes on "
              "showing invitations without buttons.",
    "guests": "It doesn't work well enough: the answer changed another guest's entry too. Your site goes on showing "
              "invitations without buttons.",
    "name": "It doesn't work well enough: the answer reached whoever invited you, but not in your name. Your site goes on "
            "showing invitations without buttons."}


class Stop(Exception):
    """Ends the test; its word is a key of NOT_RUN."""

    def __init__(self, why):
        self.why = why


class Transport(CalDavTransport):
    """His iCloud, with two methods more, and no write but inside the test's own calendar."""
    METHODS = CalDavTransport.METHODS | {"OPTIONS", "MKCALENDAR"}

    def request(self, method, url, **more):
        if method not in ("PROPFIND", "OPTIONS", "GET") and f"/{OWN}" not in urlsplit(url).path:
            raise TransportError("blocked")
        return super().request(method, url, **more)


class Cloud:
    def __init__(self, client, transport):
        self.client, self.transport, self.at, self.me, self.mine = client, transport, "", "", set()

    def call(self, method, url, body=None, **headers):
        auth, base = self.client._auth() or ({}, "")
        if not base or urlsplit(url).netloc != urlsplit(base).netloc:
            raise Stop("server")
        return self.transport.request(method, url, headers={**auth, **headers}, body=body.encode() if body else None, timeout=20)

    def find(self, url, *names, depth="0"):
        r = self.call("PROPFIND", url, '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>'
                      + "".join(f"<{n}/>" for n in names) + "</d:prop></d:propfind>",
                      **{"Depth": depth, "Content-Type": "application/xml; charset=utf-8"})
        if r.status not in (207, 404):
            raise TransportError("unread")
        return ET.fromstring(r.body) if r.status == 207 else None

    def ready(self, gmail: str) -> None:
        """Where the test's calendar goes, and which address of his invites. Reads only."""
        base = (self.client._auth() or ({}, ""))[1]
        try:
            main = urljoin(base, self.find(base, "d:current-user-principal").findtext(f".//{D}current-user-principal/{D}href"))
            about = self.find(main, "c:calendar-home-set", "c:calendar-user-address-set")
            home = urljoin(main, about.findtext(f".//{C}calendar-home-set/{D}href"))
        except (AttributeError, TypeError, ET.ParseError):
            raise TransportError("unread") from None
        self.at = home.rstrip("/") + "/" + OWN
        mine = [h.text.strip()[7:].lower() for h in about.findall(f".//{C}calendar-user-address-set/{D}href")
                if (h.text or "").strip().lower().startswith("mailto:")]
        self.mine = set(mine)
        self.me = next((a for a in mine if a.endswith(("@icloud.com", "@me.com", "@mac.com"))), "")
        if gmail.lower() in mine:
            raise Stop("same")
        if not self.me:
            raise Stop("nomail")
        if "calendar-auto-schedule" not in self.call("OPTIONS", home).headers.get("dav", ""):
            raise Stop("nosend")

    def invite(self, uid: str, gmail: str, start: datetime, now: datetime) -> None:
        if self.call("MKCALENDAR", self.at).status != 201:
            raise Stop("make")
        made, begins, ends = (f"{t.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}" for t in (now, start, start + timedelta(minutes=15)))
        ics = "\r\n".join([
            "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//heycain//invitation test//EN", "BEGIN:VEVENT", f"UID:{uid}",
            f"DTSTAMP:{made}", f"DTSTART:{begins}", f"DTEND:{ends}", "SUMMARY:Test\\, ignore", "TRANSP:TRANSPARENT",
            f"ORGANIZER:mailto:{self.me}", f"ATTENDEE;PARTSTAT=ACCEPTED:mailto:{self.me}",
            f"ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{gmail}", "END:VEVENT", "END:VCALENDAR", ""])
        if self.call("PUT", self.at + uid + ".ics", ics, **{"Content-Type": "text/calendar; charset=utf-8",
                                                            "If-None-Match": "*"}).status not in (201, 204):
            raise Stop("make")

    def told(self, uid: str, gmail: str) -> str:
        """What iCloud's own copy of the meeting says (`_says`)."""
        r = self.call("GET", self.at + uid + ".ics")
        return _says(_lines(r.body), gmail, self.mine) if r.status == 200 else ""

    def clean(self) -> bool:
        """True once the test's calendar is gone. The meeting goes first, so that iCloud calls it off with the guest."""
        there = self.find(self.at, "d:getetag", depth="1")
        if there is None:
            return True
        for href in (h.text or "" for h in there.findall(f"./{D}response/{D}href")):
            if href.endswith(".ics"):
                self.call("DELETE", urljoin(self.at, href))
        self.call("DELETE", self.at)
        return self.find(self.at, "d:getetag") is None

    def mailed(self, gmail: str, uid: str, asked: datetime, box=imaplib.IMAP4_SSL) -> str:
        """Only when iCloud's copy shows no answer: did his Gmail's Maybe come to his iCloud inbox? Opened read-only. Of a
        mail with the test's title the head is read, and the rest only when his Gmail sent it after his tap (`asked`). It
        counts only as a calendar's reply for this run's own meeting (`uid`), so an earlier run's never does."""
        said = set()
        with box("imap.mail.me.com", ssl_context=ssl.create_default_context(), timeout=20) as m:
            m.login(self.me, base64.b64decode(self.client._auth()[0]["Authorization"][6:]).decode().split(":", 1)[1])
            m.select("INBOX", readonly=True)
            found = m.search(None, "SINCE", (asked - timedelta(days=1)).strftime("%d-%b-%Y"), "FROM", f'"{gmail.split("@")[0]}@"',
                             "SUBJECT", f'"{TITLE}"')[1][0].split()
            read = lambda n, what: email.message_from_bytes(m.fetch(n, f"(BODY.PEEK[{what})")[1][0][1])      # noqa: E731
            for n in found[-20:]:                # nothing is marked as read
                if _his(read(n, "HEADER]"), gmail, asked):
                    for part in read(n, "]<0.262144>").walk():
                        lines = _lines(part.get_payload(decode=True) or b"") if part.get_content_type() == "text/calendar" else ()
                        if "method:reply" in lines and f"uid:{uid.lower()}" in lines:
                            said.add(_says(lines, gmail))
        return next((s for s in ("yes", "name", "guests") if s in said), "untold")


def _his(head, gmail: str, asked: datetime) -> bool:
    """Whether his Gmail sent a mail, after his tap."""
    try:
        return _address(email.utils.parseaddr(str(head["From"]))[1]) == _address(gmail) \
            and email.utils.parsedate_to_datetime(str(head["Date"])) >= asked
    except (TypeError, ValueError):              # no date, or none with a zone
        return False


def _lines(ics: bytes) -> list[str]:
    return re.sub(r"\r?\n[ \t]", "", ics.decode("utf-8", "replace")).lower().splitlines()


def _address(who: str) -> str:
    """An address however it is written: any casing, Gmail by either of its names, and nothing that trails it."""
    return re.sub("@googlemail[.]com$", "@gmail.com", re.split("[?;]", who.lower())[0].strip())


def _says(lines: list[str], gmail: str, mine: set | None = None) -> str:
    """What a calendar's text says of his answer: "yes" when his Gmail answered Maybe, in its own name and with no other entry
    changed; "name", "guests", or "" while it shows no answer, or no entry of his. The one other guest is himself, by any
    address of his iCloud (`mine`), and accepted: the test wrote him so, and iCloud may leave that out. A mail's reply has no
    word on others (no `mine`)."""
    me, his, others, own = _address(gmail), [], [], {_address(a) for a in mine or ()}
    for line in lines:
        if line.startswith("attendee"):
            about, _, who = line.rpartition(":mailto:")
            (his if _address(who) == me else others).append((_address(who), about + ";"))
    if not me or not his or not all("partstat=tentative;" in about for _, about in his):
        return ""
    return "name" if any("sent-by=" in about for _, about in his) else "yes" if mine is None or all(
        who in own and ("partstat=accepted;" in about or "partstat=" not in about) for who, about in others) else "guests"


class InviteTest:
    """A row in the ledger's meta says where the test stands: asked, make, wait, answer, sent, told, clean, done."""

    def __init__(self, sync, client, transport):
        self.sync, self.ledger, self.google = sync, sync.ledger, sync.google
        self.cloud = Cloud(client, transport)

    def _row(self) -> dict:
        return json.loads(self.ledger.get_meta(ROW) or "{}")

    def _put(self, row: dict, **new) -> dict:
        row = {**row, **new, **({"at": self.ledger.now().isoformat()} if "step" in new else {})}
        with self.ledger.tx() as db:
            self.ledger.set_meta(ROW, json.dumps(row), db)
        return row

    def _keyed(self, *what) -> str:
        """An address kept without holding it, nor a hash that a guess could find: his Google key is in it."""
        return self.sync.invites.mark("test", hashlib.sha256(self.google.key().encode()).hexdigest(), what)

    def _others(self, e: dict) -> str:
        """Every other guest's entry on Google's copy."""
        return self._keyed([a for a in e.get("attendees") or [] if not a.get("self")])

    def _running(self) -> bool:
        return self._row().get("step", "done") != "done"

    # -- the card ------------------------------------------------------------------------------------
    def offer(self, chat_id: int) -> tuple[str, str]:
        """Cain asked for the card. Reads iCloud to name the address; writes nothing and starts nothing."""
        gmail = self.sync.address_fn() or ""
        if not chat_id or not gmail or is_paused(self.ledger):
            return "refused", "There's no Gmail calendar or owner to ask, or calendar work is stopped. No card was sent."
        if self.ledger.db.execute("SELECT 1 FROM choices WHERE kind='invite_test' AND target=? AND consumed_at IS NULL AND "
                                  "expires_at>?", (f"run {self.ledger.get_meta(ROW + '_card')}", iso(self.ledger.now()))).fetchone():
            return "ok", "He has the card for the test already, and it waits for his tap. No second one was sent."
        if self._running() or not self.cloud.client.configured():
            return "refused", "The test is running now, or iCloud isn't set up in Harness. No card was sent."
        try:
            with deadline(40):
                self.cloud.ready(gmail)
        except (Stop, TransportError) as e:
            return "refused", f"No card was sent: {NOT_RUN[e.why if isinstance(e, Stop) else 'unread']}."
        ident = uuid.uuid4().hex[:12]
        with self.ledger.tx() as db:
            run = choices.mint(self.ledger, kind="invite_test", target=f"run {ident}", chat_id=chat_id, ttl_s=CARD_S, db=db)
            leave = choices.mint(self.ledger, kind="invite_test", target=f"leave {ident}", chat_id=chat_id, ttl_s=CARD_S, db=db)
            self.ledger.set_meta(ROW + "_card", ident, db)
            self.ledger.set_meta(ROW + "_between", self._keyed(self.cloud.me, gmail.lower()), db)
            self.ledger.enqueue(chat_id=chat_id, kind="notice", text=render.fit(
                "<b>Can Harness answer invitations for you? One test.</b> If it works, your site gets Yes, Maybe and No, and a "
                "tap there emails your answer to whoever invited you.\n"
                f"Your iCloud ({render.escape(self.cloud.me)}) invites your Gmail ({render.escape(gmail)}) to \"{TITLE}\". "
                "Harness answers Maybe, reads the answer on both sides and deletes the meeting. That's about three emails, "
                "only between those two addresses. If iCloud's calendar doesn't show the answer, Harness looks for it in "
                "your iCloud inbox, in mail from your Gmail with that title. It takes up to 25 minutes."),
                buttons=[[("Go ahead", choices.callback_data(run)), ("Not now", choices.callback_data(leave))]],
                binds=[{"type": "choice", "nonce": n} for n in (run, leave)], db=db)
            self.ledger.event("invite_test", {"step": "offered"}, db=db)
        return "ok", "He has a card for the test. It starts only on his tap. Nothing was sent or changed yet."

    def on_choice(self, target: str) -> str:
        do, _, ident = (target or "").partition(" ")
        with self.ledger.tx() as db:             # the card is used up and the test asked for in one write, or neither
            if not ident or ident != (self.ledger.get_meta(ROW + "_card") or ""):
                return "That card isn't the current one, so nothing changed."
            running = self._running()
            self.ledger.set_meta(ROW + "_card", "", db)
            if do != "run":
                return "Left. No test was run."
            if running:
                return "The test before this one isn't over yet, so no other was started."
            chat = db.execute("SELECT chat_id FROM choices WHERE kind='invite_test' AND target=?", (target,)).fetchone()[0]
            now = self.ledger.now().isoformat()
            self.ledger.set_meta(ROW, json.dumps({
                "id": ident, "uid": f"heycain-test-{ident}", "chat": chat, "asked": now, "at": now, "step": "asked",
                "between": self.ledger.get_meta(ROW + "_between")}), db)
        return "The test is running. The result comes here in up to 25 minutes."

    # -- the test ------------------------------------------------------------------------------------
    def tick(self) -> None:
        """Each turn of the App's loop. Never raises."""
        now, row = self.ledger.now(), {}
        try:
            row = self._row()
            every = AGAIN if row.get("said") else EVERY
            if row.get("step", "done") == "done" or is_paused(self.ledger) \
                    or timedelta(0) <= now - datetime.fromisoformat(row.get("looked", row["at"])) < every:
                return
            row = self._put(row, looked=now.isoformat())
            with deadline(60):
                getattr(self, "_" + row["step"])(row, now, now - datetime.fromisoformat(row["at"]))
        except Stop as e:
            if row["step"] != "clean":           # while cleaning up it only goes on trying
                self._end(self._row(), e.why)
        except Exception as e:                   # noqa: BLE001: tried again until the step's time is up
            log.warning("the invitation test: %s in step %s", type(e).__name__, row.get("step"))
            if row.get("step") not in (None, "clean") and now - datetime.fromisoformat(row["at"]) >= STEP + timedelta(minutes=2):
                self._end(self._row(), "unread")

    def _asked(self, row, now, since) -> None:
        if not timedelta(0) <= since < STEP:
            raise Stop("late")
        gmail = self._between(row)
        if self.cloud.find(self.cloud.at, "d:getetag") is not None:
            self._put(row, wrote=True)           # only this test makes that calendar: it is cleaned up first
            raise Stop("earlier")
        start = (now.astimezone(ZoneInfo(self.sync.tz)) + timedelta(days=10)).replace(hour=3, minute=0, second=0, microsecond=0)
        row = self._put(row, step="make", wrote=True)
        try:
            self.cloud.invite(row["uid"], gmail, start, now)
        except TransportError:
            raise Stop("make") from None
        self._put(row, step="wait")

    def _between(self, row) -> str:
        """His Gmail address, once both are read anew and still are the two that the card named."""
        gmail = self.sync.address_fn() or ""
        self.cloud.ready(gmail)
        if self._keyed(self.cloud.me, gmail.lower()) != row.get("between"):
            raise Stop("other")
        return gmail

    def _make(self, row, now, since) -> None:
        raise Stop("broke")                      # stopped while it wrote: what is there isn't known, so it is cleaned up

    _answer = _make

    def _copy(self, row) -> dict | None:
        """The test meeting on his Gmail calendar, by its own id."""
        found = self.google.by_ical_uid(self.sync.address_fn() or "", row["uid"])
        if found is None:
            raise TransportError("unread")
        return next((e for e in found if e.get("status") != "cancelled"), None)

    def _wait(self, row, now, since) -> None:
        e = self._copy(row)
        if e is None:
            if since >= STEP:
                raise Stop("absent")
            return
        guests = e.get("attendees") or []
        if e.get("summary") != TITLE or e.get("transparency") != "transparent" or (e.get("organizer") or {}).get("self") \
                or len(guests) > 2 or invites._status(e) != "needsAction":
            raise Stop("shape")
        if row.get("tries", 0) >= TRIES:
            raise Stop("moving")
        gmail = self._between(row)
        maker = e.get("creator") or {}
        row = self._put(row, step="answer", others=self._others(e), tries=row.get("tries", 0) + 1,
                        maker="doesn't name" if not maker.get("email") else "names him as" if maker.get("self") else "names")
        got = self.google.answer(gmail, e["id"], invites.answer_body(e, "tentative"), e.get("etag"))
        if got.kind == "changed":                # nothing was written: read again
            self._put(row, step="wait")
        else:
            self._put(row, step="sent", said_by_google=got.kind)

    def _sent(self, row, now, since) -> None:
        self._between(row)
        e = self._copy(row) or {}
        if invites._status(e) == "tentative":
            if self._others(e) != row["others"]:
                self._end(row, "guests")
            else:
                self._put(row, step="told")
        else:
            self._end(row, "no" if row["said_by_google"] in ("ok", "denied", "failed") else "unclear")

    def _told(self, row, now, since) -> None:
        gmail = self._between(row)
        said = self.cloud.told(row["uid"], gmail)
        if said:
            self._end(row, said)
        elif since >= STEP:
            self._end(row, self.cloud.mailed(gmail, row["uid"], datetime.fromisoformat(row["asked"])))

    def _end(self, row: dict, result: str) -> None:
        """The result is kept at once; he hears it when what the test made is gone."""
        if result in SAYS:
            self.ledger.set_meta(invites.PROOF, invites.proven(self.google, self.sync.address_fn() or "") if result == "yes" else "no")
            self.ledger.event("invite_test", {"step": "result", "result": result, "version": __version__})
        log.info("the invitation test: %s, version %s%s", result, __version__,
                 f", Google {row['maker']} who made an invitation" if "maker" in row else "")
        self._put(row, step="clean", result=result)

    def _clean(self, row, now, since) -> None:
        gone, cloud, theirs = False, False, False
        try:
            if "wrote" not in row:               # it never came to writing anything
                gone = cloud = theirs = True
            else:
                if not self.cloud.at:            # after a restart
                    try:
                        self.cloud.ready(self.sync.address_fn() or "")
                    except Stop:
                        if not self.cloud.at:
                            raise TransportError("unread") from None
                cloud = self.cloud.clean()
                e = self._copy(row)
                if e is not None and cloud and since >= GONE:
                    self.google.drop(self.sync.address_fn(), e["id"], None)
                    e = self._copy(row)
                theirs = e is None
                gone = cloud and theirs
        finally:
            if gone or since >= LEFT and not row.get("said"):
                self._say(row, "" if gone else " and ".join([*([] if cloud else ["on your iCloud"]), *([] if theirs else ["on your Gmail calendar"])]))

    def _say(self, row: dict, left: str) -> None:
        result = row["result"]
        text = SAYS.get(result) or f"The test didn't settle it: {NOT_RUN[result]}. Nothing about your site changed."
        if row.get("said"):
            text = f"What was left of the test \"{TITLE}\" is deleted now."
        elif left:
            text += f" The meeting \"{TITLE}\" may still be {left}; Harness goes on trying to delete it."
        elif "wrote" in row:
            text += " The test meeting is deleted."
        with self.ledger.tx() as db:
            self.ledger.enqueue(chat_id=row["chat"], kind="notice", text=render.fit(render.escape(text)), db=db)
            self.ledger.event("invite_test", {"step": "left" if left else "done", "result": result}, db=db)
            self.ledger.set_meta(ROW, json.dumps({**row, "said": True, **({} if left else {"step": "done"})}), db)
