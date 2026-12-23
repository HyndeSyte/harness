"""Main's own copy of the code under test, for the tests that compare the two (P429).

The rule, in one sentence: the baseline is the newest commit of main that the checkout already holds, which is its
merge base with origin/main. On GitHub's merge commit for a pull request, and after merging main in, that is main's
own tip; on a branch behind main it is the main the branch holds, and the report names that commit.

The merge base is not proof of an installed release: a branch forked from a main commit that was never installed,
or one behind main, compares against that commit. That is meant. The comparison is meant to be against the main this
change lands on, and the landing gate only lands a head that is up to date with main, so at landing time the
baseline is main's tip. No release is looked up.

No version is read to choose it and nothing is fetched. Any git command that fails, a shallow clone, a merge half
done (or a merge marker that can't be read), or more than one merge base stops the run and says why. The baseline
is never swapped for an older commit when the code is the same: main moves by fast-forward, so its history also
holds commits that were never installed, and git can't tell the two apart. Same code raises Unchanged instead, and
the test then reports itself skipped, never passed.

The code compared is an explicit inventory: under harness/app/harness, the files git tracks and the untracked files
it doesn't ignore, of the kinds the package loads (LOADS), outside __pycache__. Each is hashed as it is on disk, so a
change git's index was told to overlook still counts. An editor's backup, an ignored log or a stray .pyc is no code.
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
    """The commit of main to compare the application's code with. Raises Unchanged when the files here, committed or
    not, are the same as that commit's; RuntimeError when git can't tell."""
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
    bases = say("merge-base", "--all", head, main, ok=(0, 1)).split()
    if len(bases) != 1:
        raise RuntimeError(f"main's code can't be chosen: {head} and main ({main}) have {len(bases)} merge bases, "
                           "not one. Merge origin/main first")
    tree = say("rev-parse", "--verify", f"{bases[0]}:{folder}")          # missing there stops the run
    mains = {name: about.split()[2] for about, name in
             (entry.split("\t") for entry in say("ls-tree", "-r", "-z", tree).split("\0") if entry) if _code(name)}
    # Tracked, and untracked but not ignored: the files themselves, each hashed by git, not the index's ids.
    listed = say("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder).split("\0")
    here = sorted({p for p in listed if p and (root / p).is_file() and _code(p)})     # a tracked file deleted is gone
    ids = say("hash-object", "--stdin-paths", stdin="".join(f"{p}\n" for p in here).encode()).split()
    if {p.removeprefix(folder + "/"): i for p, i in zip(here, ids, strict=True)} == mains:
        raise Unchanged(f"{folder} is exactly main's at {bases[0]} ({tree}), the main this checkout holds: "
                        "nothing to compare")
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
