"""The daily stale sweep (.github/scripts/stale_prs.py, Cain 0.25.4) against a fake GitHub."""
import copy
import importlib.util
import pathlib
import re
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("stale_prs", ROOT / ".github" / "scripts" / "stale_prs.py")
sp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sp)

DAY = 86400
NOW = int(datetime(2026, 12, 20, 9, 17, tzinfo=timezone.utc).timestamp())
SHA = "a" * 40


def iso(t: int) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def pr(n, idle_days=12, ref=None, login="HyndeSyte", kind="User", labels=(), mergeable=True, head=SHA):
    return {"number": n, "state": "open", "updated_at": iso(NOW - idle_days * DAY), "mergeable": mergeable,
            "head": {"ref": ref or f"claude/thing-{n}", "sha": head}, "user": {"login": login, "type": kind},
            "labels": [{"name": l} for l in labels]}


class FakeGitHub:
    def __init__(self, pulls, labels=("ship-pending", "keep-open")):
        self.pulls = {p["number"]: p for p in pulls}
        self.labels = list(labels)
        self.comments: dict[int, list] = {}
        self.calls: list[tuple[str, str]] = []
        self.fail: dict[str, int] = {}       # path -> status it answers
        self.unknown: dict[int, int] = {}    # pull -> how many reads answer mergeable null
        self.clock = NOW
        self.next_id = 1

    def touch(self, n):
        self.pulls[n]["updated_at"] = iso(self.clock)

    def call(self, method, path, body=None):
        self.calls.append((method, path))
        for f, st in self.fail.items():
            if f"{method} {path}".startswith(f):
                return st, None
        base, _, query = path.partition("?")
        q = dict(x.split("=") for x in query.split("&")) if query else {}
        page, per = int(q.get("page", 1)), int(q.get("per_page", 30))
        sl = lambda items: items[(page - 1) * per: page * per]
        if method == "GET" and base == "/labels":
            return 200, sl([{"name": l} for l in self.labels])
        if method == "GET" and base == "/pulls":
            return 200, sl([copy.deepcopy(p) for p in self.pulls.values() if p["state"] == "open"])
        m = re.fullmatch(r"/pulls/(\d+)", base)
        if m and method == "GET":
            p = copy.deepcopy(self.pulls[int(m.group(1))])
            if self.unknown.get(p["number"], 0) > 0:
                self.unknown[p["number"]] -= 1
                p["mergeable"] = None
            return 200, p
        if m and method == "PATCH":
            self.pulls[int(m.group(1))]["state"] = body["state"]
            self.touch(int(m.group(1)))
            return 200, {}
        m = re.fullmatch(r"/issues/(\d+)/comments", base)
        if m and method == "GET":
            return 200, sl(copy.deepcopy(self.comments.get(int(m.group(1)), [])))
        if m and method == "POST":
            n = int(m.group(1))
            c = {"id": self.next_id, "body": body["body"], "user": {"login": "github-actions[bot]"},
                 "created_at": iso(self.clock), "updated_at": iso(self.clock), "_pr": n}
            self.next_id += 1
            self.comments.setdefault(n, []).append(c)
            self.touch(n)
            return 201, c
        m = re.fullmatch(r"/issues/comments/(\d+)", base)
        if m:
            cid = int(m.group(1))
            for n, cs in self.comments.items():
                for c in cs:
                    if c["id"] == cid:
                        if method == "DELETE":
                            cs.remove(c)
                            return 204, None
                        c["body"], c["updated_at"] = body["body"], iso(self.clock)
                        self.touch(n)
                        return 200, c
            return 404, None
        m = re.fullmatch(r"/issues/(\d+)/labels", base)
        if m and method == "POST":
            p = self.pulls[int(m.group(1))]
            p["labels"] += [{"name": l} for l in body["labels"]]
            self.touch(p["number"])
            return 200, p["labels"]
        m = re.fullmatch(r"/issues/(\d+)/labels/(.+)", base)
        if m and method == "DELETE":
            p = self.pulls[int(m.group(1))]
            p["labels"] = [l for l in p["labels"] if l["name"] != m.group(2)]
            return 200, None
        return 404, None


def sweep(gh, now=NOW, dry=False):
    out = []
    s = sp.Sweep(gh, now, dry_run=dry, sleep=lambda _: None, out=out.append)
    s.run()
    return s


def closed(gh):
    return sorted(n for n, p in gh.pulls.items() if p["state"] == "closed")


def labels(gh, n):
    return {l["name"] for l in gh.pulls[n]["labels"]}


def test_ship_pending_and_keep_open_are_never_closed():
    gh = FakeGitHub([pr(1, labels=["ship-pending"]), pr(2, labels=["keep-open"]), pr(3)])
    s = sweep(gh)
    assert closed(gh) == [3]
    assert (1, "a Ship card for it is up (ship-pending)") in s.skipped
    assert (2, "labelled keep-open") in s.skipped


def test_a_label_put_on_between_the_listing_and_the_close_wins():
    gh = FakeGitHub([pr(4)])
    real = gh.call

    def call(method, path, body=None):
        if method == "GET" and path == "/pulls/4" and sum(1 for c in gh.calls if c == ("GET", "/pulls/4")) == 1:
            gh.pulls[4]["labels"].append({"name": "ship-pending"})
        return real(method, path, body)
    gh.call = call
    sweep(gh)
    assert closed(gh) == []


def test_only_cains_own_build_pull_requests():
    gh = FakeGitHub([pr(5, ref="dependabot/pip/x", login="dependabot[bot]", kind="Bot"),
                     pr(6, ref="feature/by-hand"),
                     pr(7, ref="claude/opened-by-someone", login="someone-else"),
                     pr(8, ref="claude/bot", login="HyndeSyte", kind="Bot"),
                     pr(9)])
    s = sweep(gh)
    assert closed(gh) == [9]
    assert {n for n, why in s.skipped if why == "not one of Cain's build pull requests"} == {5, 6, 7, 8}


def test_nothing_closes_until_the_ship_pending_label_exists():
    gh = FakeGitHub([pr(10)], labels=("keep-open",))
    s = sweep(gh)
    assert closed(gh) == [] and s.blocked
    assert "Nothing closed" in s.summary()


def test_a_conflict_seen_once_isnt_closed_and_two_runs_a_day_apart_close_it():
    gh = FakeGitHub([pr(11, idle_days=3, mergeable=False)])
    s = sweep(gh)
    assert closed(gh) == []
    assert (11, "conflicting: first seen") in s.noted
    assert sp.MARKER.search(gh.comments[11][0]["body"])
    # Later the same day: still not a day since the first sighting.
    gh.clock = NOW + 6 * 3600
    sweep(gh, now=NOW + 6 * 3600)
    assert closed(gh) == []
    # The next day's run: seen on two runs a day apart, idle counted from before the marker.
    gh.clock = NOW + DAY
    s = sweep(gh, now=NOW + DAY)
    assert closed(gh) == [11]
    assert "stale-swept" in labels(gh, 11)
    last = gh.comments[11][-1]["body"]
    assert "merge conflicts now" in last and "idle 4 days" in last
    assert "conflicting for" not in last and "conflicts for" not in last


def test_a_conflict_that_goes_away_starts_over():
    gh = FakeGitHub([pr(12, idle_days=3, mergeable=False)])
    sweep(gh)
    gh.pulls[12]["mergeable"] = True
    gh.clock = NOW + DAY
    s = sweep(gh, now=NOW + DAY)
    assert gh.comments.get(12) == [] and (12, "no longer conflicting: marker removed") in s.noted
    gh.pulls[12]["mergeable"] = False
    gh.clock = NOW + 2 * DAY
    sweep(gh, now=NOW + 2 * DAY)
    assert closed(gh) == []                  # seen again only once since


def test_a_new_head_or_someone_elses_marker_doesnt_count():
    gh = FakeGitHub([pr(13, idle_days=3, mergeable=False)])
    gh.comments[13] = [{"id": 99, "user": {"login": "someone"}, "created_at": iso(NOW - 5 * DAY), "updated_at": iso(NOW - 5 * DAY),
                        "body": f"<!-- stale-sweep conflict first-seen={NOW - 5 * DAY} idle-since={NOW - 5 * DAY} head={SHA} -->"}]
    sweep(gh)
    assert closed(gh) == []
    gh.pulls[13]["head"]["sha"] = "b" * 40
    gh.clock = NOW + DAY
    s = sweep(gh, now=NOW + DAY)
    assert closed(gh) == [] and (13, "conflicting: first seen") in s.noted


def test_idle_ten_days_closes_with_the_label_and_the_summary_lists_it():
    gh = FakeGitHub([pr(14, idle_days=10), pr(15, idle_days=9)])
    s = sweep(gh)
    assert closed(gh) == [14]
    assert "stale-swept" in labels(gh, 14)
    assert "- #14: nothing has changed on it for 10 days" in s.summary()


def test_dry_run_closes_and_writes_nothing():
    gh = FakeGitHub([pr(16), pr(17, idle_days=3, mergeable=False)])
    s = sweep(gh, dry=True)
    assert closed(gh) == [] and not gh.comments and not any(m != "GET" for m, _ in gh.calls)
    assert any(n == 16 for n, _ in s.closed)


def test_one_failing_pull_request_doesnt_stop_the_rest():
    gh = FakeGitHub([pr(18), pr(19), pr(20)])
    gh.fail["GET /pulls/19"] = 502
    s = sweep(gh)
    assert closed(gh) == [18, 20]
    assert [n for n, _ in s.warned] == [19]
    assert "Failed (left open)" in s.summary()


def test_a_close_that_fails_takes_its_label_back():
    gh = FakeGitHub([pr(21), pr(22)])
    gh.fail["PATCH /pulls/21"] = 500
    s = sweep(gh)
    assert closed(gh) == [22]
    assert "stale-swept" not in labels(gh, 21) and [n for n, _ in s.warned] == [21]


def test_mergeable_unknown_is_asked_once_more_then_skipped():
    gh = FakeGitHub([pr(23, idle_days=3, mergeable=False), pr(24, idle_days=3, mergeable=False)])
    gh.unknown = {23: 1, 24: 2}
    s = sweep(gh)
    assert (23, "conflicting: first seen") in s.noted
    assert (24, "GitHub couldn't say whether it merges cleanly") in s.skipped


def test_listing_goes_past_two_hundred():
    gh = FakeGitHub([pr(n, idle_days=1) for n in range(1, 251)] + [pr(300)])
    sweep(gh)
    assert closed(gh) == [300]
    assert ("GET", "/pulls?state=open&per_page=100&page=3") in gh.calls


def test_the_workflow_runs_the_script():
    wf = (ROOT / ".github" / "workflows" / "stale-prs.yml").read_text()
    assert "python3 .github/scripts/stale_prs.py" in wf and "issues: write" in wf
