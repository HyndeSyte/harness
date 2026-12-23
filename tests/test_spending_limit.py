"""0.29.5: a provider's monthly spending limit is named once, and nothing that waited is skipped. Names invented."""
import json

import pytest

from harness import daily, inputs, meaning, policy
from harness.config import Config
from harness.engines import AnthropicEngine, EngineError, OpenAIEngine
from harness.net import HttpResponse
from conftest import OWNER
from fake_caldav import no_network  # noqa: F401
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_input_alerts import flushed, readable, sent, watch
from test_mail_dates import again, msg, read, rig_mail
from test_meaning import go, judged, m, seed, when  # noqa: F401
from test_school_dates import CONCERT, CONCERT_TEXT, PUT, family, get, item, s, tick as run, told  # noqa: F401

LIMIT = (400, {"type": "invalid_request_error", "message": "You have reached your specified API usage limits. You "
               "will regain access on 2027-01-01 at 00:00 UTC."})


class Provider:
    """Anthropic: answers `room` emails, then `error` until it's taken away."""
    def __init__(self, room, error):
        self.room, self.error, self.read = room, error, []

    def request(self, method, url, *, json_body, **kw):
        if self.error and self.room <= 0:
            return HttpResponse(self.error[0], {}, json.dumps({"error": self.error[1]}).encode())
        self.room -= 1
        user = json_body["messages"][0]["content"]
        self.read.append(next(line[-1] for line in user.splitlines() if line.startswith("Subject: ")))
        return HttpResponse(200, {}, json.dumps({"stop_reason": "end_turn", "content": [
            {"type": "text", "text": json.dumps({"output": {"items": []}})}]}).encode())


def start(g, box=None, room=0, error=LIMIT):
    """The App started on this ledger: a new reader, engine and watch."""
    rig_mail(g, box.messages if box else [msg(i, f"Your appointment {i}") for i in range(1, 6)])
    g.provider, seen = Provider(room, error), inputs.Seen()
    g.engine = AnthropicEngine(policy.MODELS["claude"], lambda: "k-test", g.provider)
    g.engine.seen = seen
    w = watch(g.ledger, seen)
    w.active[inputs.CLAUDE] = w.active[inputs.GPT] = lambda: True
    return w


def tick(g, w, **ahead):
    g.clock.advance(**ahead or {"minutes": 5})
    read(g)
    w.drain()
    return w.tell(OWNER)


def test_mid_batch_told_once_through_a_restart_then_read_oldest_first(g):
    w = start(g, room=2)
    assert tick(g, w) == 0 and g.provider.read == ["1", "2"]           # one refusal could be a stray
    assert tick(g, w) == 1
    text = sent(g.ledger)[-1]["text"]
    assert text.startswith("<b>Claude's monthly spending limit is reached</b>\n")
    assert "dates in your email aren't being read" in text and "in the Claude Console, open Spend limits" in text
    assert "appointment" not in text and "k-test" not in text and "http" not in text
    readable(text)
    flushed(g.ledger)
    g.box.messages.append(msg(6, "Your appointment 6"))
    w = start(g, g.box)                                                # a restart during the gap
    assert [tick(g, w, hours=5) for _ in range(6)] == [0] * 6          # known: nothing more, for mail either
    lines = " ".join(w.digest_lines()[0])
    assert "Claude, at its monthly spending limit: not working since" in lines and "waiting to be read: 4" in lines
    g.provider.error = None                                            # raised
    assert tick(g, w) == 0 and g.provider.read == ["3", "4", "5", "6"]
    assert w.digest_lines() == ([], []) and "Claude, at its monthly spending limit since" in w.back_line()
    w.digest_sent()
    assert w.back_line() == ""


@pytest.mark.parametrize("error", [(429, {"type": "rate_limit_error"}), (529, {"type": "overloaded_error"})])
def test_a_rate_limit_or_an_overload_says_nothing_of_a_limit(g, error):
    w = start(g, error=error)
    assert [tick(g, w) for _ in range(2)] == [0, 0] and inputs.CLAUDE not in g.ledger.inputs()


def test_a_look_up_that_meets_the_limit_marks_nothing_as_asked(g):
    start(g, error=None)
    g.ledger.db.execute("INSERT INTO mail_dates(key, message_id, what, day, kind, state, event_id, created_at, at)"
                        " VALUES('k','<1@mail.example>','Dentist','2099-01-02','appointment','live','e','x','09:00')")
    g.provider.error = LIMIT
    again(g)
    assert g.ledger.db.execute("SELECT sender FROM mail_dates WHERE key='k'").fetchone()["sender"] == ""


def test_family_events_do_not_use_up_their_tries(m):  # noqa: F811
    seed(m, "Book club", when(m, days=2))
    m.judge.script = [EngineError("fatal", "spend_limit")] * (meaning.MAX_TRIES + 2)
    for _ in range(meaning.MAX_TRIES + 2):
        go(m)
    assert m.m._calls_today()[1] == 0
    assert m.ledger.inputs()["meaning"]["last_error"] == "Claude's spending limit"
    m.judge.script = [judged()]
    go(m)
    assert m.ledger.db.execute("SELECT status FROM meaning_judgments").fetchone()["status"] == "ok"


def test_an_input_the_limit_stopped_is_not_told_before_its_next_try(ledger, clock):
    w = watch(ledger)
    w.active[inputs.CLAUDE] = lambda: True
    for _ in range(3):
        ledger.input_failed(inputs.CLAUDE, "x", "refused")
        ledger.input_failed("meaning", "x", "engine")
        clock.advance(hours=4)
        w.tell(OWNER)
    flushed(ledger)
    ledger.input_ok(inputs.CLAUDE)
    clock.advance(minutes=15)
    assert w.tell(OWNER) == 0 and len(sent(ledger)) == 1
    ledger.input_failed("meaning", "x", "engine")          # still turned down with Claude back: its own trouble
    clock.advance(minutes=15)
    assert w.tell(OWNER) == 1


def test_one_provider_at_its_limit_says_nothing_of_the_other(g):
    w = start(g, error=None)
    gpt = OpenAIEngine(policy.MODELS["gpt"], lambda: "k-test", Provider(0, (429, {
        "code": "organization_spend_limit_exceeded"})))
    gpt.seen = w.seen
    for told in (0, 1):
        with pytest.raises(EngineError):
            gpt.complete(system="s", user="u", schema={})
        assert tick(g, w) == told
    assert g.provider.read == ["1", "2", "3", "4", "5"]
    assert sent(g.ledger)[-1]["text"].startswith("<b>GPT's monthly") and "Claude" not in sent(g.ledger)[-1]["text"]


@pytest.mark.parametrize("error", [(401, {"type": "authentication_error"}), (402, {"type": "billing_error"})])
def test_another_refusal_ends_the_limit_and_is_told_itself(g, error):
    w = start(g)
    assert tick(g, w) + tick(g, w) == 1
    flushed(g.ledger)
    g.provider.error = error
    assert sum(tick(g, w, minutes=15) for _ in range(30)) == 1
    assert "Claude turned the request down (key or billing)" in sent(g.ledger)[-1]["text"]
    assert not inputs.down(g.ledger.inputs()[inputs.CLAUDE]) and w.back_line() == ""


def test_events_the_limit_used_up_before_get_fresh_tries_once(m):  # noqa: F811
    seed(m, "Book club", when(m, days=2))
    m.judge.script = [EngineError("fatal", "http_400")] * 20           # how 0.29.4 read the limit
    for _ in range(meaning.MAX_TRIES + 1):
        go(m)
    assert len(m.judge.calls) == meaning.MAX_TRIES
    m.ledger.set_meta(meaning.FRESH_TRIES, "")                         # the update to this version
    for _ in range(meaning.MAX_TRIES + 2):
        go(m)
    assert len(m.judge.calls) == 2 * meaning.MAX_TRIES                 # once: not on every read


@pytest.mark.parametrize("said, reason", [
    (" You've reached your specified  API usage limits.", "spend_limit"),
    ("This workspace has reached its API usage limits.", "spend_limit"),
    ("You have reached your specified workspace API usage limits.", "spend_limit"),
    ("prompt is too long: 250000 tokens > 200000 maximum", "http_400"),
    ("messages.0.content: you have reached your specified API usage limits", "http_400")])
def test_the_limit_is_known_a_little_wider_but_never_from_the_request(said, reason):
    engine = AnthropicEngine(policy.MODELS["claude"], lambda: "k-test", Provider(0, (400, {"message": said})))
    with pytest.raises(EngineError) as e:
        engine.complete(system="s", user="u", schema={})
    assert e.value.reason == reason


class Own(Provider):
    """The emails in `bad` get a 400 of their own."""
    bad = "3"

    def request(self, method, url, *, json_body, **kw):
        user = json_body["messages"][0]["content"]
        if any(f"Subject: Your appointment {n}" in user for n in self.bad):
            return HttpResponse(400, {}, b'{"error": {"message": "prompt is too long"}}')
        return super().request(method, url, json_body=json_body, **kw)


def aside(g):
    return [json.loads(r["detail"])["subject"][-1] for r in g.ledger.db.execute(
        "SELECT detail FROM events WHERE kind='mail_passed' ORDER BY id")]


@pytest.mark.parametrize("bad", ["3", "34"])
def test_emails_refused_for_themselves_are_set_aside_and_the_rest_read(g, bad):
    w = start(g, error=None)
    g.engine._t = g.provider = Own(0, None)
    g.provider.bad = bad
    assert [tick(g, w) for _ in range(2)] == [0, 0] and aside(g) == []
    assert sum(tick(g, w) for _ in range(6)) == 0
    assert aside(g) == list(bad) and g.ledger.get_meta("mail_last_uid") == "5"
    assert set(g.provider.read) == set("12345") - set(bad)
    said = daily.gather(g.ledger, Config(owner_user_id=OWNER), paused=False).text
    assert f"{len(bad)} email(s) couldn't be read for dates" in said


def test_nothing_is_set_aside_while_every_request_is_refused_or_the_limit_is_on(g):
    w = start(g)
    g.engine._t = g.provider = Own(0, None)
    g.provider.bad = "12345"
    for _ in range(5):
        tick(g, w)
    g.provider.bad, g.provider.error = "1", LIMIT
    for _ in range(5):
        tick(g, w)
    assert aside(g) == [] and g.ledger.get_meta("mail_last_uid") == "0"


def test_school_mail_that_waited_goes_on_family_its_own_way_once_and_oldest_first(s):
    room, answer = [0], s.engine.complete

    def complete(**k):
        if not room[0]:
            raise EngineError("fatal", "spend_limit")
        room[0] -= 1
        return answer(**k)
    s.engine.complete = complete
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    get(s, "A change", "The concert has moved to December 15.", item("Winter concert", "2026-12-15", moved=True))
    assert s.engine.asked == [] == family(s) == told(s)
    for room[0], read_so_far in ((1, 1), (9, 2), (9, 2)):              # the limit again in the middle, then raised
        for _ in range(4):
            run(s, minutes=6)
        assert s.engine.asked == ["Winter concert", "A change"][:read_so_far] and family(s) == PUT
    added, change = told(s)
    assert added[1] == ["Undo"] and change[1] == ["Apply", "Leave it"] and "moves this" in change[0]
