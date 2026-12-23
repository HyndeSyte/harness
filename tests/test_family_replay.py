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
import time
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


# -- finding the installed release (review rounds 1 and 2): local repositories only, no network ------------------------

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


def _config(version, extra="slug: harness"):
    return f'name: Harness\nversion: "{version}"\n{extra}\n'


@pytest.fixture
def origin(tmp_path):
    """origin's main: release 0.1.0, then three commits that are not releases (code, another config line, the
    Dockerfile), then release 0.2.0 by a merge, then another unreleased harness/ change."""
    up = tmp_path / "up"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    first = _commit(up, "harness/config.yaml", _config("0.1.0"))
    _commit(up, "harness/app/x.py", "1")                                     # harness/ changed, version not
    _commit(up, "harness/config.yaml", _config("0.1.0", "slug: other"))      # config-only, version not
    _commit(up, "harness/Dockerfile", "FROM y")                              # Dockerfile-only
    _git(up, "checkout", "-q", "-b", "side")
    _commit(up, "harness/config.yaml", _config("0.2.0"))
    _git(up, "checkout", "-q", "main")
    _commit(up, "README", "x")
    _git(up, "merge", "-q", "--no-ff", "--no-edit", "side")
    second = _git(up, "rev-parse", "HEAD")                                  # 0.2.0 arrives by a merge
    _commit(up, "harness/app/x.py", "2")                                     # unreleased, on main's tip
    return up, first, second


def _clone(origin_dir, into, *more):
    _git(origin_dir.parent, "clone", "-q", *more, origin_dir.as_uri() if more else str(origin_dir), str(into))
    return into


def _branch(down, version):
    _git(down, "checkout", "-q", "-b", "work")
    _commit(down, "harness/config.yaml", _config(version))
    return down


def test_on_a_branch_the_baseline_is_mains_current_release_never_an_unreleased_commit(origin, tmp_path):
    up, _, second = origin
    down = _branch(_clone(up, tmp_path / "down"), "0.2.1")
    assert family_replay.resolve(down) == (second, "0.2.0")
    assert str(family_replay.resolve(down)) == f"Harness 0.2.0 ({second})"


def test_code_config_and_dockerfile_changes_are_not_releases(origin, tmp_path):
    up, first, second = origin
    _git(up, "reset", "-q", "--hard", f"{second}^1")                         # main before 0.2.0 came in
    down = _branch(_clone(up, tmp_path / "down"), "0.1.1")
    assert family_replay.resolve(down) == (first, "0.1.0")                  # not the three commits after it


def test_main_at_head_picks_the_release_before_by_version(origin, tmp_path):
    up, first, _ = origin
    down = _clone(up, tmp_path / "down")
    assert _git(down, "rev-parse", "refs/remotes/origin/main") == _git(down, "rev-parse", "HEAD")
    assert family_replay.resolve(down) == (first, "0.1.0")                  # head is 0.2.0: the release before


def test_a_shallow_checkout_deepens_to_find_the_release(origin, tmp_path):
    up, first, _ = origin
    down = _clone(up, tmp_path / "down", "--depth=1")
    assert family_replay.resolve(down) == (first, "0.1.0")


def test_main_is_fetched_first_so_the_baseline_is_never_stale(origin, tmp_path):
    up, _, _ = origin
    down = _clone(up, tmp_path / "down")
    _branch(down, "0.9.0")
    newer = _commit(up, "harness/config.yaml", _config("0.3.0"))           # main released again since the checkout
    assert family_replay.resolve(down) == (newer, "0.3.0")
    assert _git(down, "rev-parse", "--is-shallow-repository") == "false"     # a full clone stays whole


def test_a_cached_main_never_rescues_a_failed_fetch(origin, tmp_path):
    up, _, second = origin
    down = _clone(up, tmp_path / "down")
    _branch(down, "0.2.1")
    assert _git(down, "rev-parse", "refs/remotes/origin/main")              # the checkout has main cached
    _git(down, "remote", "set-url", "origin", str(tmp_path / "gone"))
    with pytest.raises(RuntimeError, match="fetching main from origin failed: .*gone"):
        family_replay.resolve(down)


def test_a_fetch_that_hangs_is_cut_off_with_its_children(origin, tmp_path, monkeypatch):
    up, _, _ = origin
    down = _clone(up, tmp_path / "down")
    tools = tmp_path / "bin"
    tools.mkdir()
    helper = tools / "git-remote-sleepy"                                     # a remote that never answers
    helper.write_text(f"#!/bin/sh\necho $$ > {tmp_path / 'pid'}\nsleep 60\n")
    helper.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tools}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(family_replay, "FETCH_TIMEOUT_S", 1)
    _git(down, "remote", "set-url", "origin", "sleepy::nowhere")
    started = time.monotonic()
    with pytest.raises(RuntimeError, match="took over 1s"):
        family_replay.resolve(down)
    assert time.monotonic() - started < 10
    status = Path(f"/proc/{int((tmp_path / 'pid').read_text())}/status")
    time.sleep(0.2)                                                          # the helper died with the fetch
    assert not status.exists() or "\nState:\tZ" in status.read_text()


def test_no_release_with_another_version_fails(tmp_path):
    up = tmp_path / "up"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    only = _commit(up, "harness/config.yaml", _config("0.1.0"))
    down = _clone(up, tmp_path / "down")
    with pytest.raises(RuntimeError, match=f"main \\({only}\\) has no release whose version differs from this "
                                           f"head's \\(0.1.0\\)"):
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
