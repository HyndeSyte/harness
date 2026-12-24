"""Before a change runs with no card, a second model reads cold only his words and the exact change, and must
quote his words for it (harness/words_match.py). Anything but a plain yes with his own words quoted is a card.
All names and events are invented."""
import json
import time
from datetime import timedelta
from zoneinfo import ZoneInfo
from concurrent.futures import ThreadPoolExecutor

import pytest

from harness import words_match
from harness.engines import EngineError, EngineResult
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, TZ, Morning, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)

pytestmark = pytest.mark.cain_builds
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
YES = {"same": "yes", "later": "no", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}]}


class Opus:
    """Stands in for the pinned model: answers what it is told to, and keeps what it was sent."""
    def __init__(self, answer=YES, wait=0.0, error=None, status="ok", during=None):
        self.answer, self.wait, self.error, self.status, self.calls = answer, wait, error, status, []
        self.during = during

    def complete(self, *, system, user, schema):
        self.calls.append({"system": system, "user": user, "schema": schema})
        time.sleep(self.wait)
        if self.during:
            self.during()
        if self.error:
            raise self.error
        return EngineResult(self.status, self.answer, "claude", words_match.SPEC.model, 400, 80, 0.0032)


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def reader(m, opus, limit=2.0):
    m.c.runner.words_match = words_match.Reader(m.ledger, ThreadPoolExecutor(max_workers=1), lambda: opus, limit)
    return m.c.runner.words_match


def asks(m, text, *changes):
    return m.handover(paired=OWNER, message=m.he_says(text), change={"changes": [dict(c, every="", kind="") for c in changes]})


def titled(m, title):
    return [e for e in m.gmail.events.values() if e.get("summary") == title and e.get("status") != "cancelled"]


def test_a_yes_with_his_own_words_quoted_is_written_with_no_card(m):
    opus = Opus()
    r = reader(m, opus)
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "executed" and not out.get("buttons") and len(titled(m, "Dentist")) == 1
    # The reader saw his words and the change's own lines, and nothing else.
    (call,) = opus.calls
    head, rest = call["user"].split("\n\n", 1)
    assert head.startswith("HE SENT IT: ") and rest.startswith(
        "HIS WORDS:\n<<<\nadd the dentist 3 to 4 today\n>>>\n\nTHE CHANGE:\n<<<\nAdd Dentist, today, 3:00 to 4:00 (Gmail)"
        "\n  exactly: {")
    exact = json.loads(rest.split("exactly: ", 1)[1].split("\n>>>")[0])
    assert exact == {"op": "add", "calendar": "gmail", "title": "Dentist", "start": DENTIST["start"], "end": DENTIST["end"]}
    assert rest.endswith("}\n>>>\n\nWHAT HE SENT AFTER:\n<<<\n(nothing)\n>>>") and call["system"] == words_match.SYSTEM
    st = r.status()
    assert st["counts"] == {"yes": 1} and st["spent_usd"] == 0.0032
    assert (st["asked"], st["agreed"], st["carded"], st["unanswered"]) == (1, 1, 0, 0)
    import queue
    from harness.setup_web import SetupApp, render_page
    m.c.words_match = r
    m.c.tick()
    page = render_page(SetupApp(m.c.vault, m.c.status_box, queue.Queue()), "u1", "Owner")
    assert "asked 1, agreed 1, sent to a card 0, no answer 0" in page


@pytest.mark.parametrize("answer", [
    {"same": "no", "later": "no", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}]},
    {"same": "yes", "later": "no", "quotes": [{"action": "add", "event": "the orthodontist", "time": "3 to 4 today"}]},   # not his
    {"same": "yes", "later": "no", "quotes": [{"action": "add", "event": "the dentist", "time": ""}]},                    # an add
    {"same": "yes", "later": "no", "quotes": []},
    {"same": "yes", "later": "no", "quotes": [{"action": "add", "event": "...", "time": "3 to 4 today"}]},
    {"same": "yes", "later": "no", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}], "note": "x"},
    "yes", None])
def test_anything_else_is_his_card(m, answer):
    reader(m, Opus(answer))
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap" and titled(m, "Dentist") == []
    assert "a second, cold read of your words didn't find exactly this change" in out["said"], out
    m.c.outbox.flush()
    m.tap("Apply")
    for _ in range(3):
        m.c.tick()
    assert len(titled(m, "Dentist")) == 1                      # his tap still does it, as on any card


@pytest.mark.parametrize("opus", [
    lambda: Opus(wait=1.0), lambda: Opus(error=EngineError("retryable", "overloaded")),
    lambda: Opus(status="refused", answer=None), lambda: Opus(error=RuntimeError("boom"))])
def test_no_answer_in_time_says_so_on_his_card(m, opus):
    r = reader(m, opus(), limit=0.2)
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap" and titled(m, "Dentist") == []
    assert "I'm asking because the check of this change against your words didn't answer" in out["said"], out
    time.sleep(1.1)
    r.collect()
    assert not r._late                                         # a late call's charge is still written down


def test_the_months_budget_used_up_is_his_card_and_no_call(m):
    opus = Opus()
    reader(m, opus)
    m.ledger.add_spend(provider="anthropic", model="x", purpose=words_match.PURPOSE, input_tokens=1,
                       output_tokens=1, usd=words_match.MONTHLY_USD)
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap" and opus.calls == []
    assert "didn't answer" in out["said"]


def test_quotes_are_checked_against_his_words_in_plain_code():
    his = "kill  Dentist tmrw, move the 3 to 4"
    ok = {"same": "yes", "later": "no", "quotes": [{"action": "kill", "event": "dentist", "time": ""},
                                    {"action": "move", "event": "the 3", "time": "to 4"}]}
    assert words_match.holds(ok, his, ["remove", "move"])
    assert not words_match.holds(ok, his, ["move", "move"])                  # only a removal may have no time
    assert not words_match.holds(ok, his, ["remove"])                        # one set of quotes for each change
    assert not words_match.holds({**ok, "same": "no"}, his, ["remove", "move"])
    assert not words_match.holds({**ok, "later": "yes"}, his, ["remove", "move"])     # taken back or changed since
    assert not words_match.holds({k: v for k, v in ok.items() if k != "later"}, his, ["remove", "move"])
    assert not words_match.holds(json.dumps(ok), his, ["remove", "move"])
    bad = {"same": "yes", "later": "no", "quotes": [{"action": "kill", "event": "dentist", "time": ""},
                                     {"action": "move", "event": "the 3", "time": "to 5"}]}
    assert not words_match.holds(bad, his, ["remove", "move"])



# -- what he sent after it ----------------------------------------------------------------------------------------
def named(m, text, *after, change=DENTIST, ago=40):
    """He sends `text`, then `after` (a string, or a whole Discord message); Cain hands the change over naming the
    first one."""
    mid = m.he_says(text, ago=ago)
    for i, x in enumerate(after):
        if isinstance(x, dict):
            m.d.hist.insert(0, {"id": str(int(mid) + 1 + i), "timestamp": m.clock().isoformat(), **x})
        else:
            m.he_says(x, ago=ago - 5 - i)
    return m.handover(paired=OWNER, message=mid, change={"changes": [dict(change, every="", kind="")]})


def test_his_later_messages_are_read_too_and_ones_that_mean_nothing_dont_make_a_card(m):
    opus = Opus()
    reader(m, opus)
    cains = {"content": "Dinner is at 7.", "author": {"id": "999000111"}}
    out = named(m, "add the dentist 3 to 4 today", "whats for dinner", cains, "thx")
    assert out["status"] == "executed" and not out.get("buttons") and len(titled(m, "Dentist")) == 1, out
    (call,) = opus.calls
    # His own later messages, oldest first, and nothing of Cain's.
    assert call["user"].endswith("WHAT HE SENT AFTER:\n<<<\n1. whats for dinner\n2. thx\n>>>")
    assert "Dinner is at 7" not in call["user"]


def test_a_later_message_that_takes_it_back_is_his_card(m):
    r = reader(m, Opus({**YES, "later": "yes"}))
    out = named(m, "add the dentist 3 to 4 today", "actually nvm")
    assert out["status"] == "waiting for his tap" and titled(m, "Dentist") == [], out
    assert "something you sent after it may take this back or change it" in out["said"]
    st = r.status()
    assert st["counts"] == {"later": 1} and (st["asked"], st["agreed"], st["carded"]) == (1, 0, 1)


@pytest.mark.parametrize("after", [
    [{"content": "", "author": {"id": OWNER}, "attachments": [{"id": "1", "filename": "a.png"}]}],     # a picture
    [{"content": "see this", "author": {"id": OWNER}, "message_reference": {"type": 1, "message_id": "5"}}],
    [f"ok {i}" for i in range(words_match.MAX_LATER + 1)]])                                             # too many
def test_later_messages_that_cant_be_read_are_his_card_and_no_call(m, after):
    opus = Opus()
    r = reader(m, opus)
    out = named(m, "add the dentist 3 to 4 today", *after)
    assert out["status"] == "waiting for his tap" and titled(m, "Dentist") == [] and opus.calls == [], out
    assert "you sent more after it that I couldn't check against this" in out["said"]
    assert r.status()["counts"] == {"unread": 1} and r.status()["carded"] == 1


def test_the_time_the_reader_gets_is_his_messages_own_from_discord(m):
    opus = Opus()
    reader(m, opus)
    out = named(m, "add the dentist 3 to 4 today", ago=20 * 60)       # handed over 20 minutes after he sent it
    assert out["status"] == "executed", out
    sent = (m.clock() - timedelta(minutes=20)).astimezone(ZoneInfo(TZ))
    assert opus.calls[0]["user"].startswith(
        f"HE SENT IT: {sent:%A, %B} {sent.day}, {sent.year}, {sent.hour % 12 or 12}:{sent:%M} ")
    assert f"{m.clock().astimezone(ZoneInfo(TZ)):%M} " not in opus.calls[0]["user"].split("\n")[0]


def test_an_event_that_changed_since_the_read_is_not_written_and_comes_on_a_fresh_card(m):
    from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, correct_haircut, seed_haircut
    seed_haircut(m)
    yes = {"same": "yes", "later": "no", "quotes": [{"action": "moved", "event": "haircut", "time": "10:30 today"}]}
    opus = Opus(yes, during=lambda: correct_haircut(m, 9, 30))         # moved on his phone while it was read
    reader(m, opus)
    out = asks(m, "haircut moved to 10:30 today", MOVE_HAIRCUT)
    for _ in range(4):
        m.c.tick()
    m.c.outbox.flush()
    as_it_is = dict(m.gmail.events[HAIRCUT]["start"])
    assert as_it_is["dateTime"] == at(9, 30).isoformat() and len(opus.calls) == 1      # not written on the old read
    said = " ".join(str(c) for c in m.link.cards.values()) + str(out)
    assert "fresh card" in said and "making it again" not in said, said
    m.tap("Apply")
    for _ in range(4):
        m.c.tick()
    assert m.gmail.events[HAIRCUT]["start"]["dateTime"] == at(10, 30).isoformat()      # his tap does it
