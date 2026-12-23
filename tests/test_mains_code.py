"""Choosing main's code to compare with (tests/tools/mains_code.py), each case in a small throwaway repository."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

from mains_code import Unchanged, baseline  # noqa: E402

APP = "harness/app"


def _git(cwd, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    done = subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
                           "-c", "core.autocrlf=false", *args], cwd=cwd, env=env, capture_output=True, text=True)
    assert done.returncode == 0, (args, done.stderr)
    return done.stdout.strip()


def _write(repo, path, text):
    (repo / path).parent.mkdir(parents=True, exist_ok=True)
    (repo / path).write_text(text, encoding="utf-8")


def _commit(repo, **files):
    """One commit. app=, version= and other= are the text of a file in harness/app, of config.yaml and outside both."""
    names = {"app": APP + "/plan.py", "version": "harness/config.yaml", "other": "cain/x"}
    for name, text in files.items():
        _write(repo, names[name], text)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "x")
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path):
    """A clone, on a branch at main's tip. Main landed by fast-forward, as here: release 1, then a change whose first
    commit ("half") was never installed, then release 2."""
    up = tmp_path / "up"
    up.mkdir()
    _git(up, "init", "-q", "-b", "main")
    for files in ({"app": "one", "version": "1"}, {"app": "half"}, {"app": "two", "version": "2"}):
        _commit(up, **files)
    _git(tmp_path, "clone", "-q", up.as_uri(), "down")
    down = tmp_path / "down"
    _git(down, "checkout", "-q", "-b", "work")
    return down


def _main_moves(repo, **files):
    """Another change lands on main, and the clone fetches it."""
    tip = _commit(repo.parent / "up", **files)
    _git(repo, "fetch", "-q", "origin")
    return tip


def _tip(repo):
    return _git(repo, "rev-parse", "origin/main")


def test_a_change_is_compared_with_main_committed_or_not(repo):
    _write(repo, APP + "/plan.py", "mine")
    assert baseline(APP, repo) == _tip(repo)
    _commit(repo, app="mine")
    assert baseline(APP, repo) == _tip(repo)


def test_githubs_merge_commit_is_compared_with_mains_tip_even_if_main_moves_again(repo):
    _commit(repo, app="mine")
    tip = _main_moves(repo, other="landed")
    _git(repo, "checkout", "-q", "--detach", tip)                        # as GitHub makes it: main first, then the head
    _git(repo, "merge", "-q", "--no-ff", "-m", "x", "work")
    assert baseline(APP, repo) == tip
    _main_moves(repo, app="three")
    assert baseline(APP, repo) == tip


def test_a_branch_behind_main_is_compared_with_the_main_it_was_built_on(repo):
    built_on = _tip(repo)
    _commit(repo, app="mine")
    _main_moves(repo, app="three")
    assert baseline(APP, repo) == built_on


def test_a_merge_only_catch_up_is_compared_with_the_main_it_merged(repo):
    _commit(repo, version="3")
    _write(repo, APP + "/new.py", "mine")
    _commit(repo)
    tip = _main_moves(repo, app="three")
    _git(repo, "merge", "-q", "-m", "x", "origin/main")
    assert baseline(APP, repo) == tip


def test_the_same_code_is_never_compared_nor_swapped_for_an_older_commit(repo):
    with pytest.raises(Unchanged, match=f"{APP} is exactly main's at {_tip(repo)} "):        # main itself, after a push
        baseline(APP, repo)
    _commit(repo, other="Cain only")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(APP, repo)


def test_a_version_only_bump_is_the_same_code(repo):
    _commit(repo, version="3")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(APP, repo)


def test_a_change_beside_the_file_compared_leaves_that_file_the_same(repo):
    _write(repo, APP + "/other.py", "mine")
    _commit(repo)
    assert baseline(APP, repo) == _tip(repo)
    with pytest.raises(Unchanged):
        baseline(APP + "/plan.py", repo)


def test_a_shallow_clone_stops_the_run(repo):
    _git(repo.parent, "clone", "-q", "--depth=1", (repo.parent / "up").as_uri(), "shallow")
    _write(repo.parent / "shallow", APP + "/plan.py", "mine")
    with pytest.raises(RuntimeError, match="this clone is shallow. Run: git fetch --unshallow"):
        baseline(APP, repo.parent / "shallow")


def _lose(repo, commit):
    """Take a commit's object out of the repository, as a damaged clone would."""
    pack = next((repo / ".git/objects/pack").glob("*.pack"), None)
    if pack:
        data = pack.read_bytes()
        for f in list(pack.parent.iterdir()):
            f.chmod(0o600)
            f.unlink()
        subprocess.run(["git", "unpack-objects", "-q"], cwd=repo, input=data, check=True)
    lost = repo / ".git/objects" / commit[:2] / commit[2:]
    lost.chmod(0o600)
    lost.unlink()


@pytest.mark.parametrize("lost", ["HEAD", "HEAD^", "origin/main", "origin/main^{tree}"])
def test_a_commit_that_cant_be_read_stops_the_run(repo, lost):
    _commit(repo, app="mine")
    _commit(repo, app="mine too")
    _lose(repo, _git(repo, "rev-parse", lost))
    with pytest.raises(RuntimeError, match=r"main's code can't be read: git .+ gave \d+: .+"):
        baseline(APP, repo)


def test_odd_states_of_a_repository_stop_the_run(repo, tmp_path):
    with pytest.raises(RuntimeError, match="harness/gone"):              # not on main: never "the same"
        baseline("harness/gone", repo)
    _commit(repo, app="mine")
    _main_moves(repo, app="three")
    subprocess.run(["git", "merge", "origin/main"], cwd=repo, capture_output=True)            # a conflict, left there
    with pytest.raises(RuntimeError, match="a merge is half done"):
        baseline(APP, repo)
    _git(repo, "merge", "--abort")
    _git(repo, "checkout", "-q", "--orphan", "apart")
    _commit(repo, app="apart")
    with pytest.raises(RuntimeError, match="have 0 merge bases"):
        baseline(APP, repo)
    _git(repo, "update-ref", "-d", "refs/remotes/origin/main")
    with pytest.raises(RuntimeError, match="refs/remotes/origin/main"):
        baseline(APP, repo)
    with pytest.raises(RuntimeError, match="not a git repository"):
        baseline(APP, tmp_path)


def test_two_merge_bases_stop_the_run(repo):
    up = repo.parent / "up"
    _git(up, "checkout", "-q", "-b", "side")
    side = _commit(up, other="side")
    _git(up, "checkout", "-q", "main")
    before = _commit(up, version="3")
    _git(up, "merge", "-q", "-m", "x", "side")
    _git(repo, "fetch", "-q", "origin")
    _git(repo, "merge", "-q", "-m", "x", side)
    _git(repo, "merge", "-q", "-m", "x", before)
    _commit(repo, app="mine")
    with pytest.raises(RuntimeError, match="have 2 merge bases, not one"):
        baseline(APP, repo)
