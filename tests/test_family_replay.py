"""Family writes against the installed release (Harness 0.24.0, sixth and seventh rounds).

The recorded feeds (full, cut short, split, cancellation, five gone at once) through this head's sync
loop with the drive dry run on write to Google exactly what the installed release's Family path wrote
(method, title, start, end, read by read) and make exactly as many map lookups on the Family path. The
dry run's own lookups (it looks his drives up) are counted apart and its writes for him are none. The
release is main, its code run here from git by tests/tools/family_replay.py (see that file).
"""
import os
import subprocess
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
    against = f"against the installed release, {family_replay.release()}"
    assert head["writes"] == installed["writes"], against          # the Family path's writes, read by read
    assert head["lookups"] == installed["lookups"], against        # the Family path's map lookups
    assert head["own_writes"] == [], against                       # the dry run writes nothing for his appointments
    assert head["own_lookups"] > 0, against                        # and it does look his drives up
    assert any(w[1] == "Busy (drive there)" for read in installed["writes"] for w in read), against  # Family's drives


# -- finding the installed release (review round 1): local repositories only, no network ------------------------

def _git(cwd, *args):
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@t", "GIT_TERMINAL_PROMPT": "0"}
    return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout.strip()


def _commit(repo, path, text):
    (repo / path).parent.mkdir(parents=True, exist_ok=True)
    (repo / path).write_text(text)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", path)
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def origin(tmp_path):
    """origin's main: a release (harness/ at 1), the next (harness/ at 2), then a change outside harness/."""
    up = tmp_path / "up"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    first = _commit(up, "harness/config.yaml", "1")
    second = _commit(up, "harness/config.yaml", "2")
    third = _commit(up, "README", "x")
    return up, first, second, third


def _clone(origin_dir, into, *more):
    _git(origin_dir.parent, "clone", "-q", *more, origin_dir.as_uri() if more else str(origin_dir), str(into))
    return into


def test_main_at_head_is_never_the_baseline(origin, tmp_path):
    up, first, _, third = origin
    down = _clone(up, tmp_path / "down")
    assert _git(down, "rev-parse", "refs/remotes/origin/main") == _git(down, "rev-parse", "HEAD") == third
    assert family_replay.resolve(down) == first != third          # the release before this build, not itself
    _commit(down, "notes.txt", "a branch that changes nothing in harness/")
    assert family_replay.resolve(down) == first


def test_a_shallow_checkout_deepens_to_find_the_release_before(origin, tmp_path):
    up, first, _, _ = origin
    down = _clone(up, tmp_path / "down", "--depth=1")
    assert family_replay.resolve(down) == first


def test_main_is_fetched_first_so_the_baseline_is_never_stale(origin, tmp_path):
    up, _, _, third = origin
    down = _clone(up, tmp_path / "down")
    newer = _commit(up, "harness/config.yaml", "3")                # main moved on since the checkout
    assert family_replay.resolve(down) == newer
    assert _git(down, "rev-parse", "--is-shallow-repository") == "false"     # a full clone stays whole


def test_a_failed_fetch_falls_back_to_the_ref_the_checkout_has(origin, tmp_path):
    up, _, _, third = origin
    down = _clone(up, tmp_path / "down")
    _commit(down, "harness/config.yaml", "this branch's change")
    _git(down, "remote", "set-url", "origin", str(tmp_path / "gone"))
    assert family_replay.resolve(down) == third


def test_a_release_with_nothing_earlier_to_compare_fails(tmp_path):
    up = tmp_path / "up"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    only = _commit(up, "harness/config.yaml", "1")
    down = _clone(up, tmp_path / "down")
    with pytest.raises(RuntimeError, match=f"main \\({only}\\) is this head's own build"):
        family_replay.resolve(down)


def test_a_release_that_cant_be_read_fails_and_never_skips(monkeypatch, tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "work")
    _commit(repo, "harness/config.yaml", "1")
    _git(repo, "remote", "add", "origin", str(tmp_path / "gone"))    # no main, and nothing to fetch it from
    monkeypatch.setattr(family_replay, "ROOT", repo)
    monkeypatch.setattr(family_replay, "_resolved", {})
    with pytest.raises(RuntimeError, match="can't be read"):
        family_replay.installed(tmp_path)
