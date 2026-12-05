"""The daily stale sweep of open pull requests (Cain 0.25.4), run by .github/workflows/stale-prs.yml.

The record, not GitHub, is where work is tracked: a build pull request left open after its change was
held, replaced or abandoned is only a pile for Dane to notice. This closes one, branch kept, when every
one of these holds, each read fresh just before the close:

- it is one of Cain's own build pull requests: its head branch starts with claude/ and its author is
  the build account (BUILD_AUTHOR, default HyndeSyte). Dependabot's and anything else are never closed;
- it carries neither ship-pending (Cain's link puts it on while a Ship card for it is up, and takes it
  off when the card settles) nor keep-open;
- the repository has the ship-pending label at all (the link has labelled at least once). Without it the
  sweep can't tell a pull request waiting on Dane's install tap from an idle one, so it closes nothing;
- it is idle 10 days, or it is idle 2 days and conflicting now, the sweep having itself seen it
  conflicting on two runs at least a day apart, at the same head. The first sighting is kept in a hidden
  marker comment of the sweep's own (with the idle time it had then, since the comment itself counts as
  activity on GitHub); a pull request seen not conflicting, or at another head, starts over.

Anything that can't be confirmed (mergeable still unknown after one retry, labels or state unreadable,
the pull request changed since it was listed) is skipped. A failure on one pull request is a warning, and
the rest go on. Each one closed gets the label stale-swept and a comment, and the run's summary lists them.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

DAY = 86400
IDLE_DAYS = 10
CONFLICT_IDLE_DAYS = 2
SHIP_PENDING = "ship-pending"
KEEP_OPEN = "keep-open"
SWEPT = "stale-swept"
SWEEP_BOT = "github-actions[bot]"
MARKER = re.compile(r"<!-- stale-sweep conflict first-seen=(\d+) idle-since=(\d+) head=([0-9a-f]{40}) -->")
PER_PAGE = 100


class GitHub:
    """GitHub's REST API with the workflow's token. Each call returns (status, json body)."""

    def __init__(self, repo: str, token: str):
        self.repo, self.token = repo, token

    def call(self, method: str, path: str, body: object | None = None) -> tuple[int, object]:
        url = f"https://api.github.com/repos/{self.repo}{path}"
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={
            "accept": "application/vnd.github+json", "authorization": f"Bearer {self.token}",
            "x-github-api-version": "2022-11-28", "user-agent": "stale-sweep"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read() or b"null")
            except ValueError:
                return e.code, None


def ts(iso: str) -> int:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def need(status: int, body: object, what: str) -> object:
    if status // 100 != 2:
        raise RuntimeError(f"{what}: GitHub answered {status}")
    return body


def pages(gh, path: str, what: str) -> list:
    """Every item of a listing, page by page, past any count (a short page ends it)."""
    out: list = []
    page = 1
    while True:
        sep = "&" if "?" in path else "?"
        body = need(*gh.call("GET", f"{path}{sep}per_page={PER_PAGE}&page={page}"), what)
        if not isinstance(body, list):
            raise RuntimeError(f"{what}: not a list")
        out += body
        if len(body) < PER_PAGE:
            return out
        page += 1


def labels_of(pr: dict) -> set[str]:
    return {str(l.get("name", "")) for l in pr.get("labels") or []}


def own_build(pr: dict, author: str) -> bool:
    user = pr.get("user") or {}
    return (str((pr.get("head") or {}).get("ref", "")).startswith("claude/")
            and user.get("login") == author and user.get("type") != "Bot")


def mergeable_now(gh, n: int, sleep=time.sleep) -> tuple[dict, bool | None]:
    """The pull request read fresh, and whether it merges cleanly; GitHub's 'unknown' (null) is asked once more."""
    pr = need(*gh.call("GET", f"/pulls/{n}"), f"#{n}")
    if pr.get("mergeable") is None:
        sleep(5)
        pr = need(*gh.call("GET", f"/pulls/{n}"), f"#{n}")
    m = pr.get("mergeable")
    return pr, (m if isinstance(m, bool) else None)


def marker_of(gh, n: int) -> tuple[dict | None, tuple[int, int, str] | None]:
    """The sweep's own conflict marker on a pull request (only one the workflow's bot wrote counts)."""
    for c in pages(gh, f"/issues/{n}/comments", f"#{n} comments"):
        if (c.get("user") or {}).get("login") != SWEEP_BOT:
            continue
        m = MARKER.search(str(c.get("body") or ""))
        if m:
            return c, (int(m.group(1)), int(m.group(2)), m.group(3))
    return None, None


def days(seconds: int) -> int:
    return max(0, seconds) // DAY


class Sweep:
    def __init__(self, gh, now: int, author: str = "HyndeSyte", dry_run: bool = False, sleep=time.sleep, out=print):
        self.gh, self.now, self.author, self.dry, self.sleep, self.out = gh, now, author, dry_run, sleep, out
        self.closed: list[tuple[int, str]] = []
        self.skipped: list[tuple[int, str]] = []
        self.warned: list[tuple[int, str]] = []
        self.noted: list[tuple[int, str]] = []
        self.blocked = False

    def run(self) -> None:
        names = {str(l.get("name", "")) for l in pages(self.gh, "/labels", "the repository's labels")}
        if SHIP_PENDING not in names:
            self.out(f"::warning::The repository has no {SHIP_PENDING} label yet: Cain's link has never labelled a "
                     "pull request with a Ship card up, so the sweep can't tell one waiting on the install tap. "
                     "Nothing is closed (Cain's pr_label_token option is likely unset).")
            self.blocked = True
        for pr in pages(self.gh, "/pulls?state=open", "the open pull requests"):
            n = int(pr["number"])
            try:
                self.one(pr)
            except Exception as e:  # one pull request's failure never stops the rest
                self.warned.append((n, str(e)[:200]))
                self.out(f"::warning::#{n}: {str(e)[:200]}")

    def eligible(self, pr: dict) -> str | None:
        """Why it isn't eligible, or None."""
        if not own_build(pr, self.author):
            return "not one of Cain's build pull requests"
        lab = labels_of(pr)
        if SHIP_PENDING in lab:
            return "a Ship card for it is up (ship-pending)"
        if KEEP_OPEN in lab:
            return "labelled keep-open"
        if pr.get("state") != "open":
            return "not open"
        return None

    def one(self, listed: dict) -> None:
        n = int(listed["number"])
        why = self.eligible(listed)
        if why:
            self.skipped.append((n, why))
            return
        # No shortcut on the listing's updated_at: the sweep's own marker comment moves it.
        fresh, mergeable = mergeable_now(self.gh, n, self.sleep)
        why = self.eligible(fresh)
        if why:
            self.skipped.append((n, why))
            return
        if fresh.get("updated_at") != listed.get("updated_at"):
            self.skipped.append((n, "it changed since it was listed"))
            return
        if mergeable is None:
            self.skipped.append((n, "GitHub couldn't say whether it merges cleanly"))
            return
        head = str((fresh.get("head") or {}).get("sha", ""))
        comment, mark = marker_of(self.gh, n)
        updated = ts(fresh["updated_at"])
        # The marker comment is activity on GitHub too: while nothing else came after it, the idle time
        # runs from what it was before the sweep wrote it.
        idle_since = updated
        if mark and comment and updated <= ts(comment.get("updated_at") or comment["created_at"]) + 120:
            idle_since = mark[1]
        idle = days(self.now - idle_since)
        reason = None
        if idle >= IDLE_DAYS:
            reason = f"nothing has changed on it for {idle} days"
        elif mergeable is False:
            if mark and mark[2] == head and self.now - mark[0] >= DAY:
                if idle >= CONFLICT_IDLE_DAYS:
                    seen = days(self.now - mark[0])
                    reason = (f"it has merge conflicts now (first seen by this sweep {seen} day{'s' if seen != 1 else ''} "
                              f"ago) and has been idle {idle} days, so it can't ship as it is")
            elif not self.dry and not (mark and mark[2] == head):
                self.mark(n, comment, head, idle_since)
        elif comment and not self.dry:
            self.unmark(n, comment)
        if reason is None:
            return
        if self.blocked:
            self.skipped.append((n, f"would close ({reason}), but the ship-pending label isn't in use yet"))
            return
        self.close(n, reason, fresh["updated_at"])

    def mark(self, n: int, old: dict | None, head: str, idle_since: int) -> None:
        body = (f"The daily stale sweep sees merge conflicts here. If they are still here at a run a day or more "
                f"from now, at this same head, this pull request is closed (branch kept).\n\n"
                f"<!-- stale-sweep conflict first-seen={self.now} idle-since={idle_since} head={head} -->")
        if old:
            need(*self.gh.call("PATCH", f"/issues/comments/{old['id']}", {"body": body}), f"#{n} marker")
        else:
            need(*self.gh.call("POST", f"/issues/{n}/comments", {"body": body}), f"#{n} marker")
        self.noted.append((n, "conflicting: first seen"))

    def unmark(self, n: int, comment: dict) -> None:
        st, _ = self.gh.call("DELETE", f"/issues/comments/{comment['id']}")
        if st // 100 != 2 and st != 404:
            raise RuntimeError(f"#{n}: couldn't remove the conflict marker: GitHub answered {st}")
        self.noted.append((n, "no longer conflicting: marker removed"))

    def close(self, n: int, reason: str, updated_at: str) -> None:
        self.out(f"#{n}: {reason}")
        if self.dry:
            self.closed.append((n, f"(dry run) {reason}"))
            return
        # Read once more right before: a label or a push that came meanwhile wins.
        last = need(*self.gh.call("GET", f"/pulls/{n}"), f"#{n}")
        why = self.eligible(last)
        if why or last.get("updated_at") != updated_at:
            self.skipped.append((n, why or "it changed just now"))
            return
        need(*self.gh.call("POST", f"/issues/{n}/labels", {"labels": [SWEPT]}), f"#{n} label")
        need(*self.gh.call("POST", f"/issues/{n}/comments", {"body":
            f"Closed by the daily stale sweep: {reason}. The branch is kept, so this work can be picked up again "
            f"from it; the record is where it's tracked. Label a pull request keep-open to keep it out of the sweep."}),
            f"#{n} comment")
        st, _ = self.gh.call("PATCH", f"/pulls/{n}", {"state": "closed"})
        if st // 100 != 2:
            self.gh.call("DELETE", f"/issues/{n}/labels/{SWEPT}")
            raise RuntimeError(f"#{n}: closing it failed: GitHub answered {st}")
        self.closed.append((n, reason))

    def summary(self) -> str:
        lines = ["## Stale sweep", ""]
        if self.blocked:
            lines += [f"Nothing closed: the repository has no `{SHIP_PENDING}` label yet (Cain's link hasn't labelled a pull request).", ""]
        lines += ["### Closed (labelled stale-swept)", ""] + ([f"- #{n}: {r}" for n, r in self.closed] or ["- none"])
        if self.noted:
            lines += ["", "### Noted", ""] + [f"- #{n}: {r}" for n, r in self.noted]
        if self.warned:
            lines += ["", "### Failed (left open)", ""] + [f"- #{n}: {r}" for n, r in self.warned]
        if self.skipped:
            lines += ["", "### Skipped", ""] + [f"- #{n}: {r}" for n, r in self.skipped]
        return "\n".join(lines) + "\n"


def main() -> int:
    repo, token = os.environ["REPO"], os.environ["GH_TOKEN"]
    sweep = Sweep(GitHub(repo, token), int(time.time()), author=os.environ.get("BUILD_AUTHOR") or "HyndeSyte",
                  dry_run=os.environ.get("DRY_RUN") == "true")
    sweep.run()
    text = sweep.summary()
    print(text)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
