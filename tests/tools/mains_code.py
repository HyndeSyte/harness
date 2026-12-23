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

import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAIN = "refs/remotes/origin/main"


class Unchanged(Exception):
    """The code under test is exactly main's: there is nothing to compare."""


def git(root: Path, *args: str, ok: tuple[int, ...] = (0,)) -> subprocess.CompletedProcess:
    """One git command (its output in bytes). An exit code not in `ok` stops the run, with git's own words."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}       # a hook's GIT_DIR is not ours
    done = subprocess.run(["git", *args], cwd=root, env=env, capture_output=True)
    if done.returncode not in ok:
        raise RuntimeError(f"main's code can't be read: git {' '.join(args)} gave {done.returncode}: "
                           f"{done.stderr.decode(errors='replace').strip() or 'no reason'}")
    return done


def baseline(path: str, root: Path = ROOT) -> str:
    """The commit of main to compare `path` (a file or folder in the repository) with. Raises Unchanged when the
    files here, uncommitted edits included, are the same as that commit's; RuntimeError when git can't tell."""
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
    code = say("rev-parse", "--verify", f"{bases[0]}:{path}")            # git's id for it there; missing stops the run
    if git(root, "diff", "--quiet", "--no-ext-diff", bases[0], "--", path, ok=(0, 1)).returncode == 0:
        raise Unchanged(f"{path} is exactly main's at {bases[0]} ({code}): nothing to compare")
    return bases[0]
