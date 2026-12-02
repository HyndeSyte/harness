"""Whether the PC worker's Windows tests need to run, for the pcjobs-windows job in tests.yml.

Dane approved this on Dec 2, 2026: the PC worker is parked, so its Windows tests (about 31
minutes a run) run only when a pull request changes what they cover, the paths listed in
.github/ci/pcjobs-paths.txt. The job itself still runs and reports on every pull request
(RELEASING.md, check_pr.py); only its test step is decided here.

It compares what the pull request changed since it forked from its base: the merge base of
base and head against head, with git (whole history fetched, rename detection off, so a move
or a deletion counts at its old path too). Comparing base's tip against head instead would
miss a covered file changed on both sides to the same text. It also compares base against the
merge commit the job checked out (HEAD, whose parents must be exactly base and head): when main
renamed an unlisted file into a covered folder and the pull request edits it at its old path,
only the merge shows the edit landing in the covered folder. Either comparison touching the list
runs the tests. The job takes this script and its
list from the base commit (git show "$BASE:..."), never from the pull request's own files, so
a pull request can't change how it is judged. It prints one line saying what it decided and
why, and exits:
  10  nothing listed changed: the job runs no tests and passes;
  0   run the tests.
Anything uncertain runs them: not a pull request (the weekly or a manual run), no base or
head, a git command that fails, no merge base, a checkout that isn't a merge commit of exactly
base and head, no change at all, or a list that is missing, unreadable or empty. The job's step runs the tests on every exit but 10, so a crash here runs them too.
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


class NotTheMerge(Exception):
    """The checkout isn't a merge commit whose parents are exactly base and head."""


def _commit(ref: str, git) -> str:
    return git(["git", "rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"],
               capture_output=True, text=True, check=True).stdout.strip()


def _diff(a: str, b: str, git) -> list[str]:
    out = git(["git", "diff", "--no-renames", "--name-only", "-z", a, b],
              capture_output=True, text=True, check=True).stdout
    return [p for p in out.split("\0") if p]


def changed(base: str, head: str, git=subprocess.run) -> list[str]:
    """Every path the pull request changed since it forked (the merge base of base and head
    against head), a move counting at both ends. Raises when git fails or finds no merge base."""
    for ref in (base, head):
        _commit(ref, git)
    r = git(["git", "merge-base", base, head], capture_output=True, text=True, check=False)
    fork = (r.stdout or "").strip()
    if r.returncode != 0 or not fork:
        raise NoForkPoint(base, head)
    return _diff(fork, head, git)


def merged(base: str, head: str, checkout: str = "HEAD", git=subprocess.run) -> list[str]:
    """Every path the merge commit the job checked out changes against base, once its parents are
    verified as exactly base and head (in that order). Raises NotTheMerge otherwise, or when git fails."""
    b, h, m = _commit(base, git), _commit(head, git), _commit(checkout, git)
    parents = git(["git", "rev-list", "--parents", "-n", "1", m],
                  capture_output=True, text=True, check=True).stdout.split()
    if not b or not h or parents != [m, b, h]:
        raise NotTheMerge(checkout)
    return _diff(b, m, git)


def decide(event: str, base: str, head: str, list_path: str, git=subprocess.run,
           checkout: str = "HEAD") -> tuple[int, str]:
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
        if not paths:
            return RUN, "running the tests: git shows no change since the pull request forked from its base"
        paths = list(dict.fromkeys(paths + merged(base, head, checkout, git)))
    except NoForkPoint:
        return RUN, "running the tests: git found no merge base of base and head"
    except NotTheMerge:
        return RUN, "running the tests: the checkout isn't a merge commit of exactly the pull request's base and head"
    except (OSError, subprocess.CalledProcessError) as e:
        return RUN, f"running the tests: git couldn't compare base and head ({type(e).__name__})"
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
    ap.add_argument("--checkout", default="HEAD", help="the merge commit the job checked out")
    a = ap.parse_args(argv)
    code, line = decide(a.event, a.base, a.head, a.list, checkout=a.checkout)
    print(line, flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
