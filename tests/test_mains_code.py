"""Choosing main's code to compare with (tests/tools/mains_code.py), each case in a small throwaway repository."""
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

from mains_code import APP, ROOT, Unchanged, baseline  # noqa: E402


def _git(cwd, *args, exits=0, stdin=b""):
    """git with an identity of its own and none of this machine's settings: a runner has no name to commit under."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env |= {"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
    done = subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=cwd, env=env,
                          input=stdin, capture_output=True)
    assert done.returncode == exits, (args, done.stdout, done.stderr)
    return done.stdout.decode().strip()


def _write(repo, path, text):
    (repo / path).parent.mkdir(parents=True, exist_ok=True)
    (repo / path).write_text(text, encoding="utf-8")


def _commit(repo, **files):
    """One commit. app=, version= and other= are the text of a file of the application, of config.yaml and outside both."""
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
    assert baseline(repo) == _tip(repo)
    _commit(repo, app="mine")
    assert baseline(repo) == _tip(repo)


def test_githubs_merge_commit_is_compared_with_mains_tip_even_if_main_moves_again(repo):
    _commit(repo, app="mine")
    tip = _main_moves(repo, other="landed")
    _git(repo, "checkout", "-q", "--detach", tip)                        # as GitHub makes it: main first, then the head
    _git(repo, "merge", "-q", "--no-ff", "-m", "x", "work")
    assert baseline(repo) == tip
    _main_moves(repo, app="three")                                       # GitHub would make a new merge commit
    with pytest.raises(RuntimeError, match="this branch is behind main"):
        baseline(repo)


def test_a_branch_behind_main_stops_the_run_until_it_is_caught_up(repo):
    """Round 2: the baseline is main's tip, never an older main the branch holds."""
    built_on = _tip(repo)
    _commit(repo, app="mine")
    tip = _main_moves(repo, other="landed")
    with pytest.raises(RuntimeError, match=f"this branch is behind main: it holds {built_on}, not main's tip {tip}. "
                                           "Catch it up first"):
        baseline(repo)
    _commit(repo, version="3")                                           # the same code as main's still stops it
    with pytest.raises(RuntimeError, match="this branch is behind main"):
        baseline(repo)
    _git(repo, "merge", "-q", "-m", "x", "origin/main")
    assert baseline(repo) == tip


def test_a_merge_only_catch_up_is_compared_with_the_main_it_merged(repo):
    _commit(repo, version="3")
    _write(repo, APP + "/new.py", "mine")
    _commit(repo)
    tip = _main_moves(repo, app="three")
    _git(repo, "merge", "-q", "-m", "x", "origin/main")
    assert baseline(repo) == tip


def test_the_same_code_is_never_compared_nor_swapped_for_an_older_commit(repo):
    with pytest.raises(Unchanged, match=f"{APP} is exactly main's at {_tip(repo)} "):        # main itself, after a push
        baseline(repo)
    _commit(repo, other="Cain only")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(repo)


def test_a_version_only_bump_is_the_same_code(repo):
    _commit(repo, version="3")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(repo)


def test_only_tracked_files_count_and_a_cache_never_does(repo):
    """Round 2: an untracked, unignored module no suite loads (plan_backup.py) is no code; once git tracks it, it is."""
    _write(repo, APP + "/__pycache__/plan.pyc", "x")
    _write(repo, APP + "/plan_backup.py", "a copy nothing imports")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(repo)
    _git(repo, "add", APP + "/plan_backup.py")
    assert baseline(repo) == _tip(repo)
    _git(repo, "rm", "-q", "--cached", APP + "/plan_backup.py")
    _git(repo, "mv", APP + "/plan.py", APP + "/plan2.py")
    assert baseline(repo) == _tip(repo)


def test_a_version_bump_with_a_backup_a_log_and_a_stray_pyc_beside_the_code_is_still_the_same_code(repo):
    """Only the code the package loads is compared: tracked, and of its kinds."""
    _commit(repo, version="3")
    _write(repo, ".git/info/exclude", "*~\n*.log\n")
    _write(repo, APP + "/plan.py~", "an editor's backup")
    _write(repo, APP + "/run.log", "ignored")
    _write(repo, APP + "/plan.pyc", "stray")
    _write(repo, APP + "/notes.txt", "not ignored, but nothing the package loads")
    with pytest.raises(Unchanged, match="nothing to compare"):
        baseline(repo)
    _write(repo, APP + "/plan.py", "mine")
    assert baseline(repo) == _tip(repo)


def test_an_ignored_module_is_not_the_code_and_a_deleted_tracked_one_is_missing(repo):
    _write(repo, ".git/info/exclude", "new.py\n")
    _write(repo, APP + "/new.py", "ignored")
    with pytest.raises(Unchanged):
        baseline(repo)
    (repo / APP / "plan.py").unlink()
    assert baseline(repo) == _tip(repo)


@pytest.mark.parametrize("flag", ["--assume-unchanged", "--skip-worktree"])
def test_a_change_gits_index_was_told_to_overlook_still_counts(repo, flag):
    _git(repo, "update-index", flag, APP + "/plan.py")
    _write(repo, APP + "/plan.py", "mine")
    assert _git(repo, "status", "--porcelain") == ""
    assert baseline(repo) == _tip(repo)


def test_a_shallow_clone_stops_the_run(repo):
    _git(repo.parent, "clone", "-q", "--depth=1", (repo.parent / "up").as_uri(), "shallow")
    _write(repo.parent / "shallow", APP + "/plan.py", "mine")
    with pytest.raises(RuntimeError, match="this clone is shallow. Run: git fetch --unshallow"):
        baseline(repo.parent / "shallow")


def _lose(repo, commit):
    """Take a commit's object out of the repository, as a damaged clone would."""
    pack = next((repo / ".git/objects/pack").glob("*.pack"), None)
    if pack:
        data = pack.read_bytes()
        for f in list(pack.parent.iterdir()):
            f.chmod(0o600)
            f.unlink()
        _git(repo, "unpack-objects", "-q", stdin=data)
    lost = repo / ".git/objects" / commit[:2] / commit[2:]
    lost.chmod(0o600)
    lost.unlink()


@pytest.mark.parametrize("lost", ["HEAD", "HEAD^", "origin/main", "origin/main^{tree}", "origin/main:" + APP])
def test_a_commit_or_folder_that_cant_be_read_stops_the_run(repo, lost):
    """The last one is only met when the code itself is compared: git's failure there is not "it differs"."""
    _commit(repo, app="mine")
    _commit(repo, app="mine too")
    _lose(repo, _git(repo, "rev-parse", lost))
    with pytest.raises(RuntimeError, match=r"main's code can't be read: git .+ gave \d+: .+"):
        baseline(repo)


def test_odd_states_of_a_repository_stop_the_run(repo, tmp_path):
    with pytest.raises(RuntimeError, match="harness/gone"):              # not on main: never "the same"
        baseline(repo, "harness/gone")
    built_on = _tip(repo)
    _commit(repo, app="mine")
    _main_moves(repo, app="three")
    _git(repo, "merge", "origin/main", exits=1)                          # a conflict, left there
    assert _git(repo, "rev-parse", "--verify", "MERGE_HEAD") == _tip(repo)
    with pytest.raises(RuntimeError, match="a merge is half done"):
        baseline(repo)
    _git(repo, "merge", "--abort")
    with pytest.raises(RuntimeError, match=f"behind main: it holds {built_on}"):     # no marker: no merge
        baseline(repo)
    _git(repo, "checkout", "-q", "--orphan", "apart")
    _commit(repo, app="apart")
    with pytest.raises(RuntimeError, match="have 0 merge bases"):
        baseline(repo)
    _git(repo, "update-ref", "-d", "refs/remotes/origin/main")
    with pytest.raises(RuntimeError, match="refs/remotes/origin/main"):
        baseline(repo)
    with pytest.raises(RuntimeError, match="not a git repository"):
        baseline(tmp_path)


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
        baseline(repo)


def test_the_package_never_imports_itself_by_name():
    """mains_code.package gives main's copy a name of its own: "import harness" in it would reach this branch's."""
    named = [f.name for f in (ROOT / APP).rglob("*.py")
             if re.search(r"^\s*(import|from) harness\b", f.read_text(encoding="utf-8"), re.M)]
    assert named == []


@pytest.mark.parametrize("marker", [b"", b"not a commit\n", b"0" * 40 + b"\n"])
def test_a_merge_marker_that_names_no_commit_still_stops_the_run(repo, marker):
    """Only the marker's absence means no merge: one git can't resolve is no proof there is none."""
    (repo / _git(repo, "rev-parse", "--git-path", "MERGE_HEAD")).write_bytes(marker)
    with pytest.raises(RuntimeError, match="a merge is half done"):
        baseline(repo)


def test_a_merge_marker_that_cant_be_looked_at_stops_the_run(repo, monkeypatch):
    real = Path.lstat

    def refused(self, *a, **kw):
        if self.name == "MERGE_HEAD":
            raise PermissionError(13, "Permission denied")
        return real(self, *a, **kw)
    monkeypatch.setattr(Path, "lstat", refused)
    with pytest.raises(RuntimeError, match="the merge marker .+MERGE_HEAD can't be read: .+Permission denied"):
        baseline(repo)
