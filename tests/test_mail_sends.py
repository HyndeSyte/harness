"""What the App sends to an entry of his calendar, and everything that can come before Google has answered.

What must always be true:
1. Each change the App sends is kept before it goes, as it was sent: what, where to, on which version, when. Whether it
   landed is judged against that, never against what is wanted by now.
2. While a send has no known result, its entry, the day it leaves and the day it goes to are taken, whatever the clock
   says. No email, request or Undo that touches them is dropped, matched, written or answered; it is taken up again the
   turn the send is settled. One exception: an Undo takes off an entry that stands just as the App last wrote it.
3. An entry that none of this touches never waits.
4. One appointment is one entry, where his newest email says or where he is asked about it.
5. Nothing he asked for ends without a word, and no word is untrue.
"""
import sqlite3
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from harness import google_cal, mail_dates
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g, he_deletes, make_g  # noqa: F401
from test_mail_dates import PLACE, TZ, _by_event, _choice, _told, _turns, msg, read, rig_mail, used

SHOP = "Example Motors Service <service@motors.example>"
NAME = "Service appointment: 2024 Example Van"


class Line:
    """A bad line to Google: what is sent is kept and its answer never comes. It lands when told to, as Google would take
    it then (a change only on the version it names)."""
    def __init__(self, g, monkeypatch):
        self.bad, self.kept, self.sent = "", [], []       # bad: "change" or "add_note", the calls that get no answer
        for name in ("change", "add_note"):
            monkeypatch.setattr(g.client, name, self._through(name, getattr(g.client, name)))

    def _through(self, name, real):
        def send(*a, **k):
            self.sent.append((a, k))
            if self.bad != name:
                return real(*a, **k)
            self.kept.append(lambda: real(*a, **k))
            return google_cal.Outcome("unknown", "")
        return send

    def lands(self):
        for late in self.kept[:1]:
            late()
        self.kept.clear()


def mail(g, day, what=NAME, kind="appointment", at="08:00", **more):
    """One more email, read as soon as it comes: {address, rescheduled}."""
    uid = len(g.box.messages) + 1
    g.box.messages.append(msg(uid, f"Your appointment, mail {uid}", sender=SHOP))
    g.engine.answers[f"Your appointment, mail {uid}"] = [{"what": what, "date": day, "kind": kind, **({"time": at} if at else {}), **more}]
    read(g)


def start(g, monkeypatch, **first):
    rig_mail(g, [])
    mail(g, "2026-11-13", **first)
    _turns(g)
    g.c.outbox.flush()
    [uid] = g.google.live()
    return uid, Line(g, monkeypatch)


def apply(g, day="2026-11-20", **more):
    mail(g, day, rescheduled=True, **more)
    g.c.outbox.flush()
    c = _choice(g, "Apply")
    return g.md.on_choice(*used(g.ledger, c["kind"], c["target"]))


def days(g):
    return sorted((e["start"].get("date") or e["start"]["dateTime"])[:10] for e in g.google.live().values())


def asks(g):
    """The moves he is asked about now, each as its card's second line."""
    g.c.outbox.flush()
    return [t.split("a new date:")[1].split("\n")[1] for _, t, *_ in g.bot.sent if "a new date:" in t]


def state(g, day):
    return [r["state"] for r in g.ledger.db.execute("SELECT state FROM mail_dates WHERE day=? ORDER BY rowid", (day,))]


# -- the five ways it went wrong --------------------------------------------------------------------------------------

def test_a_newer_email_for_the_day_it_leaves_isnt_lost(g, monkeypatch):
    uid, line = start(g, monkeypatch)
    apply(g)
    line.bad = "change"
    _turns(g)
    mail(g, "2026-11-13")
    line.lands()
    line.bad = ""
    _turns(g, 1, 1)
    assert days(g) == ["2026-11-20"]
    assert len(asks(g)) == 2 and asks(g)[-1].endswith("Fri Nov 20 at 8:00 AM, to Fri Nov 13 at 8:00 AM"), asks(g)


def test_midnight_passing_while_a_move_is_open_makes_no_second_entry(g, monkeypatch):
    uid, line = start(g, monkeypatch, at="")
    apply(g, at="")
    while g.ledger.now().astimezone(mail_dates.ZoneInfo(g.md.tz)).strftime("%m-%d %H:%M") < "11-13 23:55":
        g.clock.advance(minutes=5)
    line.bad = "change"
    _turns(g)
    g.clock.advance(minutes=6)
    mail(g, "2026-11-24", at="", rescheduled=True)
    line.lands()
    line.bad = ""
    _turns(g, 1, 1)
    assert days(g) == ["2026-11-20"] and asks(g)[-1].endswith("Fri Nov 20, to Tue Nov 24")


def test_the_same_thing_named_another_kind_makes_no_second_entry(g, monkeypatch):
    uid, line = start(g, monkeypatch)
    apply(g)
    line.bad = "change"
    _turns(g)
    mail(g, "2026-11-20", kind="event")
    line.lands()
    line.bad = ""
    _turns(g, 1, 1)
    assert days(g) == ["2026-11-20"] and len(asks(g)) == 1


def test_an_undo_after_the_apps_own_address_lost_its_answer_takes_it_off(g, monkeypatch):
    uid, line = start(g, monkeypatch)
    line.bad = "change"
    mail(g, "2026-11-13", address=PLACE)
    line.lands()
    c = _choice(g, "Undo these")
    assert g.md.on_choice(*used(g.ledger, c["kind"], c["target"])) == "Taking those off your calendar."
    _turns(g, 0, 1)
    assert days(g) == [] and _by_event(g, uid)["state"] == "undone"


def test_an_address_learned_after_the_send_isnt_said_to_be_his_change(g, monkeypatch):
    uid, line = start(g, monkeypatch, address=PLACE)
    apply(g)
    line.bad = "change"
    _turns(g)
    n = len(_told(g, 0))
    mail(g, "2026-11-20", address="34 Example Rd, Springfield, VA 24401")
    line.lands()
    line.bad = ""
    _turns(g, 1, 1)
    said = "\n".join(_told(g, n))
    assert days(g) == ["2026-11-20"] and "changed since" not in said and "(moved there, as the email says)" in said, said


def test_a_first_write_whose_answer_was_lost_is_still_told(g, monkeypatch):
    rig_mail(g, [])
    line = Line(g, monkeypatch)
    line.bad = "add_note"
    mail(g, "2026-11-13")
    line.lands()
    line.bad = ""
    _turns(g, 1, 1)
    assert days(g) == ["2026-11-13"] and state(g, "2026-11-13") == ["live"]
    assert "on your Gmail calendar" in _told(g, 0)[-1]


# -- every send, with everything that can come before its answer ---------------------------------------------------

KINDS = ("move", "address", "busy", "time", "first write")
OLD, NEW, THIRD = "2026-11-13", "2026-11-20", "2026-11-24"
MAILS = {"old day": dict(day=OLD), "new day": dict(day=NEW), "third day": dict(day=THIRD, rescheduled=True),
         "other kind": dict(kind="event"), "other name": dict(what="Example Motors drop-off"), "address": dict(address=PLACE)}


def sends(g, monkeypatch, kind, second):
    """A send of that kind, lost on the way: (its entry, the line, the button of a card waiting beside it)."""
    line, other = Line(g, monkeypatch), None
    if kind == "first write":
        line.bad = "add_note"
        mail(g, OLD)
        return mail_dates.note_id(g.ledger.db.execute("SELECT key FROM mail_dates").fetchone()[0]), line, None
    mail(g, OLD)
    _turns(g)
    g.c.outbox.flush()
    [uid] = g.google.live()
    if second:
        mail(g, THIRD, rescheduled=True)
        g.c.outbox.flush()
        other = _choice(g, "Apply")
    if kind == "move":
        apply(g, NEW)
    elif kind == "busy":                                   # as an older version wrote it: free
        g.google.events[uid]["transparency"] = "transparent"
        g.ledger.db.execute("UPDATE mail_dates SET busy=0 WHERE event_id=?", (uid,))
    elif kind == "time":                                   # and all day
        g.google.events[uid].update(google_cal.note_span(date(2026, 11, 13)), reminders={"useDefault": False})
        g.ledger.set_meta("mail_retimed", "")
    line.bad = "change"
    mail(g, OLD, address=PLACE) if kind == "address" else _turns(g)
    assert len(line.kept) == 1
    return uid, line, other


def cases(kind):
    """What comes, when the send lands, and how time passes meanwhile."""
    for come in (*MAILS, "he deletes it", "Undo", "second Apply"):
        for land in ("never", "before", "after", "late"):
            for when in ("same day", "midnight", "restart"):
                if kind != "move" and come == "new day":
                    continue                               # no day is new to it
                if kind == "first write" and (come in ("Undo", "second Apply") or come == "he deletes it" and land != "before"):
                    continue                               # he hasn't heard of it yet
                yield come, land, when


@pytest.mark.parametrize("kind", KINDS)
def test_one_entry_where_it_should_be_and_every_word_true(g, monkeypatch, kind):
    """All cases of one kind on one ledger, put back as it was before each: a case costs a tenth of a new one."""
    g.ledger.db.execute("PRAGMA synchronous=OFF")
    began, new, wrong, count = g.clock(), sqlite3.connect(":memory:"), [], 0
    g.ledger.db.backup(new)
    for case in cases(kind):
        new.backup(g.ledger.db)
        g.clock.t = began
        make_g(g)
        count += 1
        try:
            one(g, monkeypatch, kind, *case)
        except AssertionError as e:
            wrong.append(f"{', '.join(case)}: {str(e)[:400]}")
    assert not wrong, f"{len(wrong)} of {count}:\n" + "\n\n".join(wrong)
    assert count == ({"move": 108, "first write": 63}.get(kind, 96))


def one(g, monkeypatch, kind, come, land, when):
    rig_mail(g, [])
    midnight, moves = when == "midnight", kind == "move"
    if midnight:
        g.clock.advance(seconds=(datetime(2026, 11, 13, 23, 56, tzinfo=ZoneInfo(TZ)) - g.ledger.now()).total_seconds())
    uid, line, other = sends(g, monkeypatch, kind, come == "second Apply")
    n, asked = len(_told(g, 0)), len(asks(g))
    if when == "restart":
        rig_mail(g, g.box.messages, g.engine.answers)
    g.clock.advance(minutes=5)
    if land == "before":
        line.lands()
        line.bad = ""
    if come in MAILS:
        mail(g, **{"day": NEW if moves else OLD, **MAILS[come]})
    elif come == "he deletes it":
        he_deletes(g, uid)
    elif come == "Undo":
        c = next(c for c in g.ledger.db.execute("SELECT kind, target, nonce FROM choices WHERE kind='mail_dates_undo'"))
        g.md.on_choice(*used(g.ledger, c["kind"], c["target"]))
    else:
        g.md.on_choice(*used(g.ledger, other["kind"], other["target"]))
    want, ask = [NEW if moves else OLD], ""
    if come in ("he deletes it", "Undo"):
        want = []
    elif come == "third day" and midnight and not moves:   # the day it named is over: the new one is a new entry
        want = [OLD, THIRD]
    elif come == "third day":
        ask = "to Tue Nov 24"
    elif come == "old day" and moves and not midnight:
        ask = "to Fri Nov 13"
    elif come == "second Apply":
        want, ask = ([THIRD], "") if land == "never" and not moves else (want, "to Tue Nov 24")     # asked on what it is now
    _turns(g)
    if land == "late":
        _turns(g, 11)
    if land in ("after", "late"):
        line.lands()
    line.bad = ""
    for m in (1, 1, 11, 1, 1):
        _turns(g, m)
        assert len(days(g)) <= max(1, len(want))
    said, cards = "\n".join(_told(g, n)), asks(g)[asked:]
    if kind == "first write" and midnight and land in ("never", "late"):      # over before it was ever there
        want = [d for d in days(g) if d == OLD] + want[1:]
    assert days(g) == want, said
    assert [c.split(", ")[-1].split(" at ")[0] for c in cards] == ([ask] if ask else []), cards
    for untrue in ("changed since", "since I wrote it", "after that", "changed on your calendar since the card", "couldn't"):
        assert untrue not in said, said
    if want:
        assert "no longer" not in said and "isn't mine" not in said, said
        assert "(moved there" in said or want == [OLD] or not (moves or come == "second Apply"), said
    if come == "Undo":
        assert state(g, NEW if moves and land == "before" else OLD)[:1] == ["undone"]
    if come == "address" and not midnight:
        assert [e.get("location") for e in g.google.live().values()] == [PLACE]


# -- a send that is refused, or kept in a way that can't be read --------------------------------------------------------

FAR = "2027-03-12"


def kept(g):
    return [r[0] for r in g.ledger.db.execute("SELECT value FROM meta WHERE key LIKE ? AND value<>''", (mail_dates.SENT + "%",))]


@pytest.mark.parametrize("answer", ["denied", "failed", "unknown", "unknown, another address each time"])
def test_an_address_google_never_takes_leaves_one_small_record_and_stops_nothing(g, monkeypatch, answer):
    rig_mail(g, [])
    mail(g, FAR)
    _turns(g)
    [uid] = g.google.live()
    real, sent = g.client.change, []
    monkeypatch.setattr(g.client, "change", lambda *a: sent.append(a) or google_cal.Outcome(answer.split(",")[0], ""))
    mail(g, FAR, address=PLACE)
    _turns(g, *[0] * 20)
    assert len(sent) == 1                                      # not every turn
    for i in range(200):
        if "another" in answer:
            g.ledger.db.execute("UPDATE mail_dates SET place=? WHERE place<>''", (f"{i} Example Rd, Springfield, VA 24401",))
        _turns(g, 61)
    assert len(sent) > 190 and sum(map(len, kept(g))) < 4000
    monkeypatch.setattr(g.client, "change", real)
    mail(g, "2027-03-19", what="Water bill", kind="deadline", at="")
    _turns(g, 61)
    assert days(g) == [FAR, "2027-03-19"] and g.google.events[uid]["location"] and kept(g) == []


def test_a_send_that_lands_after_the_next_was_refused_is_still_the_apps_own(g, monkeypatch):
    uid, line = start(g, monkeypatch)
    line.bad = "change"
    mail(g, OLD, address=PLACE)
    line.bad = ""
    through = g.client.change
    monkeypatch.setattr(g.client, "change", lambda *a: google_cal.Outcome("denied", ""))
    _turns(g, 11)
    monkeypatch.setattr(g.client, "change", through)
    line.lands()
    _turns(g, 61)
    row = _by_event(g, uid)
    assert (row["busy"], row["shown"]) == (mail_dates.BUSY, PLACE) and kept(g) == []


@pytest.mark.parametrize("bad", ['{"before": ' * 20000, "no record", "[1]", '{"at": "2026-11-09T12:00:00+00:00"}'])
def test_a_record_that_cant_be_read_stops_nothing(g, monkeypatch, caplog, bad):
    """It counts as none: its entry goes by what is on his calendar, another email is written the same turn, and his Undo
    of that very entry works."""
    uid, line = start(g, monkeypatch)
    key = _by_event(g, uid)["key"]
    g.ledger.set_meta(mail_dates.SENT + key, bad)
    mail(g, NEW, what="Water bill", kind="deadline", at="")
    assert days(g) == [OLD, NEW]
    logged = [r.getMessage() for r in caplog.records if "couldn't be read" in r.getMessage()]
    assert len(logged) == 1 and key not in logged[0] and "Example" not in logged[0]
    c = next(c for c in g.ledger.db.execute("SELECT kind, target, nonce FROM choices WHERE kind='mail_dates_undo'"))
    g.md.on_choice(*used(g.ledger, c["kind"], c["target"]))
    _turns(g, 0, 1)
    assert days(g) == [NEW]


# -- an open card, and the same date in an ordinary email ----------------------------------------------------------------

@pytest.mark.parametrize("kind", ["appointment", "event"])
@pytest.mark.parametrize("tap", ["Apply", "Leave it"])
def test_a_date_he_is_being_asked_about_isnt_written_beside_it(g, monkeypatch, kind, tap):
    uid, line = start(g, monkeypatch)
    mail(g, NEW, rescheduled=True)
    g.c.outbox.flush()
    c = _choice(g, tap)
    mail(g, NEW, kind=kind)
    mail(g, NEW, what="Water bill", kind="deadline", at="")        # another thing that day is written
    assert days(g) == [OLD, NEW] and len(asks(g)) == 1
    g.md.on_choice(*used(g.ledger, c["kind"], c["target"]))
    _turns(g, 0, 1)
    assert days(g) == [NEW if tap == "Apply" else OLD, NEW] and len(asks(g)) == 1
    assert ("(moved there, as the email says)" in _told(g, 0)[-1]) == (tap == "Apply")
