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
        (repo / path).write_text(text)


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


# -- the version agrees: config.yaml, the Dockerfile's label and the newest CHANGELOG heading --

def _dockerfile(v):
    return f'FROM x\nLABEL \\\n    io.hass.type="addon" \\\n    io.hass.version="{v}" \\\n    org.opencontainers.image.title="X"\n'


def test_the_dockerfile_label_must_be_the_apps_version():
    head = state(cain=("0.4.6", "0.4.5"))
    assert check_pr.check_versions(["cain/run.sh"], state(), head, {"cain": _dockerfile("0.4.6")}) == []
    assert check_pr.check_versions(["cain/run.sh"], state(), head, {"cain": _dockerfile("0.4.5")}) == [
        'cain/Dockerfile\'s io.hass.version label says "0.4.5"; it must be 0.4.6, the version in its '
        "config.yaml and CHANGELOG."]
    assert check_pr.check_versions(["cain/run.sh"], state(), head, {"cain": "FROM x\n"}) == [
        "cain/Dockerfile must carry exactly one io.hass.version label; it has 0."]
    two = _dockerfile("0.4.6") + 'LABEL io.hass.version="0.4.6"\n'
    assert check_pr.check_versions(["cain/run.sh"], state(), head, {"cain": two}) == [
        "cain/Dockerfile must carry exactly one io.hass.version label; it has 2."]
    # An App with no Dockerfile has no label to agree.
    assert check_pr.check_versions(["cain/run.sh"], state(), head, {"cain": None}) == []


@pytest.mark.parametrize("app", ["harness", "cain", "keeper"])
def test_this_repos_apps_agree_on_their_version(app):
    folder = ROOT / app
    version = check_pr.parse_version((folder / "config.yaml").read_text(encoding="utf-8"))
    assert check_pr.check_label(app, version, (folder / "Dockerfile").read_text(encoding="utf-8")) == []
    assert check_pr.changelog_top((folder / "CHANGELOG.md").read_text(encoding="utf-8")) == check_pr.show(version)


def test_a_dockerfile_label_that_differs_fails_on_git(repo, capsys):
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"),
                   "cain/CHANGELOG.md": log("0.4.6", "0.4.5"), "cain/Dockerfile": _dockerfile("0.4.5")})
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 1
    assert "cain/Dockerfile's io.hass.version label says \"0.4.5\"" in capsys.readouterr().out
    _commit(repo, {"cain/Dockerfile": _dockerfile("0.4.6")})
    assert check_pr.main(["--base", "main", "--head", "pr"]) == 0


# -- a link catch-up keeps the Changelog line (docs/design/link-catchups.md) -----------------

OWN = "# Changelog\n\n## 0.4.6\n\n- what this change does\n\n## 0.4.5\n\n- a change\n\n"
OWN_LINE = check_pr.round_marker("Cain", "0.4.6", OWN)


def _rev(repo, ref):
    return _git(repo, "rev-parse", ref).strip()


def _main_lands(repo, version):
    """Another change to Cain lands on main first, with its own section."""
    _git(repo, "checkout", "-q", "main")
    text = (repo / "cain" / "CHANGELOG.md").read_text()
    text = text.replace("# Changelog\n\n", f"# Changelog\n\n## {version}\n\n- landed first\n\n", 1)
    _commit(repo, {"cain/config.yaml": cfg(version), "cain/CHANGELOG.md": text,
                   "harness/notes.md": f"main at {version}\n"})
    _git(repo, "checkout", "-q", "pr")
    return text


def _catch_up(repo, version, section=OWN.split("## 0.4.5")[0].split("## 0.4.6\n")[1], message=None,
              more_parents=()):
    """What Cain's link pushes: git's merge of the branch and main, the version stepped above main's,
    the branch's own section on top of main's under it, one commit with the link's exact message."""
    head, main = _rev(repo, "HEAD"), _rev(repo, "main")
    subprocess.run(["git", "merge", "-q", "--no-commit", "--no-ff", "main"], cwd=repo, capture_output=True)
    main_log = _git(repo, "show", "main:cain/CHANGELOG.md")
    _write(repo, {"cain/config.yaml": cfg(version),
                  "cain/CHANGELOG.md": main_log.replace("# Changelog\n\n", f"# Changelog\n\n## {version}\n{section}", 1)})
    _git(repo, "add", "-A")
    tree = _git(repo, "write-tree").strip()
    if message is None:
        message = f"Catch up with main\n\nReviewed-head: {head}\nMain: {main}\n"
    parents = [head, main, *more_parents]
    args = ["git", "commit-tree", tree, "-F", "-"] + [x for p in parents for x in ("-p", p)]
    # Bytes, so the message is exact on every platform (text mode would write CRLF on Windows).
    new = subprocess.run(args, cwd=repo, input=message.encode(), capture_output=True, check=True).stdout.decode().strip()
    _git(repo, "reset", "-q", "--hard", new)
    return new


def _own_change(repo, tmp_path):
    _commit(repo, {"cain/run.sh": "echo hello\n", "cain/config.yaml": cfg("0.4.6"), "cain/CHANGELOG.md": OWN})
    body = tmp_path / "body.md"
    body.write_text(marked(GOOD_BODY, OWN_LINE))
    assert check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)]) == 0
    return body


def _check(body):
    return check_pr.main(["--base", "main", "--head", "pr", "--body-file", str(body)])


def test_a_link_catch_up_keeps_the_old_line(repo, tmp_path, capsys):
    body = _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    _catch_up(repo, "0.4.7")
    capsys.readouterr()
    assert _check(body) == 0, capsys.readouterr().out
    # The line computed at the head passes as before.
    now = check_pr.round_marker("Cain", "0.4.7", (repo / "cain" / "CHANGELOG.md").read_text())
    body.write_text(marked(GOOD_BODY, now))
    assert _check(body) == 0


def test_two_link_catch_ups_in_a_row_keep_the_old_line(repo, tmp_path, capsys):
    body = _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    _catch_up(repo, "0.4.7")
    _main_lands(repo, "0.4.7")
    _catch_up(repo, "0.4.8")
    assert _check(body) == 0, capsys.readouterr().out


def test_an_edited_section_gets_no_allowance_and_the_failure_prints_the_line(repo, tmp_path, capsys):
    body = _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    _catch_up(repo, "0.4.7", section="\n- what this change does, reworded\n\n")
    capsys.readouterr()
    assert _check(body) == 1
    now = check_pr.round_marker("Cain", "0.4.7", (repo / "cain" / "CHANGELOG.md").read_text())
    out = capsys.readouterr().out
    assert f'add the line "{now}"' in out


def test_a_line_naming_a_version_the_branch_never_carried_fails(repo, tmp_path, capsys):
    _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    _catch_up(repo, "0.4.7")
    head_line = check_pr.round_marker("Cain", "0.4.7", (repo / "cain" / "CHANGELOG.md").read_text())
    body = tmp_path / "forged.md"
    for line in (OWN_LINE.replace(" 0.4.6 ", " 0.4.7 "), OWN_LINE.replace(" 0.4.6 ", " 0.4.8 "),
                 head_line.replace(" 0.4.7 ", " 0.4.6 ")):
        body.write_text(marked(GOOD_BODY, line))
        capsys.readouterr()
        assert _check(body) == 1, line
        assert f'add the line "{head_line}"' in capsys.readouterr().out


def test_a_fix_round_after_a_catch_up_needs_the_new_line(repo, tmp_path, capsys):
    body = _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    _catch_up(repo, "0.4.7")
    _commit(repo, {"cain/run.sh": "echo fixed\n"})       # a round of fixes: a commit of its own
    capsys.readouterr()
    assert _check(body) == 1
    now = check_pr.round_marker("Cain", "0.4.7", (repo / "cain" / "CHANGELOG.md").read_text())
    assert f'add the line "{now}"' in capsys.readouterr().out
    body.write_text(marked(GOOD_BODY, now))
    assert _check(body) == 0


@pytest.mark.parametrize("shape", ["subject", "extra line", "no blank line", "main is the first parent",
                                   "main is not a parent", "three parents"])
def test_a_commit_not_in_the_links_shape_gets_no_allowance(repo, tmp_path, capsys, shape):
    body = _own_change(repo, tmp_path)
    _main_lands(repo, "0.4.6")
    head, main = _rev(repo, "HEAD"), _rev(repo, "main")
    good = f"Catch up with main\n\nReviewed-head: {head}\nMain: {main}\n"
    message, more = {
        "subject": (good.replace("Catch up with main", "Merge main"), ()),
        "extra line": (good + "Signed-off-by: someone\n", ()),
        "no blank line": (good.replace("main\n\n", "main\n", 1), ()),
        "main is the first parent": (good.replace(f"Main: {main}", f"Main: {head}"), ()),
        "main is not a parent": (good.replace(f"Main: {main}", "Main: " + "0" * 40), ()),
        "three parents": (good, (_rev(repo, "main~1"),)),
    }[shape]
    _catch_up(repo, "0.4.7", message=message, more_parents=more)
    capsys.readouterr()
    assert _check(body) == 1
    now = check_pr.round_marker("Cain", "0.4.7", (repo / "cain" / "CHANGELOG.md").read_text())
    assert f'add the line "{now}"' in capsys.readouterr().out


def test_the_shape_and_the_walks_bound(monkeypatch):
    p, m, r = "a" * 40, "b" * 40, "c" * 40
    msg = f"Catch up with main\n\nReviewed-head: {r}\nMain: {m}\n"
    assert check_pr.is_link_catchup([p, m], msg)
    assert check_pr.is_link_catchup([p, m], msg.rstrip("\n"))
    assert not check_pr.is_link_catchup([p, m], msg + "\n")
    assert not check_pr.is_link_catchup([m], msg)
    assert not check_pr.is_link_catchup([p, m], msg.replace(m, m.upper()))
    # A chain of link catch-ups: P is found under up to MAX_CATCHUPS of them, never past.
    for n, found in ((1, True), (check_pr.MAX_CATCHUPS, True), (check_pr.MAX_CATCHUPS + 1, False)):
        chain = {f"{i:040x}": ([f"{i + 1:040x}", m], msg) for i in range(n)}
        chain[f"{n:040x}"] = ([f"{n + 1:040x}"], "own work\n")
        monkeypatch.setattr(check_pr, "commit_parts", lambda sha: chain[sha])
        assert check_pr.last_own_commit(f"{0:040x}") == (f"{n:040x}" if found else None), n
    # The head itself not a catch-up: no allowance.
    monkeypatch.setattr(check_pr, "commit_parts", lambda sha: ([p], "own work\n"))
    assert check_pr.last_own_commit("d" * 40) is None


def test_carried_lines_only_where_the_section_is_word_for_word():
    base = state(cain=("0.4.6", "0.4.5"))
    own = {"harness": state()["harness"], "cain": (cfg("0.4.6"), OWN)}
    caught = OWN.replace("## 0.4.6\n", "## 0.4.7\n").replace("## 0.4.5", "## 0.4.6\n\n- landed first\n\n## 0.4.5")
    head = {"harness": state()["harness"], "cain": (cfg("0.4.7"), caught)}
    now = check_pr.round_marker("Cain", "0.4.7", caught)
    assert check_pr.carried_markers(base, head, own) == {now: OWN_LINE}
    assert check_pr.check_round(marked(GOOD_BODY, OWN_LINE), [now], {now: OWN_LINE}) == []
    reworded = {**head, "cain": (cfg("0.4.7"), caught.replace("does", "did"))}
    assert check_pr.carried_markers(base, reworded, own) == {}
