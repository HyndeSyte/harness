"""The image test's pool (cain/tests/image/at-once.sh), on the bash of this machine: several cases at once, red whenever
one fails."""
import re
import shutil
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def pool(most, cases: str, functions: str) -> subprocess.CompletedProcess:
    script = f"set -euo pipefail\n. cain/tests/image/at-once.sh\n{functions}\nat_once {most} {cases}\necho all done ${{at_once_passed:-}}\n"
    return subprocess.run([shutil.which("bash"), "-c", script], cwd=ROOT, capture_output=True, text=True, timeout=60)


needs_bash = pytest.mark.skipif(not shutil.which("bash") or "system32" in (shutil.which("bash") or "").lower(), reason="no bash here")
SAY = 'say() { echo "$1 begins"; sleep 0.2; echo "$1 ends"; finished; }\n'


@needs_bash
def test_the_pool_runs_every_case_once_with_its_output_whole():
    done = pool(3, '"say a" "say b" "say c" "say d" "say e"', SAY)
    lines = [x for x in done.stdout.splitlines() if not x.startswith("started: ")]
    assert done.returncode == 0 and lines[-1] == "all done 5", done.stderr
    assert [x for x in done.stdout.splitlines() if x not in lines] == [f"started: say {c}" for c in "abcde"]
    assert sorted(zip(lines[:-1:2], lines[1:-1:2])) == [(f"{c} begins", f"{c} ends") for c in "abcde"]


@needs_bash
@pytest.mark.parametrize("how", ["false; echo went on", "exit 3", "kill -9 $BASHPID"])
def test_the_pool_is_red_when_a_case_fails_and_names_it(how):
    done = pool(2, '"say a" bad "say b" "say c" "say d" "say e"', SAY + "bad() { echo in bad; " + how + "; }")
    assert done.returncode == 1 and "all done" not in done.stdout and "went on" not in done.stdout
    assert "in bad\nFAIL: bad (exit " in done.stdout and "a begins\na ends\n" in done.stdout
    assert re.search(r"FAIL: bad \(exit \d+\); [34] more cases not started", done.stderr)


@needs_bash
@pytest.mark.parametrize("how", ["exit 0", "return 0"])
def test_a_case_that_ends_well_before_its_end_is_red(how):
    done = pool(2, '"say a" early', SAY + "early() { " + how + "; finished; }")
    assert done.returncode == 1 and "FAIL: early (exit 0, before its end)" in done.stderr


@needs_bash
@pytest.mark.parametrize("most", ["0", "-1", "''", "many", "08", "1.5"])
def test_a_pool_size_that_is_no_whole_number_from_1_stops_it(most):
    done = pool(most, '"say a"', SAY)
    assert done.returncode == 1 and "cases at once must be a whole number from 1" in done.stderr


@needs_bash
def test_a_case_the_pool_lost_track_of_is_red_and_named():
    done = pool(1, '"say a" "say b"', SAY + "wait() { sleep 0.1; unset pid; return 127; }")
    assert done.returncode == 1 and "lost track of (wait gave 127): say a; 1 more cases not started" in done.stderr
    assert "--- say a, not finished:\na begins\n" in done.stdout


@needs_bash
def test_past_the_limit_what_still_runs_is_named_printed_and_ended(tmp_path):
    late = (tmp_path / "late").as_posix()
    hang = f"hang() {{ echo waiting; (sleep 5; echo x > '{late}') ; finished; }}\nleft_running() {{ echo containers ended; }}\n"
    began = time.monotonic()
    done = pool(2, '"say a" hang hang "say b"', SAY + hang + "AT_ONCE_LIMIT_S=2")
    assert done.returncode == 1 and "a begins\na ends\n" in done.stdout, done.stderr
    assert "not finished after 2 s: hang; hang; 1 more cases not started" in done.stderr
    assert done.stdout.count("--- hang, not finished:\nwaiting\n") == 2 and "containers ended" in done.stdout
    time.sleep(max(0, began + 7 - time.monotonic()))
    assert not Path(late).exists()
