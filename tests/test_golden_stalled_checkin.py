"""Golden case, the stalled item (cain/tests/golden-stalled-item.test.ts), its last step: the check-in names it.

The record keeper's rounds count an item overdue from the day after its date and write that count into its status
file, the one the check-in already reads for who holds what (/data/record-holds.json, "overdue"; record/main.ts). The
golden case in Bun replays the ten days on the keeper itself. What it can't reach is the check-in that should then put
the overdue item in front of Cain: that is checkin.sh, driven here through test_addon.py's stand-in tmux and Claude
Code. Since Cain 0.31.2 the check-in reads the count and names the oldest overdue items, so this case holds it there.
All names are invented.
"""
import datetime
import json
import os
import shutil

import pytest

from test_addon import IDLE, _checkin, _said


# The keeper's status file after the golden case's ten days (Dec 19): its holds, and the overdue count as
# record/core.ts overdue() writes it (one missed commitment on the item, 7 days over). The count is stamped now, since
# the check-in reads a count more than 10 minutes off its own clock as stale.
STATUS = {"holds": {}, "waiting": [], "downtime": [], "overdue": {
    "count": 1, "at": None,
    "list": [{"id": "K1", "item": "P60", "due": "2026-12-12", "class": "assistant",
              "text": "hear back from the supplier about new times", "days": 7}]}}


def test_the_morning_check_in_names_the_overdue_item(tmp_path):
    if not shutil.which("jq"):
        pytest.skip("no jq")
    status = json.loads(json.dumps(STATUS))
    status["overdue"]["at"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    holds = tmp_path / "record-holds.json"
    holds.write_text(json.dumps(status), encoding="utf-8")
    os.environ["HOLDS_FILE"] = str(holds)
    try:
        out = _checkin(tmp_path, "0712", IDLE, day="2026-12-19")
    finally:
        del os.environ["HOLDS_FILE"]
    typed = [_said(tmp_path, l) for l in out.splitlines() if " -l " in l]
    # The check-in went in, read the same status file without trouble, and is the morning one.
    assert len(typed) == 1 and "Scheduled check-in from the Cain add-on (morning)" in typed[0], typed
    assert "holds file can't be read" not in typed[0]
    # It names the overdue item, how far over it is, and that the count is fresh.
    assert "Overdue promises: 1" in typed[0] and "K1 on P60, 7 days over" in typed[0], typed[0]
    assert "stale" not in typed[0], typed[0]


def test_a_check_in_names_the_steps_he_did_until_what_comes_next_is_written(tmp_path):
    if not shutil.which("jq"):
        pytest.skip("no jq")
    holds = tmp_path / "record-holds.json"
    os.environ["HOLDS_FILE"] = str(holds)
    steps, said = {"count": 2, "items": ["P60", "N7"]}, {}
    try:
        for name, things in {"steps": {"count": 0, "items": [], "steps": steps}, "both": {"count": 1, "items": ["P61"], "steps": steps},
                             "without": {"count": 1, "items": ["P61"]}, "odd": {"count": 1, "items": ["P61"], "steps": "x"}}.items():
            holds.write_text(json.dumps({**STATUS, "things": things}), encoding="utf-8")
            (tmp_path / name).mkdir()
            out = _checkin(tmp_path / name, "0712", IDLE, day="2026-12-19")
            said[name] = " ".join(_said(tmp_path / name, l) for l in out.splitlines() if " -l " in l)
    finally:
        del os.environ["HOLDS_FILE"]
    step, other = "Items where he did his step and what comes next is not written yet: 2 (P60, N7). Write", "otherwise than the record: 1 (P61). Put"
    assert {k: (step in v, other in v) for k, v in said.items()} == {
        "steps": (True, False), "both": (True, True), "without": (False, True), "odd": (False, True)}, said


def test_a_check_in_names_the_open_items_without_a_line_on_his_site(tmp_path):
    if not shutil.which("jq"):
        pytest.skip("no jq")
    holds = tmp_path / "record-holds.json"
    os.environ["HOLDS_FILE"] = str(holds)
    said = {}
    try:
        for name, owed in {"two": {"count": 2, "items": ["P60", "P61"]}, "none": {"count": 0, "items": []},
                           "unread": {"count": 0, "items": [], "why": "x"}, "older keeper": None}.items():
            holds.write_text(json.dumps({**STATUS, **({"owed": owed} if owed else {})}), encoding="utf-8")
            (tmp_path / name).mkdir()
            out = _checkin(tmp_path / name, "0712", IDLE, day="2026-12-19")
            said[name] = " ".join(_said(tmp_path / name, l) for l in out.splitlines() if " -l " in l)
    finally:
        del os.environ["HOLDS_FILE"]
    assert "Open items with no line on his site: 2 (P60, P61). Write each with a line op (Your record); a line needs no hold" in said["two"], said
    assert "can't be read as one table (state/surface.md)" in said["unread"], said
    for name in ("none", "older keeper"):
        assert "Scheduled check-in" in said[name] and "his site" not in said[name], said
