"""Family writes against the installed release (Harness 0.24.0, sixth and seventh rounds).

The recorded feeds (full, cut short, split, cancellation, five gone at once) through this head's sync
loop with the drive dry run on write to Google exactly what the installed release's Family path wrote
(method, title, start, end, read by read) and make exactly as many map lookups on the Family path. The
dry run's own lookups (it looks his drives up) are counted apart and its writes for him are none. The
release is main, its code run here from git by tests/tools/family_replay.py (see that file).
"""
import sys
from pathlib import Path

import pytest

from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, plain_prompt, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_meaning_live import drives, live  # noqa: F401

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

import family_replay  # noqa: E402


def test_the_dry_run_writes_to_google_and_looks_up_exactly_what_the_installed_release_does(drives, monkeypatch, tmp_path):
    installed = family_replay.installed(tmp_path)
    head = family_replay.scenario(drives, monkeypatch, dry=True)
    assert head["writes"] == installed["writes"]           # the Family path's writes, read by read
    assert head["lookups"] == installed["lookups"]         # the Family path's map lookups
    assert head["own_writes"] == []                        # the dry run writes nothing for his appointments
    assert head["own_lookups"] > 0                         # and it does look his drives up
    assert any(w[1] == "Busy (drive there)" for read in installed["writes"] for w in read)   # Family's drives


def test_a_release_that_cant_be_read_fails_and_never_skips(monkeypatch, tmp_path):
    monkeypatch.setattr(family_replay, "BRANCH", "no-such-branch")
    with pytest.raises(RuntimeError, match="can't be read"):
        family_replay.installed(tmp_path)
