"""The pull request check (.github/scripts/check_pr.py): description and versions."""
import hashlib
import importlib.util
import io
import json
import pathlib
import re
import subprocess

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("check_pr", ROOT / ".github" / "scripts" / "check_pr.py")
check_pr = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_pr)

GOOD_BODY = """## What changed

The add-ons watch each other.

## Review fixes

1. A fix.

## How it was tested

pytest and bun.

## Not verified

Nothing ran on the Pi.

## Anything the owner must do

Nothing.
"""


def cfg(v):
    return f'name: X\nversion: "{v}"\nslug: x\n'


def log(*versions):
    return "# Changelog\n\n" + "".join(f"## {v}\n\n- a change\n\n" for v in versions)


def state(harness=("0.19.13",), cain=("0.4.5",)):
    return {"harness": (cfg(harness[0]), log(*harness)), "cain": (cfg(cain[0]), log(*cain))}


# -- the description ------------------------------------------------------------

def test_a_full_description_passes_extra_sections_and_all():
    assert check_pr.check_body(GOOD_BODY) == []


def test_the_template_itself_fails_until_filled_in():
    template = (ROOT / ".github" / "pull_request_template.md").read_text(encoding="utf-8")
    problems = check_pr.check_body(template)
    assert len(problems) == 4 and all("is empty" in p for p in problems)


def test_a_missing_section_is_named():
    body = GOOD_BODY.replace("## Not verified\n\nNothing ran on the Pi.\n\n", "")
    assert check_pr.check_body(body) == [
        'The description has no "## Not verified" section (see .github/pull_request_template.md).']


def test_an_empty_section_is_named_and_windows_line_ends_are_fine():
    body = GOOD_BODY.replace("Nothing.\n", "").replace("\n", "\r\n")
    assert check_pr.check_body(body) == [
        'The "## Anything the owner must do" section is empty. Write something, even "Nothing."']


def test_the_last_headings_earlier_wording_still_passes():
    earlier = GOOD_BODY.replace("## Anything the owner must do", "## Anything Dane must do")
    assert earlier != GOOD_BODY and check_pr.check_body(earlier) == []
    assert check_pr.check_body(earlier.replace("Nothing.\n", "")) == [
        'The "## Anything the owner must do" section is empty. Write something, even "Nothing."']


def test_no_description_at_all():
    assert len(check_pr.check_body("")) == 4


# -- versions ---------------------------------------------------------------------

@pytest.mark.parametrize("new", ["0.19.14", "0.20.0", "1.0.0"])
def test_one_step_up_with_its_changelog_passes(new):
    head = state(harness=(new, "0.19.13"))
    assert check_pr.check_versions(["harness/app/harness/x.py"], state(), head) == []


@pytest.mark.parametrize("new", ["0.19.15", "0.21.0", "0.19.13", "0.19.12", "0.20.1"])
def test_anything_but_one_step_fails(new):
    head = state(harness=(new, "0.19.13"))
    problems = check_pr.check_versions(["harness/app/harness/x.py"], state(), head)
    assert len(problems) == 1 and "one step up from main's 0.19.13" in problems[0]


def test_a_bump_without_its_changelog_section_fails():
    head = {"harness": (cfg("0.19.14"), log("0.19.13")), "cain": state()["cain"]}
    assert check_pr.check_versions(["harness/config.yaml"], state(), head) == [
        'harness/CHANGELOG.md should open with "## 0.19.14"; its first section is "0.19.13".']


def test_an_untouched_app_keeps_mains_version():
    head = state(harness=("0.19.14", "0.19.13"), cain=("0.4.6", "0.4.5"))
    assert check_pr.check_versions(["harness/app/harness/x.py"], state(), head) == [
        "cain says 0.4.6, but none of its shipped files changed. Keep main's 0.4.5."]


def test_tests_and_tools_are_not_shipped():
    changed = ["cain/tests/link.test.ts", "cain/tools/record-preflight.ts", "tests/test_x.py",
               ".github/workflows/tests.yml", "RELEASING.md"]
    assert check_pr.check_versions(changed, state(), state()) == []


def test_both_apps_changed_both_step_up():
    changed = ["harness/app/harness/watch.py", "cain/rootfs/opt/cain/link/watch.ts"]
    head = state(harness=("0.20.0", "0.19.13"), cain=("0.5.0", "0.4.5"))
    assert check_pr.check_versions(changed, state(), head) == []
    stale = state(harness=("0.20.0", "0.19.13"))
    assert len(check_pr.check_versions(changed, state(), stale)) == 1


def test_main_moved_past_the_branch():
    # The branch bumped cain to 0.4.6, but main is at 0.5.0 by now: rebase, then 0.5.1.
    problems = check_pr.check_versions(["cain/rootfs/etc/nginx/nginx.conf"], state(cain=("0.5.0",)),
                                       state(cain=("0.4.6", "0.4.5")))
    assert problems == ["cain changed, so its version goes one step up from main's 0.5.0 "
                        "(0.5.1, 0.6.0, 1.0.0). It says 0.4.6.",
                        ]


def test_a_move_out_of_the_app_counts_as_a_shipped_change():
    # The diff runs with --no-renames: a move shows at its old path too.
    changed = ["cain/rootfs/opt/cain/keeper.sh", "cain/tests/keeper.sh"]
    problems = check_pr.check_versions(changed, state(), state())
    assert problems == ["cain changed, so its version goes one step up from main's 0.4.5 "
                        "(0.4.6, 0.5.0, 1.0.0). It says 0.4.5."]


def test_a_version_main_already_has_in_its_changelog_is_taken():
    # main's config says 0.4.5, but its CHANGELOG already has a 0.4.6 section (another pull request's).
    base = {"harness": state()["harness"], "cain": (cfg("0.4.5"), log("0.4.6", "0.4.5"))}
    problems = check_pr.check_versions(["cain/run.sh"], base, state(cain=("0.4.6", "0.4.5")))
    assert problems == ["cain 0.4.6 is taken: main's cain/CHANGELOG.md already has it. Step the version again."]


def test_a_version_main_has_as_a_heading_is_taken_even_with_a_different_config():
    # main's config is behind its CHANGELOG: the heading alone makes the version taken.
    base = {"harness": state()["harness"], "cain": (cfg("0.4.5"), log("0.5.0", "0.4.5"))}
    problems = check_pr.check_versions(["cain/run.sh"], base, state(cain=("0.5.0", "0.4.5")))
    assert problems == ["cain 0.5.0 is taken: main's cain/CHANGELOG.md already has it. Step the version again."]


def test_a_fresh_version_is_not_taken_and_an_unchanged_app_is_never_asked():
    assert check_pr.check_versions(["cain/run.sh"], state(), state(cain=("0.4.6", "0.4.5"))) == []
    assert check_pr.check_versions([], state(), state()) == []
    assert check_pr.changelog_versions(log("0.4.6", "0.4.5")) == {(0, 4, 6), (0, 4, 5)}
    assert check_pr.changelog_versions(None) == set()


def test_a_taken_version_is_found_under_a_variant_heading():
    # main's CHANGELOG writes the heading with a leading v and stray spaces: it is the same version.
    variant = "# Changelog\n\n##   v0.4.6  \n\n- a change\n\n## 0.4.5\n\n- a change\n"
    base = {"harness": state()["harness"], "cain": (cfg("0.4.5"), variant)}
    problems = check_pr.check_versions(["cain/run.sh"], base, state(cain=("0.4.6", "0.4.5")))
    assert problems == ["cain 0.4.6 is taken: main's cain/CHANGELOG.md already has it. Step the version again."]
    assert check_pr.changelog_versions(variant) == {(0, 4, 6), (0, 4, 5)}
    assert check_pr.changelog_versions("## V1.2.3\n## 1.2.30\n## notes\n") == {(1, 2, 3), (1, 2, 30)}


# -- versions fail closed ------------------------------------------------------------

@pytest.mark.parametrize("text, why", [
    ('name: X\nversion: "0.4.5"\nversion: "0.4.6"\n', "duplicate key"),
    ('name: X\nversion: "0.4.5\n', "doesn't parse"),
    ("name: X\nslug: x\n", "has no version"),
    ("name: X\nversion: 0.4\n", "must be a string"),
    ('name: X\nversion: "0.4.5-beta"\n', "must be a string"),
    ('name: X\nversion: "v0.4.5"\n', "must be a string"),
    ('options:\n  version: "0.4.5"\n', "has no version"),
    ("- a list\n", "isn't a mapping"),
])
def test_a_bad_version_on_main_is_a_problem_not_a_skip(text, why):
    base = {"harness": state()["harness"], "cain": (text, log("0.4.5"))}
    problems = check_pr.check_versions(["cain/run.sh"], base, state(cain=("0.4.6", "0.4.5")))
    assert len(problems) == 1 and problems[0].startswith("main's cain/config.yaml") and why in problems[0]
    # Even when the App's files didn't change.
    assert len(check_pr.check_versions([], base, state())) == 1


def test_a_bad_version_on_the_branch_is_a_problem():
    head = {"harness": state()["harness"],
            "cain": ('version: "0.4.6"\nversion: "0.4.5"\n', log("0.4.6", "0.4.5"))}
    problems = check_pr.check_versions(["cain/run.sh"], state(), head)
    assert len(problems) == 1 and problems[0].startswith("cain/config.yaml doesn't parse")
    head["cain"] = ("name: X\n", log("0.4.5"))
    assert check_pr.check_versions([], state(), head) == ["cain/config.yaml has no version."]


def test_only_a_new_app_has_no_old_version():
    head = dict(state(), lamp=(cfg("0.1.0"), log("0.1.0")))
    assert check_pr.check_versions(["lamp/config.yaml"], state(), head) == []
    head["lamp"] = (cfg("0.1.0"), None)
    assert check_pr.check_versions(["lamp/config.yaml"], state(), head) == [
        'lamp/CHANGELOG.md should open with "## 0.1.0"; its first section is "missing".']


def test_an_app_removed_on_the_branch_is_a_problem():
    head = dict(state(), cain=(None, None))
    assert check_pr.check_versions(["cain/config.yaml"], state(), head) == [
        "cain/config.yaml is on main but not on this branch."]


# -- repo-root release files ---------------------------------------------------------

def test_repository_yaml_alone_fails():
    assert check_pr.check_versions(["repository.yaml"], state(), state()) == [
        "repository.yaml changed, which ships from main, so at least one App goes one version "
        "step up with a CHANGELOG section."]


def test_repository_yaml_with_an_app_bumped_passes():
    head = state(cain=("0.4.6", "0.4.5"))
    assert check_pr.check_versions(["repository.yaml"], state(), head) == []
    head = state(cain=("0.4.7", "0.4.5"))
    assert len(check_pr.check_versions(["repository.yaml"], state(), head)) == 1


# -- what ships: tests/ and tools/ can't reach an App's image -----------------------------

def _dockerfile_instructions(text):
    joined = re.sub(r"\\\n", " ", text)
    for line in joined.splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            yield line.split(None, 1)[0].upper(), (line.split(None, 1) + [""])[1]


@pytest.mark.parametrize("app", check_pr.APPS)
def test_tests_and_tools_never_reach_the_image(app):
    """The build context is the App's folder. check_pr.NOT_SHIPPED holds only if the
    Dockerfile copies named folders other than tests/ and tools/, with nothing that
    could pull in the whole context."""
    folder = ROOT / app
    assert check_pr.NOT_SHIPPED == ("tests/", "tools/")
    for op, args in _dockerfile_instructions((folder / "Dockerfile").read_text(encoding="utf-8")):
        assert "--mount" not in args, f"{app}: RUN --mount can read the whole build context"
        if op not in ("COPY", "ADD"):
            continue
        parts = [p for p in args.split() if not p.startswith("--")]
        if any(p.startswith("--from") for p in args.split()):
            continue
        for src in parts[:-1]:
            src = src.strip('"[],')
            top = src.lstrip("./").split("/")[0]
            assert top and not any(c in src for c in "*?["), f"{app}: {op} {src} copies too much"
            assert f"{top}/" not in check_pr.NOT_SHIPPED, f"{app}: {op} {src} ships {top}/"
            assert (folder / src).exists(), f"{app}: {op} {src} isn't in the App's folder"
    ignore = folder / ".dockerignore"
    if ignore.exists():
        lines = {ln.strip().strip("/") for ln in ignore.read_text(encoding="utf-8").splitlines()}
        for d in check_pr.NOT_SHIPPED:
            assert d.strip("/") not in {ln.lstrip("!") for ln in lines if ln.startswith("!")}


# -- the required checks keep reporting -------------------------------------------------

def _workflows():
    return {p: (ROOT / p).read_text(encoding="utf-8") for p in check_pr.REQUIRED_JOBS}


def test_this_repos_workflows_pass():
    assert check_pr.check_workflows(_workflows()) == []


def test_a_path_filter_on_a_required_check_fails():
    w = _workflows()
    w[".github/workflows/tests.yml"] = w[".github/workflows/tests.yml"].replace(
        "  pull_request:\n", "  pull_request:\n    paths: ['harness/**']\n")
    assert check_pr.check_workflows(w) == [
        ".github/workflows/tests.yml filters its trigger (pull_request.paths); the required "
        "checks must run on every pull request."]
    w = _workflows()
    w[".github/workflows/pr.yml"] = w[".github/workflows/pr.yml"].replace(
        "    types: [opened", "    branches: [main]\n    types: [opened")
    assert len(check_pr.check_workflows(w)) == 1


def test_renaming_or_skipping_a_required_job_fails():
    w = _workflows()
    w[".github/workflows/tests.yml"] = w[".github/workflows/tests.yml"].replace("  bun:\n", "  bunx:\n")
    assert check_pr.check_workflows(w) == [
        ".github/workflows/tests.yml has no bun job; it's a required check, keep its name."]
    w = _workflows()
    w[".github/workflows/tests.yml"] = w[".github/workflows/tests.yml"].replace(
        "  pytest:\n    runs-on", "  pytest:\n    name: py\n    runs-on")
    assert "renamed" in check_pr.check_workflows(w)[0]
    w = _workflows()
    w[".github/workflows/pr.yml"] = w[".github/workflows/pr.yml"].replace(
        "  pr:\n    runs-on", "  pr:\n    if: false\n    runs-on")
    assert check_pr.check_workflows(w) == [
        ".github/workflows/pr.yml: job pr has `if`; a required check must always run and report."]


def test_another_workflow_cant_borrow_a_required_name():
    w = dict(_workflows(), **{".github/workflows/x.yml": "on: push\njobs:\n  fake:\n    name: pytest\n"
                                                           "    runs-on: ubuntu-latest\n"})
    assert check_pr.check_workflows(w) == [
        ".github/workflows/x.yml: job fake reports as 'pytest', the name of a required check "
        "from another workflow."]


def test_the_windows_job_the_ship_card_reads_keeps_its_name_and_always_runs():
    tests = ".github/workflows/tests.yml"
    w = _workflows()
    assert "  pcjobs-windows:\n" in w[tests]                     # this branch's workflow has it
    # Renamed, skipped or allowed to fail: each fails, as for a required check.
    w[tests] = w[tests].replace("  pcjobs-windows:\n    runs-on", "  pcjobs-windows:\n    name: windows\n    runs-on")
    assert check_pr.check_workflows(w) == [
        f"{tests}: job pcjobs-windows is renamed to 'windows'; the Ship card reads it by its name, keep it."]
    for key in ("if: false", "continue-on-error: true"):
        w = _workflows()
        w[tests] = w[tests].replace("  pcjobs-windows:\n    runs-on", f"  pcjobs-windows:\n    {key}\n    runs-on")
        assert check_pr.check_workflows(w) == [
            f"{tests}: job pcjobs-windows has `{key.split(':')[0]}`; the Ship card reads it, so it must always run and report."]
    w = _workflows()
    step = "      - name: bun test cain/tests/pcjobs.test.ts, in two shards at once\n"
    assert w[tests].count(step) == 1
    w[tests] = w[tests].replace(step, step + "        continue-on-error: true\n")
    assert check_pr.check_workflows(w) == [f"{tests}: job pcjobs-windows step 3 has `continue-on-error`."]


def test_the_windows_job_may_go_but_nothing_else_may_report_under_its_name():
    tests = ".github/workflows/tests.yml"
    w = _workflows()
    start = w[tests].index("  # The PC job worker runs")
    end = w[tests].index("  # The security watch's checks")
    w[tests] = w[tests][:start] + w[tests][end:]
    assert "pcjobs-windows" not in w[tests]
    assert check_pr.check_workflows(w) == []                      # removed: the card no longer waits on it
    # Another job of tests.yml, or another workflow, can't post a run under its name.
    w = _workflows()
    w[tests] = w[tests].replace("  pcjobs-windows:\n    runs-on", "  win:\n    name: pcjobs-windows\n    runs-on")
    assert check_pr.check_workflows(w) == [
        f"{tests}: job win reports as 'pcjobs-windows', the name of a check the Ship card reads; "
        "only tests.yml's own job of that name may."]
    w = dict(_workflows(), **{".github/workflows/x.yml": "on: push\njobs:\n  pcjobs-windows:\n"
                                                           "    runs-on: windows-latest\n"})
    assert check_pr.check_workflows(w) == [
        ".github/workflows/x.yml: job pcjobs-windows reports as 'pcjobs-windows', the name of a check "
        "the Ship card reads; only tests.yml's own job of that name may."]
    # A trigger filter on tests.yml was already a failure (pytest and bun are there too).
    w = _workflows()
    w[tests] = w[tests].replace("  pull_request:\n", "  pull_request:\n    paths: ['cain/**']\n")
    assert len(check_pr.check_workflows(w)) == 1


def test_a_missing_required_workflow_fails():
    w = dict(_workflows(), **{".github/workflows/pr.yml": None})
    assert check_pr.check_workflows(w) == [".github/workflows/pr.yml is gone; it runs the "
                                           "required check(s) pr."]


# -- a newer push ends the older push's jobs, never the Windows job or the secret scan --

GROUP = "tests-%s-${{ github.run_attempt == 1 && github.event.pull_request.number || github.run_id }}"
TESTS = ".github/workflows/tests.yml"


def test_every_tests_job_but_two_ends_its_own_older_run():
    doc = check_pr.load_yaml(_workflows()[TESTS])
    assert "concurrency" not in doc
    assert {j for j, job in doc["jobs"].items() if "concurrency" not in job} == {"pcjobs-windows", "secrets"}
    for name, job in doc["jobs"].items():
        if "concurrency" in job:
            assert job["concurrency"] == {"group": GROUP % name, "cancel-in-progress": True}
            assert "needs" not in job            # a job waiting on an ended one would be skipped, not run
    # No other workflow uses these groups, and the pr check has none.
    for p in (ROOT / ".github/workflows").glob("*.yml"):
        assert p.name == "tests.yml" or "concurrency" not in check_pr.load_yaml(p.read_text(encoding="utf-8"))
        assert p.name == "tests.yml" or "group: " not in p.read_text(encoding="utf-8")


def _ended(starts):
    """Which (run, job) pairs end when the runs start in this order, none finished yet. A start is
    (run id, attempt, pull request or None); GROUP as GitHub works it out: `a && b || c` gives b's
    value when a holds and b is set, else c's."""
    jobs = check_pr.load_yaml(_workflows()[TESTS])["jobs"]
    holds, ended = {}, set()
    for run, attempt, pr in starts:
        for name, job in jobs.items():
            if "concurrency" not in job:
                continue
            assert job["concurrency"]["group"] == GROUP % name
            key = (name, pr if attempt == 1 and pr else run)
            if key in holds:
                ended.add((holds[key], name))
            holds[key] = (run, attempt)
    return ended


def test_what_a_new_run_ends():
    a, b, again = (9001, 1, 7), (9002, 1, 7), (9003, 1, 7)
    gone = _ended([a, b])
    assert {r for r, _ in gone} == {(9001, 1)}
    assert {n for _, n in gone} == {"pytest", "bun", "image", "image-arm64", "keeper-image",
                                    "keeper-image-arm64", "harness-image-arm64", "audit"}
    # Back to the first commit (A, B, A): its new run stands; neither of the others does.
    assert {r for r, _ in _ended([a, b, again])} == {(9001, 1), (9002, 1)}
    # Two pull requests (from one branch too), a re-run of an older push, the weekly run, manual runs: none ended.
    for others in ([(9002, 1, 8)], [(9001, 2, 7)], [(9004, 1, None), (9005, 1, None)]):
        assert _ended([b if others[0][1] == 2 else a, *others]) == set()


def test_a_group_that_could_end_the_windows_job_or_the_secret_scan_fails():
    for off in ("true", "false"):
        block = f"concurrency:\n  group: x\n  cancel-in-progress: {off}\n"
        w = _workflows()
        w[TESTS] = w[TESTS].replace("\njobs:\n", f"\n{block}\njobs:\n")
        assert check_pr.check_workflows(w) == [
            f"{TESTS} has `concurrency` on the whole workflow; a newer push would end pcjobs-windows "
            "and secrets, which must always finish."]
    for job in ("pcjobs-windows", "secrets"):
        w = _workflows()
        w[TESTS] = w[TESTS].replace(f"\n  {job}:\n", f"\n  {job}:\n    concurrency: x\n")
        assert check_pr.check_workflows(w) == [f"{TESTS}: job {job} has `concurrency`; it must always finish."]


# -- the description, live ---------------------------------------------------------------

class _Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_the_description_is_read_live_from_the_api():
    seen = {}

    def opener(req, timeout):
        seen["url"], seen["auth"] = req.full_url, req.get_header("Authorization")
        return _Resp(json.dumps({"body": "## What changed\n\nnow\n"}).encode())

    assert check_pr.fetch_body("o/r", 2, "t0k", opener=opener) == "## What changed\n\nnow\n"
    assert seen == {"url": "https://api.github.com/repos/o/r/pulls/2", "auth": "Bearer t0k"}
    assert check_pr.fetch_body("o/r", 2, "t", opener=lambda req, timeout: _Resp(b'{"body": null}')) == ""


# -- end to end, on a real git history ------------------------------------------------

def _git(repo, *args):
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout


def _write(repo, files):
    for path, text in files.items():
        (repo / path).parent.mkdir(parents=True, exist_ok=True)
        (repo / path).write_text(text, encoding="utf-8", newline="\n")


@pytest.fixture
def repo(tmp_path, monkeypatch):
    repo = tmp_path / "r"
    repo.mkdir()
    _git(repo, "init", "-q", "-b", "main")
    _git(repo, "config", "user.email", "t@example.com")
    _git(repo, "config", "user.name", "t")
    files = dict(_workflows())
    for app, v in (("harness", "0.19.13"), ("cain", "0.4.5")):
        files[f"{app}/config.yaml"] = cfg(v)
        files[f"{app}/CHANGELOG.md"] = log(v)
    files["cain/run.sh"] = "echo hi\n"
    _write(repo, files)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "base")
    _git(repo, "checkout", "-q", "-b", "pr")
    monkeypatch.chdir(repo)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    return repo


def _commit(repo, files=None, moves=()):
    _write(repo, files or {})
    for a, b in moves:
        (repo / b).parent.mkdir(parents=True, exist_ok=True)
        _git(repo, "mv", a, b)
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "change")


def marked(body, *markers):
    return body + "\n" + "\n".join(markers) + "\n"


def test_end_to_end_on_git(repo, tmp_path, capsys):
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"),
                   "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    body = tmp_path / "body.md"
    body.write_text(marked(GOOD_BODY, check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0
    assert capsys.readouterr().out.startswith("ok:")
    body.write_text(marked(GOOD_BODY, check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))).replace("## Not verified", "## Unverified"))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 1
    assert '"## Not verified"' in capsys.readouterr().out


# -- the branch's own commits ----------------------------------------------------------

def _pile(repo, branch, n):
    """n empty commits on top of a branch, in one go."""
    when = _git(repo, "log", "-1", "--format=%ct", branch).strip()        # git's walk goes by the dates
    commit = f"commit refs/heads/{branch}\ncommitter t <t@example.com> {when} +0000\ndata 1\nx\n"
    subprocess.run(["git", "fast-import", "--quiet"], cwd=repo, check=True,
                   input=(commit + f"from refs/heads/{branch}^0\n\n" + (commit + "\n") * (n - 1)).encode())


def _judged(capsys):
    code = check_pr.main(["--base", "main", "--head", "pr"])
    return code, capsys.readouterr().out


def test_over_80_commits_is_refused_and_mains_own_are_not_counted(repo, capsys):
    _pile(repo, "pr", check_pr.MAX_COMMITS)
    assert _judged(capsys)[0] == 0
    _pile(repo, "pr", 1)
    code, out = _judged(capsys)
    assert code == 1 and "brings 81 commits that aren't in main, over the 80 allowed" in out and out.count("\n") == 1
    _git(repo, "checkout", "-q", "-B", "pr", "main")
    _commit(repo, {"README.md": "mine\n"})
    _pile(repo, "main", 90)
    _git(repo, "merge", "-q", "-m", "main", "main")
    assert _judged(capsys)[1].startswith("ok:")


def test_a_branch_that_doesnt_start_from_main_is_refused(repo, capsys):
    _git(repo, "checkout", "-q", "--orphan", "other")
    _commit(repo, {"README.md": "from elsewhere\n"})
    _git(repo, "checkout", "-q", "pr")
    _git(repo, "merge", "-q", "--allow-unrelated-histories", "-m", "both", "other")
    code, out = _judged(capsys)
    assert code == 1 and "a first commit of its own" in out and out.count("\n") == 1
    _git(repo, "checkout", "-q", "-B", "pr", "other")               # and with nothing of main's in it
    code, out = _judged(capsys)
    assert code == 1 and "a first commit of its own" in out and check_pr.STALE in out


def test_a_shallow_copy_is_refused_and_the_workflow_takes_all_of_main(repo, tmp_path, monkeypatch, capsys):
    import yaml
    _commit(repo, {"README.md": "mine\n"})
    _git(tmp_path, "clone", "-q", "--depth", "1", "--no-single-branch", repo.as_uri(), "thin")
    monkeypatch.chdir(tmp_path / "thin")
    assert check_pr.main(["--base", "origin/main", "--head", "origin/pr"]) == 1
    assert "This copy of the repository is shallow" in capsys.readouterr().out
    _git(tmp_path / "thin", "fetch", "-q", "--unshallow", "origin")
    assert check_pr.main(["--base", "origin/main", "--head", "origin/pr"]) == 0
    steps = yaml.safe_load((ROOT / ".github/workflows/pr.yml").read_text(encoding="utf-8"))["jobs"]["pr"]["steps"]
    assert [s["with"]["fetch-depth"] for s in steps if "actions/checkout@" in s.get("uses", "")] == [0]


# -- the round: the description matches the newest CHANGELOG section ----------------

def test_the_marker_is_the_newest_sections_hash():
    text = "# Changelog\n\n## 0.4.6\n\n- one   \r\n- two\n\n## 0.4.5\n\n- old\n"
    assert check_pr.changelog_section(text) == "## 0.4.6\n\n- one\n- two"
    m = check_pr.round_marker("Cain", "0.4.6", text)
    assert re.fullmatch(r"Changelog: Cain 0\.4\.6 [0-9a-f]{12}", m)
    # Line ends and trailing spaces don't matter; another bullet does.
    assert check_pr.round_marker("Cain", "0.4.6", text.replace("\r\n", "\n").replace("one   ", "one")) == m
    assert check_pr.round_marker("Cain", "0.4.6", text.replace("- two", "- two\n- three")) != m
    assert check_pr.round_marker("Cain", "0.4.6", None) is None


def test_only_bumped_apps_need_a_marker():
    base = state()
    head = {**state(cain=("0.4.6", "0.4.5"))}
    marks = check_pr.expected_markers(base, head)
    assert marks == [check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))]
    assert check_pr.expected_markers(base, state()) == []


def test_a_description_from_an_earlier_round_fails_and_says_what_to_add():
    earlier = check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))
    now_log = "# Changelog\n\n## 0.4.6\n\n- a change\n- a fix from the next round\n\n## 0.4.5\n\n- a change\n"
    now = check_pr.round_marker("Cain", "0.4.6", now_log)
    assert earlier != now
    problems = check_pr.check_round(marked(GOOD_BODY, earlier), [now])
    assert len(problems) == 1 and f'add the line "{now}"' in problems[0]
    assert check_pr.check_round(marked(GOOD_BODY, now), [now]) == []
    # The marker counts only as a line of its own, not inside other text.
    assert check_pr.check_round(GOOD_BODY + f"\nsee {now} here\n", [now]) != []


def test_a_stale_description_fails_on_git(repo, tmp_path, capsys):
    first = log("0.4.6", "0.4.5")
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": first})
    body = tmp_path / "body.md"
    body.write_text(marked(GOOD_BODY, check_pr.round_marker("Cain", "0.4.6", first)))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0
    capsys.readouterr()
    # The next round adds to the CHANGELOG; the description wasn't refreshed.
    second = first.replace("## 0.4.6\n\n- a change\n", "## 0.4.6\n\n- a change\n- the next round's fix\n")
    _commit(repo, {"cain/CHANGELOG.md": second})
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 1
    out = capsys.readouterr().out
    assert "isn't for this round" in out and check_pr.round_marker("Cain", "0.4.6", second) in out
    body.write_text(marked(GOOD_BODY, check_pr.round_marker("Cain", "0.4.6", second)))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0


def test_a_rename_into_tests_counts_on_git(repo, capsys):
    _commit(repo, moves=[("cain/run.sh", "cain/tests/run.sh")])
    assert check_pr.changed_files("main", "pr") == ["cain/run.sh", "cain/tests/run.sh"]
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 1
    assert "cain changed, so its version goes one step up" in capsys.readouterr().out


def test_a_stale_branch_fails_until_updated(repo, capsys):
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"),
                   "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    _git(repo, "checkout", "-q", "main")
    _commit(repo, {"harness/notes.md": "main moved\n"})
    _git(repo, "checkout", "-q", "pr")
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 1
    assert capsys.readouterr().out.strip() == check_pr.STALE
    _git(repo, "merge", "-q", "--no-edit", "main")
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 0


def test_main_with_a_duplicate_version_fails_closed_on_git(repo, capsys):
    _git(repo, "checkout", "-q", "main")
    _commit(repo, {"harness/config.yaml": cfg("0.19.13") + 'version: "9.9.9"\n'})
    _git(repo, "checkout", "-q", "pr")
    _git(repo, "merge", "-q", "--no-edit", "main")
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 1
    assert "main's harness/config.yaml doesn't parse" in capsys.readouterr().out


def test_the_head_must_be_the_one_the_run_is_for(repo, capsys):
    head = _git(repo, "rev-parse", "pr").strip()
    assert check_pr.main(["--base", "main", "--head", "pr", "--expect-head", head]) == 0
    capsys.readouterr()
    assert check_pr.main(["--base", "main", "--head", "pr", "--expect-head", "0" * 40]) == 1
    assert "not 000000000000" in capsys.readouterr().out


def test_ci_reads_the_live_body_not_the_event(repo, monkeypatch, capsys):
    monkeypatch.setenv("GITHUB_TOKEN", "t")
    calls = []

    def live(repo_name, number, token):
        calls.append((repo_name, number))
        return live.body

    monkeypatch.setattr(check_pr, "fetch_body", live)
    live.body = GOOD_BODY.replace("## Not verified", "## Unverified")
    assert check_pr.main(["--base", "main", "--head", "pr", "--pr", "2", "--repo", "o/r"]) == 1
    assert '"## Not verified"' in capsys.readouterr().out
    live.body = GOOD_BODY  # the description was fixed; a re-run sees it
    assert check_pr.main(["--base", "main", "--head", "pr", "--pr", "2", "--repo", "o/r"]) == 0
    assert calls == [("o/r", 2), ("o/r", 2)]


def test_ci_fails_closed_when_the_body_cant_be_read(repo, monkeypatch, capsys):
    monkeypatch.setenv("GITHUB_TOKEN", "t")

    def down(*a):
        raise OSError("no network")

    monkeypatch.setattr(check_pr, "fetch_body", down)
    assert check_pr.main(["--base", "main", "--head", "pr", "--pr", "2", "--repo", "o/r"]) == 1
    assert "Couldn't read the description" in capsys.readouterr().out
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 1


# -- the PC worker's guard: policy version, pinned timeouts and the guard-surface lines agree --

def _hook(policy, timeout=40):
    return f'// the hook\nexport const POLICY_VERSION = "{policy}";\nexport const HOOK_TIMEOUT_S = {timeout};\n'


def _settings(*timeouts):
    return json.dumps({"hooks": {"PreToolUse": [{"matcher": "x", "hooks": [{"type": "command", "command": "c", "timeout": t}]} for t in timeouts]}})


def _guard_body(head, policy):
    lines = [f"Hook policy version: {policy}"]
    for f in check_pr.GUARD_FILES:
        if head.get(f) is not None:
            lines.append(f"- {f} sha256 {hashlib.sha256(head[f].encode()).hexdigest()[:16]}")
    return GOOD_BODY + "\n" + "\n".join(lines) + "\n"


def test_the_guard_check_applies_only_when_the_guard_changes():
    head = {check_pr.GUARD_HOOK: _hook(18), check_pr.GUARD_SETTINGS: _settings(30)}
    assert check_pr.check_guard(["cain/run.sh"], {}, head, GOOD_BODY) == []


def test_a_consistent_guard_passes_and_each_inconsistency_is_named():
    hook, settings, psl = check_pr.GUARD_FILES
    head = {hook: _hook(19), settings: _settings(40, 40), psl: "com\n"}
    base = {hook: _hook(18), settings: _settings(40, 40), psl: "com\n"}
    assert check_pr.check_guard([hook], base, head, _guard_body(head, 19)) == []
    # The policy version left at main's (a rebase over a pull request that touched the guard).
    same = {**head, hook: _hook(18)}
    assert any("must step above main's 18" in p for p in check_pr.check_guard([hook], base, same, _guard_body(same, 18)))
    # A pinned timeout that isn't the hook's.
    off = {**head, settings: _settings(40, 30)}
    assert any("every hook timeout must be the hook's HOOK_TIMEOUT_S (40)" in p for p in check_pr.check_guard([settings], base, off, _guard_body(off, 19)))
    # The description's policy line, and a guard-surface line from an earlier head.
    assert any('"Hook policy version: 19"' in p for p in check_pr.check_guard([hook], base, head, _guard_body(head, 18)))
    stale = _guard_body({**head, hook: _hook(19) + "// earlier\n"}, 19)
    problems = check_pr.check_guard([hook], base, head, stale)
    assert len(problems) == 1 and "guard-surface section is stale" in problems[0]
    # No base hook (main before the worker landed): any version.
    assert check_pr.check_guard([hook], {}, head, _guard_body(head, 19)) == []
    # A hook without the two plain lines.
    assert any("must define POLICY_VERSION" in p for p in check_pr.check_guard([hook], base, {**head, hook: "nothing\n"}, GOOD_BODY))


def test_the_guard_check_on_git(repo, tmp_path, capsys):
    hook, settings, psl = check_pr.GUARD_FILES
    _commit(repo, {hook: _hook(19), settings: _settings(40), psl: "com\n", "cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    body = tmp_path / "body.md"
    head = {hook: _hook(19), settings: _settings(40), psl: "com\n"}
    body.write_text(marked(_guard_body(head, 19), check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0
    capsys.readouterr()
    _commit(repo, {settings: _settings(30)})
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 1
    out = capsys.readouterr().out
    assert "every hook timeout" in out and "guard-surface section is stale" in out


def test_the_secret_scan_is_required_to_stay_and_always_report():
    """secrets (Cain 0.13.0, second round): a required job like pytest and bun."""
    tests = ".github/workflows/tests.yml"
    assert "secrets" in check_pr.REQUIRED_JOBS[tests]
    assert check_pr.check_workflows(_workflows()) == []
    w = _workflows()
    w[tests] = w[tests].replace("  secrets:\n    runs-on", "  scan:\n    runs-on")
    assert f"{tests} has no secrets job; it's a required check, keep its name." in check_pr.check_workflows(w)
    w = _workflows()
    w[tests] = w[tests].replace("  secrets:\n    runs-on: ubuntu-latest\n", "  secrets:\n    runs-on: ubuntu-latest\n    continue-on-error: true\n")
    assert any("job secrets has `continue-on-error`" in p for p in check_pr.check_workflows(w))
    w = _workflows()
    w[tests] = w[tests].replace("      - name: Scan\n", "      - name: Scan\n        if: github.event_name == 'pull_request'\n")
    assert any("job secrets step" in p and "`if`" in p for p in check_pr.check_workflows(w))


# -- change notes and the stamp (RELEASING.md "Change notes") ---------------------------

NOTE = "bump: patch\n- Something he will notice.\n"
VECTORS = json.loads((ROOT / "tests" / "fixtures" / "stamp-vectors.json").read_text(encoding="utf-8"))


def test_a_note_is_a_bump_line_then_text():
    assert check_pr.parse_note(NOTE) == ("patch", "- Something he will notice.")
    assert check_pr.parse_note("bump: major\n\n- One.\n\n- Two.\n\n") == ("major", "- One.\n\n- Two.")
    assert check_pr.parse_note("bump: minor\n" + "x" * 1488) == ("minor", "x" * 1488)   # 1,500 in all
    for text, why in (("bump: minor\n" + "x" * 1489, "over 1500"), ("- x\n", "must start"),
                      ("bump: huge\n- x\n", "must start"), ("bump: patch\n \n", "no text"),
                      ("bump: patch\n- a \u2014 b\n", "em dash"), ("bump: patch\r\n- x\r\n", "Windows"),
                      ("bump: patch\n# 9.9.9\n", "heading")):
        with pytest.raises(check_pr.NoteError, match=why):
            check_pr.parse_note(text)


@pytest.mark.parametrize("vector", VECTORS["vectors"], ids=lambda v: v["name"])
def test_the_stamp_gives_the_golden_vectors(vector):
    files = {path: text.encode("utf-8") for path, text in {**VECTORS["base"], **vector["files"]}.items()
             if text is not None}
    if vector.get("refused"):
        with pytest.raises(check_pr.StampError):
            check_pr.stamp(files, files.get)
    else:
        want = {path: None if text is None else text.encode("utf-8") for path, text in vector["stamp"].items()}
        assert check_pr.stamp(files, files.get) == want


@pytest.mark.parametrize("app", ["harness", "cain", "keeper"])
def test_every_apps_own_files_stamp(app):
    # The stamp never edits a Dockerfile: an App stamps only once its Dockerfile has no version label.
    files = {f"{app}/{f}": (ROOT / app / f).read_bytes().replace(b"\r\n", b"\n")
             for f in ("config.yaml", "Dockerfile", "CHANGELOG.md")}
    files[f"changes/{app}/x.md"] = NOTE.encode()
    if b"io.hass.version" in files[f"{app}/Dockerfile"]:
        with pytest.raises(check_pr.StampError, match="carries its own version label: change notes need the build"):
            check_pr.stamp(files, files.get)
    else:
        assert sorted(check_pr.stamp(files, files.get)) == [f"{app}/CHANGELOG.md", f"{app}/config.yaml", f"changes/{app}/x.md"]


def test_the_vectors_cover_both_outcomes_and_a_stamp_message_reads_back():
    assert sum(1 for v in VECTORS["vectors"] if v.get("refused")) >= 10
    assert sum(1 for v in VECTORS["vectors"] if "stamp" in v) >= 5
    message = check_pr.stamp_message("a" * 40, "b" * 40)
    assert message == f"Stamp versions from change notes\n\nReviewed-head: {'a' * 40}\nMain: {'b' * 40}\n"
    assert check_pr.stamp_trailers(message.encode()) == ("a" * 40, "b" * 40)
    for other in (message + "more\n", message.replace("Main", "main"), "x\n" + message, message[:-2] + "\n"):
        assert check_pr.stamp_trailers(other.encode()) is None
    assert check_pr.stamp_trailers(b"caf\xe9\n") is None


def _notes(changed, new, old=None, on_main=()):
    old = {"cain/config.yaml": cfg("0.4.5").encode(), "cain/CHANGELOG.md": log("0.4.5").encode(), **(old or {})}
    new = {k: v.encode() if isinstance(v, str) else v for k, v in {**old, **new}.items()}
    return check_pr.check_notes(changed, {"harness", "cain"}, old.get, new.get, set(on_main))


def test_an_app_that_changed_needs_exactly_one_new_note():
    note = "changes/cain/fix.md"
    assert _notes(["cain/run.sh", note], {note: NOTE}) == []
    assert _notes([note], {note: NOTE}) == []                                # a drill release: a note alone
    assert _notes(["cain/tests/x.ts", "RELEASING.md"], {}) == []             # nothing shipped: no note
    assert _notes(["cain/run.sh"], {}) == ["cain changed, so it needs one change note, changes/cain/<branch-slug>.md."]
    two = _notes(["cain/run.sh", note, "changes/cain/more.md"], {note: NOTE, "changes/cain/more.md": NOTE})
    assert two == ["cain has 2 new change notes; a pull request adds exactly one for an App."]
    # A note for one App doesn't cover another.
    assert len(_notes(["cain/run.sh", "harness/run.sh", note], {note: NOTE})) == 1
    assert _notes(["repository.yaml"], {}) == ["repository.yaml changed, which ships from main, so it needs a change note."]
    assert _notes(["repository.yaml", note], {note: NOTE}) == []


def test_a_note_is_new_well_named_and_parses():
    note = "changes/cain/fix.md"
    assert "is on main" in _notes([note], {note: NOTE}, on_main=[note])[0]              # the name is taken
    assert "is on main" in _notes([note], {note: NOTE + "- more\n"}, old={note: NOTE.encode()})[0]   # edited
    assert "is on main" in _notes([note], {note: None}, old={note: NOTE.encode()})[0]   # deleted
    for path in ("changes/lamp/fix.md", "changes/cain/Fix.md", "changes/fix.md", "changes/cain/a/fix.md"):
        assert "isn't a change note" in _notes([path], {path: NOTE})[0]
    assert _notes([note], {note: "bump: big\n- x\n"})[0].startswith(f"{note} must start with the line")
    assert _notes([note], {note: b"bump: patch\n\xff\n"}) == [f"{note} isn't UTF-8."]


def test_a_noted_change_leaves_the_version_and_the_changelog_alone():
    note = "changes/cain/fix.md"
    # Other lines of config.yaml, and the whole Dockerfile, are the change's own.
    assert _notes(["cain/config.yaml", "cain/Dockerfile", note], {
        note: NOTE, "cain/config.yaml": cfg("0.4.5") + "boot: auto\n", "cain/Dockerfile": "FROM x\n"}) == []
    for path, text in (("cain/config.yaml", cfg("0.4.6")), ("cain/CHANGELOG.md", log("0.4.6", "0.4.5"))):
        problems = _notes([path, note], {note: NOTE, path: text})
        assert len(problems) == 1 and problems[0].startswith(path) and "must stay as main has it" in problems[0]


def test_a_noted_change_cant_move_the_real_version_behind_an_unchanged_line():
    # main's real version is the quoted key; its "version:" line is only text inside the name.
    hidden = "name: 'x\nversion: \"0.4.5\"\n'\n\"version\": \"0.4.4\"\n"
    note = "changes/cain/fix.md"
    problems = _notes(["cain/config.yaml", note], {note: NOTE, "cain/config.yaml": cfg("0.4.5")},
                      old={"cain/config.yaml": hidden.encode()})
    assert len(problems) == 1 and "cain/config.yaml's version must stay" in problems[0]


def test_todays_form_is_untouched_while_the_switch_is_off(repo, tmp_path, monkeypatch, capsys):
    # A commit message that isn't UTF-8 passed on main, so it passes here; and nothing of the
    # note form runs for a head that doesn't touch changes/.
    def boom(*a):
        raise AssertionError("the note form ran")

    for name in ("merge_base", "entries", "note_form", "check_candidate"):
        monkeypatch.setattr(check_pr, name, boom)
    _write(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    (tmp_path / "msg").write_bytes(b"caf\xe9\n")
    _git(repo, "add", "-A")
    _git(repo, "-c", "i18n.commitEncoding=ISO-8859-1", "commit", "-q", "-F", str(tmp_path / "msg"))
    assert b"\n\ncaf\xe9\n" in subprocess.run(["git", "cat-file", "commit", "pr"], cwd=repo, capture_output=True).stdout
    body = tmp_path / "body.md"
    body.write_text(marked(GOOD_BODY, check_pr.round_marker("Cain", "0.4.6", log("0.4.6", "0.4.5"))))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0


def test_the_stamp_check_keeps_paths_apart_that_differ_only_in_a_line_end(repo):
    def run(*args, data=None):
        return subprocess.run(["git", *args], cwd=repo, input=data, capture_output=True, check=True).stdout.strip()

    one, two = (run("hash-object", "-w", "--stdin", data=d) for d in (b"one\n", b"two\n"))

    def commit(cr):
        rows = b"".join(b"100644 blob " + sha + b"\t" + name + b"\0" for sha, name in ((cr, b"a\r"), (one, b"a\n")))
        return run("commit-tree", run("mktree", "-z", data=rows).decode(), "-m", "x").decode()

    parent, cand = commit(one), commit(two)
    assert set(check_pr.entries(parent)) == {"a\r", "a\n"}
    assert check_pr.check_stamp(parent, parent) == []
    assert check_pr.check_stamp(parent, cand) == ["a\r isn't what the stamp gives: a stamp commit holds the stamp and nothing else."]


def _note_pr(repo, files=None):
    _commit(repo, {"cain/run.sh": "echo hello\n", "changes/cain/hello.md": NOTE, **(files or {})})


def _stamp_commit(repo, reviewed, extra=None):
    """What the link does at the head of the lane: one stamp commit on the checked-out head."""
    main = _git(repo, "rev-parse", "main").strip()
    for path, data in check_pr.stamp(check_pr.tree("HEAD"), lambda p: check_pr.blob("HEAD", p)).items():
        (repo / path).unlink() if data is None else (repo / path).write_bytes(data)
    _write(repo, extra or {})
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "--allow-empty", "-m", check_pr.stamp_message(reviewed, main))


def _check(body):
    return check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)])


@pytest.fixture
def body(tmp_path, monkeypatch):
    monkeypatch.setattr(check_pr, "NOTE_FORM_ON", True)
    path = tmp_path / "body.md"
    path.write_text(GOOD_BODY)        # no "Changelog:" line: the note form doesn't ask for one
    return path


def test_while_the_switch_is_off_a_noted_head_and_a_stamp_commit_fail(repo, capsys):
    assert check_pr.NOTE_FORM_ON is False
    _note_pr(repo)
    reviewed = _git(repo, "rev-parse", "pr").strip()
    for _ in range(2):                       # the noted head, then a stamp commit on it
        assert check_pr.main(["--base", "main", "--head", "pr"]) == 1
        assert capsys.readouterr().out.strip() == check_pr.NOT_ON
        _stamp_commit(repo, reviewed)


def test_a_noted_pull_request_passes_and_may_fall_behind_main(repo, body, capsys):
    _note_pr(repo)
    assert _check(body) == 0
    assert "has its change note" in capsys.readouterr().out
    # Another change lands first and takes the next Cain version: this head still passes as it is.
    _git(repo, "checkout", "-q", "main")
    _commit(repo, {"cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": log("0.4.6", "0.4.5"),
                   "cain/other.sh": "x\n"})
    _git(repo, "checkout", "-q", "pr")
    assert _check(body) == 0
    # A note under a name main has by now does not.
    _git(repo, "checkout", "-q", "main")
    _commit(repo, {"changes/cain/hello.md": NOTE})
    _git(repo, "checkout", "-q", "pr")
    assert _check(body) == 1
    assert "changes/cain/hello.md is on main" in capsys.readouterr().out


def test_a_noted_pull_request_cant_also_step_the_version_or_skip_its_note(repo, body, capsys):
    _note_pr(repo, {"cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    assert _check(body) == 1
    out = capsys.readouterr().out
    assert "cain/config.yaml's version must stay" in out and "cain/CHANGELOG.md must stay" in out
    _commit(repo, {"cain/config.yaml": cfg("0.4.5"), "cain/CHANGELOG.md": log("0.4.5"), "harness/x.py": "x\n"})
    assert _check(body) == 1
    assert capsys.readouterr().out.strip() == "harness changed, so it needs one change note, changes/harness/<branch-slug>.md."


def test_an_app_whose_dockerfile_carries_the_version_label_cant_use_notes(repo, body, capsys):
    label = 'FROM x\nLABEL io.hass.version="0.4.5"\n'
    _note_pr(repo, {"cain/Dockerfile": label})
    reason = "cain: this App's Dockerfile carries its own version label: change notes need the build to supply the version first."
    assert _check(body) == 1
    assert capsys.readouterr().out.strip() == "The stamp would fail when this lands: " + reason
    # A stamp commit over it is refused too, and never touches the Dockerfile.
    reviewed = _git(repo, "rev-parse", "pr").strip()
    _git(repo, "commit", "-q", "--allow-empty", "-m", check_pr.stamp_message(reviewed, _git(repo, "rev-parse", "main").strip()))
    assert _check(body) == 1
    assert "The stamp can't be computed: " + reason in capsys.readouterr().out


def test_a_stamped_candidate_passes_only_as_exactly_the_stamp(repo, body, capsys):
    _note_pr(repo)
    reviewed = _git(repo, "rev-parse", "pr").strip()
    _stamp_commit(repo, reviewed)
    assert (repo / "cain/config.yaml").read_text() == cfg("0.4.6")
    assert (repo / "cain/CHANGELOG.md").read_text() == "# Changelog\n\n## 0.4.6\n\n- Something he will notice.\n\n## 0.4.5\n\n- a change\n\n"
    assert not (repo / "changes/cain/hello.md").exists()
    assert _check(body) == 0
    assert "exactly the stamp" in capsys.readouterr().out
    stamped = _git(repo, "rev-parse", "pr").strip()
    # Anything more in the stamp commit, or a stamped byte that differs, fails.
    for extra, path in (({"cain/run.sh": "echo evil\n"}, "cain/run.sh"), ({"new.txt": "x\n"}, "new.txt"),
                        ({"cain/config.yaml": cfg("0.4.7")}, "cain/config.yaml"),
                        ({"cain/CHANGELOG.md": log("0.4.6", "0.4.5")}, "cain/CHANGELOG.md"),
                        ({"changes/cain/hello.md": NOTE}, "changes/cain/hello.md")):
        _git(repo, "reset", "-q", "--hard", reviewed)
        _stamp_commit(repo, reviewed, extra)
        assert _check(body) == 1
        assert capsys.readouterr().out.strip() == f"{path} isn't what the stamp gives: a stamp commit holds the stamp and nothing else."
    # A Reviewed-head that isn't in the candidate's history.
    _git(repo, "reset", "-q", "--hard", reviewed)
    _stamp_commit(repo, "0" * 40)
    assert _check(body) == 1
    assert "Reviewed-head isn't in its own history" in capsys.readouterr().out
    # main moves after the stamp: the candidate is for an earlier main.
    _git(repo, "reset", "-q", "--hard", stamped)
    _git(repo, "checkout", "-q", "main")
    _commit(repo, {"README.md": "main moved\n"})
    _git(repo, "checkout", "-q", "pr")
    assert _check(body) == 1
    assert "stamp commit for an earlier main" in capsys.readouterr().out
    # Caught up the lane's way: the reviewed head merged with main, then one stamp.
    _git(repo, "reset", "-q", "--hard", reviewed)
    _git(repo, "merge", "-q", "--no-edit", "main")
    _stamp_commit(repo, reviewed)
    assert _check(body) == 0


def test_a_candidate_of_todays_form_or_with_nothing_to_stamp(repo, body, capsys):
    # A change that ships nothing: the stamp commit changes no file, and passes.
    _commit(repo, {"RELEASING.md": "words\n"})
    reviewed = _git(repo, "rev-parse", "pr").strip()
    _stamp_commit(repo, reviewed)
    assert _check(body) == 0
    # A shipped change without a note is not the lane's: the candidate fails on the note rule.
    _git(repo, "reset", "-q", "--hard", reviewed)
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": log("0.4.6", "0.4.5")})
    _stamp_commit(repo, reviewed)
    capsys.readouterr()
    assert _check(body) == 1
    assert "cain changed, so it needs one change note" in capsys.readouterr().out


# -- size before build (RELEASING.md "Size before build") -------------------------------

SIZES = json.loads((ROOT / "tests" / "fixtures" / "size-vectors.json").read_text(encoding="utf-8"))
BIG = "".join(f"echo line {i:05d} of a long script\n" for i in range(1000))    # about 33,000
STACKED = GOOD_BODY + "\nStacked on: #7\n"


@pytest.mark.parametrize("vector", SIZES["vectors"], ids=lambda v: v["name"])
def test_the_size_measure_gives_the_golden_vectors(vector):
    if vector.get("refused"):
        with pytest.raises(check_pr.SizeError):
            check_pr.release_size(vector["diff"])
    else:
        assert check_pr.release_size(vector["diff"]) == vector["size"]


def test_the_limit_is_shared_and_a_description_names_one_parent():
    assert SIZES["limit"] == check_pr.SIZE_LIMIT == 40_000
    assert {bool(v.get("refused")) for v in SIZES["vectors"]} == {True, False}
    move = next(v for v in SIZES["vectors"] if v["name"].startswith("a move"))
    paths = {"cain/a.ts", "cain/tests/a.ts", "cain/tests/b.ts", "cain/b.ts"}
    assert check_pr.release_size(move["diff"], paths) == 0 < check_pr.release_size(move["diff"], {"cain/b.ts"}) == move["size"]
    assert check_pr.stacked_on(None) is check_pr.stacked_on("Not Stacked on: #7.\nStacked on: #07\nstacked on: #7\n") is None
    assert check_pr.stacked_on("Text.\r\n  Stacked on: #7  \r\nStacked on: #7\n") == 7
    with pytest.raises(check_pr.SizeError, match="more than one parent"):
        check_pr.stacked_on("Stacked on: #7\nStacked on: #8\n")


def test_a_noted_head_over_the_limit_fails_with_stack_it(repo, body, capsys, monkeypatch):
    _note_pr(repo, {"cain/part1.sh": BIG, "cain/tests/big.test.ts": BIG * 3, "docs/big.md": BIG * 3})
    assert _check(body) == 0                      # tests and documents are not counted
    _commit(repo, {"cain/bun.lock": BIG})         # a lock file is
    assert _check(body) == 1
    out = capsys.readouterr().out
    assert "stack it" in out
    main, head = _git(repo, "rev-parse", "main").strip(), _git(repo, "rev-parse", "pr").strip()
    assert check_pr.check_size(head, main, main, None, 251) == check_pr.check_size(head, main, main, ("r", "m"), None) == []
    assert len(check_pr.check_size(head, main, main, None, 300)) == 1
    monkeypatch.setattr(check_pr, "_diff_paths", lambda part: ("a", "a"))     # not the names git lists
    assert "can't be read" in check_pr.check_size(head, main, main, None, 300)[0]


def test_nothing_hides_a_change_from_the_measure(repo, body, capsys):
    # A shipped module under a rootfs.
    _note_pr(repo, {"cain/rootfs/opt/cain/tests/big.ts": BIG * 2})
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out
    _git(repo, "reset", "-q", "--hard", "main")
    # A line separator and a made-up header in a file.
    _note_pr(repo, {"cain/sep.sh": "# \u2028diff --git a/tests/t.py b/tests/t.py\n" + BIG * 2})
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out
    # An attribute that hides it as binary.
    _commit(repo, {"cain/sep.sh": "x\n", ".gitattributes": "*.sh -diff\n", "cain/big.sh": BIG * 2})
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out
    # A shipped file moved under tests/, with lines added.
    _git(repo, "branch", "-f", "main", "pr")
    _commit(repo, {"changes/cain/move.md": NOTE}, moves=[("cain/big.sh", "cain/tests/big.sh")])
    assert _check(body) == 0
    _commit(repo, {"cain/tests/big.sh": BIG * 2 + BIG.replace("long", "new") + BIG[:16000].replace("long", "late")})
    assert "rename from cain/big.sh" in check_pr.diff_text("main", "pr")
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out


def test_a_stacked_head_is_judged_from_the_parent_commit_it_stands_on(repo, body, capsys, monkeypatch):
    _note_pr(repo, {"cain/part1.sh": BIG})
    _git(repo, "branch", "parent")
    _commit(repo, {"cain/part2.sh": BIG, "changes/cain/part2.md": NOTE})
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "parent" if n == 7 else None)
    assert _check(body) == 1                      # from main: two notes, both pieces
    out = capsys.readouterr().out
    assert "2 new change notes" in out and "stack it" in out
    body.write_text(STACKED)
    assert _check(body) == 0
    # With no note of its own: measured from the parent.
    _git(repo, "rm", "-q", "changes/cain/part2.md")
    _commit(repo)
    assert _check(body) == 0
    _commit(repo, {"cain/part3.sh": BIG})
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out
    _git(repo, "reset", "-q", "--hard", "HEAD~2")
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "pr")
    assert _check(body) == 1 and "names this pull request itself" in capsys.readouterr().out
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "parent")
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body), "--pr", "7"]) == 1
    assert "names this pull request itself" in capsys.readouterr().out
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: None)
    assert _check(body) == 1 and "Stacked on: #7, but" in capsys.readouterr().out
    # Once the parent commit is in main, the head is judged from main.
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "parent")
    _git(repo, "branch", "-f", "main", "parent")
    assert _check(body) == 0


def test_a_stacked_heads_commits_are_counted_from_the_parent_commit_it_stands_on(repo, body, capsys, monkeypatch):
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "parent")
    _note_pr(repo)
    _pile(repo, "pr", 60)
    _git(repo, "branch", "parent")
    _pile(repo, "pr", 60)
    assert _check(body) == 1 and "brings 121 commits" in capsys.readouterr().out
    body.write_text(STACKED)
    assert _check(body) == 0
    _pile(repo, "pr", 21)                         # its own, over the limit
    assert _check(body) == 1 and "brings 81 commits" in capsys.readouterr().out
    # The parent's start is still looked at: standing on it excuses the count, nothing else.
    _git(repo, "checkout", "-q", "--orphan", "other", "main")
    _commit(repo)
    _git(repo, "checkout", "-q", "-B", "parent", "main")
    _git(repo, "merge", "-q", "--allow-unrelated-histories", "-m", "both", "other")
    _git(repo, "checkout", "-q", "-B", "pr", "parent")
    _commit(repo, {"cain/part2.sh": "echo two\n", "changes/cain/part2.md": NOTE})
    capsys.readouterr()
    assert _check(body) == 1 and "a first commit of its own" in capsys.readouterr().out


def test_a_stacked_candidate_lands_only_after_the_parent_commit(repo, body, capsys, monkeypatch):
    _note_pr(repo)
    _git(repo, "branch", "parent")
    _commit(repo, {"cain/part2.sh": "echo two\n"})
    _stamp_commit(repo, _git(repo, "rev-parse", "HEAD").strip())
    monkeypatch.setattr(check_pr, "fetch_parent", lambda n: "parent")
    assert _check(body) == 0                      # not stacked
    body.write_text(STACKED)
    assert _check(body) == 1 and "lands only after that commit" in capsys.readouterr().out


def test_a_revert_is_not_measured_but_what_rides_with_it_is(repo, body, capsys):
    _commit(repo, {"cain/big.sh": BIG * 2})
    assert check_pr.check_size("pr", "main", "main", None, 300) == []             # no note: today's form, legacy
    assert check_pr.stack_base("main", "pr", [], None, "main", STACKED, parent=lambda n: None) == ("main", "main", [])
    _git(repo, "branch", "-f", "main", "pr")
    _commit(repo, {"cain/big.sh": BIG * 2 + "echo more\n", "cain/other.sh": "x\n"})      # the commit to undo
    _git(repo, "branch", "-f", "main", "pr")
    _git(repo, "revert", "--no-edit", "HEAD")
    _commit(repo, {"changes/cain/undo.md": NOTE})
    assert _check(body) == 0
    _git(repo, "rm", "-q", "cain/big.sh")         # not what that commit's parent had: measured
    _commit(repo)
    assert _check(body) == 1 and "stack it" in capsys.readouterr().out


def test_with_the_note_form_off_nothing_is_measured_or_fetched(repo):
    _note_pr(repo, {"cain/big.sh": BIG * 2})
    assert check_pr.check_size("pr", "main", "main", None, 300) == []
    assert check_pr.stack_base("main", "pr", [], None, "main", STACKED, parent=lambda n: 1 / 0) == ("main", "main", [])
