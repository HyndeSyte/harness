"""Whether the PC worker's Windows tests need to run, for the pcjobs-windows job in tests.yml.

Dane approved this on Dec 2, 2026: the PC worker is parked, so its Windows tests (about 31
minutes a run) run only when a pull request changes what they cover, the paths listed in
.github/ci/pcjobs-paths.txt. The job itself still runs and reports on every pull request
(RELEASING.md, check_pr.py); only its test step is decided here.

It compares what the pull request changed since it forked from its base: the merge base of
base and head against head, with git (whole history fetched, rename detection off, so a move
or a deletion counts at its old path too). Comparing base's tip against head instead would
miss a covered file changed on both sides to the same text. The job takes this script and its
list from the base commit (git show "$BASE:..."), never from the pull request's own files, so
a pull request can't change how it is judged. It prints one line saying what it decided and
why, and exits:
  10  nothing listed changed: the job runs no tests and passes;
  0   run the tests.
Anything uncertain runs them: not a pull request (the weekly or a manual run), no base or
head, a git command that fails, no merge base, no change at all, or a list that is missing,
unreadable or empty. The job's step runs the tests on every exit but 10, so a crash here runs them too.
"""
from __future__ import annotations

import argparse
import subprocess
import sys

SKIP = 10
RUN = 0


def read_list(path: str) -> list[str]:
    """The listed paths: one a line, "#" lines and blank lines left out."""
    with open(path, encoding="utf-8") as f:
        lines = [line.strip() for line in f.read().splitlines()]
    return [line for line in lines if line and not line.startswith("#")]


def covered(path: str, listed: list[str]) -> bool:
    return any(path.startswith(entry) if entry.endswith("/") else path == entry for entry in listed)


class NoForkPoint(Exception):
    """git found no merge base of base and head."""


def changed(base: str, head: str, git=subprocess.run) -> list[str]:
    """Every path the pull request changed since it forked (the merge base of base and head
    against head), a move counting at both ends. Raises when git fails or finds no merge base."""
    for ref in (base, head):
        git(["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"],
            capture_output=True, text=True, check=True)
    r = git(["git", "merge-base", base, head], capture_output=True, text=True, check=False)
    fork = (r.stdout or "").strip()
    if r.returncode != 0 or not fork:
        raise NoForkPoint(base, head)
    out = git(["git", "diff", "--no-renames", "--name-only", "-z", fork, head],
              capture_output=True, text=True, check=True).stdout
    return [p for p in out.split("\0") if p]


def decide(event: str, base: str, head: str, list_path: str, git=subprocess.run) -> tuple[int, str]:
    """(exit code, the line to print)."""
    if event != "pull_request":
        return RUN, f"running the tests: a {event or 'unnamed'} run always runs them"
    if not base or not head:
        return RUN, "running the tests: the pull request's base or head is missing"
    try:
        listed = read_list(list_path)
    except (OSError, UnicodeDecodeError) as e:
        return RUN, f"running the tests: couldn't read {list_path} ({type(e).__name__})"
    if not listed:
        return RUN, f"running the tests: {list_path} lists nothing"
    try:
        paths = changed(base, head, git)
    except NoForkPoint:
        return RUN, "running the tests: git found no merge base of base and head"
    except (OSError, subprocess.CalledProcessError) as e:
        return RUN, f"running the tests: git couldn't compare base and head ({type(e).__name__})"
    if not paths:
        return RUN, "running the tests: git shows no change since the pull request forked from its base"
    hits = [p for p in paths if covered(p, listed)]
    if hits:
        more = f" and {len(hits) - 1} more" if len(hits) > 1 else ""
        return RUN, f"running the tests: this pull request changes {hits[0]}{more}, which they cover"
    return SKIP, (f"no PC worker tests to run: none of the {len(paths)} changed path(s) is in {list_path} "
                  "(the PC worker is parked; Dane approved this on Dec 2, 2026)")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--event", default="")
    ap.add_argument("--base", default="")
    ap.add_argument("--head", default="")
    ap.add_argument("--list", default=".github/ci/pcjobs-paths.txt")
    a = ap.parse_args(argv)
    code, line = decide(a.event, a.base, a.head, a.list)
    print(line, flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
