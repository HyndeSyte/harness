"""The lines a school's sender always has under a signature, so that they stop making its dates cards (0.29.18).

What always holds:
1. Nothing under a signature is ever sent, known or not: mail_gate.own cuts it off first, and this only clears `m.cut`.
2. A line is quiet only when the same line, its spaces and case evened out, stood under a signature in an email sent earlier,
   with other words, that Gmail proves is from the same address, listed in school_senders. Each line needs that. Any new one
   is a card. Where a line stands doesn't count: only what stood under a signature is learned, never the body's words.
3. No email teaches itself. The earliest email a line came in is kept with it, by when it was sent and a hash of its words, so
   reading that one again, or a second copy of it, finds nothing earlier.
4. Used first, learned after, and saved with the mark that says the email is done, in one transaction (mail_dates._collect).
   Saved before, a retry would find its own lines. Saved apart, a crash between could leave an email half taught. An email that
   failed isn't learned from, nor one whose dates ask for another reason too, like a quote, a legal notice or a day down there.
5. Only salted hashes are kept, on the Pi, for KEEP after a line last came, and for so many senders and lines. The salt is
   kept beside them, so they hide the words from a reader, not from someone with the whole file who guesses a line.
6. Whatever can't be read whole is an empty memory: more cards, never a quiet line.
"""
from __future__ import annotations

import hmac
import json
import secrets
from datetime import date, timedelta

META = "mail_signatures"
KEEP = timedelta(days=180)             # longer than a summer
MAX_SENDERS, MAX_LINES = 40, 40        # the ones that came last stay


def _even(text: str) -> str:
    return " ".join(text.split()).casefold()


class Signatures:
    """What was kept, for one read of his mail: {sender: {line: [when its earliest email was sent, that email, last seen]}}."""

    def __init__(self, kept: str | None, today: date):
        self.today, self.learned = today, False
        try:
            got = json.loads(kept or "")
            self.salt, self.senders = bytes.fromhex(got["salt"]), {}
            if len(self.salt) != 16:
                raise ValueError("salt")
            for who, lines in got["senders"].items():
                self.senders[who] = {x: [int(at), str(mail), day] for x, (at, mail, day) in lines.items()
                                     if timedelta(0) <= today - date.fromisoformat(day) <= KEEP}
        except Exception:                      # noqa: BLE001 - lost or damaged
            self.salt, self.senders = secrets.token_bytes(16), {}

    def _mark(self, *parts: str) -> str:
        return hmac.new(self.salt, "\n".join(parts).encode("utf-8", "backslashreplace"), "sha256").hexdigest()[:24]

    def _email(self, m) -> list:
        return [int(m.sent.timestamp()), self._mark("mail", _even(m.lines))]

    def _lines(self, m) -> list[str]:
        return [self._mark("line", m.proven, x) for x in dict.fromkeys(map(_even, m.under))]

    def knows(self, m) -> bool:
        """Whether every line under this one's signature came in an earlier, different email from its sender."""
        had, (sent, mail) = self.senders.get(self._mark("from", m.proven), {}), self._email(m)
        return bool(m.under) and all(x in had and had[x][0] < sent and had[x][1] != mail for x in self._lines(m))

    def learn(self, m) -> None:
        """Once the email is done with. The caller has checked who sent it."""
        if not m.under:
            return
        who, mail = self._mark("from", m.proven), self._email(m)
        had = self.senders.pop(who, {})
        for x in self._lines(m):
            had[x] = [*min(mail, had.pop(x, mail)[:2]), self.today.isoformat()]
        self.senders[who] = dict(list(had.items())[-MAX_LINES:])
        self.senders = dict(list(self.senders.items())[-MAX_SENDERS:])
        self.learned = True

    def text(self) -> str:
        return json.dumps({"salt": self.salt.hex(), "senders": self.senders})
