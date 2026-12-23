"""An invitation update Google didn't answer on is kept and tried again (mail_dates._apply_invites): the mail read has
already moved past its email, so without this it would be lost for good. One still unanswered after a day is given up
on with one line to him. The authenticated flag from imip.sender reaches imip.check. All names and addresses are
invented."""
from types import SimpleNamespace

from harness import imip
from harness.mail_dates import MailDates

TZ = "America/Chicago"
GMAIL = "owner@example.com"
ORG = "coach@club.example.org"
UID = "practice-1@club.example.org"
GOOGLE_OK = ("mx.google.com; dkim=pass header.i=@club.example.org header.s=s1; "
             "dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=club.example.org")

ICS = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Example//EN\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\n"
       f"UID:{UID}\r\nSEQUENCE:3\r\nORGANIZER:mailto:{ORG}\r\nDTSTART:20261215T170000Z\r\n"
       "DTEND:20261215T180000Z\r\nSUMMARY:Practice\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")


def invite_mail(results=(GOOGLE_OK,), mid="<m1@club.example.org>") -> bytes:
    head = "".join(f"Authentication-Results: {r}\r\n" for r in results)
    return (head + f"From: Coach <{ORG}>\r\nTo: {GMAIL}\r\nSubject: Updated: Practice\r\n"
            f"Message-ID: {mid}\r\nMIME-Version: 1.0\r\n"
            "Content-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\r\n" + ICS).encode()


class Google:
    """Answers nothing (by_ical_uid None) while silent is set."""

    def __init__(self):
        self.silent = False
        self.event = {"id": "ev1", "etag": '"e1"', "status": "confirmed", "summary": "Practice", "sequence": 1,
                      "organizer": {"email": ORG}}
        self.writes = []

    def configured(self):
        return True

    def by_ical_uid(self, address, ical_uid):
        return None if self.silent else [self.event]

    def change(self, address, uid, fields, etag):
        self.writes.append(fields)
        return SimpleNamespace(kind="ok")

    def drop(self, address, uid, etag):
        self.writes.append("drop")
        return SimpleNamespace(kind="ok")


class Md(MailDates):
    def __init__(self, ledger, google):
        self.ledger, self.google, self.tz, self.chat_id = ledger, google, TZ, 7
        self.address = lambda: GMAIL
        self.on = True
        self.writes_on = lambda: self.on


class Box:
    def __init__(self, raw):
        self.raw = raw

    def calendar_raw(self, m):
        return self.raw


def read(md, raw):
    """What one read of the mail hands _apply_invites, through _invites_in."""
    r = SimpleNamespace(invites=[])
    md._invites_in(Box(raw), SimpleNamespace(message_id="<m1@club.example.org>", uid=1), r)
    return r.invites


def said(ledger):
    return [r["text"] for r in ledger.db.execute("SELECT text FROM outbox WHERE kind='reply'")]


def test_the_authenticated_flag_reaches_check(ledger):
    g = Google()
    md = Md(ledger, g)
    [(_key, frm, _inv, authenticated)] = read(md, invite_mail(results=()))
    assert frm == ORG and authenticated is False
    md._apply_invites(read(md, invite_mail(results=())))
    assert g.writes == [] and said(ledger) == []                 # a forged From writes nothing
    md._apply_invites(read(md, invite_mail(mid="<m2@club.example.org>")))
    assert len(g.writes) == 1                                    # the genuine one still applies


def test_an_unknown_outcome_is_retried_on_the_next_read_and_applied(ledger, clock):
    g = Google()
    md = Md(ledger, g)
    g.silent = True
    md._apply_invites(read(md, invite_mail()))
    assert g.writes == [] and said(ledger) == []
    assert ledger.get_meta(imip.seen_key("<m1@club.example.org>", b"")) is None
    clock.advance(minutes=5)
    g.silent = False
    md._apply_invites([])                                        # the next read: that email isn't read again
    assert len(g.writes) == 1 and g.writes[0]["sequence"] == 3
    assert len(said(ledger)) == 1 and "Moved" in said(ledger)[0]
    md._apply_invites([])
    md._apply_invites(read(md, invite_mail()))                   # the same email read again: taken once
    assert len(g.writes) == 1 and len(said(ledger)) == 1


def test_one_still_unknown_after_a_day_gives_one_line_and_stops(ledger, clock):
    g = Google()
    md = Md(ledger, g)
    g.silent = True
    md._apply_invites(read(md, invite_mail()))
    for _ in range(4):
        clock.advance(hours=5)
        md._apply_invites([])
    assert said(ledger) == []                                    # 20 hours: still trying, nothing said
    clock.advance(hours=5)
    md._apply_invites([])
    lines = said(ledger)
    assert len(lines) == 1 and "couldn't be applied" in lines[0] and ORG in lines[0] and "—" not in lines[0]
    g.silent = False
    md._apply_invites([])
    clock.advance(days=1)
    md._apply_invites([])
    assert g.writes == [] and len(said(ledger)) == 1             # given up: never tried or said again


def test_with_the_option_off_an_update_is_neither_written_nor_kept(ledger):
    g = Google()
    md = Md(ledger, g)
    md.on = False
    md._apply_invites(read(md, invite_mail()))
    assert g.writes == [] and said(ledger) == [] and md._invite_retries() == []
    md.on = True
    md._apply_invites([])
    assert g.writes == []                                        # read while off: not written later either
    md._apply_invites(read(md, invite_mail(mid="<m2@club.example.org>")))
    assert len(g.writes) == 1                                    # on again, a new one goes


def test_one_waiting_unsent_when_the_option_goes_off_is_dropped_quietly(ledger):
    g = Google()
    md = Md(ledger, g)
    g.silent = True
    md._apply_invites(read(md, invite_mail()))                   # kept: his calendar gave no answer
    g.silent, md.on = False, False
    md._apply_invites([])
    md.on = True
    md._apply_invites([])
    assert g.writes == [] and said(ledger) == [] and md._invite_retries() == []


def test_one_half_done_when_the_option_goes_off_is_looked_at_and_never_written_again(ledger):
    g = Google()
    md = Md(ledger, g)
    g.change = lambda *a: g.writes.append("sent") or SimpleNamespace(kind="unknown", status=None)
    md._apply_invites(read(md, invite_mail()))                   # sent once, no clear answer
    assert g.writes == ["sent"] and md._invite_retries()[0]["sent"]["etag"]
    md.on = False
    md._apply_invites([])
    assert g.writes == ["sent"] and md._invite_retries() == []
    [line] = said(ledger)
    assert "Your Gmail calendar shows" in line and "leaving it as it is" in line
