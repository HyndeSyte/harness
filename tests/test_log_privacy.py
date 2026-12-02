"""The Harness log carries ids, kinds, counts, days and times only: never an event's title, a mail's subject, a
place or a person's name. The log is read during installs and can reach a cloud session's transcript.

Each path the privacy inventory listed is driven here with invented words, and the log is checked for them; a scan
of the source fails when a new logging call formats a title, subject, summary, location or name directly."""
from __future__ import annotations

import ast
import hashlib
import logging
from datetime import timedelta
from pathlib import Path

import pytest

from harness import drive, family_rules, meaning, scrub
from harness.chat import ChatError
from fakes import FakeEngine, SyncExecutor
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import TZ, seed, when
from test_family_gmail import g  # noqa: F401
from test_mail_dates import msg, read, rig_mail
from test_meaning import at as iso_at, judged as shadow_judged, ob as shadow_ob
from test_meaning_live import (POINTS, _ics, answer_ex, drives, go, judged, live, ob)  # noqa: F401
from test_plain_commands import Morning, ask, at as clock_at, change

PERSON = "Zorblat Quinn"
THING = "Plimsoll checkup"
TITLE = f"{THING} for {PERSON}"
SECRET_WORDS = ("Zorblat", "Quinn", "Plimsoll", "checkup")

SOURCE = Path(__file__).resolve().parents[1] / "harness" / "app" / "harness"


@pytest.fixture
def logs(caplog):
    caplog.set_level(logging.DEBUG)
    return caplog


def assert_clean(caplog):
    text = "\n".join(r.getMessage() for r in caplog.records)
    for word in SECRET_WORDS:
        assert word.casefold() not in text.casefold(), f"{word!r} reached the log:\n{text}"
    return text


# -- the paths the inventory listed ------------------------------------------------------------------

def test_mail_dates_log_ids_kinds_and_days_never_the_mail_or_its_date(g, logs):
    subject = f"{PERSON}: your {THING} is booked"
    answer = [{"what": TITLE, "date": "2026-11-26", "kind": "appointment"}]
    rig_mail(g, [msg(1, subject)], {subject: answer}, writes=False)
    read(g)
    rig_mail(g, [], writes=False)               # a restart: the waiting dates are listed again
    g.md.run(paused=False)
    text = assert_clean(logs)
    assert "mail date " in text and "2026-11-26" in text and "mail date waiting " in text


def test_a_read_back_names_events_by_hash(ledger, tmp_path, clock, logs):
    m = Morning(ledger, tmp_path, clock)
    out = m.tells(f"add the {THING} at 3 today",
                  ask(change("gmail", "add", TITLE, dates="", start=clock_at(15).isoformat(),
                             end=clock_at(16).isoformat())))
    assert out["status"] == "executed"
    text = assert_clean(logs)
    assert f"#{scrub.tag(TITLE)}" in text       # still says which event, by its hash


def test_the_shadow_diff_names_the_event_by_hash(g, logs):
    g.c.family_gmail = None
    g.judge = FakeEngine("claude")
    g.m = meaning.MeaningShadow(g.ledger, g.fa.client, g.feeds, SyncExecutor(), engine_fn=lambda: g.judge,
                                on_fn=lambda: True, tz=TZ, rules_fn=lambda: g.rules,
                                said_fn=lambda: family_rules.load(g.ledger), name_fn=lambda: "Lee")
    g.c.meaning = g.m
    soon = when(g, days=1)
    seed(g, TITLE, soon)
    g.judge.script = [shadow_judged(shadow_ob("supervision", iso_at(soon), iso_at(soon, hours=1),
                                              certainty="medium"))]
    go(g)
    text = assert_clean(logs)
    assert "meaning shadow diff: new Maybe busy (watching kids)" in text and ", for event #" in text
    assert any(PERSON in line for line in g.m.last["diffs"])     # the add-on page is unchanged


def test_no_block_names_the_event_by_hash(live, logs):
    start = when(live, days=4, hour=9)
    seed(live, TITLE, start, hours=7)
    answer_ex(live, TITLE, ["presence"])
    live.judge.script = [judged(ob("presence", start, start + timedelta(hours=7), certainty="medium"))]
    go(live)
    go(live)
    text = assert_clean(logs)
    assert "no block for event #" in text


def test_a_drive_left_off_names_the_event_by_id(drives, monkeypatch, logs):
    place = "12 Quinn Lane, Lexington, VA 24450"
    POINTS[place] = "-78.40,38.40"
    drives.maps.minutes[frozenset({"home", place})] = 20
    start = when(drives, days=1, hour=14)
    uid = "plim-" + hashlib.sha256(TITLE.encode()).hexdigest()[:12]
    drives.icloud.seed(f"{FAMILY_PATH}{uid}.ics", _ics(uid, TITLE, start, 1, place))
    eid = answer_ex(drives, TITLE, ["presence"])
    drives.judge.by[TITLE] = judged(ob("presence", start, start + timedelta(hours=1), place="event_location"), cites=[eid])
    drives.maps.fail = "down"
    go(drives)
    go(drives)
    text = assert_clean(logs)
    assert "Lane" not in text
    assert "no drive blocks for event " in text


def test_family_copy_lines_name_the_copy_by_its_key(g, logs):
    from harness.family_copy import FamilyCopy
    fc = FamilyCopy(g.ledger, g.fa, g.feeds, name_fn=lambda: PERSON, tz=TZ)
    fc._note({"key": "k" * 32, "word": THING, "start": "2026-12-02T09:00:00-05:00"}, "gone")
    text = assert_clean(logs)
    assert "family copy: copy kkkkkkkkkkkk of 2026-12-02 not followed (gone)" in text


def test_family_to_gmail_problems_name_no_address(g, logs):
    g.gm._problem("Blocks on Gmail from Family: Google refused. Your Gmail calendar needs to be shared with "
                  "zorblat-quinn@plimsoll.iam.gserviceaccount.com on \"Make changes and see event details\".")
    text = assert_clean(logs)
    assert "shared with [an address]" in text


# -- exception text ---------------------------------------------------------------------------------

def test_exception_text_for_the_log_keeps_its_type_and_drops_quoted_titles():
    said = scrub.for_log(ChatError(400, f"can't edit message about '{TITLE}' or \"{PERSON}\""))
    assert said.startswith("ChatError: chat 400: can't edit message about '#")
    for word in SECRET_WORDS:
        assert word not in said
    assert scrub.for_log(ValueError()) == "ValueError"
    assert "[redacted]" in scrub.for_log(RuntimeError("Authorization: Bearer abcdefghijklmnop"))
    assert len(scrub.for_log(RuntimeError("x" * 900))) < 260


def test_a_failed_tap_answer_logs_no_title(logs):
    from harness import callbacks
    callbacks.log.info("answering the tap failed: %s", scrub.for_log(ChatError(400, f"bad text '{TITLE}'")))
    assert_clean(logs)


def test_the_unknown_exception_lines_go_through_for_log():
    """The lines the inventory marked unknown log exception text only through scrub.for_log (or unquoted)."""
    wanted = {"__main__.py": ("handover: can't listen", "tick failed"),
              "callbacks.py": ("answering the tap failed", "removing buttons failed"),
              "outbox.py": ("undeliverable",),
              "controller.py": ("couldn't be taken", "couldn't check or tell him about Cain")}
    for name, starts in wanted.items():
        for call in _log_calls(name):
            fmt = call.args[0].value if call.args and isinstance(call.args[0], ast.Constant) else ""
            if any(s in str(fmt) for s in starts):
                src = ast.unparse(call)
                assert "for_log(" in src or "unquoted(" in src, f"{name}:{call.lineno} {src}"
                assert not any(isinstance(a, ast.Name) and a.id == "e" for a in call.args), src


# -- the scan ---------------------------------------------------------------------------------------

WORDS = {"title", "subject", "summary", "location", "name"}
LEVELS = {"debug", "info", "warning", "error", "exception", "critical"}
SAFE_CALLS = {"tag", "len", "type", "bool", "int"}
# Each allowed (file, expression) with why: a system name, or Harness's own fixed block words.
ALLOWED = {
    ("calendar_change.py", "step['name']"): "a smoke run step's fixed name",
    ("controller.py", "name"): "an engine's name",
    ("inputs.py", "name"): "an input's name (mail, family, ...)",
    ("inputs.py", "r['name']"): "an input's name",
    ("ledger.py", "name"): "a thread's name",
    ("migrate.py", "name"): "a set-aside file's name",
    ("family_gmail.py", "want.title"): "a drive leg's fixed title (_leg_title)",
    ("family_gmail.py", "block.title"): "his own drive block's fixed title (OWN_DRIVE only)",
    ("family_gmail.py", "row['title']"): "a drive block's fixed title",
}


def _is_log(call: ast.Call) -> bool:
    f = call.func
    if not isinstance(f, ast.Attribute) or f.attr not in LEVELS:
        return False
    v = f.value
    if isinstance(v, ast.Name) and v.id in {"log", "logger", "logging"}:
        return True
    return isinstance(v, ast.Call) and isinstance(v.func, ast.Attribute) and v.func.attr == "getLogger"


def _log_calls(name: str):
    tree = ast.parse((SOURCE / name).read_text())
    return [n for n in ast.walk(tree) if isinstance(n, ast.Call) and _is_log(n)]


def _named(node):
    """Every expression under node that is a variable, attribute or key named like a title, skipping what a safe
    call (scrub.tag, len, type) wraps."""
    if isinstance(node, ast.Call):
        fn = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if fn in SAFE_CALLS:
            return
    if isinstance(node, ast.Name) and node.id in WORDS:
        yield node
    elif isinstance(node, ast.Attribute) and node.attr in WORDS:
        yield node
    elif isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant) and node.slice.value in WORDS:
        yield node
    for child in ast.iter_child_nodes(node):
        yield from _named(child)


def scan(name: str, text: str | None = None) -> list[str]:
    tree = ast.parse(text if text is not None else (SOURCE / name).read_text())
    found = []
    for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call) and _is_log(n)):
        for arg in [*call.args, *(k.value for k in call.keywords)]:
            for hit in _named(arg):
                src = ast.unparse(hit)
                if (name, src) not in ALLOWED:
                    found.append(f"{name}:{call.lineno} {src}")
    return found


def test_no_logging_call_formats_a_title_subject_summary_location_or_name():
    found = [f for p in sorted(SOURCE.glob("*.py")) for f in scan(p.name)]
    assert not found, "these log calls format a title or a name; log an id or scrub.tag() instead:\n" + \
        "\n".join(found)


@pytest.mark.parametrize("line", [
    'log.info("read back: %s", f.title)',
    'log.info("mail: %s", m.subject)',
    'log.warning("event %s", row["summary"])',
    'log.info(f"at {occ.location}")',
    'logging.getLogger("x").info("who %s", name)',
    'log.info("%s", "; ".join(x.title for x in found))',
])
def test_the_scan_catches_a_title_put_back(line):
    assert scan("new.py", line)


def test_the_scan_lets_a_hash_through():
    assert not scan("new.py", 'log.info("event #%s on %s", tag(f.title), day)')
