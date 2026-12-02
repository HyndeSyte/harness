"""The security watch's repository checks: the audit gate (.github/scripts/audit_gate.py),
and the workflow and Dependabot files parse with the jobs the release rules name intact."""
import importlib.util
import pathlib

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("audit_gate", ROOT / ".github" / "scripts" / "audit_gate.py")
audit_gate = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(audit_gate)

SEVERITY = {"GHSA-high-1111-aaaa": "HIGH", "GHSA-crit-2222-bbbb": "CRITICAL", "GHSA-mod-3333-cccc": "MODERATE"}


def fake_osv(vuln_id):
    if vuln_id == "GHSA-down-0000-0000":
        raise OSError("no answer")
    sev = SEVERITY.get(vuln_id)
    return {"database_specific": {"severity": sev}} if sev else {}


def report(*vulns):
    return {"dependencies": [{"name": "pkg", "version": "1.0", "vulns": list(vulns)}]}


def vuln(alias, fixes):
    return {"id": "PYSEC-2026-1", "aliases": [alias, "CVE-2026-1"], "fix_versions": fixes}


def test_fails_on_high_or_critical_with_a_fix():
    for alias in ("GHSA-high-1111-aaaa", "GHSA-crit-2222-bbbb"):
        lines, fail = audit_gate.judge(report(vuln(alias, ["1.1"])), fake_osv)
        assert fail, lines
        assert "FAILS" in lines[0]


def test_passes_without_a_fix_below_high_or_unrated():
    for v in (vuln("GHSA-high-1111-aaaa", []), vuln("GHSA-mod-3333-cccc", ["1.1"]),
              vuln("GHSA-none-9999-dddd", ["1.1"]), vuln("GHSA-down-0000-0000", ["1.1"])):
        lines, fail = audit_gate.judge(report(v), fake_osv)
        assert not fail, lines
    assert audit_gate.judge({"dependencies": []}, fake_osv) == (["No known vulnerabilities."], False)


def test_one_failing_finding_fails_the_whole_report():
    lines, fail = audit_gate.judge(report(vuln("GHSA-mod-3333-cccc", ["1.1"]), vuln("GHSA-high-1111-aaaa", ["2.0"])), fake_osv)
    assert fail and len(lines) == 2


def test_workflows_and_dependabot_parse():
    tests = yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())
    jobs = tests["jobs"]
    # The required checks and the Windows gate keep their names; the new jobs are there, unrequired.
    for name in ("pytest", "bun", "pcjobs-windows", "audit", "secrets"):
        assert name in jobs
    for name in ("audit", "secrets"):
        assert "if" not in jobs[name] and "continue-on-error" not in jobs[name]
    sec = jobs["secrets"]
    assert sec["env"]["GITLEAKS_VERSION"] and len(sec["env"]["GITLEAKS_SHA256"]) == 64
    assert any("sha256sum -c" in str(s.get("run", "")) for s in sec["steps"])
    assert any("--exit-code 1" in str(s.get("run", "")) for s in sec["steps"])
    audit = jobs["audit"]
    assert any("--require-hashes -r .github/ci/audit-requirements.txt" in str(s.get("run", "")) for s in audit["steps"])
    assert any("audit_gate.py pip-audit.json --unrated audit-unrated.txt" in str(s.get("run", "")) for s in audit["steps"])
    assert any("GITHUB_STEP_SUMMARY" in str(s.get("run", "")) for s in audit["steps"])
    assert any(str(s.get("uses", "")).startswith("actions/upload-artifact@") for s in audit["steps"])
    assert yaml.safe_load((ROOT / ".github/workflows/pr.yml").read_text())["jobs"]["pr"]

    dep = yaml.safe_load((ROOT / ".github/dependabot.yml").read_text())
    assert dep["version"] == 2
    ecos = [(u["package-ecosystem"], u["directory"]) for u in dep["updates"]]
    assert sorted(ecos) == [("docker", "/cain"), ("docker", "/harness"), ("github-actions", "/"), ("pip", "/.github/ci")]
    for u in dep["updates"]:
        assert u["schedule"]["interval"] == "weekly"
        if u["package-ecosystem"] != "docker":
            assert set(u["groups"]["minor-and-patch"]["update-types"]) == {"minor", "patch"}
        assert (ROOT / u["directory"].lstrip("/")).is_dir()
    assert (ROOT / ".github/ci/requirements.txt").exists()
    for app in ("cain", "harness"):
        assert (ROOT / app / "Dockerfile").exists()


def test_the_new_jobs_read_only_and_the_scan_sees_its_whole_range():
    tests = yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())
    on = tests.get("on", tests.get(True))
    # Each pull request push runs tests.yml once (Nov 29): no push trigger; main's whole history is
    # scanned weekly or by hand here, and on each landing by secrets-main.yml (below).
    assert "pull_request" in on and "schedule" in on and "workflow_dispatch" in on and "push" not in on
    for name in ("audit", "secrets"):
        assert tests["jobs"][name]["permissions"] == {"contents": "read"}
    sec = tests["jobs"]["secrets"]
    checkout = next(s for s in sec["steps"] if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert checkout["with"]["fetch-depth"] == 0
    scan = next(s for s in sec["steps"] if s.get("name") == "Scan")["run"]
    assert 'range="$BASE..$HEAD"' in scan and "refs/heads/main" in scan and "origin/main..HEAD" in scan
    assert not any("if" in s for s in sec["steps"])     # a required check: no step is skipped


def test_each_landing_on_main_scans_its_whole_history():
    tests = yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())
    wf = yaml.safe_load((ROOT / ".github/workflows/secrets-main.yml").read_text())
    on = wf.get("on", wf.get(True))
    assert set(on) == {"push", "workflow_dispatch"} and on["push"] == {"branches": ["main"]}
    assert wf["permissions"] == {"contents": "read"}
    assert list(wf["jobs"]) == ["main-history"]          # not a required check's name
    job = wf["jobs"]["main-history"]
    assert job["permissions"] == {"contents": "read"}
    assert "if" not in job and "continue-on-error" not in job
    assert not any("if" in s or "continue-on-error" in s for s in job["steps"])
    # The same pinned, hash-checked gitleaks over the whole history, with the same baseline.
    sec = tests["jobs"]["secrets"]
    assert job["env"] == sec["env"] and len(job["env"]["GITLEAKS_SHA256"]) == 64
    assert job["steps"] == sec["steps"]
    checkout = next(s for s in job["steps"] if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert checkout["with"]["fetch-depth"] == 0
    assert any("sha256sum -c" in str(s.get("run", "")) for s in job["steps"])
    scan = next(s for s in job["steps"] if s.get("name") == "Scan")["run"]
    assert 'push) if [ "$REF" = refs/heads/main ]; then range=""' in scan
    assert "--exit-code 1" in scan


def _scan_commands(scan):
    return [l.strip() for l in scan.splitlines() if "/gitleaks/gitleaks\" git " in l]


def test_the_full_history_scans_walk_main_alone():
    # Nov 29: the full-history path (push to main, the weekly run, a manual run) walks main only, not
    # gitleaks' default --all, so a value on an unmerged branch can't fail main's scan; the pull request
    # path keeps its BASE..HEAD range. Both workflows carry the same step.
    tests = yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())
    wf = yaml.safe_load((ROOT / ".github/workflows/secrets-main.yml").read_text())
    for steps in (tests["jobs"]["secrets"]["steps"], wf["jobs"]["main-history"]["steps"]):
        scan = next(s for s in steps if s.get("name") == "Scan")["run"]
        assert 'pull_request) range="$BASE..$HEAD"' in scan
        assert '*) range=""; what="main\'s whole history"' in scan
        ranged, full = _scan_commands(scan)
        assert ranged.endswith('--gitleaks-ignore-path .gitleaksignore --log-opts="$range" .')
        assert full.endswith('--gitleaks-ignore-path .gitleaksignore --log-opts="--full-history origin/main" .')
        # Every scan passes a range, so none falls back to gitleaks' default of every ref.
        assert all("--all" not in c and "--log-opts=" in c and "--exit-code 1" in c for c in (ranged, full))
    assert tests["jobs"]["secrets"]["steps"] == wf["jobs"]["main-history"]["steps"]


def test_every_action_is_pinned_to_a_commit():
    import re
    for wf in (ROOT / ".github/workflows").glob("*.yml"):
        for line in wf.read_text().splitlines():
            m = re.search(r"uses:\s*(\S+)", line)
            if m:
                assert re.fullmatch(r"[\w.-]+/[\w.-]+@[0-9a-f]{40}", m.group(1)), (wf.name, line)
                assert re.search(r"# v\d+\.\d+\.\d+$", line), (wf.name, line)


def test_the_audit_tools_are_pinned_with_hashes():
    text = (ROOT / ".github/ci/audit-requirements.txt").read_text()
    pins = [l for l in text.splitlines() if l and not l.startswith((" ", "#"))]
    assert any(p.startswith("pip-audit==2.10.1 ") for p in pins)
    assert len(pins) > 10 and all("==" in p and p.endswith("\\") for p in pins)
    body = "\n".join(l for l in text.splitlines() if not l.startswith("#"))
    blocks = body.split("==")[1:]
    assert all("--hash=sha256:" in b for b in blocks)


def test_unrated_findings_go_to_a_file(tmp_path):
    import json
    rep = tmp_path / "r.json"
    rep.write_text(json.dumps(report(vuln("GHSA-none-9999-dddd", ["1.1"]), vuln("GHSA-mod-3333-cccc", ["1.1"]))))
    lines, _ = audit_gate.judge(json.loads(rep.read_text()), fake_osv)
    assert audit_gate.unrated(lines) == [l for l in lines if "unrated" in l] and len(audit_gate.unrated(lines)) == 1
    out = tmp_path / "unrated.txt"
    orig = audit_gate.judge
    audit_gate.judge = lambda r, fetch=None: orig(r, fake_osv)
    try:
        assert audit_gate.main(["x", str(rep), "--unrated", str(out)]) == 0
    finally:
        audit_gate.judge = orig
    assert out.read_text().count("\n") == 1 and "unrated" in out.read_text()


def test_ci_requirements_are_pinned():
    lines = [l for l in (ROOT / ".github/ci/requirements.txt").read_text().splitlines() if l.strip() and not l.startswith("#")]
    assert lines and all("==" in l for l in lines)


# -- the PC worker's Windows tests run only when what they cover changes (Dane, Dec 2, 2026) --------

import re
import stat
import subprocess

import pytest

_sel_spec = importlib.util.spec_from_file_location("pcjobs_changed", ROOT / ".github" / "scripts" / "pcjobs_changed.py")
pcjobs_changed = importlib.util.module_from_spec(_sel_spec)
_sel_spec.loader.exec_module(pcjobs_changed)

PCJOBS_LIST = ROOT / ".github" / "ci" / "pcjobs-paths.txt"
SKIP, RUN = pcjobs_changed.SKIP, pcjobs_changed.RUN


def _git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def sel_repo(tmp_path, monkeypatch):
    """A repository with a listed file, a listed folder and an unlisted file; the list is the real one's
    shape, kept beside it so the decision reads it as the job does."""
    repo = tmp_path / "r"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    _git(repo, "config", "user.email", "t@example.com")
    _git(repo, "config", "user.name", "t")
    files = {"listed.txt": "a\n", "pc/worker.ts": "w\n", "pc/core.ts": "c\n", "other/thing.py": "x\n",
             "lists/paths.txt": "# a comment\n\nlisted.txt\npc/\nlists/paths.txt\n"}
    for p, t in files.items():
        (repo / p).parent.mkdir(parents=True, exist_ok=True)
        (repo / p).write_text(t)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "base")
    monkeypatch.chdir(repo)
    return repo


def _change(repo, write=None, delete=(), moves=()):
    for p, t in (write or {}).items():
        (repo / p).parent.mkdir(parents=True, exist_ok=True)
        (repo / p).write_text(t)
    for p in delete:
        _git(repo, "rm", "-q", p)
    for a, b in moves:
        (repo / b).parent.mkdir(parents=True, exist_ok=True)
        _git(repo, "mv", a, b)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "change")
    return _git(repo, "rev-parse", "HEAD")


def _decide(repo, base, head, event="pull_request", lst="lists/paths.txt", **kw):
    return pcjobs_changed.decide(event, base, head, lst, **kw)


def test_a_change_outside_the_list_runs_nothing_and_passes(sel_repo, capsys):
    base = _git(sel_repo, "rev-parse", "HEAD")
    head = _change(sel_repo, {"other/thing.py": "y\n", "other/new.md": "n\n"})
    code, line = _decide(sel_repo, base, head)
    assert code == SKIP and line.startswith("no PC worker tests to run: none of the 2 changed path(s)")
    assert pcjobs_changed.main(["--event", "pull_request", "--base", base, "--head", head, "--list", "lists/paths.txt"]) == SKIP
    out = capsys.readouterr().out
    assert out.count("\n") == 1 and "Dec 2, 2026" in out


@pytest.mark.parametrize("kind", ["edit a listed file", "edit in a listed folder", "add to a listed folder",
                                  "delete a listed file", "delete in a listed folder", "move a listed file out",
                                  "move into a listed folder", "move out of a listed folder", "change the list"])
def test_each_kind_of_listed_change_runs_the_tests(sel_repo, kind):
    base = _git(sel_repo, "rev-parse", "HEAD")
    change = {
        "edit a listed file": dict(write={"listed.txt": "b\n"}),
        "edit in a listed folder": dict(write={"pc/worker.ts": "w2\n"}),
        "add to a listed folder": dict(write={"pc/new.ts": "n\n"}),
        "delete a listed file": dict(delete=["listed.txt"]),
        "delete in a listed folder": dict(delete=["pc/core.ts"]),
        # Rename detection off: a move counts at its old path and its new one.
        "move a listed file out": dict(moves=[("listed.txt", "other/listed.txt")]),
        "move into a listed folder": dict(moves=[("other/thing.py", "pc/thing.py")]),
        "move out of a listed folder": dict(moves=[("pc/core.ts", "other/core.ts")]),
        "change the list": dict(write={"lists/paths.txt": "listed.txt\nlists/paths.txt\n"}),
    }[kind]
    head = _change(sel_repo, **change)
    code, line = _decide(sel_repo, base, head)
    assert code == RUN and line.startswith("running the tests: this pull request changes "), (kind, line)


def test_a_move_is_seen_at_both_ends_even_where_git_would_call_it_a_rename(sel_repo):
    base = _git(sel_repo, "rev-parse", "HEAD")
    head = _change(sel_repo, moves=[("pc/worker.ts", "other/worker.ts")])
    assert sorted(pcjobs_changed.changed(base, head)) == ["other/worker.ts", "pc/worker.ts"]


@pytest.mark.parametrize("event", ["schedule", "workflow_dispatch", "push", ""])
def test_a_weekly_manual_or_any_other_run_runs_the_tests(sel_repo, event):
    base = _git(sel_repo, "rev-parse", "HEAD")
    head = _change(sel_repo, {"other/thing.py": "y\n"})
    code, line = _decide(sel_repo, base, head, event=event)
    assert code == RUN and "always runs them" in line


def test_each_uncertain_case_runs_the_tests(sel_repo):
    base = _git(sel_repo, "rev-parse", "HEAD")
    head = _change(sel_repo, {"other/thing.py": "y\n"})
    assert _decide(sel_repo, base, head)[0] == SKIP                      # the certain case, for contrast
    # No base or no head.
    for b, h in (("", head), (base, ""), ("", "")):
        code, line = _decide(sel_repo, b, h)
        assert code == RUN and "base or head is missing" in line
    # A commit git doesn't have (a shallow fetch, say), or a ref that isn't one.
    for b, h in (("0" * 40, head), (base, "f" * 40), (base, "not-a-ref")):
        code, line = _decide(sel_repo, b, h)
        assert code == RUN and "git couldn't compare" in line
    # git itself failing to start.
    def no_git(*a, **k):
        raise OSError("no git")
    code, line = _decide(sel_repo, base, head, git=no_git)
    assert code == RUN and "git couldn't compare" in line
    # The list: missing, a folder, not text, empty, only comments.
    assert _decide(sel_repo, base, head, lst="lists/missing.txt")[0] == RUN
    assert _decide(sel_repo, base, head, lst="lists")[0] == RUN
    (sel_repo / "lists/bad.txt").write_bytes(b"\xff\xfe\x00listed")
    assert "couldn't read" in _decide(sel_repo, base, head, lst="lists/bad.txt")[1]
    (sel_repo / "lists/empty.txt").write_text("")
    (sel_repo / "lists/comments.txt").write_text("# only\n\n   \n# comments\n")
    for lst in ("lists/empty.txt", "lists/comments.txt"):
        code, line = _decide(sel_repo, base, head, lst=lst)
        assert code == RUN and "lists nothing" in line
    # No change at all between base and head.
    code, line = _decide(sel_repo, head, head)
    assert code == RUN and "no change" in line


def test_a_change_made_on_both_sides_still_counts_for_the_pull_request(sel_repo):
    """Diverged history: main and the branch both change a covered file to the same text, and the
    branch changes an unlisted file too. Base tip against head shows only the unlisted file; what
    the pull request changed since it forked includes the covered one, so the tests run."""
    fork = _git(sel_repo, "rev-parse", "HEAD")
    _git(sel_repo, "checkout", "-q", "-b", "pr")
    head = _change(sel_repo, {"pc/worker.ts": "same\n", "other/thing.py": "y\n"})
    _git(sel_repo, "checkout", "-q", "main")
    base = _change(sel_repo, {"pc/worker.ts": "same\n"})
    assert _git(sel_repo, "diff", "--name-only", base, head) == "other/thing.py"     # what a tip diff would see
    assert _git(sel_repo, "merge-base", base, head) == fork
    assert sorted(pcjobs_changed.changed(base, head)) == ["other/thing.py", "pc/worker.ts"]
    code, line = _decide(sel_repo, base, head)
    assert code == RUN and "pc/worker.ts" in line
    # Main's own change to a covered file since the fork isn't the pull request's.
    _git(sel_repo, "checkout", "-q", "-b", "pr2", fork)
    head2 = _change(sel_repo, {"other/new.md": "n\n"})
    assert pcjobs_changed.changed(base, head2) == ["other/new.md"]
    assert _decide(sel_repo, base, head2)[0] == SKIP


def test_no_merge_base_runs_the_tests(sel_repo):
    base = _git(sel_repo, "rev-parse", "HEAD")
    _git(sel_repo, "checkout", "-q", "--orphan", "unrelated")
    head = _change(sel_repo, {"other/thing.py": "z\n"})
    code, line = _decide(sel_repo, base, head)
    assert code == RUN and "no merge base" in line
    # git answering merge-base with nothing, or failing to run it, runs them too.
    real = subprocess.run

    def empty_merge_base(cmd, **kw):
        if cmd[:2] == ["git", "merge-base"]:
            return subprocess.CompletedProcess(cmd, 0, "", "")
        return real(cmd, **kw)
    assert _decide(sel_repo, base, base, git=empty_merge_base)[0] == RUN

    def merge_base_crashes(cmd, **kw):
        if cmd[:2] == ["git", "merge-base"]:
            raise OSError("no git")
        return real(cmd, **kw)
    code, line = _decide(sel_repo, base, base, git=merge_base_crashes)
    assert code == RUN and "git couldn't compare" in line


def test_a_crlf_list_reads_the_same(sel_repo):
    base = _git(sel_repo, "rev-parse", "HEAD")
    head = _change(sel_repo, {"pc/worker.ts": "w3\n"})
    (sel_repo / "lists/crlf.txt").write_bytes(b"# c\r\nlisted.txt\r\npc/\r\n")
    assert _decide(sel_repo, base, head, lst="lists/crlf.txt")[0] == RUN


def _pcjobs_job():
    return yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())["jobs"]["pcjobs-windows"]


def test_the_windows_job_always_runs_and_reports_and_decides_inside_its_step():
    job = _pcjobs_job()
    assert "if" not in job and "continue-on-error" not in job
    assert not any("if" in s or "continue-on-error" in s for s in job["steps"])
    checkout = next(s for s in job["steps"] if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert checkout["with"]["fetch-depth"] == 0                            # base and head both there
    step = next(s for s in job["steps"] if "pcjobs_changed.py" in str(s.get("run", "")))
    assert step["shell"] == "bash"
    assert step["env"] == {"EVENT": "${{ github.event_name }}", "BASE": "${{ github.event.pull_request.base.sha }}",
                           "HEAD": "${{ github.event.pull_request.head.sha }}"}
    run = step["run"]
    # The selector and its list come from the base commit, never from the pull request's checkout.
    assert 'git show "$BASE:.github/scripts/pcjobs_changed.py" > "$RUNNER_TEMP/pcjobs_changed.py"' in run
    assert 'git show "$BASE:.github/ci/pcjobs-paths.txt" > "$RUNNER_TEMP/pcjobs-paths.txt"' in run
    assert 'python -I "$RUNNER_TEMP/pcjobs_changed.py"' in run and '--list "$RUNNER_TEMP/pcjobs-paths.txt"' in run
    for f in (".github/scripts/pcjobs_changed.py", ".github/ci/pcjobs-paths.txt"):
        assert run.count(f) == run.count(f'"$BASE:{f}"') == 1, f
    assert '[ -n "$BASE" ]' in run                                          # no base: ":<path>" would read the index
    assert run.rstrip().endswith("bun test cain/tests/pcjobs.test.ts")
    assert "${{" not in run                                                  # values come in through env only


def _run_step(tmp_path, exit_code=0, base="a", show_fails=(), event="pull_request"):
    """The step's own shell, with git, python and bun stubbed. git show writes what it was asked for
    (or fails for the paths in show_fails); python records its arguments and exits with exit_code."""
    run = next(s for s in _pcjobs_job()["steps"] if "pcjobs_changed.py" in str(s.get("run", "")))["run"]
    bin_dir, temp = tmp_path / "bin", tmp_path / "temp"
    bin_dir.mkdir()
    temp.mkdir()
    marker, py_args = tmp_path / "bun-ran", tmp_path / "python-args"
    fails = " ".join(f'"$BASE:{f}"' for f in show_fails) or '""'
    stubs = {
        "git": f'[ "$1" = show ] || exit 9\nfor bad in {fails}; do [ "$2" = "$bad" ] && exit 128; done\necho "from $2"',
        "python": f'echo "$@" > "{py_args}"\nexit {exit_code}',
        "bun": f'echo "$@" > "{marker}"',
    }
    for name, body in stubs.items():
        f = bin_dir / name
        f.write_text(f"#!/bin/sh\n{body}\n")
        f.chmod(f.stat().st_mode | stat.S_IEXEC)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "EVENT": event, "BASE": base, "HEAD": "b", "RUNNER_TEMP": str(temp)}
    r = subprocess.run(["bash", "-e", "-c", run], env=env, cwd=tmp_path, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return marker.exists(), (py_args.read_text().split() if py_args.exists() else None), temp, r.stdout


@pytest.mark.parametrize("exit_code,runs", [(10, False), (0, True), (1, True), (2, True), (127, True)])
def test_the_step_runs_the_tests_on_every_exit_but_ten(tmp_path, exit_code, runs):
    """Only the selector's exit 10 skips the tests; a crash, a usage error or no python at all runs them."""
    ran, args, temp, _ = _run_step(tmp_path, exit_code)
    assert ran == runs
    if runs:
        assert (tmp_path / "bun-ran").read_text().strip() == "test cain/tests/pcjobs.test.ts"


def test_the_step_runs_the_selector_and_list_from_the_base_commit(tmp_path):
    ran, args, temp, _ = _run_step(tmp_path, 10)
    assert not ran
    assert args[:2] == ["-I", str(temp / "pcjobs_changed.py")]
    assert args[args.index("--list") + 1] == str(temp / "pcjobs-paths.txt")
    assert (temp / "pcjobs_changed.py").read_text() == "from a:.github/scripts/pcjobs_changed.py\n"
    assert (temp / "pcjobs-paths.txt").read_text() == "from a:.github/ci/pcjobs-paths.txt\n"


@pytest.mark.parametrize("show_fails,base,event", [
    ((".github/scripts/pcjobs_changed.py",), "a", "pull_request"),        # main has no selector yet (this pull request)
    ((".github/ci/pcjobs-paths.txt",), "a", "pull_request"),              # or no list
    ((), "", "schedule"),                                                 # not a pull request: no base to read from
    ((), "", "pull_request"),
])
def test_no_selector_or_list_at_the_base_commit_runs_the_tests(tmp_path, show_fails, base, event):
    ran, args, _, out = _run_step(tmp_path, 10, base=base, show_fails=show_fails, event=event)
    assert ran and args is None                                            # the checkout's own selector never runs
    assert "running the tests: no selector and list to read at the base commit" in out


# What cain/tests/pcjobs.test.ts reaches, read from the code by tests/pcjobs_reach.py, failing closed:
# every path it builds must resolve to a path on the list, or be allowed here, each with a reason.

import sys

sys.path.insert(0, str(ROOT / "tests"))
import pcjobs_reach  # noqa: E402


def _each(reason: str, *keys) -> dict:
    return {k: reason for k in keys}


# Bases of a join or resolve that are folders made or found at run time, never files in this
# repository. A new base the scan meets fails the test until it is added here with its reason.
PCJOBS_RUNTIME_BASES = {
    **_each("the system's temp folder, under which the tests make their folders", "tmpdir()"),
    **_each("a test rig's temp folders (queueRig and its copies: its root, the PC worker's home, the queue's clone, "
            "the Chrome profile and the Claude config made under tmpdir())",
            "q.home", "q.root", "q.udd", "q.pc", "q.claudeHome", "q.cfg.queue", "q0.root", "q2.home", "q3.home",
            "two.q.home", "three.q.home", "off.q.home", "drift.q.home", "fact.q.home", "p.home", "p.udd"),
    **_each("a folder a test made under tmpdir() or a rig's folder and named locally (in the worker or the keeper, "
            "a folder it was handed at run time)",
            "root", "dir", "d", "seed", "home", "udd", "out", "pf", "claudeHome", "daily", "extra", "other",
            "chromeDefault", "edgeDefault", "own", "keyDir", "pfA", "pfB", "prof", "ver", "res", "app", "base", "cfg",
            "bad", "marks", "cap", "holdFile", "home2", "xdg", "user", "cwd"),
    **_each("a folder a test hands the worker in its environment, made under tmpdir()",
            "env.CLAUDE_CONFIG_DIR", "env.PCW_INVENTORY_DIR"),
    **_each("the hold-cleared file of a test rig's PC home (under tmpdir())", "holdClearedFile(q.opts())"),
    **_each("the keeper's and the record's folders on the Pi, from their config or what they list at run time",
            "cfg.queue", "cfg.outcomes", "cfg.dir", "cfg.used ?? USED_REUSE", "inbox", "abs", "at", "p"),
    **_each("the worker's folders on the PC: its home, its own paths there (P), and what install.json, the "
            "environment or Windows name at run time",
            "o.home", "P.cliConfig(o)", "P.cwd(o)", "P.lock(o)", "P.probeMarks(o)", "P.queue(o)",
            "inst.profile.user_data_dir", "p.user_data_dir", "inst.native_host_manifest", "userDataDir", "profileDir",
            "pf86", "h", "l", "process.env.LOCALAPPDATA ?? join(h, \"AppData\", \"Local\")", "x",
            "p.trim().replace(/^\"+|\"+$/g, \"\").trim()", "marker", "file", "f",
            "flag(args, \"--home\", process.env.PC_WORKER_HOME ?? process.cwd())"),
}
# Paths the scan can't resolve that are known not to be files in this repository: (file, source).
PCJOBS_UNRESOLVED = {
    ("cain/tests/pcjobs.test.ts", "require(at)"):
        "Playwright, if the runner has it: looked up at run time by name and on NODE_PATH, and the browser test "
        "skips without it; nothing in this repository",
    ("cain/tests/pcjobs.test.ts", "TESTBUILD.replace"):
        "cain/tests/pcworker-testbuild.ts (reached where TESTBUILD is defined, a literal join beside the test) "
        "written with forward slashes for NODE_OPTIONS",
}
# Strings that look like paths and aren't files here.
PCJOBS_LITERALS = {
    "../x": "a job id pcjobs.sh must refuse (the test checks it does), not a path",
}
# Packages imported by name (anything but a bun: or node: builtin). None today.
PCJOBS_BARE_IMPORTS: dict[str, str] = {}
PCJOBS_ALLOW = {"bases": PCJOBS_RUNTIME_BASES, "unresolved": PCJOBS_UNRESOLVED, "literals": PCJOBS_LITERALS,
                "bare": PCJOBS_BARE_IMPORTS}


def _reach(texts=None, root=ROOT, allow=PCJOBS_ALLOW):
    return pcjobs_reach.scan(root, allow, texts)


def _uncovered(reach, listed=None):
    listed = pcjobs_changed.read_list(PCJOBS_LIST) if listed is None else listed
    return sorted([p for p in reach.files if not pcjobs_changed.covered(p, listed)] +
                  [f"{d}/" for d in reach.dirs if not pcjobs_changed.covered(f"{d}/", listed)])


def test_what_the_windows_tests_reach_is_found():
    reached = _reach().files
    # The scan isn't vacuous: imports, files read, the shell script and what it starts, the fake CLI,
    # what the worker reads at run time beside itself, and the toolchain bun resolves.
    for p in ("cain/rootfs/opt/cain/pcjobs/worker.ts", "cain/rootfs/opt/cain/pcjobs/core.ts",
              "cain/rootfs/opt/cain/pcjobs/main.ts", "cain/rootfs/opt/cain/pcjobs/confirm.ts",
              "cain/rootfs/opt/cain/pcjobs/jobrun.cs", "cain/rootfs/opt/cain/pcjobs/public_suffix_list.dat",
              "cain/rootfs/opt/cain/pcjobs.sh", "cain/rootfs/opt/cain/ship-token.ts",
              "cain/rootfs/opt/cain/link/shipkey.ts", "cain/rootfs/opt/cain/record/core.ts",
              "cain/rootfs/opt/cain/record/main.ts",
              "cain/tests/rig.ts", "cain/tests/pcworker-testbuild.ts", "cain/tests/fake-cli-timing.ts",
              "cain/docs/pc-worker/session-settings.json", "cain/docs/pc-worker/session-prompt.md",
              "cain/docs/pc-worker/probe-job.json", "cain/docs/pc-worker/install.example.json",
              "cain/docs/pc-worker/allowlist.entries.example.json", "cain/docs/pc-worker/queue-template/.gitattributes",
              "cain/docs/pc-jobs.md", "cain/config.yaml", "cain/rootfs/opt/cain/CLAUDE.md",
              "cain/rootfs/opt/cain/settings.json", "CLAUDE.md", ".claude/settings.json", "cain/tsconfig.check.json"):
        assert p in reached, p
    # Nothing the tests start reads RELEASING.md, and they don't start the guard surface's tool.
    assert "RELEASING.md" not in reached and "cain/tools/guard-surface.sh" not in reached


def test_everything_the_windows_tests_reach_is_on_the_list():
    reach = _reach()
    assert reach.problems == [], "\n".join(reach.problems)
    missing = _uncovered(reach)
    assert missing == [], f"add these to {PCJOBS_LIST.relative_to(ROOT)}: {missing}"
    # The job's own workflow, the selector, the list, the tests that check them and the guard surface's tool too.
    listed = pcjobs_changed.read_list(PCJOBS_LIST)
    for p in (".github/workflows/tests.yml", ".github/scripts/pcjobs_changed.py", ".github/ci/pcjobs-paths.txt",
              "tests/test_security_ci.py", "tests/test_check_pr.py", "tests/pcjobs_reach.py",
              "cain/tools/guard-surface.sh"):
        assert pcjobs_changed.covered(p, listed), p
    # Every allowance is still needed: one the code no longer uses fails, so the lists can't rot into blanket passes.
    unused = sorted((k, str(key)) for k, v in PCJOBS_ALLOW.items() for key in v if (k, key) not in reach.used)
    assert unused == [], f"no longer needed, remove: {unused}"
    assert all(isinstance(r, str) and len(r) > 20 for v in PCJOBS_ALLOW.values() for r in v.values())


def test_every_listed_path_is_there():
    for entry in pcjobs_changed.read_list(PCJOBS_LIST):
        p = ROOT / entry
        assert (p.is_dir() if entry.endswith("/") else p.is_file()), entry


# The regressions add code to a small file the test imports (scanning the whole test file again for
# each would be slow), with the test file's own names for the repository and Cain's folder.
HELPER = "cain/tests/pcworker-testbuild.ts"
PRELUDE = """
import { readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sh } from "./rig.ts";
const OPT = resolve(import.meta.dir, "../rootfs/opt/cain");
const REPO = resolve(import.meta.dir, "../..");
"""


def _with(code: str):
    """The real reach with code added to the helper (after PRELUDE); its line in problems is the last."""
    return _reach({HELPER: (ROOT / HELPER).read_text(encoding="utf-8") + PRELUDE + code + "\n"})


def _last_line():
    return len(((ROOT / HELPER).read_text(encoding="utf-8") + PRELUDE).splitlines()) + 1


@pytest.mark.parametrize("code", [
    "readFileSync(join(REPO, 'cain/DOCS.md'), 'utf8');",                    # single quotes
    'readFileSync(join(REPO, "cain", "DOCS.md"), "utf8");',
    "readFileSync(resolve(OPT, '..', '..', '..', 'DOCS.md'));",
    "readFileSync(`${REPO}/cain/DOCS.md`);",                                  # a template on the repo
    "const docs = join(REPO, 'cain/DOCS.md'); test('x', () => readFileSync(docs));",
    "const C = resolve(import.meta.dir, '..'); readFileSync(join(C, 'DOCS.md'));",
    "readFileSync(fileURLToPath(new URL('../DOCS.md', import.meta.url)));",
    "readFileSync('cain/DOCS.md');",                                          # relative to the repo, where bun test runs
    "Bun.file('cain/DOCS.md');",
    "sh(['bash', 'cain/DOCS.md'], q.root);",                                  # a spawn argument
    "spawnSync(process.execPath, [join(OPT, '..', '..', '..', 'DOCS.md')]);",
    "const note = 'cain/DOCS.md';",                                           # any literal naming a repo path
])
def test_a_new_read_that_is_not_on_the_list_fails_the_scan(code):
    reach = _with(code)
    assert reach.problems == []
    assert _uncovered(reach) == ["cain/DOCS.md"], code


@pytest.mark.parametrize("code,why", [
    ("readFileSync(join(REPO, 'cain/no-such-file.md'));", "doesn't exist"),          # computed, not there: fails, not dropped
    ("readFileSync(join(OPT, name));", "isn't a literal"),                            # a part the scan can't resolve
    ("readFileSync(join(REPO, `cain/${x}.md`));", "isn't a literal"),
    ("readFileSync(REPO + '/cain/DOCS.md');", "doesn't follow"),
    ("readFileSync(`${REPO}/cain/${x}`);", "isn't literal"),
    ("helper(OPT.replace('x', 'y'));", "doesn't follow"),
    ("readFileSync(join(somewhere, 'DOCS.md'));", "can't follow"),                    # a base nobody allowed
    ("readFileSync(new URL(name, import.meta.url));", "isn't a literal"),
    ("import pad from 'left-pad';", "is a package"),                                 # a bare import
    ("const m = await import(name);", "isn't a literal"),
    ("import x from './no-such-helper.ts';", "doesn't resolve"),
    ("readFileSync(join(REPO, '..', 'elsewhere'));", "leaves the repository"),
])
def test_what_the_scan_cant_resolve_fails_it(code, why):
    problems = _with(code).problems
    assert problems and all(why in p for p in problems), problems


def test_a_folder_that_is_read_needs_a_folder_entry():
    reach = _with("readdirSync(join(REPO, 'cain/docs'));")
    assert reach.problems == [] and _uncovered(reach) == ["cain/docs/"]
    reach = _with("readdirSync(join(REPO, 'cain/docs/pc-worker'));")              # a folder entry covers it
    assert reach.problems == [] and _uncovered(reach) == []


def test_builtins_are_fine_and_a_listed_package_passes():
    assert _with("import { x } from 'node:fs'; import { y } from \"bun:test\";").problems == []
    allow = dict(PCJOBS_ALLOW, bare={"left-pad": "a stand-in for a package someone listed"})
    assert _reach({HELPER: (ROOT / HELPER).read_text() + "\nimport pad from 'left-pad';\n"}, allow=allow).problems == []


def test_a_name_over_an_import_or_a_path_is_not_taken_for_it():
    # A parameter named resolve isn't node:path's; a local w that isn't a path isn't the path w.
    reach = _with("async function f(resolve: (h: string) => string[]) { return resolve(u.hostname); }\n"
                  "function g(REPO: string) { return join(REPO, 'x'); }\n"
                  "const h = (OPT) => join(OPT, 'y');")
    assert reach.problems == [
        f"{HELPER}:{_last_line() + 1}: join(REPO, 'x'): a join or resolve on 'REPO', which the scan can't follow",
        f"{HELPER}:{_last_line() + 2}: join(OPT, 'y'): a join or resolve on 'OPT', which the scan can't follow"]
    # Comments and strings that only mention a call aren't calls.
    assert _with("// readFileSync(join(REPO, 'cain/DOCS.md'))\n/* join(nowhere, 'x') */").problems == []


def test_the_shell_scripts_it_starts_are_followed():
    sh_file = "cain/rootfs/opt/cain/pcjobs.sh"
    text = (ROOT / sh_file).read_text()
    for line, found in (('bun ./stop.ts "$@"', "cain/rootfs/opt/cain/stop.ts"),              # relative to the script
                        ("bun /opt/cain/stop.ts", "cain/rootfs/opt/cain/stop.ts"),           # Cain's image path
                        ("cat cain/DOCS.md", "cain/DOCS.md"),                                # relative to the repository
                        ("x=\"${X:-/opt/cain/pinned.ts}\"", "cain/rootfs/opt/cain/pinned.ts")):
        reach = _reach({sh_file: text + line + "\n"})
        assert reach.problems == [] and found in reach.files and _uncovered(reach) == [found], line
    assert _reach({sh_file: text + "# cat cain/DOCS.md\n"}).problems == []                    # a comment reads nothing
    assert "doesn't exist" in _reach({sh_file: text + "bash ./no-such.sh\n"}).problems[0]


def test_the_toolchain_bun_resolves_is_found(tmp_path):
    """In a small tree: the nearest bunfig.toml, package.json, bun.lock(b) and tsconfig*.json of each file reached."""
    files = {
        "cain/tests/pcjobs.test.ts": 'import { a } from "../lib/a.ts";\nimport { b } from "../../tools/b.ts";\n',
        "cain/lib/a.ts": "export const a = 1;\n",
        "tools/b.ts": "export const b = 1;\n",
        "bunfig.toml": "", "package.json": "{}", "bun.lockb": "", "tsconfig.json": "{}",
        "cain/package.json": "{}", "cain/bun.lock": "", "cain/tsconfig.check.json": "{}", "cain/tsconfig.json": "{}",
        "cain/tests/bunfig.toml": "", "keeper/package.json": "{}",
    }
    for p, t in files.items():
        (tmp_path / p).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / p).write_text(t)
    reach = _reach(root=tmp_path, allow={})
    assert reach.problems == []
    assert sorted(reach.files) == sorted([
        "cain/tests/pcjobs.test.ts", "cain/lib/a.ts", "tools/b.ts",
        "cain/tests/bunfig.toml", "cain/package.json", "cain/bun.lock", "cain/tsconfig.check.json", "cain/tsconfig.json",
        "bunfig.toml", "package.json", "bun.lockb", "tsconfig.json"])                  # tools/b.ts reaches the root's
    (tmp_path / "cain/lib/a.ts").write_text('import pad from "left-pad";\n')
    assert "is a package" in _reach(root=tmp_path, allow={}).problems[0]


def test_an_allowance_the_code_no_longer_needs_shows_as_unused():
    allow = dict(PCJOBS_ALLOW, bases={**PCJOBS_RUNTIME_BASES, "gone": "a base the code no longer has"})
    assert ("bases", "gone") not in _reach(allow=allow).used
