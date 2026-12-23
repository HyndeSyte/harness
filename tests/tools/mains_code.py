"""Main's own copy of the code under test, for the tests that compare the two (P429).

The rule, in one sentence: the baseline is the newest commit of main that the checkout already holds, which is its
merge base with origin/main. On GitHub's merge commit for a pull request, and after merging main in, that is main's
own tip, what Home Assistant installs; on a branch behind main it is the main the branch was built on.

No version is read to choose it and nothing is fetched. Any git command that fails, a shallow clone, a merge half
done, or more than one merge base stops the run and says why. The baseline is never swapped for an older commit when
the code is the same: main moves by fast-forward, so its history also holds commits that were never installed, and
git can't tell the two apart. Same code raises Unchanged instead, and the test then reports itself skipped, never
passed.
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
    if git(root, "rev-parse", "-q", "--verify", "MERGE_HEAD", ok=(0, 1)).returncode == 0:
        raise RuntimeError("main's code can't be chosen: a merge is half done here. Commit it first")
    head, main = say("rev-parse", "--verify", "HEAD^{commit}"), say("rev-parse", "--verify", MAIN + "^{commit}")
    bases = say("merge-base", "--all", head, main, ok=(0, 1)).split()
    if len(bases) != 1:
        raise RuntimeError(f"main's code can't be chosen: {head} and main ({main}) have {len(bases)} merge bases, "
                           "not one. Merge origin/main first")
    tree = say("rev-parse", "--verify", f"{bases[0]}:{folder}")          # missing there stops the run
    mains = {name: about.split()[2] for about, name in
             (entry.split("\t") for entry in say("ls-tree", "-r", "-z", tree).split("\0") if entry)}
    # The files themselves, each hashed by git: not the index, which an untracked or assume-unchanged file escapes.
    here = [f.relative_to(root / folder).as_posix() for f in (root / folder).rglob("*")
            if not f.is_dir() and "__pycache__" not in f.parts]
    ids = say("hash-object", "--stdin-paths", stdin="".join(f"{folder}/{f}\n" for f in here).encode()).split()
    if dict(zip(here, ids, strict=True)) == mains:
        raise Unchanged(f"{folder} is exactly main's at {bases[0]} ({tree}): nothing to compare")
    return bases[0]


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
