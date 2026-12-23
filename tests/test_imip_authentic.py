"""Invitation updates are applied only from mail Gmail vouches for (imip.py): the From address and the ORGANIZER are both
written by the sender, so an update needs Gmail's own Authentication-Results header, where Gmail puts it and in the
plain form Gmail writes, to show exactly one dmarc result, a pass for the From domain (or, with no dmarc result at all,
dkim=pass signed by it or a parent of it). Anything unusual is not proof. All names and addresses are invented."""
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


def mail(results=(), frm=ORG, seq=3, above="", from_line=None) -> bytes:
    head = above + "".join(f"Authentication-Results: {r}\r\n" for r in results)
    return (head + f"From: {from_line or f'Coach <{frm}>'}\r\nTo: owner@example.com\r\nSubject: Updated: Practice\r\n"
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


# The lines Gmail itself writes above its verdict when it takes an email in.
DELIVERY = ("Delivered-To: owner@example.com\r\n"
            "Received: by 2002:a05:6000:1:b0:123:4567:89ab with SMTP id x1csp123456wrs;\r\n"
            "        Tue, 15 Dec 2026 09:00:01 -0800 (PST)\r\n"
            "X-Google-Smtp-Source: AGHT+IExampleExampleExample/Example+Example==\r\n"
            "X-Received: by 2002:a05:620a:1:b0:123:4567:89ab with SMTP id y2mr1234567qkb.1.1765818001234;\r\n"
            "        Tue, 15 Dec 2026 09:00:01 -0800 (PST)\r\n"
            "ARC-Seal: i=1; a=rsa-sha256; t=1765818001; cv=none;\r\n        d=google.com; s=arc-20240605;\r\n"
            "        b=Example/Example+Example==\r\n"
            "ARC-Message-Signature: i=1; a=rsa-sha256; c=relaxed/relaxed; d=google.com; s=arc-20240605;\r\n"
            "        h=to:from:subject:message-id:date:mime-version; bh=Example=;\r\n        b=Example==\r\n"
            "ARC-Authentication-Results: i=1; mx.google.com;\r\n"
            "       dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=elsewhere.example\r\n"
            "Return-Path: <bounce@mail.club.example.org>\r\n"
            "Received: from mail.club.example.org (mail.club.example.org. [192.0.2.1])\r\n"
            "        by mx.google.com with ESMTPS id z3si1234567qkb.1.2026.12.15.09.00.00\r\n"
            "        for <owner@example.com>\r\n        (version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384 bits=256/256);\r\n"
            "        Tue, 15 Dec 2026 09:00:01 -0800 (PST)\r\n"
            "Received-SPF: pass (google.com: domain of bounce@mail.club.example.org designates 192.0.2.1 as "
            "permitted sender) client-ip=192.0.2.1;\r\n")
F = "\r\n       "                                 # Gmail folds its verdict, one result a line

# The forms real senders' mail takes in Gmail's verdict; each is for From: coach@club.example.org.
ORDINARY = {
    "a calendar service, two signatures, a quoted value, a result after dmarc":
        "mx.google.com;" + F + 'dkim=pass header.i=@calendar.example header.s=20230601 header.b="K7/x+Yz=";'
        + F + "dkim=pass header.i=@club.example.org header.s=20230601 header.b=AbCdEfGh;"
        + F + "spf=pass (google.com: domain of 3abcDEF-xyz_123@calendar-server.bounces.calendar.example designates "
        "209.85.220.73 as permitted sender) smtp.mailfrom=3abcDEF-xyz_123@calendar-server.bounces.calendar.example;"
        + F + "dmarc=pass (p=NONE sp=QUARANTINE dis=NONE) header.from=club.example.org;"
        + F + "dara=pass header.i=@club.example.org",
    "a hosted mailbox: an arc result whose comment names dmarc, an IPv6 sender":
        "mx.google.com;" + F + "dkim=pass header.i=@club.example.org header.s=selector1 header.b=Zz9Yy8Xx;"
        + F + "arc=pass (i=1 spf=pass spfdomain=club.example.org dkim=pass dkdomain=club.example.org dmarc=pass "
        "fromdomain=club.example.org);"
        + F + "spf=pass (google.com: domain of coach@club.example.org designates 2a01:111:f403:2412::700 as permitted "
        "sender) smtp.mailfrom=coach@club.example.org;"
        + F + "dmarc=pass (p=QUARANTINE sp=QUARANTINE dis=NONE) header.from=club.example.org",
    "a ticket seller through a mailing service, the bounce address its own":
        "mx.google.com;" + F + "dkim=pass header.i=@club.example.org header.s=s1 header.b=abc12345;"
        + F + 'dkim=pass header.i=@sender.example header.s=s2 header.b="b/c+d123";'
        + F + "spf=pass (google.com: domain of bounces+1234-ab12-owner=example.com@em.club.example.org designates "
        "198.51.100.9 as permitted sender) smtp.mailfrom=\"bounces+1234-ab12-o'neil_x=example.com@em.club.example.org\";"
        + F + "dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=club.example.org",
    "forwarded or through a group: the forwarder's spf, a signature that broke, one that held":
        "mx.google.com;" + F + "dkim=neutral (body hash did not verify) header.i=@list.example header.s=l1 "
        "header.b=Qq1Ww2Ee;" + F + "dkim=pass header.i=@club.example.org header.s=s1 header.b=abc12345;"
        + F + "arc=pass (i=2 spf=pass spfdomain=club.example.org dkim=pass dkdomain=club.example.org dmarc=pass "
        "fromdomain=club.example.org);"
        + F + "spf=softfail (google.com: domain of transitioning SRS0=aB1c=XY=club.example.org=coach@fwd.example does "
        "not designate 203.0.113.7 as permitted sender) smtp.mailfrom=SRS0=aB1c=XY=club.example.org=coach@fwd.example;"
        + F + "dmarc=pass (p=REJECT sp=REJECT dis=NONE arc=pass) header.from=club.example.org",
    "upper case, on one line":
        "MX.GOOGLE.COM; DKIM=PASS HEADER.I=@CLUB.EXAMPLE.ORG HEADER.S=S1; SPF=PASS (GOOGLE.COM: DOMAIN OF "
        "COACH@CLUB.EXAMPLE.ORG DESIGNATES 192.0.2.1 AS PERMITTED SENDER) SMTP.MAILFROM=COACH@CLUB.EXAMPLE.ORG; "
        "DMARC=PASS (P=NONE SP=NONE DIS=NONE) HEADER.FROM=Club.Example.ORG",
    "a domain with no policy published: no dmarc result, its own signature":
        "mx.google.com;" + F + "dkim=pass header.i=@club.example.org header.s=s1 header.b=abc12345;"
        + F + "spf=neutral (google.com: 192.0.2.1 is neither permitted nor denied by best guess record for domain of "
        "coach@club.example.org) smtp.mailfrom=coach@club.example.org",
}
# What the sender's own servers add lower down, an earlier Gmail hop of forwarded mail included: never read.
BELOW = ("Authentication-Results: spf=fail (sender IP is 192.0.2.1) smtp.mailfrom=elsewhere.example; dkim=none "
         "(message not signed) header.d=none;dmarc=fail action=none header.from=elsewhere.example;compauth=fail\r\n"
         "Received: from a.example by b.example; Tue, 15 Dec 2026 08:59:59 -0800\r\n"
         "Authentication-Results: mx.google.com; dmarc=fail header.from=elsewhere.example\r\n")


def test_ordinary_mail_is_still_proven_and_applied():
    for name, value in ORDINARY.items():
        for from_line in ("Coach <coach@club.example.org>", "coach@club.example.org", '"Field, North" <Coach@Club.Example.org>',
                          '"coach@club.example.org" <coach@club.example.org>', "=?utf-8?q?Co=C3=A4ch?=\r\n <coach@club.example.org>"):
            raw = mail([value], above=DELIVERY, from_line=from_line).replace(b"From:", BELOW.encode() + b"From:", 1)
            outcome, _line, google, authenticated = run(raw)
            assert authenticated, (name, from_line)
            assert outcome == "done" and len(google.writes) == 1, (name, from_line)


PASS = "dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=club.example.org"


def test_a_verdict_not_in_the_plain_form_gmail_writes_is_not_proof():
    spf = "spf=pass (google.com: domain of %s designates 192.0.2.1 as permitted sender) smtp.mailfrom=%s; "
    odd = {
        "a second dmarc result": "dmarc=none header.from=club.example.org; " + PASS,
        "a dmarc result that isn't a pass, beside a passing signature": "dkim=pass header.i=@club.example.org; "
                                                                        "dmarc=fail header.from=club.example.org",
        "a dmarc result for another domain": "dmarc=pass header.from=example.org",
        "a dmarc result with another property": "dmarc=pass header.from=club.example.org policy.x=y",
        "a quoted word in a comment": spf % ('"a b"@club.example.org', "a@club.example.org") + PASS,
        "a quoted value with a space": spf % ("a@club.example.org", '"a b"@club.example.org') + PASS,
        "a quoted value with a bracket": spf % ("a@club.example.org", '"a(b"') + PASS,
        "a backslash": spf % ("a@club.example.org", "a\\b@club.example.org") + PASS,
        "a comment in a comment": "dkim=pass (ok (really)) header.i=@club.example.org; " + PASS,
        "a ; in a comment": "dkim=pass (ok; fine) header.i=@club.example.org; " + PASS,
        "a bracket left open": "dkim=pass header.i=@club.example.org header.s=a(b; " + PASS,
        "a word that is no property": "dkim=pass header.i=@club.example.org extra; " + PASS,
        "a property named twice": "dkim=pass header.i=@x.example header.i=@club.example.org; " + PASS,
        "a result with no method": "pass; " + PASS,
        "a letter outside ASCII": "dkim=pass header.i=@clüb.example.org; " + PASS,
    }
    for name, value in odd.items():
        outcome, _line, google, authenticated = run(mail(["mx.google.com; " + value], above=DELIVERY))
        assert not authenticated, name
        assert outcome == "skipped" and google.writes == [] and google.lookups == 0, name
        assert authenticated is (False if "dmarc result" in name else None), name   # which kind of refusal it is
    assert run(mail(["mx.google.com; " + PASS], above=DELIVERY))[3] is True  # the same pass, plainly written


def test_the_verdict_is_read_only_where_gmail_puts_it():
    good = "Authentication-Results: mx.google.com; " + PASS + "\r\n"
    for name, above in {
        "under a line of the sender's": DELIVERY + "X-Mailer: Example 1.0\r\n" + good,
        "under another server's verdict": DELIVERY + "Authentication-Results: mail.example; dmarc=none\r\n" + good,
        "with a second one naming Gmail": DELIVERY + good + good,
        "with a second one naming Gmail, another's between": DELIVERY + good + "Authentication-Results: a.example; "
                                                              "spf=none\r\n" + good,
    }.items():
        outcome, _line, google, authenticated = run(mail(above=above))
        assert not authenticated, name
        assert outcome == "skipped" and google.writes == [], name


def test_a_from_line_that_is_not_one_plain_address_is_nobodys():
    for from_line in ("coach@club.example.org <other@club.example.org>", "other@club.example.org, coach@club.example.org",
                      'Coach <"coach@club.example.org"@club.example.org>', "Coach <coach @club.example.org>",
                      "Coach <coach@club.example.org> other@club.example.org", "Team: coach@club.example.org;",
                      "Coach <coach@club.example.org>\r\nFrom: Coach <coach@club.example.org>", "Coach <coach@club>"):
        raw = mail(["mx.google.com; " + PASS], above=DELIVERY, from_line=from_line)
        assert imip.sender(raw)[0] == "", from_line
        outcome, _line, google, _authenticated = run(raw)
        assert outcome == "skipped" and google.writes == [], from_line


def test_check_names_why_an_unauthenticated_update_is_refused():
    [inv] = imip.invites(mail([]), TZ)
    event = FakeGoogle().event
    assert imip.check(inv, ORG, event, False) == imip.UNPROVEN and imip.check(inv, ORG, event, None) == imip.ODD
    assert imip.check(inv, ORG, event, True) == ""


def test_headers_with_a_line_break_that_is_not_cr_lf_are_not_read_at_all():
    good = mail(["mx.google.com; " + PASS], above=DELIVERY)
    assert imip.sender(good)[2] is True and len(imip.invites(good, TZ)) == 1
    for name, mark in {"a lone CR": b"\r", "a lone LF": b"\n", "a vertical tab": b"\x0b", "a form feed": b"\x0c",
                       "a NUL": b"\x00", "a separator": b"\x1c", "a lone CR at a line's end": b"\r\r\n"}.items():
        for where in (b"Subject: Updated", b"X-Received: by"):
            raw = good.replace(where, where + mark + b" x", 1)
            assert imip.sender(raw) == ("", "", None), name
            assert imip.invites(raw, TZ) == [], name                      # the event part: the same reading
    body = good.replace(b"SUMMARY:Practice", b"SUMMARY:Practice\x0b\rtwo")   # the rule is for the headers only
    assert imip.sender(body)[2] is True and len(imip.invites(body, TZ)) == 1


def test_a_second_gmail_verdict_anywhere_in_this_delivery_is_refused():
    good = "Authentication-Results: mx.google.com; " + PASS + "\r\n"
    fail = "Authentication-Results: mx.google.com; dmarc=fail header.from=club.example.org\r\n"
    for name, above in {
        "after an X-Mailer": DELIVERY + good + "X-Mailer: Example 1.0\r\n" + fail,
        "after several ordinary headers": DELIVERY + good + "DKIM-Signature: v=1; d=club.example.org\r\n"
                                          "X-Mailer: Example 1.0\r\nDate: Tue, 15 Dec 2026 09:00:00 -0800\r\n" + fail,
        "after a lookalike of the earlier hop's line": DELIVERY + good + "Received-Fake: x\r\n" + fail,
        "a failing one above, a passing one after an X-Mailer": DELIVERY + fail + "X-Mailer: Example 1.0\r\n" + good,
    }.items():
        outcome, _line, google, authenticated = run(mail(above=above))
        assert authenticated is None, name
        assert outcome == "skipped" and google.writes == [], name
    below = DELIVERY + good + "X-Mailer: Example 1.0\r\nReceived: from a.example by b.example; Tue, 15 Dec 2026\r\n"
    assert run(mail(above=below + fail))[3] is True              # past the earlier hop's line: not read


def test_delivery_header_names_are_matched_whole():
    good = "Authentication-Results: mx.google.com; " + PASS + "\r\n"
    for lookalike in ("Received-Fake", "X-Received-By", "Delivered-To-Also", "ARC-Seal-X", "ARC-Note",
                      "X-Google-Anything", "X-Gm-Anything", "Return-Path-X", "XReceived"):
        outcome, _line, google, authenticated = run(mail(above=DELIVERY + f"{lookalike}: x\r\n" + good))
        assert authenticated is None, lookalike
        assert outcome == "skipped" and google.writes == [], lookalike
    assert run(mail(above=DELIVERY + good))[3] is True


def test_a_from_line_with_a_comment_is_refused_as_unread():
    raw = mail(["mx.google.com; " + PASS], above=DELIVERY, from_line=f"Coach <{ORG}> (Club)")
    assert imip.sender(raw)[::2] == ("", None)
    [inv] = imip.invites(raw, TZ)
    assert imip.refusal(inv, "", None) == imip.UNREAD
    outcome, _line, google, _authenticated = run(raw)
    assert outcome == "skipped" and google.writes == [] and google.lookups == 0
