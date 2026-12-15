"""Invitation updates are applied only from mail Gmail vouches for (imip.py): the From address and the ORGANIZER are both
written by the sender, so an update with a higher SEQUENCE needs Gmail's own Authentication-Results (the topmost one from
mx.google.com) to show dmarc=pass for the From domain, or dkim=pass signed by it or a parent of it. All names and
addresses are invented."""
from types import SimpleNamespace

from harness import imip

TZ = "America/Chicago"
ORG = "coach@club.example.org"
UID = "practice-1@club.example.org"

ICS = """BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Example//EN
METHOD:REQUEST
BEGIN:VEVENT
UID:{uid}
SEQUENCE:{seq}
ORGANIZER:mailto:{org}
DTSTART:20261215T170000Z
DTEND:20261215T180000Z
SUMMARY:Practice
LOCATION:North field
END:VEVENT
END:VCALENDAR
"""


def mail(results=(), frm=ORG, seq=3) -> bytes:
    head = "".join(f"Authentication-Results: {r}\r\n" for r in results)
    return (head + f"From: Coach <{frm}>\r\nTo: owner@example.com\r\nSubject: Updated: Practice\r\n"
            "Message-ID: <m1@club.example.org>\r\nMIME-Version: 1.0\r\n"
            "Content-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\r\n"
            + ICS.format(uid=UID, seq=seq, org=ORG).replace("\n", "\r\n")).encode()


class FakeGoogle:
    def __init__(self):
        self.event = {"id": "ev1", "etag": '"e1"', "status": "confirmed", "summary": "Practice", "sequence": 1,
                      "organizer": {"email": ORG}}
        self.lookups = 0
        self.writes = []

    def by_ical_uid(self, address, ical_uid):
        self.lookups += 1
        return [self.event] if ical_uid == UID else []

    def change(self, address, uid, fields, etag):
        self.writes.append(("change", uid, fields))
        return SimpleNamespace(kind="ok")

    def drop(self, address, uid, etag):
        self.writes.append(("drop", uid))
        return SimpleNamespace(kind="ok")


def run(raw: bytes):
    frm, _mid, authenticated = imip.sender(raw)
    google = FakeGoogle()
    [inv] = imip.invites(raw, TZ)
    outcome, line = imip.apply(google, "owner@example.com", inv, frm, TZ, authenticated)
    return outcome, line, google, authenticated


DMARC_PASS = ("mx.google.com; dkim=pass header.i=@club.example.org header.s=s1 header.b=abc; "
              "spf=pass (google.com: domain of coach@club.example.org designates 192.0.2.1 as permitted sender) "
              "smtp.mailfrom=coach@club.example.org; dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=club.example.org")


def test_genuine_update_with_aligned_dmarc_pass_is_applied():
    outcome, line, google, authenticated = run(mail([DMARC_PASS]))
    assert authenticated
    assert outcome == "done" and "Moved" in line
    assert [w[0] for w in google.writes] == ["change"]


def test_forged_from_with_no_authentication_results_writes_nothing():
    outcome, line, google, authenticated = run(mail([]))
    assert not authenticated
    assert (outcome, line, google.writes) == ("skipped", "", [])
    assert google.lookups == 0               # turned down before his calendar is even read


def test_forged_from_with_dmarc_fail_writes_nothing():
    forged = ("mx.google.com; spf=pass (google.com: domain of x@attacker.example designates 198.51.100.7 as "
              "permitted sender) smtp.mailfrom=x@attacker.example; dmarc=fail (p=NONE sp=NONE dis=NONE) "
              "header.from=club.example.org")
    outcome, _line, google, authenticated = run(mail([forged]))
    assert not authenticated and outcome == "skipped" and google.writes == []


def test_results_from_another_authserv_id_are_not_believed():
    planted = "mail.attacker.example; dmarc=pass header.from=club.example.org; dkim=pass header.d=club.example.org"
    outcome, _line, google, authenticated = run(mail([planted]))
    assert not authenticated and outcome == "skipped" and google.writes == []


def test_only_the_topmost_google_header_counts():
    # Gmail prepends its own verdict on top; one lower down claiming mx.google.com was written by the sender.
    google_says = "mx.google.com; spf=softfail smtp.mailfrom=x@attacker.example; dmarc=fail header.from=club.example.org"
    planted = "mx.google.com; dmarc=pass header.from=club.example.org"
    outcome, _line, google, authenticated = run(mail([google_says, planted]))
    assert not authenticated and outcome == "skipped" and google.writes == []


def test_dkim_pass_for_an_unrelated_domain_writes_nothing():
    for signer in ("header.d=attacker.example", "header.d=example.org.attacker.example",
                   "header.d=notclub.example.org", "header.i=@attacker.example"):
        outcome, _line, google, authenticated = run(mail([f"mx.google.com; dkim=pass {signer} header.s=s1"]))
        assert not authenticated, signer
        assert outcome == "skipped" and google.writes == [], signer


def test_dkim_pass_by_the_domain_or_a_parent_of_it_counts():
    for signer in ("header.d=club.example.org", "header.d=example.org", "header.d=CLUB.Example.ORG",
                   "header.i=@club.example.org"):
        outcome, _line, google, authenticated = run(mail([f"mx.google.com; dkim=pass {signer} header.s=s1"]))
        assert authenticated, signer
        assert outcome == "done" and len(google.writes) == 1, signer


def test_a_comment_or_quoted_value_cannot_add_a_passing_result():
    tricks = [
        "mx.google.com; spf=pass (google.com: x; dmarc=pass header.from=club.example.org) smtp.mailfrom=a@b.example",
        'mx.google.com; spf=pass smtp.mailfrom="x;dmarc=pass header.from=club.example.org"@attacker.example',
        "mx.google.com; dmarc=pass header.from=attacker.example",
    ]
    for value in tricks:
        outcome, _line, google, authenticated = run(mail([value]))
        assert not authenticated, value
        assert outcome == "skipped" and google.writes == [], value


def test_check_names_why_an_unauthenticated_update_is_refused():
    [inv] = imip.invites(mail([]), TZ)
    event = FakeGoogle().event
    assert "no passing DMARC or DKIM" in imip.check(inv, ORG, event, False)
    assert imip.check(inv, ORG, event, True) == ""
