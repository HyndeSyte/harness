"""The mail trial (mail_judge.py) as he sees it: its row on the status page, and how the built app wires it.
All names are invented."""
from datetime import datetime, timedelta, timezone

import pytest

from harness import inputs, policy
from conftest import OWNER
from harness.engines import AnthropicEngine, EngineError
from harness.mail_dates import Mailbox
from harness.mail_judge import EXPIRE_AFTER, MAX_ANSWER_TRIES, spec


def test_the_status_page_shows_the_counts_and_what_stopped_it(tmp_path):
    import queue
    from harness.setup_web import SetupApp, render_page
    from harness.vault import Vault
    status = {"mail_judge": {"on": True, "outcomes": {"file": 40, "needs_you": 2, "leave": 8},
                             "verdicts": {"fits": 3, "against": 1, "unsure": 36}, "pending": 10,
                             "tally": {"file|newsletter|against|acted": 1, "needs_you|person|fits|acted": 3,
                                       "file|promotion|unsure|untouched": 30, "file|receipt|unsure|gone": 6},
                             "read_ok": "2026-10-21T13:15:00+00:00", "scored": "2026-10-21T13:15:00+00:00",
                             "stopped": {"why": "Claude didn't answer", "since": "2026-10-21T13:30:00+00:00"},
                             "spent_usd": 0.42, "held_usd": 0.05, "limit_usd": 5.0}}
    page = render_page(SetupApp(Vault(str(tmp_path / "s.json")), status, queue.Queue()), "u1", "Owner")
    assert "Mail trial (read only): 50 judged: 2 need you, 0 for the calendar, 40 to file, 8 left alone." in page
    assert "Signs are hints, not proof: 3 for the call, 1 against it, 36 with no sign either way. 10 waiting" in page
    assert "Last good read of the mailbox: 2026-10-21 13:15 UTC. Last check: 2026-10-21 13:15 UTC." in page
    assert "$0.42 spent and $0.05 set aside for charges that can't be known, of $5.00 this month." in page
    assert "The mail trial isn't judging since 2026-10-21 13:30 UTC: Claude didn&#x27;t answer." in page
    assert "against the call file (newsletter), you replied to it or starred it: 1" in page
    assert "forward" not in page.split("Mail trial")[1].split("Mail skipped")[0]    # round 2: Gmail sets no mark
    assert "no sign either way: no longer in the inbox 6, untouched 30" in page
    assert "right" not in page.split("Mail trial")[1].split("Mail skipped")[0].split("</div>")[1]
    assert "passed over" not in page


def test_emails_passed_over_are_shown_apart_from_the_calls(tmp_path):
    """Review 3: an email whose answers couldn't be used is passed over, never a call: counted apart."""
    import queue
    from harness.setup_web import SetupApp, render_page
    from harness.vault import Vault
    assert MAX_ANSWER_TRIES == 3                   # the page says "three reads in a row"
    status = {"mail_judge": {"on": True, "outcomes": {"file": 40}, "unanswered": 2, "verdicts": {}, "pending": 0,
                             "tally": {}, "spent_usd": 0.1, "held_usd": 0, "limit_usd": 5.0}}
    page = render_page(SetupApp(Vault(str(tmp_path / "s.json")), status, queue.Queue()), "u1", "Owner")
    assert ("Mail trial (read only): 40 judged: 0 need you, 0 for the calendar, 40 to file, 0 left alone. 2 passed "
            "over: Claude's answer couldn't be used three reads in a row.") in page


def test_the_built_app_gives_it_a_short_answer_limit_and_watches_it_only_while_it_is_on(tmp_path, monkeypatch):
    from harness import __main__ as main
    monkeypatch.setattr(main, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.family, "serve", lambda *a, **k: None)
    c, _, _ = main.build(str(tmp_path))
    try:
        engine = c.mail_judge.engine_fn()
        assert engine.spec == spec() and engine.spec.max_output_tokens == policy.MAIL_JUDGE_MAX_OUTPUT
        # Review of 239, second round: the pinned Claude model itself, not only whatever spec() says.
        assert isinstance(engine, AnthropicEngine) and engine.spec.provider == "anthropic"
        assert engine.spec.model == policy.MODELS["claude"].model and engine.spec.model.startswith("claude-")
        assert c.mail_judge.status()["on"] is False and inputs.MAIL_JUDGE not in c.inputs.watched()
        (tmp_path / "options.json").write_text('{"mail_judge": true}', encoding="utf-8")
        assert inputs.MAIL_JUDGE in c.inputs.watched()
    finally:
        _shut(c)


# -- the outside reviews of pull requests 238 and 239, second round -----------------------------------------

ME = "me@mail.example"
NOON = datetime(2026, 10, 21, 16, 0, tzinfo=timezone.utc)          # midday in his time zone


def _built(tmp_path, monkeypatch, clock):
    """The app as __main__ builds it, on a clock the test moves, with his mail set up: an app password in and his
    address known, so only the mail_judge option (and a pause) stand between the trial and his mailbox. The
    mailbox's connect and the mail engine's ask record that they were reached and fail."""
    from harness import __main__ as main
    monkeypatch.setattr(main, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.family, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.handover, "serve", lambda *a, **k: None)
    c, _, _ = main.build(str(tmp_path))
    c.ledger.clock = clock
    c._bind_owner(OWNER)                       # as pairing does: the read loop's own parts are made here
    c.vault.set_key("gmail_app_password", "abcd efgh ijkl mnop", by="Owner")
    mj = c.mail_judge
    mj.address = lambda: ME
    reached: list = []

    def connect():
        reached.append("mailbox")
        raise OSError("no route")

    def ask(**kw):
        reached.append("engine")
        raise EngineError("retryable", "timeout")

    mj.mailbox = lambda address, password: Mailbox(address, password, connect=connect)
    engine = mj.engine_fn()
    monkeypatch.setattr(engine, "complete", ask)
    return c, reached


def _shut(c):
    c.executor.shutdown(wait=False, cancel_futures=True)
    c.mail_judge.executor.shutdown(wait=False, cancel_futures=True)
    c.meaning.executor.shutdown(wait=False, cancel_futures=True)


def _old_rows(c, n=2):
    """Calls with their lookup rows, from an earlier period the trial was on, past the time they're kept."""
    then = (c.ledger.now() - EXPIRE_AFTER - timedelta(hours=1)).isoformat()
    with c.ledger.tx() as db:
        for i in range(n):
            db.execute("INSERT INTO mail_calls(key, outcome) VALUES(?, 'file')", (f"k{i}",))
            db.execute("INSERT INTO mail_pending(key, uid, validity, judged_at, kind, acted) VALUES(?,?,?,?,?,?)",
                       (f"k{i}", 10 + i, "7", then, "promotion", ""))


def _read_loop_step(c):
    """One step of the controller's read loop (Controller._work), and the trial's read collected when one went."""
    c._work()
    fut = c.mail_judge._future
    if fut is not None:
        fut.result(timeout=10)
        c._work()


@pytest.mark.parametrize("state", ["off", "on and paused"])
def test_off_or_paused_the_built_app_never_reaches_the_mailbox_or_the_model_and_old_rows_still_expire(
        tmp_path, monkeypatch, clock, state):
    """Review of 239, second round: with rows left in mail_pending from a period it was on, the app as built never
    opens his mailbox or asks the model while the option is off or Harness is paused, and those rows still end."""
    from harness import commands
    clock.t = NOON
    c, reached = _built(tmp_path, monkeypatch, clock)
    try:
        _old_rows(c)
        if state != "off":
            (tmp_path / "options.json").write_text('{"mail_judge": true}', encoding="utf-8")
            c.ledger.set_meta("paused", "1")
            assert commands.is_paused(c.ledger)
        assert c.mail_judge.on_fn() is (state != "off")
        _read_loop_step(c)
        clock.advance(minutes=20)
        _read_loop_step(c)
        assert reached == []
        assert c.ledger.db.execute("SELECT COUNT(*) FROM mail_pending").fetchone()[0] == 0
        assert {r["verdict"] for r in c.ledger.db.execute("SELECT verdict FROM mail_calls")} == {"unsure"}
        assert c.mail_judge.status()["tally"] == {"file|promotion|unsure|expired": 2}
    finally:
        _shut(c)


def test_a_trial_failing_six_hours_reaches_him_through_the_built_app_and_only_while_it_is_on(
        tmp_path, monkeypatch, clock, caplog):
    """Review of 239, second round, end to end: with the option on and his mailbox failing, the app as built tells
    him once the failure has lasted past six hours, under the mail trial's own words. With the option off, the
    same failure (here, one on the expiry its off period still runs) is only logged: never shown, never told."""
    import logging
    clock.t = NOON
    c, reached = _built(tmp_path, monkeypatch, clock)
    try:
        (tmp_path / "options.json").write_text('{"mail_judge": true}', encoding="utf-8")
        told = lambda: [r["text"] for r in c.ledger.db.execute(                       # noqa: E731
            "SELECT text FROM outbox WHERE kind=?", (inputs.KIND,))]
        _read_loop_step(c)
        assert "mailbox" in reached and inputs.down(c.ledger.inputs()[inputs.MAIL_JUDGE])
        assert told() == []                                              # not yet: an hour is a blip
        for _ in range(26):                                              # six and a half hours of reads
            clock.advance(minutes=15)
            _read_loop_step(c)
        [text] = [t for t in told() if inputs.SPECS[inputs.MAIL_JUDGE].title in t]
        assert "your mailbox couldn't be read" in text or "couldn't reach Gmail" in text
    finally:
        _shut(c)

    (tmp_path / "off").mkdir()
    clock.t = NOON
    c, reached = _built(tmp_path / "off", monkeypatch, clock)
    try:
        _old_rows(c)
        real = c.ledger.event

        def event(kind, *a, **k):
            if kind == "mail_judge_expired":
                raise OSError("disk")
            return real(kind, *a, **k)

        monkeypatch.setattr(c.ledger, "event", event)
        with caplog.at_level(logging.WARNING, logger="harness.mail_judge"):
            _read_loop_step(c)
            for _ in range(26):
                clock.advance(minutes=15)
                _read_loop_step(c)
        assert reached == [] and "mail judging failed: OSError" in caplog.text
        assert inputs.MAIL_JUDGE not in c.ledger.inputs() and c.mail_judge.status()["stopped"] is None
        assert [r["text"] for r in c.ledger.db.execute("SELECT text FROM outbox WHERE kind=?", (inputs.KIND,))] == []
    finally:
        _shut(c)


def test_the_page_names_a_kind_or_a_reason_only_from_its_fixed_lists(tmp_path):
    """Review of 239, second round: the tally's kind and reason and what stopped the trial reach the page only
    through fixed lists (the kinds mail_judge accepts, the page's own words for each reason, what mail_judge says
    stopped it). Anything else shows as "other": an address-like string kept there never appears."""
    import queue
    from harness.setup_web import SetupApp, render_page
    from harness.vault import Vault
    odd = "ann.smith@mail.example"
    status = {"mail_judge": {"on": True, "outcomes": {"file": 3}, "verdicts": {"fits": 1, "against": 1, "unsure": 1},
                             "pending": 0, "spent_usd": 0, "held_usd": 0, "limit_usd": 5,
                             "tally": {f"needs_you|{odd}|fits|acted": 1, f"file|promotion|against|{odd}": 1,
                                       f"{odd}|receipt|unsure|{odd} wrote": 1},
                             "stopped": {"why": f"login for {odd} failed", "since": "2026-10-21T13:30:00+00:00"}}}
    page = render_page(SetupApp(Vault(str(tmp_path / "s.json")), status, queue.Queue()), "u1", "Owner")
    trial = page.split("Mail trial")[1]
    assert "ann.smith" not in page and "mail.example" not in page and "@" not in trial.split("Mail skipped")[0]
    assert "for the call needs_you (other), you replied to it or starred it: 1" in page
    assert "against the call file (promotion), other: 1" in page
    assert "no sign either way: other 1" in page
    assert "The mail trial isn't judging since 2026-10-21 13:30 UTC: other." in page
    assert "$0.00 spent and $0.00 set aside" in page and "of $5.00 this month" in page


def test_stopping_shuts_the_mail_trials_own_worker_down_with_the_main_one(monkeypatch, tmp_path):
    """Review of 239, second round: the mail trial's ThreadPoolExecutor is kept and shut down as Harness stops,
    with the main executor, so a read in flight never holds the process open."""
    import os
    from harness import __main__ as main

    class Pool:
        def __init__(self):
            self.down = False

        def shutdown(self, **kw):
            self.down = True

    class Ledger:
        closed = False

        def close(self):
            Ledger.closed = True

    class Web:
        def shutdown(self):
            pass

    class Built:
        def __init__(self):
            self.executor, self.ledger = Pool(), Ledger()
            self.mail_judge = type("MJ", (), {"executor": Pool()})()
            self.meaning = type("M", (), {"executor": Pool()})()

        def startup(self):
            raise main.Stop()

        def drain_on_stop(self):
            pass

    built = Built()
    monkeypatch.setattr(main, "build", lambda data_dir, **ports: (built, Web(), None))
    # A build that fails is served by degraded() until the App is stopped, and nothing stops it here: fail at once.
    monkeypatch.setattr(main, "degraded", lambda data_dir, port, why, **kw: pytest.fail(f"started degraded: {why}"))
    monkeypatch.setattr(main, "scrub_environment", lambda: None)
    monkeypatch.setattr(main, "configure_logging", lambda: None)
    monkeypatch.setattr(main.signal, "signal", lambda *a: None)
    monkeypatch.setenv("HARNESS_DATA", str(tmp_path))
    mask = os.umask(0o022)
    try:
        assert main.main() == 0
    finally:
        os.umask(mask)
    assert built.executor.down and built.mail_judge.executor.down and built.meaning.executor.down and Ledger.closed
