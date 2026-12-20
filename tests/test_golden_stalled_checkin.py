"""Golden case, the stalled item (cain/tests/golden-stalled-item.test.ts), its last step: the check-in names it.

The record keeper's rounds count an item overdue from the day after its date and write that count into its status
file, the one the check-in already reads for who holds what (/data/record-holds.json, "overdue"; record/main.ts). The
golden case in Bun replays the ten days on the keeper itself. What it can't reach is the check-in that should then put
the overdue item in front of Cain: that is checkin.sh, driven here through test_addon.py's stand-in tmux and Claude
Code. Today the check-in doesn't read the count at all, so it never names the item: a known gap, held by a strict
xfail that fails the day the check-in starts naming it (then the marker comes off). All names are invented.
"""
import json
import os
import shutil

import pytest

from test_addon import IDLE, _checkin, _said


class KnownGap(Exception):
    """The one failure the known-gap test is marked for, seen exactly as described: anything else fails the test."""


# The keeper's status file after the golden case's ten days (Dec 19): its holds, and the overdue count as
# record/core.ts overdue() writes it (one missed commitment on the item, 7 days over).
STATUS = {"holds": {}, "waiting": [], "downtime": [], "overdue": {
    "count": 1, "at": "2026-12-19T15:00:00.000Z",
    "list": [{"id": "K1", "item": "P60", "due": "2026-12-12", "class": "assistant",
              "text": "hear back from the supplier about new times", "days": 7}]}}


@pytest.mark.xfail(strict=True, raises=KnownGap, reason="known gap: the check-in doesn't read the overdue count, so it never names "
                                                      "the overdue item")
def test_the_morning_check_in_names_the_overdue_item(tmp_path):
    if not shutil.which("jq"):
        pytest.skip("no jq")
    holds = tmp_path / "record-holds.json"
    holds.write_text(json.dumps(STATUS), encoding="utf-8")
    os.environ["HOLDS_FILE"] = str(holds)
    try:
        out = _checkin(tmp_path, "0712", IDLE, day="2026-12-19")
    finally:
        del os.environ["HOLDS_FILE"]
    typed = [_said(tmp_path, l) for l in out.splitlines() if " -l " in l]
    # The check-in went in, read the same status file without trouble, and is the morning one.
    assert len(typed) == 1 and "Scheduled check-in from the Cain add-on (morning)" in typed[0], typed
    assert "holds file can't be read" not in typed[0]
    if "P60" not in typed[0] and "overdue" not in typed[0].lower():
        raise KnownGap("the morning check-in names no overdue item")
    assert "P60" in typed[0] and "2026-12-12" in typed[0], typed[0]
