"""The `bun` job's runner (.github/scripts/bun_side_by_side.py): one Bun process per test file, several at once. Red
whenever anything fails, is stopped, ends early or is left out."""
import importlib.util
import os
import re
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / ".github" / "scripts"
sys.path.insert(0, str(SCRIPTS))
try:
    spec = importlib.util.spec_from_file_location("bun_side_by_side", SCRIPTS / "bun_side_by_side.py")
    bsbs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bsbs)
finally:
    sys.path.remove(str(SCRIPTS))

needs_bun = pytest.mark.skipif(not shutil.which("bun"), reason="Bun isn't installed here")
TOP = 'import { expect, test } from "bun:test";\n'
GOOD = TOP + 'test("a", () => expect(1).toBe(1));\ntest("b", () => {});\n'


def repo(folder: Path, **files: str) -> Path:
    (folder / "t").mkdir()
    for name, text in files.items():
        (folder / "t" / f"{name}.test.ts").write_text(text)
    return folder


def go(root: Path, capfdbinary, folders=("t",), **kw) -> tuple[int, str, str]:
    code = bsbs.main(list(folders), root, **{"at_once": 2, "alone": (), "shards": {}, **kw})
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    return code, out, out.splitlines()[-1]


@needs_bun
def test_all_passing_is_green_each_file_once_and_the_skips_named(tmp_path, capfdbinary):
    some = TOP + 'import { describe } from "bun:test";\ndescribe("set", () => { test.skip("later", () => {}); test("now", () => {}); });\n'
    code, out, last = go(repo(tmp_path, one=GOOD, some=some, clock=GOOD), capfdbinary, alone=("t/clock.test.ts",))
    assert code == 0, out
    assert "6 tests in 3 files: 2 processes, 2 at once, then 1 alone" in out
    assert [out.count(f"===== t/{f}.test.ts: ") for f in ("one", "some", "clock")] == [1, 1, 1]
    assert out.index("===== t/clock") > max(out.index("===== t/one"), out.index("===== t/some"))
    assert "skipped: t/some.test.ts:3: set > later" in out and last == "5 passed, 1 skipped"


@needs_bun
@pytest.mark.parametrize("bad, says", [
    (TOP + 'test("x", () => expect(1).toBe(2));\n', r"t/bad\.test\.ts failed \(exit 1\)"),
    (TOP + 'test("x", () => process.exit(0));\ntest("y", () => {});\n', r"2 listed tests never finished, first: t/bad\.test\.ts"),
    (TOP + 'test("x", () => process.kill(process.pid, 9));\n', r"t/bad\.test\.ts failed \(exit -?\d+\)"),
    (TOP + 'test("x " + process.pid, () => {});\n', r"1 listed tests never finished.*1 tests ran that were not listed"),
], ids=["fails", "ends early", "killed", "another test"])
def test_a_file_that_goes_wrong_is_red_and_the_rest_still_run(tmp_path, capfdbinary, bad, says):
    code, out, last = go(repo(tmp_path, good=GOOD, bad=bad), capfdbinary)
    assert code == 1 and last.startswith("FAILED: ") and re.search(says, last), out
    assert "===== t/good.test.ts: " in out


@needs_bun
@pytest.mark.parametrize("bad", ['throw new Error("won\'t load");\n', "export {};\n"], ids=["doesn't load", "holds no test"])
def test_a_file_that_lists_nothing_is_red(tmp_path, capfdbinary, bad):
    code, out, last = go(repo(tmp_path, good=GOOD, bad=bad), capfdbinary)
    assert code == 1 and "could not be listed: Bun found 2 files and tests in 1 of them" in last, out


@needs_bun
def test_a_failed_test_in_buns_report_is_red_whatever_the_exit_code(tmp_path, capfdbinary, monkeypatch):
    real = bsbs.stop

    def stop(proc):
        real(proc)
        proc.returncode = 0
    monkeypatch.setattr(bsbs, "stop", stop)
    code, out, last = go(repo(tmp_path, bad=TOP + 'test("x", () => expect(1).toBe(2));\n'), capfdbinary)
    assert code == 1 and last == "FAILED: t/bad.test.ts: 1 failed tests in Bun's report, first: t/bad.test.ts:2: x", out


@needs_bun
def test_only_the_files_at_once_get_the_longer_limit(tmp_path, capfdbinary):
    slow = TOP + 'test("x", async () => { await Bun.sleep(5600); });\n'
    code, out, last = go(repo(tmp_path, lane=slow, clock=slow), capfdbinary, alone=("t/clock.test.ts",))
    assert code == 1 and "t/clock.test.ts failed (exit 1)" in last and "t/lane" not in last, out


@needs_bun
def test_a_folder_without_tests_is_red(tmp_path, capfdbinary):
    root = repo(tmp_path, good=GOOD)
    (root / "empty").mkdir()
    code, out, last = go(root, capfdbinary, folders=("t", "empty"))
    assert code == 1 and "no tests in empty" in last, out


@needs_bun
def test_a_hang_is_stopped_at_the_limit_with_its_log_and_what_waits_is_named(tmp_path, capfdbinary):
    hang = TOP + 'console.log("before"); test("x", async () => { await new Promise((r) => setTimeout(r, 1e6)); }, 1e6);\n'
    code, out, last = go(repo(tmp_path, hang=hang, zlast="// a\n" + GOOD), capfdbinary, at_once=1, limit_s=6)
    assert code == 1 and "t/hang.test.ts was stopped at the time limit" in last and "before" in out, out
    assert "1 files were not started before the time limit, first: t/zlast.test.ts" in last


@needs_bun
def test_a_file_that_splits_itself_must_still_run_every_test(tmp_path, capfdbinary):
    text = TOP + ('const k = Number(process.env.PART?.split("/")[0] ?? 0);\n'
                  'for (const n of [1, 2, 3]) if (!k || n % 2 === k % 2) test("n" + n, () => {});\n')
    root = repo(tmp_path, big=text)
    code, out, last = go(root, capfdbinary, shards={"t/big.test.ts": ("PART", 2)})
    assert code == 0 and "===== t/big.test.ts 2/2: " in out and last == "3 passed, 0 skipped", out
    (root / "t" / "big.test.ts").write_text(text.replace("[1, 2, 3]", "k ? [1, 2] : [1, 2, 3]"))
    code, out, last = go(root, capfdbinary, shards={"t/big.test.ts": ("PART", 2)})
    assert code == 1 and "1 listed tests never finished, first: t/big.test.ts:3: n3" in last, out


def test_every_file_named_in_the_runner_is_there():
    assert [f for f in (*bsbs.ALONE, *bsbs.SHARDS) if not (ROOT / f).is_file()] == []
