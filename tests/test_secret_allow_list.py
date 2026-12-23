"""The secret scan's allowed made-up values (.gitleaks.toml): each one whole value, one rule, one file.

The shape is checked everywhere. Where gitleaks is installed the real one runs too, through the scan the laptop's
push guard uses, and shows that an entry hides its value in its own file and nothing else."""
import os
import re
import shutil
import subprocess
import tempfile
import tomllib
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
CONFIG = (ROOT / ".gitleaks.toml").read_text(encoding="utf-8")
ENTRY = {"description", "targetRules", "condition", "paths", "regexes"}


def literal(pattern, line=False):
    """The one text an anchored pattern matches, or None when it could match any other. A line may have its break."""
    m = re.fullmatch((r"\^\\n\?" if line else r"\^") + r"((?:[^\\.*+?()\[\]{}|^$]|\\[^A-Za-z0-9\s])+)\$", pattern)
    return re.sub(r"\\(.)", r"\1", m[1]) if m else None


def problems(text, root=ROOT):
    try:
        config = tomllib.loads(text)
    except tomllib.TOMLDecodeError:
        return ["it can't be read"]
    out, seen = [], set()
    if set(config) != {"extend", "allowlists"} or config["extend"] != {"useDefault": True}:
        out.append("it may hold only gitleaks' own rules, all of them, and allowlists")
    for n, entry in enumerate(config.get("allowlists", []), 1):
        line = entry.get("regexTarget") == "line"                  # else the value found, gitleaks' default
        if set(entry) - ({"regexTarget"} if line else set()) != ENTRY or entry["condition"] != "AND":
            out.append(f"entry {n}: it needs exactly {', '.join(sorted(ENTRY))}, and condition AND")
            continue
        if not line and set(entry["targetRules"]) & {"private-key", "github-pat"}:
            out.append(f"entry {n}: this rule stops before the line ends, so allow the whole line")
        rules, paths = entry["targetRules"], [literal(p) for p in entry["paths"]]
        values = [literal(v, line) for v in entry["regexes"]]
        if len(rules) != 1 or len(paths) != 1 or not values or None in paths + values:
            out.append(f"entry {n}: one rule, one whole path and whole values only")
            continue
        path = paths[0]
        if ".." in path.split("/") or not (root / path).is_file():
            out.append(f"entry {n}: no such file here: {path}")
        reason = entry["description"].strip()
        in_tests = {"tests", "fixtures", "__tests__", "docs"} & set(path.split("/")[:-1])
        if not reason or not (in_tests or re.match(r"not a test file:\s*\S", reason)):
            out.append(f"entry {n}: no reason, or outside the tests without a \"not a test file:\" one")
        for key in [(path, rules[0], v) for v in values]:
            if key in seen:
                out.append(f"entry {n}: listed twice")
            seen.add(key)
    return out


def test_every_entry_is_one_value_one_rule_one_file():
    assert problems(CONFIG) == []


def test_the_ignore_file_holds_only_comments():
    lines = (ROOT / ".gitleaksignore").read_text(encoding="utf-8").splitlines()
    assert lines and all(line.startswith("#") for line in lines)


GOOD = """[extend]
useDefault = true
[[allowlists]]
description = "a made-up value"
targetRules = ["generic-api-key"]
condition = "AND"
paths = ['''^tests/test_watch\\.py$''']
regexes = ['''^made-up\\.1$''']
"""


@pytest.mark.parametrize("old, new", [
    ("useDefault = true", "useDefault = false"),
    ("useDefault = true", 'useDefault = true\ndisabledRules = ["generic-api-key"]'),
    ("[extend]", 'title = "x"\n[extend]'),
    ("[[allowlists]]", '[[rules]]\nid = "generic-api-key"\n[[allowlists]]'),
    ("[[allowlists]]", "[allowlist]\npaths = ['''.*''']\n[[allowlists]]"),
    ('condition = "AND"', 'condition = "OR"'),
    ('condition = "AND"\n', ""),                                     # gitleaks' default is OR
    ('condition = "AND"', 'condition = "AND"\nregexTarget = "line"'),     # a line's pattern allows its break
    ('condition = "AND"', 'condition = "AND"\nregexTarget = "match"'),
    ('["generic-api-key"]', '["github-pat"]'),
    ('condition = "AND"', 'condition = "AND"\nstopwords = ["a"]'),
    ('targetRules = ["generic-api-key"]\n', ""),
    ('["generic-api-key"]', "[]"),
    ('["generic-api-key"]', '["generic-api-key", "private-key"]'),
    ("^tests/test_watch\\.py$", "tests/test_watch\\.py$"),
    ("^tests/test_watch\\.py$", "^tests/.*$"),
    ("^tests/test_watch\\.py$", "^tests/test_watch.py$"),
    ("^tests/test_watch\\.py$", "^tests/nope\\.py$"),
    ("^tests/test_watch\\.py$", "^tests/\\.\\./tests/test_watch\\.py$"),
    ("^tests/test_watch\\.py$", "^cain/config\\.yaml$"),              # not a test, and no reason why
    ("^made-up\\.1$", "^made-up\\.1"),
    ("^made-up\\.1$", "made-up\\.1$"),
    ("^made-up\\.1$", "^made-up.1$"),
    ("^made-up\\.1$", "^made-up\\.\\d$"),
    ("^made-up\\.1$", "^made-up\\.1|x$"),
    ("^made-up\\.1$", "(?i)^made-up\\.1$"),
    ("^made-up\\.1$", "^$"),
    ("'''^made-up\\.1$'''", ""),
    ("'''^made-up\\.1$'''", "'''^made-up\\.1$''', '''^made-up\\.1$'''"),
    ('"a made-up value"', '" "'),
    ("[extend]", "[extend"),
])
def test_an_entry_that_could_hide_more_is_refused(old, new):
    assert problems(GOOD) == [] and old in GOOD
    assert problems(GOOD.replace(old, new)) != []


# -- the three scans, with a stand-in gitleaks that finds nothing ------------------------------------

def _run_scan(caller, tmp_path, settings):
    """One of the scans over a repository with these settings: (its exit code, its words, whether gitleaks ran)."""
    repo, tools = Path(tempfile.mkdtemp(dir=tmp_path)), tmp_path / "gitleaks"
    tools.mkdir(exist_ok=True)
    (tools / "gitleaks").write_text('#!/bin/sh\nif [ "$1" = version ]; then echo 8.28.0; exit 0; fi\n: > "$RAN"\n', newline="\n")
    (tools / "gitleaks").chmod(0o755)
    ran = tmp_path / "ran"
    ran.unlink(missing_ok=True)
    commit(repo, {} if settings is None else {".gitleaks.toml": settings.split("\n")})
    env = {**os.environ, "RAN": ran.as_posix(), "RUNNER_TEMP": tmp_path.as_posix(), "EVENT": "push",
           "REF": "refs/heads/main", "BASE": "", "HEAD": "", "PATH": f"{tools}{os.pathsep}{os.environ['PATH']}"}
    if caller == "secrets-scan.sh":
        step = ["sh", str(ROOT / ".github/scripts/secrets-scan.sh"), "--installed-only"]
    else:
        jobs = yaml.safe_load((ROOT / ".github/workflows" / caller).read_text(encoding="utf-8"))["jobs"]
        steps = jobs["secrets" if caller == "tests.yml" else "main-history"]["steps"]
        step = ["sh", "-e", "-c", next(s["run"] for s in steps if s.get("name") == "Scan")]
    done = subprocess.run(step, cwd=repo, env=env, capture_output=True, text=True, timeout=120)
    return done.returncode, done.stdout + done.stderr, ran.exists()


@pytest.mark.skipif(not shutil.which("sh"), reason="no sh here")
@pytest.mark.parametrize("caller", ["tests.yml", "secrets-main.yml", "secrets-scan.sh"])
def test_each_scan_refuses_settings_without_gitleaks_own_rules(caller, tmp_path):
    for settings in ("", "# useDefault = true\n", "[extend]\nuseDefault = false\n", 'title = "x"\n[extend]\nuseDefault = true\n',
                     "[extend]\n# useDefault = true\n", "[other]\nuseDefault = true\n"):
        code, said, ran = _run_scan(caller, tmp_path, settings)
        assert code not in (0, 3) and "doesn't start with [extend] and useDefault = true" in said and not ran, settings
    for settings in (CONFIG, None):                          # none at all: gitleaks' own rules, by itself
        code, said, ran = _run_scan(caller, tmp_path, settings)
        assert code == 0 and ran, said


# -- the real gitleaks, where there is one ----------------------------------------------------------

# How a value of each rule stands on its line, and the text round it that the rule needs.
LINE = {"generic-api-key": 'api_key = "{}"', "github-pat": "x {}", "gcp-api-key": 'x "{}"',
        "discord-api-token": 'discord = "{}"', "private-key": "{}"}
# These rules want an exact length, so gitleaks itself never reports a longer run, listed or not.
RUNS_ON = {"gcp-api-key", "discord-api-token"}


def another(value):
    """A made-up value of the same kind that isn't listed: other digits, or a key body where there are none."""
    changed = re.sub(r"\d", lambda d: str(9 - int(d[0])), value)
    return changed if changed != value else value.replace("body", "b0dy")


def git(repo, *args):
    done = subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com",
                           "-c", "commit.gpgsign=false", *args], cwd=repo, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def commit(repo, files):
    """A repository in this empty folder, with these files in it."""
    git(repo, "init", "-q", "-b", "main")
    for path, lines in files.items():
        (repo / path).parent.mkdir(parents=True, exist_ok=True)
        (repo / path).write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    git(repo, "add", "-A", "-f")
    git(repo, "commit", "-q", "--allow-empty", "-m", "x")


def scanned(repo, files):
    """The scan of a repository with these files in it: the lines it names, as {(file, line, rule)}."""
    commit(repo, files)
    done = subprocess.run(["sh", str(ROOT / ".github/scripts/secrets-scan.sh"), "--installed-only"], cwd=repo,
                          capture_output=True, text=True, timeout=120)
    assert done.returncode in (0, 1), done.stderr
    return {(m[1], int(m[2]), m[3]) for m in re.finditer(r"^(.+):(\d+) \(([a-z-]+), commit", done.stdout, re.M)}


@pytest.mark.skipif(not (shutil.which("gitleaks") and shutil.which("sh")), reason="no gitleaks here")
def test_an_entry_hides_its_value_in_its_own_file_and_nothing_else(tmp_path):
    files, hidden, caught = {}, set(), set()

    def put(path, rule, value, line):
        lines = files.setdefault(path, [])
        lines += ["#"] * 3                                   # a "#" too, so .gitleaksignore reads as one
        at = len(lines) + 1
        lines += (value if line else LINE[rule].format(value)).split("\n")
        return path, at, rule

    for n, entry in enumerate(tomllib.loads(CONFIG)["allowlists"]):
        (rule,), path = entry["targetRules"], literal(entry["paths"][0])
        for i, value in enumerate(literal(v, "regexTarget" in entry) for v in entry["regexes"]):
            line = "regexTarget" in entry
            hidden.add(put(path, rule, value, line))
            caught.add(put(path, rule, another(value), line))                        # another value, the same file
            caught.add(put(f"elsewhere/{n}-{i}/{Path(path).name}x", rule, value, line))   # the value, another file
            if rule not in RUNS_ON:
                caught.add(put(path, rule, value + "Zk3Xw9", line))                  # the value with more after it
    # Without the list all of them are found, so the ones hidden below are hidden by it alone.
    (tmp_path / "bare").mkdir()
    assert scanned(tmp_path / "bare", files) == hidden | caught
    (tmp_path / "with").mkdir()
    assert scanned(tmp_path / "with", {**files, ".gitleaks.toml": CONFIG.split("\n")}) == caught
