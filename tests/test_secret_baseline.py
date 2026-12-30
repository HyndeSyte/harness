"""The secret scan's baseline matches its history (.github/scripts/baseline_check.py, Dec 28, 2026).

The outside review of the first baseline (Nov 18) asked for: entries that match exactly the findings,
commits that are in the history scanned, reasons bound to the line they excuse, no exempt docs/, and
made-up values in new commits marked on their own lines instead of listed. The full run needs the
pinned gitleaks and the whole history: the `secrets` job runs it on every pull request and push to
main; here it runs when a gitleaks is at hand (GITLEAKS or PATH) and is skipped otherwise.
"""
import hashlib
import importlib.util
import os
import pathlib
import re
import shutil
import subprocess

import pytest
import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("baseline_check", ROOT / ".github" / "scripts" / "baseline_check.py")
bc = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bc)
ALLOW = "gitleaks" + ":allow"


def repo(tmp_path):
    def g(*a):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a],
                              cwd=tmp_path, check=True, capture_output=True, text=True).stdout.strip()

    def commit(files):
        for name, text in files.items():
            (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp_path / name).write_text(text)
        g("add", "-A")
        g("commit", "--quiet", "-m", "x")
        return g("rev-parse", "HEAD")
    g("init", "--quiet", "-b", "main")
    return g, commit


def tag(text: str, line: int) -> str:
    return hashlib.sha256(text.split("\n")[line - 1].encode()).hexdigest()[:12]


def test_the_baseline_must_equal_the_findings_and_name_real_history(tmp_path):
    g, commit = repo(tmp_path)
    a_text = "one\nkey = value-a\n"
    a = commit({"tests/a.test.ts": a_text})
    b = commit({"tests/b.test.ts": "key = value-b\n"})
    fa, fb = f"{a}:tests/a.test.ts:generic-api-key:2", f"{b}:tests/b.test.ts:generic-api-key:1"
    why = "A made-up value for a test, checked by hand"
    good = f"# header\n\n# {why} [line:{tag(a_text, 2)}]\n{fa}\n"
    entries, problems = bc.parse(good)
    assert problems == [] and set(entries) == {fa}
    assert bc.judge(tmp_path, b, entries, {fa}) == []
    # An unlisted finding, and a stale entry (no finding for it), each fail.
    assert bc.judge(tmp_path, b, entries, {fa, fb}) == [f"found but not in the baseline: {fb}"]
    assert bc.judge(tmp_path, b, entries, set()) == [f"in the baseline but no such finding in the history scanned (stale): {fa}"]
    # A commit that isn't there, or isn't behind the head, or doesn't hold the file.
    gone = "0" * 40 + ":tests/a.test.ts:generic-api-key:2"
    e, _ = bc.parse(f"# {why} [line:{tag(a_text, 2)}]\n{gone}\n")
    assert f"no such commit here: {gone}" in bc.judge(tmp_path, b, e, {gone})
    g("checkout", "--quiet", "-b", "side", a)
    side = commit({"tests/c.test.ts": "key = value-c\n"})
    g("checkout", "--quiet", "main")
    fc = f"{side}:tests/c.test.ts:generic-api-key:1"
    e, _ = bc.parse(f"# {why} [line:{tag('key = value-c', 1)}]\n{fc}\n")
    assert bc.judge(tmp_path, b, e, {fc}) == [f"its commit isn't an ancestor of the head scanned: {fc}"]
    nofile = f"{a}:tests/b.test.ts:generic-api-key:1"
    e, _ = bc.parse(f"# {why} [line:{tag(a_text, 2)}]\n{nofile}\n")
    assert bc.judge(tmp_path, b, e, {nofile}) == [f"its file isn't in its commit: {nofile}"]
    far = f"{a}:tests/a.test.ts:generic-api-key:9"
    e, _ = bc.parse(f"# {why} [line:{tag(a_text, 2)}]\n{far}\n")
    assert bc.judge(tmp_path, b, e, {far}) == [f"its file has no line 9 at its commit: {far}"]


def test_a_reason_is_bound_to_its_line_and_long_enough(tmp_path):
    g, commit = repo(tmp_path)
    text = "key = value-a\nkey = value-b\n"
    a = commit({"tests/a.test.ts": text})
    fp1, fp2 = f"{a}:tests/a.test.ts:generic-api-key:1", f"{a}:tests/a.test.ts:generic-api-key:2"
    why = "A made-up value for a test, checked by hand"
    # The reason for line 1 moved onto line 2's entry: its hash no longer matches.
    e, problems = bc.parse(f"# {why} [line:{tag(text, 1)}]\n{fp2}\n")
    assert problems == []
    assert bc.judge(tmp_path, a, e, {fp2}) == [
        f"its reason's line hash isn't the flagged line's at that commit (moved onto another value?): {fp2}"]
    # The hash is of the line at the entry's own commit, so a later edit of the file doesn't change it.
    b = commit({"tests/a.test.ts": "changed\n"})
    e, _ = bc.parse(f"# {why} [line:{tag(text, 1)}]\n{fp1}\n")
    assert bc.judge(tmp_path, b, e, {fp1}) == []
    for bad, says in [
        (f"# {why}\n{fp1}\n", "doesn't end with the flagged line's hash"),
        (f"# a test key [line:{tag(text, 1)}]\n{fp1}\n", "shorter than 20 characters"),
        (f"#   [line:{tag(text, 1)}]\n{fp1}\n", "shorter than 20 characters"),
        (f"\n{fp1}\n", "no reason on the line above"),
        (f"# {why} [line:{tag(text, 1)}]\n{a}:tests/a.test.ts::1\n", "not a fingerprint"),
        (f"# {why} [line:{tag(text, 1)}]\n{fp1}\n# {why} [line:{tag(text, 1)}]\n{fp1}\n", "listed twice"),
        (f"# {why} [line:{tag(text, 1).upper()}]\n{fp1}\n", "doesn't end with the flagged line's hash"),
    ]:
        _, problems = bc.parse(bad)
        assert any(says in p for p in problems), (bad, problems)
    # Problems name files, lines, rules and commits; never the line's text.
    assert not any("value-a" in p for p in bc.judge(tmp_path, a, bc.parse(f"# {why} [line:{'0' * 12}]\n{fp1}\n")[0], set()))


def test_the_line_hash_helper_prints_only_the_tag(tmp_path, capsys):
    g, commit = repo(tmp_path)
    a = commit({"tests/a.test.ts": "x\nkey = value-a\r\n"})
    assert bc.main(["--repo", str(tmp_path), "--line-hash", a, "tests/a.test.ts", "2"]) == 0
    out, want = capsys.readouterr().out, tag("x\nkey = value-a", 2)    # the line end's \r is not hashed
    assert out == f"[line:{want}]\n" and "value" not in out
    assert bc.main(["--repo", str(tmp_path), "--line-hash", a, "tests/a.test.ts", "7"]) == 2


def _gitleaks():
    path = os.environ.get("GITLEAKS") or shutil.which("gitleaks")
    if not path:
        return None
    v = subprocess.run([path, "version"], capture_output=True, text=True).stdout.strip().lstrip("v")
    return path if v == "8.28.0" else None


@pytest.mark.skipif(not _gitleaks(), reason="no gitleaks 8.28.0 here; the secrets job runs this with the pinned one")
def test_the_real_baseline_matches_the_whole_history():
    shallow = subprocess.run(["git", "rev-parse", "--is-shallow-repository"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if shallow != "false":
        pytest.skip("a shallow clone; the secrets job fetches the whole history")
    assert bc.check(_gitleaks(), ROOT, "HEAD") == []


def test_both_full_scans_run_the_baseline_check_unskipped():
    tests = yaml.safe_load((ROOT / ".github/workflows/tests.yml").read_text())
    main = yaml.safe_load((ROOT / ".github/workflows/secrets-main.yml").read_text())
    for steps in (tests["jobs"]["secrets"]["steps"], main["jobs"]["main-history"]["steps"]):
        names = [s.get("name") for s in steps]
        step = steps[names.index("Baseline")]
        assert names.index("Baseline") > names.index("Install gitleaks")
        assert step["run"].strip() == 'python3 .github/scripts/baseline_check.py --gitleaks "$RUNNER_TEMP/gitleaks/gitleaks"'
        assert not any(k in s for s in steps for k in ("if", "continue-on-error"))


def _tracked():
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, check=True).stdout
    return [p for p in out.decode().split("\0") if p]


def test_no_path_is_exempt_from_the_scan():
    # The scans run gitleaks' own settings: no .gitleaks.toml of ours, no --config, no path or folder
    # allowlist. Should one ever come, docs/ may not be in it and folders match whole path segments.
    assert ".gitleaks.toml" not in _tracked()
    for wf in (".github/workflows/tests.yml", ".github/workflows/secrets-main.yml", ".github/scripts/secrets-scan.sh"):
        runs = [l for l in (ROOT / wf).read_text().splitlines() if re.search(r'(gitleaks|\$bin)" git ', l)]
        assert runs, wf
        for line in runs:
            assert not re.search(r"(--config\b| -c |--enable-rule|--max-target)", line), (wf, line)
    assert not exempt_problems([r"(?:^|/)node_modules(?:/.*)?$"])
    assert exempt_problems([r"(?:^|/)docs/"]) == ["(?:^|/)docs/ exempts docs/"]
    assert exempt_problems([r"test"]) == ["test matches a folder name as a prefix or part (tests/ vs testsx/)"]


def exempt_problems(paths: list) -> list:
    """For a would-be path allowlist: docs/ never exempt, folders only as whole segments."""
    problems = []
    for p in paths:
        r = re.compile(p)
        if r.search("docs/notes.md") or r.search("x/docs/notes.md"):
            problems.append(f"{p} exempts docs/")
        elif r.search("testsx/a.ts") or r.search("xtests/a.ts") or r.search("a/attests/b"):
            problems.append(f"{p} matches a folder name as a prefix or part (tests/ vs testsx/)")
    return problems


def test_made_up_values_in_new_commits_are_marked_on_their_own_line():
    # gitleaks skips a line carrying its allow marker. Ours always says TESTONLY on the same line, sits
    # in a tests or fixtures folder, never in what ships (rootfs/), and never names a whole file. Every
    # tracked file is read as bytes, so none is skipped for its encoding.
    marked, problems = bc.tracked_marker_lines(ROOT)
    assert problems == []
    # The lines the baseline excuses in history that are still in today's tree, marked (Dec 28).
    assert len(marked) >= 10


def test_the_marker_search_reads_every_tracked_file_as_bytes(tmp_path):
    g, commit = repo(tmp_path)
    commit({"tests/ok.test.ts": "fine\n"})
    (tmp_path / "docs").mkdir()
    # Not valid UTF-8, with the marker outside a tests folder and no TESTONLY: found, not skipped.
    (tmp_path / "docs" / "latin1.txt").write_bytes(b"caf\xe9 = 1\nkey = x  # " + ALLOW.encode() + b"\n")
    (tmp_path / "tests" / "bin.dat").write_bytes(b"\xff\xfe\x00 TESTONLY " + ALLOW.encode() + b"\n")
    g("add", "-A")
    g("commit", "--quiet", "-m", "x")
    marked, problems = bc.tracked_marker_lines(tmp_path)
    assert marked == ["docs/latin1.txt:2", "tests/bin.dat:1"]
    assert problems == ["docs/latin1.txt:2 carries the allow marker but isn't in a tests folder",
                        "docs/latin1.txt:2 carries the allow marker but doesn't say TESTONLY on its line"]


def _fake_gitleaks(tmp_path, code: int, report: str | None):
    """A stand-in gitleaks that exits `code` and writes `report` (None: writes none) to --report-path."""
    script = tmp_path / "fake-gitleaks"
    write = "" if report is None else f"printf '%s' '{report}' > \"$out\"\n"
    script.write_text("#!/bin/sh\nout=\"\"\nwhile [ $# -gt 0 ]; do\n"
                      "  case \"$1\" in --report-path) out=\"$2\"; shift ;; esac\n  shift\ndone\n"
                      f"{write}exit {code}\n")
    script.chmod(0o755)
    return str(script)


def test_the_scan_report_is_required_and_agrees_with_the_exit_status(tmp_path):
    (tmp_path / "r").mkdir()
    g, commit = repo(tmp_path / "r")
    commit({"a.txt": "nothing\n"})
    one = '[{"Fingerprint": "abc:a.txt:generic-api-key:1"}]'
    # The two good cases: clean with an empty report, findings with a nonempty one.
    assert bc.scan(_fake_gitleaks(tmp_path, 0, "[]"), tmp_path / "r", "HEAD") == set()
    assert bc.scan(_fake_gitleaks(tmp_path, 10, one), tmp_path / "r", "HEAD") == {"abc:a.txt:generic-api-key:1"}
    for code, report, says in [
        (0, None, "wrote no report"),                 # no report, on either accepted exit
        (10, None, "wrote no report"),
        (10, "[]", "its report is empty"),            # the findings exit with an empty report
        (0, one, "exited 0 (clean) but its report holds 1"),   # the clean exit with findings in the report
        (10, "not json", "isn't JSON"),
        (10, '{"a": 1}', "isn't a list of findings"),
    ]:
        with pytest.raises(bc.CantCheck, match=re.escape(says)):
            bc.scan(_fake_gitleaks(tmp_path, code, report), tmp_path / "r", "HEAD")


def test_the_self_checks_made_up_value_holds_spread_digits_and_is_retried(monkeypatch):
    for _ in range(200):
        v = bc.made_up()
        assert len(v) == 28 and v.isalnum() and v.isascii()
        digits = [i for i, c in enumerate(v) if c.isdigit()]
        assert len(digits) >= 6, v
        # Spread among the letters: no run of more than three letters, and digits never side by side.
        assert max(b - a for a, b in zip([-1] + digits, digits + [len(v)])) <= 4
        assert all(b - a > 1 for a, b in zip(digits, digits[1:]))
    calls = []

    def once(results):
        def f(_gitleaks):
            calls.append(1)
            return results[min(len(calls), len(results)) - 1]
        return f
    unflagged = (["self-check: gitleaks flagged []"], True)
    # Unflagged twice, then flagged: passes on the third try.
    monkeypatch.setattr(bc, "selfcheck_once", once([unflagged, unflagged, ([], False)]))
    assert bc.selfcheck("gl") == [] and len(calls) == 3
    # Never flagged: fails after the set number of tries, with the problem.
    calls.clear()
    monkeypatch.setattr(bc, "selfcheck_once", once([unflagged]))
    assert bc.selfcheck("gl") == unflagged[0] and len(calls) == bc.SELFCHECK_TRIES
    # Any other problem (the marked value flagged, say) fails at once.
    calls.clear()
    monkeypatch.setattr(bc, "selfcheck_once", once([(["self-check: flagged the marked one"], False)]))
    assert bc.selfcheck("gl") == ["self-check: flagged the marked one"] and len(calls) == 1


def test_a_repeated_fingerprint_needs_its_count_and_a_multi_line_finding_hashes_every_line(tmp_path, capsys):
    g, commit = repo(tmp_path)
    text = "one\nkey = value-a\ncontinued\nfour\n"
    a = commit({"tests/a.test.ts": text})
    fp = f"{a}:tests/a.test.ts:generic-api-key:2"
    why = "A made-up value for a test, checked by hand"
    twice = [{"Fingerprint": fp, "StartLine": 2, "EndLine": 2}] * 2     # two values of one rule on line 2
    e, problems = bc.parse(f"# {why} [line:{tag(text, 2)}]\n{fp}\n")
    assert problems == [] and bc.judge(tmp_path, a, e, twice[:1]) == []
    assert bc.judge(tmp_path, a, e, twice) == [
        f"seen 2 times in one scan but its reason states no [count:2] (a second value on its line?): {fp}"]
    e, problems = bc.parse(f"# {why} [count:2] [line:{tag(text, 2)}]\n{fp}\n")
    assert problems == [] and e[fp][6] == 2 and e[fp][4] == why
    assert bc.judge(tmp_path, a, e, twice) == []
    assert bc.judge(tmp_path, a, e, twice + twice[:1]) == [f"its reason states [count:2] but the scan saw it 3 times: {fp}"]
    # A finding over lines 2 to 3: the tag covers both, so the first line's hash alone fails.
    span = [{"Fingerprint": fp, "StartLine": 2, "EndLine": 3}]
    both = hashlib.sha256(b"key = value-a\ncontinued").hexdigest()[:12]
    e, _ = bc.parse(f"# {why} [line:{tag(text, 2)}]\n{fp}\n")
    assert bc.judge(tmp_path, a, e, span) == [
        f"its reason's line hash isn't the flagged line's at that commit (moved onto another value?): {fp}"]
    e, _ = bc.parse(f"# {why} [line:{both}]\n{fp}\n")
    assert bc.judge(tmp_path, a, e, span) == []
    # A change to the second line of the span breaks the tag.
    b = commit({"tests/a.test.ts": "one\nkey = value-a\nchanged\nfour\n"})
    fb = f"{b}:tests/a.test.ts:generic-api-key:2"
    e, _ = bc.parse(f"# {why} [line:{both}]\n{fb}\n")
    assert bc.judge(tmp_path, b, e, [{"Fingerprint": fb, "StartLine": 2, "EndLine": 3}]) != []
    assert bc.main(["--repo", str(tmp_path), "--line-hash", a, "tests/a.test.ts", "2", "3"]) == 0
    assert capsys.readouterr().out == f"[line:{both}]\n"


def marked(value: str, extra: str = "") -> str:
    return f'const api_key = "{value}";{extra}  // TESTONLY: made up, {ALLOW}\n'


def inventory(*entries) -> str:
    return "# header\n\n" + "".join(f"# A made-up value for a test, checked by hand\n{e}\n" for e in entries)


def finding(commit, path, line, rule="generic-api-key", end=None):
    return {"Fingerprint": f"{commit}:{path}:{rule}:{line}", "Commit": commit, "File": path, "RuleID": rule,
            "StartLine": line, "EndLine": end or line, "StartColumn": 1, "EndColumn": 9}


def test_a_marked_lines_value_is_bound_to_its_inventory_entry(tmp_path):
    g, commit = repo(tmp_path)
    p = "tests/a.test.ts"
    first = marked("value-one")
    a = commit({p: first})
    entry = f"{p}:generic-api-key:{tag(first, 1)}"
    b = commit({bc.INVENTORY: inventory(entry)})
    fa = finding(a, p, 1)
    # The marked value's line, as reviewed: listed, so it passes. Nothing marked: the entry is stale.
    assert bc.judge_head(tmp_path, b, [], [fa]) == []
    assert bc.judge_head(tmp_path, b, [], []) == [f"in {bc.INVENTORY} but no marked value matches it (stale): {entry}"]
    # The plain scan's findings are the baseline's business, not the inventory's.
    assert bc.marker_only([fa, finding(a, p, 1, end=1) | {"StartColumn": 20}], [fa]) == [finding(a, p, 1) | {"StartColumn": 20}]
    # A marked line whose value changes fails until its entry is updated.
    c = commit({p: marked("value-two")})
    fc = finding(c, p, 1)
    got = bc.judge_head(tmp_path, c, [], [fa, fc])
    assert len(got) == 1 and got[0].startswith(f"a value hidden by the allow marker isn't in {bc.INVENTORY}") and fc["Fingerprint"] in got[0]
    assert "value-two" not in got[0]
    d = commit({bc.INVENTORY: inventory(entry, f"{p}:generic-api-key:{tag(marked('value-two'), 1)}")})
    assert bc.judge_head(tmp_path, d, [], [fa, fc]) == []
    # A second value on a marked line fails: the line's hash changes, whatever the second value's rule.
    e = commit({p: marked("value-two", ' const api_token = "value-three";')})
    for rule in ("generic-api-key", "github-pat"):
        got = bc.judge_head(tmp_path, e, [], [fa, fc, finding(e, p, 1, rule)])
        assert len(got) == 1 and "isn't in" in got[0], got
    # The same rule twice under one fingerprint needs the entry's stated count.
    twice = [finding(e, p, 1), finding(e, p, 1) | {"StartColumn": 40}]
    f = commit({bc.INVENTORY: inventory(entry, f"{p}:generic-api-key:{tag(marked('value-two'), 1)}",
                                        f"{p}:generic-api-key:{tag(marked('value-two', ' const api_token = \"value-three\";'), 1)}")})
    got = bc.judge_head(tmp_path, f, [], [fa, fc] + twice)
    assert len(got) == 1 and "seen 2 times in one scan" in got[0]
    for bad, says in [("not an entry", "not an entry"), (f"\n{entry}", "no reason on the line above"),
                      (f"# short\n{entry}", "shorter than 20"), (f"# {'x' * 25}\n{entry}\n# {'x' * 25}\n{entry}", "listed twice")]:
        assert any(says in q for q in bc.parse_inventory(bad)[1]), bad
    assert bc.parse_inventory(f"# A made-up value for a test, checked [count:2]\n{entry}\n")[0] == {
        (p, "generic-api-key", tag(first, 1)): ("A made-up value for a test, checked", 2)}


@pytest.mark.skipif(not _gitleaks(), reason="no gitleaks 8.28.0 here; the secrets job runs the real baseline check")
def test_with_gitleaks_a_marked_line_whose_value_changes_or_gains_a_value_fails(tmp_path):
    for second in ("change", "add"):
        r = tmp_path / second
        r.mkdir()
        g, commit = repo(r)
        p, v = "tests/a.test.ts", bc.made_up()
        a = commit({p: marked(v)})
        head = commit({bc.INVENTORY: inventory(f"{p}:generic-api-key:{tag(marked(v), 1)}")})
        assert bc.check(_gitleaks(), r, head) == []
        line = marked(bc.made_up()) if second == "change" else marked(v, f' const api_token = "{bc.made_up()}";')
        head = commit({p: line})
        got = bc.check(_gitleaks(), r, head)
        assert got and all("isn't in" in q and f"{head}:{p}:" in q for q in got), got


def test_a_marked_value_is_held_to_the_marker_rules_at_its_own_commit(tmp_path):
    g, commit = repo(tmp_path)
    for path, line, says in [
        ("docs/notes.md", marked("value-one"), "isn't in a tests folder"),
        ("cain/rootfs/opt/cain/tests/x.ts", marked("value-one"), "is under rootfs/, which ships"),
        ("testsx/a.ts", marked("value-one"), "isn't in a tests folder"),
        ("tests/a.test.ts", f'const api_key = "value-one";  // {ALLOW}\n', "doesn't say TESTONLY on its line"),
    ]:
        # Added with the marker, listed in the inventory, and deleted in the next commit: still fails.
        a = commit({path: line, bc.INVENTORY: inventory(f"{path}:generic-api-key:{tag(line, 1)}")})
        g("rm", "--quiet", path)
        g("commit", "--quiet", "-m", "gone")
        head = g("rev-parse", "HEAD")
        assert not (tmp_path / path).exists()
        fa = finding(a, path, 1)
        assert bc.judge_head(tmp_path, head, [], [fa]) == [
            f"a value hidden by the allow marker {says}, at its own commit: {fa['Fingerprint']}"], path
    assert bc.marker_rule_problems("tests/fixtures/a.json", b"x TESTONLY y") == []
    assert bc.marker_rule_problems("a/__tests__/b.ts", b"\xff\xfe TESTONLY") == []


@pytest.mark.skipif(not _gitleaks(), reason="no gitleaks 8.28.0 here; the secrets job runs the real baseline check")
def test_with_gitleaks_a_marked_value_outside_a_tests_folder_removed_next_commit_fails(tmp_path):
    g, commit = repo(tmp_path)
    commit({"README.md": "nothing\n"})
    line = marked(bc.made_up())
    a = commit({"docs/notes.md": line, bc.INVENTORY: inventory(f"docs/notes.md:generic-api-key:{tag(line, 1)}")})
    g("rm", "--quiet", "docs/notes.md")
    g("commit", "--quiet", "-m", "gone")
    head = g("rev-parse", "HEAD")
    assert bc.check(_gitleaks(), tmp_path, head) == [
        f"a value hidden by the allow marker isn't in a tests folder, at its own commit: {a}:docs/notes.md:generic-api-key:1"]


def test_the_docs_say_a_person_reviews_each_entry_and_how_to_repair_a_stale_one():
    comment = (ROOT / ".github/workflows/tests.yml").read_text()
    releasing = (ROOT / "RELEASING.md").read_text()
    for text in (comment, releasing):
        flat = " ".join(text.replace("#", " ").split()).lower()
        assert "it does not prove a value is fake" in flat
        assert "a person reviews every new or changed baseline or inventory entry" in flat
        assert ".gitleaks-markers" in flat
    flat = " ".join(releasing.split())
    assert "A stale entry after a rebase" in flat and "--line-hash" in flat and "run the check again until it is clean" in flat
