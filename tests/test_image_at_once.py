"""The image test's pool (cain/tests/image/at-once.sh), on the bash of this machine: several cases at once, red whenever
one fails."""
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]


def pool(most: int, cases: str, functions: str) -> subprocess.CompletedProcess:
    script = f"set -euo pipefail\n. cain/tests/image/at-once.sh\n{functions}\nat_once {most} {cases}\necho all done\n"
    return subprocess.run([shutil.which("bash"), "-c", script], cwd=ROOT, capture_output=True, text=True, timeout=60)


needs_bash = pytest.mark.skipif(not shutil.which("bash") or "system32" in (shutil.which("bash") or "").lower(), reason="no bash here")
SAY = 'say() { echo "$1 begins"; sleep 0.2; echo "$1 ends"; }\n'


@needs_bash
def test_the_pool_runs_every_case_once_with_its_output_whole():
    done = pool(3, '"say a" "say b" "say c" "say d" "say e"', SAY)
    lines = done.stdout.splitlines()
    assert done.returncode == 0 and lines[-1] == "all done", done.stderr
    assert sorted(zip(lines[:-1:2], lines[1:-1:2])) == [(f"{c} begins", f"{c} ends") for c in "abcde"]


@needs_bash
@pytest.mark.parametrize("how", ["false; echo went on", "exit 3", "kill -9 $BASHPID"])
def test_the_pool_is_red_when_a_case_fails_and_names_it(how):
    done = pool(2, '"say a" bad "say b" "say c" "say d" "say e"', SAY + "bad() { echo in bad; " + how + "; }")
    assert done.returncode == 1 and "all done" not in done.stdout and "went on" not in done.stdout
    assert "in bad\nFAIL: bad (exit " in done.stdout and "a begins\na ends\n" in done.stdout
    assert re.search(r"FAIL: bad \(exit \d+\); [34] more cases not started", done.stderr)
