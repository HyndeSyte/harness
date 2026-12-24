"""Before a change runs with no card, a second model reads cold only his words and the exact change, and must
quote his words for it (harness/words_match.py). Anything but a plain yes with his own words quoted is a card.
All names and events are invented."""
import json
import time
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
YES = {"same": "yes", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}]}


class Opus:
    """Stands in for the pinned model: answers what it is told to, and keeps what it was sent."""
    def __init__(self, answer=YES, wait=0.0, error=None, status="ok"):
        self.answer, self.wait, self.error, self.status, self.calls = answer, wait, error, status, []

    def complete(self, *, system, user, schema):
        self.calls.append({"system": system, "user": user, "schema": schema})
        time.sleep(self.wait)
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
    assert rest.endswith("}\n>>>") and call["system"] == words_match.SYSTEM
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
    {"same": "no", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}]},
    {"same": "yes", "quotes": [{"action": "add", "event": "the orthodontist", "time": "3 to 4 today"}]},   # not his
    {"same": "yes", "quotes": [{"action": "add", "event": "the dentist", "time": ""}]},                    # an add
    {"same": "yes", "quotes": []},
    {"same": "yes", "quotes": [{"action": "add", "event": "...", "time": "3 to 4 today"}]},
    {"same": "yes", "quotes": [{"action": "add", "event": "the dentist", "time": "3 to 4 today"}], "note": "x"},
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
    ok = {"same": "yes", "quotes": [{"action": "kill", "event": "dentist", "time": ""},
                                    {"action": "move", "event": "the 3", "time": "to 4"}]}
    assert words_match.holds(ok, his, ["remove", "move"])
    assert not words_match.holds(ok, his, ["move", "move"])                  # only a removal may have no time
    assert not words_match.holds(ok, his, ["remove"])                        # one set of quotes for each change
    assert not words_match.holds({**ok, "same": "no"}, his, ["remove", "move"])
    assert not words_match.holds(json.dumps(ok), his, ["remove", "move"])
    bad = {"same": "yes", "quotes": [{"action": "kill", "event": "dentist", "time": ""},
                                     {"action": "move", "event": "the 3", "time": "to 5"}]}
    assert not words_match.holds(bad, his, ["remove", "move"])

