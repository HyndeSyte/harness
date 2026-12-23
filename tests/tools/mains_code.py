"""Main's own copy of the code under test, for the tests that compare the two (P429).

The rule: the baseline is origin/main's tip, and the checkout must already hold it, so its merge base
with origin/main is that tip itself. GitHub's run for a pull request is on its merge commit, where the two are equal,
as they are after merging main in. A branch behind main stops the run: it must be caught up with main first. No
release is looked up.

No version is read to choose it and nothing is fetched. Any git command that fails, a shallow clone, a merge half
done (or a merge marker that can't be read), more than one merge base, or a branch behind main stops the run and says
why. The baseline is never swapped for an older commit when the code is the same: main moves by fast-forward, so its
history also holds commits that were never installed, and git can't tell the two apart. Same code raises Unchanged
instead, and the test then reports itself skipped, never passed.

The code compared is an explicit inventory: under harness/app/harness, the files git tracks of the kinds the package
loads (LOADS), outside __pycache__. Each is hashed as it is on disk, so a change git's index was told to overlook still
counts. An untracked file is no code, whatever its name (CI's checkout has none), nor is a cache, a backup or a log.
"""
from __future__ import annotations

import functools
import importlib.util
import io
import os
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAIN = "refs/remotes/origin/main"
APP = "harness/app/harness"
LOADS = (".py",)                                 # what the package reads from its own folder: its modules, nothing else
_kept: list[tempfile.TemporaryDirectory] = []


class Unchanged(Exception):
    """The code under test is exactly main's: there is nothing to compare."""


def git(root: Path, *args: str, ok: tuple[int, ...] = (0,), stdin: bytes = b"") -> subprocess.CompletedProcess:
    """One git command (its output in bytes). An exit code not in `ok` stops the run, with git's own words."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}       # a hook's GIT_DIR is not ours
    done = subprocess.run(["git", *args], cwd=root, env=env, input=stdin, capture_output=True)
    if done.returncode not in ok:
        raise RuntimeError(f"main's code can't be read: git {' '.join(args)} gave {done.returncode}: "
                           f"{done.stderr.decode(errors='replace').strip() or 'no reason'}")
    return done


def baseline(root: Path = ROOT, folder: str = APP) -> str:
    """The commit of main to compare the application's code with: main's tip. Raises Unchanged when the tracked files
    here, committed or not, are the same as that commit's; RuntimeError when git can't tell or this is behind main."""
    def say(*args, **kw):
        return git(root, *args, **kw).stdout.decode().strip()

    if say("rev-parse", "--is-shallow-repository") != "false":
        raise RuntimeError("main's code can't be read: this clone is shallow. Run: git fetch --unshallow origin")
    marker = root / say("rev-parse", "--git-path", "MERGE_HEAD")         # relative to root, or absolute
    try:
        marker.lstat()
    except FileNotFoundError:
        pass                                                             # only its absence means no merge
    except OSError as e:
        raise RuntimeError(f"main's code can't be chosen: the merge marker {marker} can't be read: {e}") from e
    else:
        raise RuntimeError("main's code can't be chosen: a merge is half done here. Commit it first")
    head, main = say("rev-parse", "--verify", "HEAD^{commit}"), say("rev-parse", "--verify", MAIN + "^{commit}")
    found = git(root, "merge-base", "--all", head, main, ok=(0, 1))
    if found.returncode == 1 and found.stderr.strip():                  # git 2.43 exits 1 on a missing object
        raise RuntimeError(f"main's code can't be read: git merge-base --all {head} {main} gave 1: "
                           f"{found.stderr.decode(errors='replace').strip()}")
    bases = found.stdout.decode().split()
    if len(bases) != 1:
        raise RuntimeError(f"main's code can't be chosen: {head} and main ({main}) have {len(bases)} merge bases, "
                           "not one. Merge origin/main first")
    if bases[0] != main:
        raise RuntimeError(f"main's code can't be chosen: this branch is behind main: it holds {bases[0]}, not main's "
                           f"tip {main}. Catch it up first: git merge origin/main")
    tree = say("rev-parse", "--verify", f"{bases[0]}:{folder}")          # missing there stops the run
    mains = {name: about.split()[2] for about, name in
             (entry.split("\t") for entry in say("ls-tree", "-r", "-z", tree).split("\0") if entry) if _code(name)}
    # Tracked only: the files themselves, each hashed by git, not the index's ids.
    listed = say("ls-files", "-z", "--cached", "--", folder).split("\0")
    here = sorted({p for p in listed if p and (root / p).is_file() and _code(p)})     # a tracked file deleted is gone
    ids = say("hash-object", "--stdin-paths", stdin="".join(f"{p}\n" for p in here).encode()).split()
    if {p.removeprefix(folder + "/"): i for p, i in zip(here, ids, strict=True)} == mains:
        raise Unchanged(f"{folder} is exactly main's at {bases[0]} ({tree}): nothing to compare")
    return bases[0]


def _code(path: str) -> bool:
    """A file of the application's code: one the package loads, never a cache, a backup or a log."""
    return path.endswith(LOADS) and "__pycache__" not in path.split("/")


def extract(commit: str, into: Path) -> None:
    """Main's harness/ and tests/ at `commit`, written into a folder."""
    with tarfile.open(fileobj=io.BytesIO(git(ROOT, "archive", commit, "harness", "tests").stdout)) as archive:
        archive.extractall(into, filter="data")


@functools.cache
def package(commit: str) -> str:
    """Main's whole harness package at `commit`, importable here under the name returned. Its modules import each other
    relatively, so under a name of its own they never meet this branch's."""
    folder = tempfile.TemporaryDirectory(prefix="mains-harness-")
    _kept.append(folder)                                                 # until the run ends: some imports come late
    extract(commit, Path(folder.name))
    name, home = f"mains_harness_{commit}", Path(folder.name) / APP
    spec = importlib.util.spec_from_file_location(name, home / "__init__.py", submodule_search_locations=[str(home)])
    sys.modules[name] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sys.modules[name])
    return name
