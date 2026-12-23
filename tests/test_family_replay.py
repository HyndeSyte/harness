"""Family writes against the installed release (Harness 0.24.0, sixth and seventh rounds).

The recorded feeds (full, cut short, split, cancellation, five gone at once) through this head's sync
loop with the drive dry run on write to Google exactly what the installed release's Family path wrote
(method, title, start, end, read by read) and make exactly as many map lookups on the Family path. The
dry run's own lookups (it looks his drives up) are counted apart and its writes for him are none. Main's
own run is made now, from git (tests/tools/family_replay.py, mains_code.py): no recording to keep up. When
harness/app is exactly main's there is nothing to compare, and the test says so as a skip, never a pass.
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
import mains_code  # noqa: E402


def test_the_dry_run_writes_to_google_and_looks_up_exactly_what_the_installed_release_does(drives, monkeypatch, tmp_path):
    head = family_replay.scenario(drives, monkeypatch, dry=True)
    assert head["own_writes"] == []                        # the dry run writes nothing for his appointments
    assert head["own_lookups"] > 0                         # and it does look his drives up
    assert any(w[1] == "Busy (drive there)" for read in head["writes"] for w in read)        # Family's drives
    try:
        main = mains_code.baseline("harness/app")
    except mains_code.Unchanged as same:
        pytest.skip(str(same))
    installed = family_replay.installed(main, tmp_path)
    assert head["writes"] == installed["writes"], main     # the Family path's writes, read by read
    assert head["lookups"] == installed["lookups"], main   # the Family path's map lookups


def _same(path):
    raise mains_code.Unchanged("nothing to compare")


def test_the_same_code_is_reported_as_not_compared_never_as_a_pass(drives, monkeypatch, tmp_path):
    monkeypatch.setattr(mains_code, "baseline", _same)
    with pytest.raises(pytest.skip.Exception, match="nothing to compare"):
        test_the_dry_run_writes_to_google_and_looks_up_exactly_what_the_installed_release_does(drives, monkeypatch, tmp_path)


def test_code_of_mains_that_cant_run_fails_and_never_skips(tmp_path):
    with pytest.raises(RuntimeError, match="main's code can't be read: git archive 0000"):
        family_replay.installed("0" * 40, tmp_path)
