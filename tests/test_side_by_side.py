"""The `pytest` job's runner (.github/scripts/side_by_side.py): several pytest processes at once, red whenever one
fails, is stopped, ends early or runs nothing, and whenever a listed test did not run."""
import importlib.util
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("side_by_side", ROOT / ".github" / "scripts" / "side_by_side.py")
sbs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sbs)

GOOD = "def test_a(tmp_path):\n    assert tmp_path.is_dir()\n\ndef test_b():\n    pass\n"


def repo(folder: Path, **files: str) -> Path:
    (folder / "tests").mkdir()
    (folder / "pytest.ini").write_text("[pytest]\n")
    for name, text in files.items():
        (folder / "tests" / f"test_{name}.py").write_text(text)
    return folder


def go(root: Path, capfdbinary, **kw) -> tuple[int, str]:
    code = sbs.main(root, **{"parts": 2, "alone": (), **kw})
    return code, capfdbinary.readouterr().out.decode("utf-8", "replace")


def test_all_passing_is_green_and_a_file_nobody_named_is_run(tmp_path, capfdbinary):
    root = repo(tmp_path, one=GOOD, two=GOOD, clock=GOOD)
    (root / "other").mkdir()
    (root / "other" / "new_test.py").write_text(GOOD)                       # pytest's other name for a test file
    code, out = go(root, capfdbinary, alone=("tests/test_clock.py",))
    assert code == 0, out
    assert "8 tests in 4 files: 2 parts at once, then 1 files alone" in out
    assert "===== part-1: " in out and "===== part-2: " in out and "===== alone: 1 files" in out
    assert "All 8 tests ran, every part passed." in out


@pytest.mark.parametrize("bad, said", [
    ("def test_x():\n    assert 1 == 2, 'the reason'\n", "failed (exit 1)"),
    ("import os\ndef test_x():\n    os._exit(0)\n", "1 listed tests never finished, first: tests/test_bad.py::test_x"),
    ("import pytest\ndef test_x():\n    pytest.exit('enough', returncode=0)\n", "1 listed tests never finished"),
    ("import os\ndef test_x():\n    os.abort()\n", "failed (exit "),
    # Listed, then empty in its own process: a part that collects nothing.
    ("import sys\nif '--collect-only' in sys.argv:\n    def test_x():\n        pass\n", "failed (exit 5)"),
], ids=["fails", "ends early and says 0", "exits with 0", "dies", "collects nothing"])
@pytest.mark.parametrize("alone", [(), ("tests/test_bad.py",)], ids=["in a part", "alone"])
def test_one_bad_half_is_red_and_the_other_still_shown(tmp_path, capfdbinary, bad, said, alone):
    code, out = go(repo(tmp_path, good=GOOD, bad=bad), capfdbinary, alone=alone)
    assert code == 1 and "FAILED: " in out and said in out.rsplit("FAILED: ", 1)[1], out
    assert "2 passed" in out
    if "the reason" in bad:
        assert "the reason" in out


@pytest.mark.parametrize("files", [{}, {"broken": "import nothing_by_this_name\n", "good": GOOD}], ids=["none", "broken"])
def test_nothing_to_list_or_a_file_that_cannot_be_read_is_red(tmp_path, capfdbinary, files):
    code, out = go(repo(tmp_path, **files), capfdbinary)
    assert code == 1 and "FAILED: the tests could not be listed" in out


def test_a_hang_is_stopped_at_the_limit_and_its_log_printed(tmp_path, capfdbinary):
    hang = "import time\ndef test_x():\n    print('here', flush=True)\n    time.sleep(600)\n"
    root = repo(tmp_path, good=GOOD, hang=hang)
    (root / "pytest.ini").write_text("[pytest]\nfaulthandler_timeout = 1\naddopts = -s\n")
    (tmp_path / "logs").mkdir()
    began = time.monotonic()
    wrong, ran = sbs.run({"part-1": ["tests/test_good.py"], "part-2": ["tests/test_hang.py"]}, root,
                         tmp_path / "logs", began + 12)
    out = capfdbinary.readouterr().out.decode("utf-8", "replace")
    assert wrong == ["part-2 was stopped at the time limit"] and len(ran) == 2
    assert "here" in out and "test_hang.py\", line 4 in test_x" in out         # pytest.ini's stack names the place
    assert time.monotonic() - began < 60


def test_the_split_is_steady_and_loses_nothing():
    files = {f"t{n}": n * 7 % 50 for n in range(60)}
    halves = sbs.split(files, 4)
    assert sorted(f for h in halves for f in h) == sorted(files) and len(halves) == 4
    assert halves == sbs.split(dict(reversed(files.items())), 4)
    weights = [sum(files[f] for f in h) for h in halves]
    assert max(weights) - min(weights) <= 50
    assert sbs.split({"only": 1}, 4) == [["only"]]                           # never a part with no files


def test_a_test_lost_or_run_twice_is_told():
    assert sbs.compare(["a", "b"], ["b", "a"]) == []
    assert sbs.compare(["a", "b"], ["a"]) == ["1 listed tests never finished, first: b"]
    assert sbs.compare(["a"], ["a", "a"]) == ["1 tests ran that were not listed, first: a"]


def test_the_files_that_run_alone_are_there():
    assert [f for f in sbs.ALONE if not (ROOT / f).is_file()] == []
