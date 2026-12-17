"""The mail trial (mail_judge.py) as he sees it: its row on the status page, and how the built app wires it.
All names are invented."""
import pytest

from harness import inputs, policy
from harness.mail_judge import MAX_ANSWER_TRIES, spec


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
    assert "$0.42 spent and $0.05 set aside for charges that can't be known, of $5.0 this month." in page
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
    status = {"mail_judge": {"on": True, "outcomes": {"file": 40, "unanswered": 2}, "verdicts": {}, "pending": 0,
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
        assert c.mail_judge.status()["on"] is False and inputs.MAIL_JUDGE not in c.inputs.watched()
        (tmp_path / "options.json").write_text('{"mail_judge": true}', encoding="utf-8")
        assert inputs.MAIL_JUDGE in c.inputs.watched()
    finally:
        c.executor.shutdown(wait=False)
