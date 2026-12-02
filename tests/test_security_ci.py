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
    assert "--list .github/ci/pcjobs-paths.txt" in step["run"]
    assert step["run"].rstrip().endswith("bun test cain/tests/pcjobs.test.ts")
    assert "${{" not in step["run"]                                          # values come in through env only


@pytest.mark.parametrize("exit_code,runs", [(10, False), (0, True), (1, True), (2, True), (127, True)])
def test_the_step_runs_the_tests_on_every_exit_but_ten(tmp_path, exit_code, runs):
    """The step's own shell, with python and bun stubbed: only the script's exit 10 skips the tests;
    a crash, a usage error or no python at all runs them."""
    run = next(s for s in _pcjobs_job()["steps"] if "pcjobs_changed.py" in str(s.get("run", "")))["run"]
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    marker = tmp_path / "bun-ran"
    for name, body in (("python", f"exit {exit_code}"), ("bun", f'echo "$@" > "{marker}"')):
        f = bin_dir / name
        f.write_text(f"#!/bin/sh\n{body}\n")
        f.chmod(f.stat().st_mode | stat.S_IEXEC)
    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "EVENT": "pull_request", "BASE": "a", "HEAD": "b"}
    r = subprocess.run(["bash", "-e", "-c", run], env=env, cwd=tmp_path, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert marker.exists() == runs
    if runs:
        assert marker.read_text().strip() == "test cain/tests/pcjobs.test.ts"


# What cain/tests/pcjobs.test.ts reaches, read from the code: relative imports (followed), and the
# files it, and what it imports, read or start by a literal path. Each must be covered by the list.

_IMPORT = re.compile(r'''(?:^|\s)(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"']+)["']|^import\s*["']([^"']+)["']''', re.M)
_SPEC = re.compile(r'''\bimport\(\s*["'](\.{1,2}/[^"']+)["']\s*\)|\brequire\(\s*["'](\.{1,2}/[^"']+)["']\s*\)''')
_PATH_CALL = re.compile(r'''\b(?:join|resolve)\(\s*(OPT|REPO|HERE|import\.meta\.dir|dirname\(fileURLToPath\(import\.meta\.url\)\))((?:\s*,\s*"[^"]*")+)\s*\)''')
_OPT_IN_SH = re.compile(r"/opt/cain/[\w./-]+")
_OPT = "cain/rootfs/opt/cain"


def _rel(p: pathlib.Path) -> str:
    return p.resolve().relative_to(ROOT).as_posix()


def _reached() -> set[str]:
    start = ROOT / "cain/tests/pcjobs.test.ts"
    seen, queue = set(), [start]
    while queue:
        f = queue.pop()
        rel = _rel(f)
        if rel in seen:
            continue
        seen.add(rel)
        text = f.read_text(encoding="utf-8")
        if f.suffix == ".sh":
            for m in _OPT_IN_SH.finditer(text):
                p = ROOT / _OPT / m.group(0)[len("/opt/cain/"):]
                if p.is_file():
                    queue.append(p)
            continue
        if f.suffix != ".ts":
            continue
        here = f.parent
        bases = {"HERE": here, "import.meta.dir": here, "dirname(fileURLToPath(import.meta.url))": here}
        if f == start:                                  # the test's own constants
            bases.update(OPT=ROOT / _OPT, REPO=ROOT)
        for m in list(_IMPORT.finditer(text)) + list(_SPEC.finditer(text)):
            spec = next(g for g in m.groups() if g)
            if spec.startswith("."):
                queue.append(here / spec)
        for m in _PATH_CALL.finditer(text):
            base = bases.get(m.group(1))
            if base is None:
                continue
            p = base.joinpath(*re.findall(r'"([^"]*)"', m.group(2)))
            if p.is_file():
                queue.append(p)
            else:
                assert p.is_dir() or not p.exists(), p
    return seen


def test_what_the_windows_tests_reach_is_found():
    reached = _reached()
    # The scan isn't vacuous: imports, files read, the shell script and what it starts, the fake CLI,
    # and what the worker reads at run time beside itself are all among what it finds.
    for p in ("cain/rootfs/opt/cain/pcjobs/worker.ts", "cain/rootfs/opt/cain/pcjobs/core.ts",
              "cain/rootfs/opt/cain/pcjobs/main.ts", "cain/rootfs/opt/cain/pcjobs/confirm.ts",
              "cain/rootfs/opt/cain/pcjobs/jobrun.cs", "cain/rootfs/opt/cain/pcjobs/public_suffix_list.dat",
              "cain/rootfs/opt/cain/pcjobs.sh", "cain/rootfs/opt/cain/ship-token.ts",
              "cain/rootfs/opt/cain/link/shipkey.ts", "cain/rootfs/opt/cain/record/core.ts",
              "cain/tests/rig.ts", "cain/tests/pcworker-testbuild.ts", "cain/tests/fake-cli-timing.ts",
              "cain/docs/pc-worker/session-settings.json", "cain/docs/pc-worker/session-prompt.md",
              "cain/docs/pc-worker/probe-job.json", "cain/docs/pc-jobs.md", "cain/config.yaml",
              "cain/rootfs/opt/cain/CLAUDE.md", "cain/rootfs/opt/cain/settings.json", "CLAUDE.md",
              ".claude/settings.json"):
        assert p in reached, p


def test_everything_the_windows_tests_reach_is_on_the_list():
    listed = pcjobs_changed.read_list(PCJOBS_LIST)
    missing = sorted(p for p in _reached() if not pcjobs_changed.covered(p, listed))
    assert missing == [], f"add these to {PCJOBS_LIST.relative_to(ROOT)}: {missing}"
    # The job's own workflow, the script and the list itself are listed too, and the guard surface's tool.
    for p in (".github/workflows/tests.yml", ".github/scripts/pcjobs_changed.py", ".github/ci/pcjobs-paths.txt",
              "cain/tools/guard-surface.sh"):
        assert pcjobs_changed.covered(p, listed), p


def test_every_listed_path_is_there():
    for entry in pcjobs_changed.read_list(PCJOBS_LIST):
        p = ROOT / entry
        assert (p.is_dir() if entry.endswith("/") else p.is_file()), entry


def test_the_scan_would_catch_a_new_import_or_read(tmp_path):
    # The patterns the scan relies on match the shapes the test file uses.
    assert _IMPORT.search('import { x } from "../rootfs/opt/cain/new.ts";').group(1) == "../rootfs/opt/cain/new.ts"
    assert _IMPORT.search('import {\n  a,\n  b,\n} from "./helper.ts";').group(1) == "./helper.ts"
    m = _PATH_CALL.search('readFileSync(join(REPO, "cain/docs/new.json"), "utf8")')
    assert m.group(1) == "REPO" and '"cain/docs/new.json"' in m.group(2)
    m = _PATH_CALL.search('join(OPT, "pcjobs", "worker.ts")')
    assert re.findall(r'"([^"]*)"', m.group(2)) == ["pcjobs", "worker.ts"]
    assert _PATH_CALL.search('join(import.meta.dir, "fake-cli-timing.ts")')
    assert _OPT_IN_SH.search('main="${PC_JOBS_MAIN:-/opt/cain/pcjobs/main.ts}"').group(0) == "/opt/cain/pcjobs/main.ts"
    # A path outside the list isn't covered.
    assert not pcjobs_changed.covered("cain/rootfs/opt/cain/link/merge.ts", pcjobs_changed.read_list(PCJOBS_LIST))
