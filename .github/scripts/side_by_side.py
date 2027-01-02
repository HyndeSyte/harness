"""The `pytest` job: every test pytest finds, run as several pytest processes at once.

    python .github/scripts/side_by_side.py

1. pytest itself lists every test, by its own rules, so a new test file is in without being named here.
2. The files are split into PARTS by size. The files in ALONE hold limits of a few seconds on a real clock, so they
   run after the parts, with the machine to themselves.
3. Each part is its own process with its own temp folder and log. Each log is printed whole, and what a part left
   running in its own process group is ended with it.
4. It passes only if every part passed and the tests that ran are exactly the tests listed in step 1, so a part that
   stopped early, ran nothing or lost a file fails the job even if it said it was fine. Skipped tests
   are named with their reasons and counted, and so are files that skip themselves whole; they fail nothing.
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from collections import Counter
from pathlib import Path

PARTS = 4                     # GitHub's runner has 4 cores
LIMIT_S = 15 * 60             # all of it: below the job's own limit, so a hang still gets its log printed
OPTIONS = ["-q", "-p", "no:cacheprovider"]
ALONE = tuple(f"tests/test_{name}.py" for name in (
    "bun_side_by_side", "cain_stays_on", "digest_waiting_lines", "discord_keeper", "e2e", "handover_round5", "handover_round6",
    "handover_round7", "handover_round12", "handover_round13", "handover_round14_taps", "handover_round15_taps",
    "handover_round16_restore", "handover_round29_taps", "ical", "link_send_deadline", "net_deadline", "outbox_round26", "review_fixes",
    "side_by_side", "watch", "words_match"))


class Recorder:
    """Writes each test's id to a file: when listed, or once it has run. Skips go to a second file, with the reason."""

    def __init__(self, path: str):
        self.path, self.count = Path(path), 0

    def _add(self, ids: list[str]) -> None:
        self.count += len(ids)
        with self.path.open("a", encoding="utf-8") as f:
            f.writelines(json.dumps(i) + "\n" for i in ids)

    def pytest_runtest_logreport(self, report):
        if report.skipped and not hasattr(report, "wasxfail"):            # an expected failure ran: not a skip
            why = report.longrepr[2] if isinstance(report.longrepr, tuple) else str(report.longrepr)
            with self.path.with_suffix(".skips").open("a", encoding="utf-8") as f:
                f.write(json.dumps([report.nodeid, why]) + "\n")

    def pytest_collectreport(self, report):
        if report.skipped:                                    # a whole file, by importorskip or skip at its top
            with self.path.with_suffix(".files").open("a", encoding="utf-8") as f:
                f.write(json.dumps([report.nodeid, str(report.longrepr[2])]) + "\n")

    def pytest_collection_finish(self, session):
        if session.config.option.collectonly:
            self._add([item.nodeid for item in session.items])

    def pytest_runtest_logfinish(self, nodeid):
        self._add([nodeid])


def split(files: dict[str, int], parts: int) -> list[list[str]]:
    """{file: size} into at most `parts` lists: the largest first, each into the lightest list so far."""
    out: list[list[str]] = [[] for _ in range(min(parts, len(files)))]
    weight = [0] * len(out)
    for name in sorted(files, key=lambda n: (-files[n], n)):
        i = weight.index(min(weight))
        out[i].append(name)
        weight[i] += files[name]
    return out


def start(args: list[str], root: Path, ids: Path, log: Path) -> subprocess.Popen:
    with log.open("wb") as out:
        return subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "--one", str(ids), *OPTIONS, *args], cwd=root,
                                stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                start_new_session=True)


def stop(proc: subprocess.Popen) -> None:
    """The process and, on Linux, what its tests left in its own process group, also when it has ended itself."""
    if os.name == "posix":
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    else:
        proc.kill()
    proc.wait()


def read_ids(path: Path) -> list:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()] if path.exists() else []


def whole(ids: Path) -> bool:
    """The process reached its end: it wrote how many ids it had written, and they are all there."""
    count = ids.with_suffix(".count")
    return count.exists() and count.read_text() == str(len(read_ids(ids)))


def show(title: str, log: Path) -> None:
    print(f"\n===== {title} =====", flush=True)
    sys.stdout.buffer.write(log.read_bytes())
    sys.stdout.flush()


def run(groups: dict[str, list[str]], root: Path, tmp: Path, ends: float) -> tuple[list[str], list[str]]:
    """Runs the groups at once: (what went wrong, the ids of the tests that ran)."""
    wrong, ran, began, going = [], [], time.monotonic(), {}
    try:
        for name, files in groups.items():
            going[name] = start([f"--basetemp={tmp / name}", *files], root, tmp / f"{name}.ids", tmp / f"{name}.log")
        while going:
            late = time.monotonic() > ends
            for name, proc in list(going.items()):
                if proc.poll() is None and not late:
                    continue
                stopped = proc.poll() is None
                stop(proc)
                del going[name]
                took = f"{time.monotonic() - began:.0f} s"
                show(f"{name}: {len(groups[name])} files, {took}, exit {proc.returncode}", tmp / f"{name}.log")
                if stopped:
                    wrong.append(f"{name} was stopped at the time limit")
                elif proc.returncode:
                    wrong.append(f"{name} failed (exit {proc.returncode})")
                elif not whole(tmp / f"{name}.ids"):
                    wrong.append(f"{name}: exit 0, but it did not finish")
                ran += read_ids(tmp / f"{name}.ids")
            time.sleep(0.2)
    finally:
        for proc in going.values():
            stop(proc)
    return wrong, ran


def compare(listed: list[str], ran: list[str]) -> list[str]:
    """What differs between the tests listed and the tests that ran, each counted."""
    missing, extra = Counter(listed) - Counter(ran), Counter(ran) - Counter(listed)
    return ([f"{missing.total()} listed tests never finished, first: {min(missing)}"] if missing else []) + (
        [f"{extra.total()} tests ran that were not listed, first: {min(extra)}"] if extra else [])


def main(root: Path, parts: int = PARTS, alone: tuple[str, ...] = ALONE, limit_s: float = LIMIT_S) -> int:
    ends = time.monotonic() + limit_s
    with tempfile.TemporaryDirectory(prefix="tests-", ignore_cleanup_errors=True) as folder:
        tmp = Path(folder)
        lister = start(["--collect-only"], root, tmp / "listed.ids", tmp / "listed.log")
        try:
            code = lister.wait(timeout=limit_s)
        except subprocess.TimeoutExpired:
            code = "none: stopped at the time limit"
        finally:
            stop(lister)
        listed = read_ids(tmp / "listed.ids")
        if not code and not whole(tmp / "listed.ids"):
            code = "0, but the list is not whole"
        if code or not listed:
            show("listing the tests", tmp / "listed.log")
            print(f"\nFAILED: the tests could not be listed (exit {code}, {len(listed)} tests)")
            return 1
        files = {name: (root / name).stat().st_size for name in {i.split("::")[0] for i in listed}}
        last = sorted(f for f in files if f in alone)
        first = split({f: size for f, size in files.items() if f not in alone}, parts)
        print(f"{len(listed)} tests in {len(files)} files: {len(first)} parts at once, then {len(last)} files alone")
        wrong, ran = run({f"part-{n}": names for n, names in enumerate(first, 1)}, root, tmp, ends)
        if last and time.monotonic() >= ends:
            wrong.append("the files that run alone were not started: the time limit had passed")
        elif last:
            more, ran_last = run({"alone": last}, root, tmp, ends)
            wrong, ran = wrong + more, ran + ran_last
        wrong += compare(listed, ran)
        skipped_files = read_ids(tmp / "listed.files")
        skips = dict(s for path in sorted(tmp.glob("*.skips")) for s in read_ids(path))
    print()
    for name, why in skips.items():
        print(f"skipped: {name}: {why}")
    for name, why in skipped_files:
        print(f"skipped file: {name}: {why}")
    files_too = f", {len(skipped_files)} files skipped whole" if skipped_files else ""
    print("FAILED: " + "; ".join(wrong) if wrong else f"{len(ran) - len(skips)} passed, {len(skips)} skipped{files_too}")
    return 1 if wrong else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--one"]:
        import pytest
        sys.path[0] = os.getcwd()                             # as `python -m pytest` has it
        recorder = Recorder(sys.argv[2])
        result = pytest.main(sys.argv[3:], plugins=[recorder])
        if result == 0:
            recorder.path.with_suffix(".count").write_text(str(recorder.count))   # the last word: the ids are all there
        sys.exit(result)
    sys.stdout.reconfigure(errors="backslashreplace")
    sys.exit(main(Path(__file__).resolve().parents[2]))
