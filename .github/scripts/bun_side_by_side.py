"""The `bun` job's tests: every test file Bun finds in the folders given, several Bun processes at once.

    python .github/scripts/bun_side_by_side.py cain/tests keeper/tests

The sibling of side_by_side.py, with the same promises:

1. Bun itself lists every test, by its own rules, without running one. A file that doesn't load, or that holds no
   test, fails the job here.
2. Each file is its own Bun process, with its own temp folder and log, AT_ONCE at a time, the largest file first. The
   files in ALONE hold limits of a few seconds on a real clock, or write into the checkout, so they come after, one at a
   time. A file in SHARDS runs as several processes, by its own splitting.
3. Each log is printed whole when its file ends, and what is left in its process group is ended with it.
4. It passes only if every process and every test it reports passed, and exactly those listed ran. Skipped ones are named
   and counted; they fail nothing.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import NamedTuple

from side_by_side import compare, show, stop

AT_ONCE = 4                   # GitHub's runner has 4 processors
LIMIT_S = 15 * 60             # all of it; a hang still gets its log printed
# Bun stops a test that names no limit of its own after 5 seconds. With four files at once that is no sign of a hang.
# The files in ALONE keep Bun's 5.
HANG_MS = 20_000
SHARDS = {"cain/tests/pcjobs.test.ts": ("PCJOBS_SHARD", 2)}
ALONE = tuple(f"cain/tests/{name}.test.ts" for name in (
    "cards-data", "cards-wait-out-restarts", "claude-home", "commitments", "data-upkeep", "discord-send", "expect", "gate",
    "guard-real-usage", "guard-round2", "owned", "pcjobs-shards", "probe", "security-round3", "ship-card",
    "ship-gate-followups", "ship-lock", "spawn", "stays-on")) + tuple(
    f"keeper/tests/{name}.test.ts" for name in ("keeper", "report", "scan-review"))


class Test(NamedTuple):
    file: str
    line: str
    group: str
    name: str

    def __str__(self) -> str:
        return f"{self.file}:{self.line}: {self.group + ' > ' if self.group else ''}{self.name}"


class Job(NamedTuple):
    title: str
    file: str
    env: dict[str, str]


def read(path: Path, mark: str = "skipped") -> tuple[list[Test], list[Test]]:
    """Bun's own report: (every test in it, those marked so). None at all if it isn't there or isn't whole."""
    try:
        cases = list(ET.parse(path).iter("testcase"))
    except (OSError, ET.ParseError):
        return [], []
    every = [(Test(c.get("file", "").replace("\\", "/"), c.get("line", ""), c.get("classname", ""), c.get("name", "")),
              c.find(mark) is not None) for c in cases]
    return [t for t, _ in every], [t for t, marked in every if marked]


def start(args: list[str], root: Path, at: Path, env: dict[str, str]) -> subprocess.Popen:
    """Bun's tests with these arguments, the temp folder, the log and the report all in `at`."""
    (at / "t").mkdir(parents=True)
    temp = dict.fromkeys(("TMPDIR", "TEMP", "TMP"), str(at / "t"))
    with (at / "log").open("wb") as out:
        return subprocess.Popen(["bun", "test", "--reporter=junit", f"--reporter-outfile={at / 'xml'}", *args], cwd=root,
                                env={**os.environ, **temp, **env}, stdin=subprocess.DEVNULL, stdout=out,
                                stderr=subprocess.STDOUT, start_new_session=True)


def listing(folders: list[str], root: Path, at: Path, limit_s: float) -> tuple[list[Test], str]:
    """Every test in the folders, and what is wrong with the list ("" when nothing is)."""
    proc = start(["-t", "(?!)", *folders], root, at, {})          # a pattern no name matches: all listed, none run
    try:
        proc.wait(timeout=limit_s)                                # its exit code is 1 when nothing ran, so it says nothing
    except subprocess.TimeoutExpired:
        return [], "stopped at the time limit"
    finally:
        stop(proc)
    listed, skipped = read(at / "xml")
    found = re.findall(r"(?:Searched|across) (\d+) files?\b", (at / "log").read_text(encoding="utf-8", errors="replace"))
    files = {t.file for t in listed}
    if not found or int(found[-1]) != len(files):
        return listed, f"Bun found {found[-1] if found else 'no'} files and tests in {len(files)} of them"
    if len(listed) != len(skipped):
        return listed, "a test ran while they were listed"
    empty = [f for f in folders if not any(name.startswith(f.rstrip("/") + "/") for name in files)]
    return listed, f"no tests in {', '.join(empty)}" if empty else ""


def run(jobs: list[Job], at_once: int, root: Path, tmp: Path, ends: float) -> tuple[list[str], list[Test], list[Test]]:
    """Runs the jobs, `at_once` at a time: (what went wrong, the tests that finished, those skipped)."""
    wrong, ran, skips, going, waiting = [], [], [], {}, list(jobs)
    try:
        while going or waiting:
            late = time.monotonic() > ends
            if late and waiting:
                wrong.append(f"{len(waiting)} files were not started before the time limit, first: {waiting[0].title}")
                waiting = []
            while waiting and len(going) < at_once:
                job = waiting.pop(0)
                at = Path(tempfile.mkdtemp(dir=tmp, prefix=""))
                at.chmod(0o755)   # like /tmp: a test reads what others could
                longer = [f"--timeout={HANG_MS}"] if at_once > 1 else []
                going[job.title] = start([*longer, f"./{job.file}"], root, at, job.env), at, time.monotonic()
            for title, (proc, at, began) in list(going.items()):
                if proc.poll() is None and not late:
                    continue
                stopped = proc.poll() is None
                stop(proc)
                del going[title]
                show(f"{title}: {time.monotonic() - began:.0f} s, exit {proc.returncode}", at / "log")
                if stopped:
                    wrong.append(f"{title} was stopped at the time limit")
                elif proc.returncode:
                    wrong.append(f"{title} failed (exit {proc.returncode})")
                done, skipped = read(at / "xml")
                if failed := read(at / "xml", "failure")[1] + read(at / "xml", "error")[1]:
                    wrong.append(f"{title}: {len(failed)} failed tests in Bun's report, first: {failed[0]}")
                ran, skips = ran + done, skips + skipped
            time.sleep(0.05)
    finally:
        for proc, _, _ in going.values():
            stop(proc)
    return wrong, ran, skips


def jobs_for(file: str, shards: dict[str, tuple[str, int]]) -> list[Job]:
    if file not in shards:
        return [Job(file, file, {})]
    name, n = shards[file]
    return [Job(f"{file} {k}/{n}", file, {name: f"{k}/{n}"}) for k in range(1, n + 1)]


def main(folders: list[str], root: Path, at_once: int = AT_ONCE, alone: tuple[str, ...] = ALONE,
         shards: dict[str, tuple[str, int]] = SHARDS, limit_s: float = LIMIT_S) -> int:
    ends = time.monotonic() + limit_s
    with tempfile.TemporaryDirectory(prefix="b", ignore_cleanup_errors=True) as folder:
        os.chmod(folder, 0o755)
        tmp = Path(folder)
        listed, problem = listing(folders, root, tmp / "list", limit_s)
        if problem:
            show("listing the tests", tmp / "list" / "log")
            print(f"\nFAILED: the tests could not be listed: {problem}")
            return 1
        files = sorted({t.file for t in listed}, key=lambda f: (-(root / f).stat().st_size, f))
        first = [j for f in files if f not in alone for j in jobs_for(f, shards)]
        last = [j for f in files if f in alone for j in jobs_for(f, shards)]
        print(f"{len(listed)} tests in {len(files)} files: {len(first)} processes, {at_once} at once, then {len(last)} alone")
        wrong, ran, skips = run(first, at_once, root, tmp, ends)
        more, ran_last, skips_last = run(last, 1, root, tmp, ends)
        wrong, ran, skips = wrong + more + compare(listed, ran + ran_last), ran + ran_last, skips + skips_last
    print()
    for t in sorted(skips):
        print(f"skipped: {t}")
    print("FAILED: " + "; ".join(wrong) if wrong else f"{len(ran) - len(skips)} passed, {len(skips)} skipped")
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.exit(main(sys.argv[1:], Path(__file__).resolve().parents[2]))
