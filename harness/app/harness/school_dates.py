"""Dates from the kids' school or a teacher go from his mail straight onto Family, with no tap (0.29.5).

His words, Dec 22, asked just that: "Yes, no tap". DOCS.md (Dates from your mail) has the whole rule: the model reads
whose it is from the whole email (mail_dates.SYSTEM), and code asks for the rest: a proven sender (proof) he let
through before (_known), a day the email writes out (stated), nothing like it already (_seen), and the caps. Anything
short of that keeps its card. States: NEW (just read), fam_ask (on a card), DONE's (being done, then done), fam_theirs
(someone edited or removed it) and fam_done (nothing more to do).
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from . import caldav, ics_edit, imip, mail_dates, render
from .ledger import iso

MAX_ITEMS, MAIL_CAP, DAY_CAP = 15, 10, 15      # read from one email, added from it, added in a day
FAR = timedelta(days=180)             # how near a date with no year must be
SENDER = "mail_school_sender:"        # + an address he let through on its first card
GROUP = "school:"                     # + a hash: one email
NEW = ("fam_new", "fam_moved", "fam_cancel")
DONE = {"fam_add": "fam_live", "fam_off": "fam_gone", "fam_undo": "undone"}
_WORKING = f"state IN {tuple(DONE)}"
_PASSED_ON = re.compile(r"(?i)^\s*(re|fwd?|aw)\s*:")
_QUOTED = re.compile(r"(?i)\bon .{4,120}? wrote:|\b(original|forwarded) message\b|"
                     r"\bfrom: .{3,120}? (sent|date|to|subject): ")
_REPEATS = re.compile(r"(?i)\b(every|each|(mon|tues|wednes|thurs|fri)days|weekly(?! (news|update|note|e-?mail)))\b")
_ODD_TITLE = re.compile(r"\d[\d\s().-]{5,}\d|@|www\.")          # a phone number or an address
_WEAK = frozenset({"school", "class", "clas", "grade", "student", "kid"})   # too common to tell
_HEAD = {"added": "From school mail, now on Family", "moved": "Moved on Family, by a later school mail",
         "cancelled": "Off Family now, called off by a later school mail",
         "there": "Already on your calendars",
         "theirs": "Left as it is on Family, since someone changed it",
         "unsure": "Not confirmed on Family, so don't count on it"}


def proof(raw: bytes) -> str:
    """The address Gmail proves this email is from, when it is that sender's own new message; else ""."""
    try:
        (addr, _, proven), msg = imip.sender(raw), imip._read(raw)
        passed_on = any(msg.get(h) for h in ("In-Reply-To", "References", "Resent-From", "List-Post"))
        return addr if proven is True and not passed_on else ""
    except Exception:                          # noqa: BLE001: odd headers prove nothing
        return ""


def stated(text: str, day: date, at: str, today: date) -> bool:
    """Whether the email's own text writes out this day and time: a weekday beside it fits, a year beside it is that
    year (without one it's near), and it isn't "every" anything."""
    month, n, found = f"{day:%b}" + r"[a-z]*\.?", rf"0?{day.day}(?:st|nd|rd|th)?", False
    for m in re.finditer(rf"(?<![\w/-])(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,? (?:the )?)?(?:{month} {n}|"
                         rf"{n} (?:of )?{month}|0?{day.month}/0?{day.day})(?!\d)(?:,? ?/?20(\d\d)|/(\d\d)\b)?",
                         text, re.I):
        year = m[2] or m[3]
        if year and year != f"{day:%y}":
            continue
        if m[1] and m[1].lower() != f"{day:%a}".lower():
            return False
        near = re.split(r"[.!?;] ", text[max(0, m.start() - 60):m.start()])[-1] \
            + re.split(r"[.!?;] ", text[m.end():m.end() + 60])[0]
        found = found or bool((year or day - today <= FAR) and not _REPEATS.search(near))
    if not found or not at:
        return found
    h, mm = int(at[:2]), at[3:]
    return bool(re.search(rf"(?<![\d:]){h % 12 or 12}{'(:00)?' if mm == '00' else ':' + mm}"
                          rf"(\s*(-|\u2013|to)\s*\d+(:\d\d)?)?\s*{'a' if h < 12 else 'p'}\.?m\b", text, re.I))


def shown(m, what: str, day: date, at: str, today: date) -> bool:
    """Everything the email itself must show."""
    return bool(m.proven and m.proven == mail_dates.sender_of(m.sender) and not _PASSED_ON.match(m.subject)
                and not _QUOTED.search(m.text) and not _ODD_TITLE.search(what) and stated(m.text, day, at, today))


def _batch(row: dict) -> str:
    return GROUP + hashlib.sha256(row["message_id"].encode()).hexdigest()[:16]


def _day(d: str) -> str:
    return f"{date.fromisoformat(d):%a %b} {date.fromisoformat(d).day}"


def _title(row: dict) -> str:
    return f"{mail_dates.PREFIX[row['kind']]}: {row['what']}"


class SchoolDates:
    def __init__(self, md):
        self.md, self.ledger = md, md.ledger      # mail_dates.MailDates: its table, calendars and chat
        self.tried: dict[str, datetime] = {}      # each row's last try: a minute apart

    def option_on(self) -> bool:
        """On unless he turned it off."""
        try:
            with open(os.path.join(self.md.data_dir, "options.json"), encoding="utf-8") as f:
                return json.load(f).get("school_dates") is not False
        except (OSError, ValueError, AttributeError):
            return True

    def _known(self, sender: str) -> bool:
        return self.ledger.get_meta(SENDER + sender) is not None or bool(
            self._rows("state='family' AND sender=?", sender))

    def _rows(self, where: str, *args) -> list[dict]:
        return [dict(r) for r in self.ledger.db.execute(f"SELECT * FROM mail_dates WHERE {where} ORDER BY day, rowid",
                                                        args)]

    def _set(self, key: str, db=None, **cols) -> None:
        if db is None:
            with self.ledger.tx() as db:
                return self._set(key, db, **cols)
        db.execute(f"UPDATE mail_dates SET {', '.join(c + '=?' for c in cols)} WHERE key=?", (*cols.values(), key))

    def keep(self, key: str, f, db) -> None:
        """A date just read that may go on by itself. A move keeps the day it was, if the email said, in `shown`."""
        if self.option_on() and self.md.family_on():
            db.execute("UPDATE mail_dates SET state=?, shown=? WHERE key=? AND state='found'",
                       ("fam_cancel" if f.cancelled else "fam_moved" if f.moved else "fam_new", f.was * f.moved, key))
        elif f.cancelled:
            self._set(key, db, state="skipped")        # never a card for it

    def run(self, *, on: bool) -> None:
        """Not `on` (stopped, or mail dates off): only his Undo."""
        on = on and self.md.family_on() and self.md.chat_id is not None
        self.local = self.ledger.now().astimezone(ZoneInfo(self.md.tz))
        self.today = self.local.date().isoformat()
        if on:
            self._plan()
        for row in self._rows(_WORKING):
            if on or row["state"] == "fam_undo":
                self._work(row)
        self._tell()

    def _names(self, text: str) -> frozenset[str]:
        """The words that say which thing, and any number: "Grade 2 concert" isn't "Grade 3 concert"."""
        return (mail_dates._slot_names(text, self.md._name_option()) - _WEAK) | set(re.findall(r"\d+", text))

    def _plan(self) -> None:
        now, rows = self.ledger.now(), []
        for row in self._rows(f"state IN {NEW}"):
            if row["day"] < self.today:
                self._set(row["key"], state="skipped")
            elif row["state"] != "fam_new":
                self._change(row, row["state"] == "fam_moved")
            elif rows and row["message_id"] != rows[0]["message_id"]:
                continue                               # next tick, compared with this email's
            elif (seen := self._seen(row)) == "clear":
                rows.append(row)
            elif seen == "there":
                self._set(row["key"], state="known")
            elif seen or now - datetime.fromisoformat(row["created_at"]) >= mail_dates.CHECK_WAIT:
                self._set(row["key"], state="found")   # a card
        if not rows:
            return
        midnight = iso(self.local.replace(hour=0, minute=0, second=0, microsecond=0))
        today = len(self._rows("batch LIKE ? AND wrote_at>=?", GROUP + "%", midnight))
        known, batch = self._known(rows[0]["sender"]), _batch(rows[0])
        go = known and len(rows) <= MAIL_CAP and today + len(rows) <= DAY_CAP
        with self.ledger.tx() as db:
            for row in rows:
                self._set(row["key"], db, state="fam_add" if go else "fam_ask", batch=batch, told_batch=batch,
                          told="school_added" if go else "", wrote_at=iso(now) if go else "")
            if go:
                return
            why = "That's more than I add without asking. Apply puts it on Family" if known else (
                "This sender is new here. Apply puts it on Family, and later school dates from this sender go straight "
                "on, with a line to you each time")
            self.md._post_card({"key": batch}, "<b>From school mail, for the Family calendar?</b>\n"
                               + "\n".join(map(self._line, rows)) + f"\n{why}. Leave it puts it on no calendar.",
                               (("Apply", "mail_dates_family"), ("Leave it", "mail_dates_skip")), db)

    def _seen(self, row: dict) -> str | None:
        """"there" (or dealt with before), "unclear" (something might be it), "clear" or None (unread)."""
        on = self.md._on_calendars(row)
        day = self.md._on_day(self.md.address(), date.fromisoformat(row["day"])) if on is False else []
        if on or on is None or day is None:
            return "there" if on else None
        mine, at, tz = self._names(row["what"]), mail_dates._at(row), ZoneInfo(self.md.tz)
        if on is mail_dates.NO_COMPARE or not mine:
            return "unclear"
        slot = datetime.fromisoformat(f"{row['day']}T{at}").replace(tzinfo=tz) if at else None
        out = "clear"
        # And what his mail gave before, even if undone, left off, or taken off by hand.
        for title, start, state in [(t, s, "") for t, s in day] + [
                (r["what"], None, r["state"]) for r in self._rows(
                    f"day=? AND key<>? AND state NOT IN {NEW}", row["day"], row["key"])]:
            names = self._names(title)
            if names == mine and not (slot and start) and state not in ("fam_gone", "fam_done"):
                return "there"
            if names & mine or (slot and start and abs(start - slot) <= mail_dates.NEAR):
                out = "unclear"
        return out

    def _change(self, row: dict, moved: bool) -> None:
        """A move or cancellation of the one event written here, from that sender's mail, that it plainly means. Else a
        move is a card, and a cancellation a line."""
        mine, day = self._names(row["what"]), row["shown"] if moved else row["day"]
        same = [r for r in self._rows("sender=? AND day>=? AND rowid<(SELECT rowid FROM mail_dates WHERE key=?) AND "
                                      f"(state IN ('fam_new','fam_ask','fam_live','family') OR {_WORKING})",
                                      row["sender"], self.today, row["key"])
                if self._names(r["what"]) & mine and day in ("", r["day"])]
        if any(r["state"] == "fam_new" or r["state"] in DONE for r in same):
            return                                     # still being settled: next tick
        old = same[0] if len(same) == 1 and same[0]["state"] == "fam_live" else None
        if old and not (self._names(old["what"]) <= mine or mine <= self._names(old["what"])):
            old = None
        with self.ledger.tx() as db:
            self._set(row["key"], db, state="found" if moved and not old else "fam_done", shown="")
            if not old and same and not moved:
                self._say(f"A school mail calls off {render.escape(row['what'])}, {_day(row['day'])}. I can't tell "
                          "which event that is, so I left Family as it is.", db)
            at = old and (row["at"] or old["at"])
            if not old or (moved and (row["day"], at) == (old["day"], old["at"])):
                return
            both = {"told_batch": _batch(row), "wrote_at": iso(self.ledger.now())}
            self._set(old["key"], db, state="fam_off", told="" if moved else "school_cancelled", shown=row["key"],
                      reads=0, **both)
            if moved:                                  # on once the old one is off (_work)
                self._set(row["key"], db, state="fam_add", what=old["what"], kind=old["kind"], at=at,
                          batch=old["batch"], told="school_moved", shown=old["key"], **both)

    def _work(self, row: dict) -> None:
        key, state, now = row["key"], row["state"], self.ledger.now()
        # Half of a move goes on after the other half is off, or not at all.
        other = self._rows("key=?", row["shown"])[0]["state"] if state == "fam_add" and row["shown"] else ""
        if other in DONE or now - self.tried.get(key, now - timedelta(days=1)) < timedelta(minutes=1):
            return
        if other == "fam_theirs" or (state == "fam_add" and row["day"] < self.today):
            self._set(key, state="fam_done", told="")
            return
        self.tried[key] = now
        got = self._step(row)
        if got == "unsure" and now - datetime.fromisoformat(row["wrote_at"]) < mail_dates.RETRY_FOR:
            return
        after = {"done": DONE[state], "there": "known"}.get(got, "fam_live" if state == "fam_add" else "fam_theirs")
        self._set(key, state=after, told=row["told"] if got == "done" else "school_" + got if got in _HEAD else "")

    def _step(self, row: dict) -> str:
        """The event put on or taken off, read before and after: "done", "there" (already), "theirs" (edited), "removed"
        (by someone: nothing to say) or "unsure"."""
        # One address for each date, so a lost answer never makes a second event. "hm-": ordinary, as his Apply makes.
        uid, day = "hm-" + row["key"], date.fromisoformat(row["day"])
        start = self.md._start_at(row, day)
        end = start + timedelta(hours=1) if start else day + timedelta(days=1)
        ics = ics_edit.build(uid, _title(row), start or day, end, "", "", self.md.tz, self.ledger.now())
        client, add = self.md.family, row["state"] == "fam_add"
        href = client.href_for(uid)
        for tried in (False, True):
            out, body = client.fetch(href)
            if out.kind == "ok" and add:
                return "done" if uid in caldav._uids(body) else "unsure"
            if out.kind == "gone" and not add:
                return "done" if tried or row["reads"] or row["state"] == "fam_undo" else "removed"
            if out.kind not in ("ok", "gone") or tried:
                return "unsure"
            if add:
                seen = self.md._on_calendars(row)
                if seen or seen is None:
                    return "there" if seen else "unsure"
                client.put_new(href, ics)
            elif not caldav._as_sent(body, ics):
                return "theirs"
            elif out.etag:                             # only the very version just read
                self._set(row["key"], reads=1)
                client.remove_at(href, out.etag)
        return "unsure"

    def _say(self, text: str, db) -> None:
        self.ledger.enqueue(chat_id=self.md.chat_id, kind="reply", text=render.fit(text), db=db)

    def _line(self, row: dict) -> str:
        at = row["at"] if row["kind"] in mail_dates.TIMED else ""
        was = f" (it was {_day(self._rows('key=?', row['shown'])[0]['day'])})" if row["told"] == "school_moved" else ""
        return f"{_day(row['day'])}{mail_dates._clock(at)}: {render.escape(_title(row))}{was}"

    def _tell(self) -> None:
        """One message for each email, once all its dates are settled; at night only if it's about the next day."""
        late = self.local.hour >= 22
        next_day = (self.local + timedelta(days=late)).date().isoformat()
        for batch in {r["told_batch"]: 1 for r in self._rows("told LIKE 'school_%' AND state<>'fam_ask'")}:
            rows = self._rows("told_batch=?", batch)
            if any(r["state"] in DONE for r in rows) or (
                    (late or self.local.hour < 7) and min(r["day"] for r in rows) > next_day):
                continue
            parts = []
            for told, head in _HEAD.items():
                lines = [self._line(r) for r in rows if r["told"] == "school_" + told]
                if lines:
                    parts.append(f"<b>{head}:</b>" + ("\n" if len(lines) > 1 else " ") + "\n".join(lines))
            undo = [r for r in rows if r["state"] == "fam_live" or r["told"] == "school_cancelled"]
            with self.ledger.tx() as db:
                db.execute("UPDATE mail_dates SET told='' WHERE told_batch=?", (batch,))
                if undo:
                    self.md._post_card({"key": batch}, "\n".join(parts), (
                        ("Undo these" if len(undo) > 1 else "Undo", "mail_dates_undo"),), db)
                else:
                    self._say("\n".join(parts), db)

    def on_choice(self, kind: str, batch: str) -> str:
        """Undo (what the email added comes off, what it moved or took off goes back), Apply or Leave it."""
        now = iso(self.ledger.now())
        with self.ledger.tx() as db:
            if kind == "mail_dates_undo":
                n = db.execute("UPDATE mail_dates SET state=CASE state WHEN 'fam_live' THEN 'fam_undo' ELSE 'fam_add'"
                               " END, told='', wrote_at=? WHERE (state='fam_live' AND (batch=? OR told_batch=?)) OR"
                               " (state='fam_gone' AND told_batch=?)", (now, batch, batch, batch)).rowcount
                self.tried.clear()
                return "Undoing that on Family now." if n else "That's already undone."
            asked = self._rows("told_batch=? AND state='fam_ask'", batch)
            if not asked:
                return "That one's already settled."
            apply = kind == "mail_dates_family"
            for row in asked:
                self._set(row["key"], db, **({"state": "fam_add", "told": "school_added", "wrote_at": now} if apply else
                                             {"state": "skipped"}))
            if apply:
                self.ledger.set_meta(SENDER + asked[0]["sender"], "1", db)
        return "Putting that on Family now." if apply else mail_dates.LEFT_OFF
