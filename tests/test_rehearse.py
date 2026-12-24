"""0.29.5: a version that can't start is refused while its image is built (harness/rehearse.py, run by the Dockerfile).
Each case is the shipped package in a process of its own, as the image runs it, whole or broken in one place."""
import ast
import compileall
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1] / "harness" / "app"
BROKEN = {      # name: (file, what is there, what it becomes, what the build says)
    "exits at once": ("__main__.py", "    scrub_environment()\n    os.umask", "    raise SystemExit(1)\n    os.umask", "SystemExit: 1"),
    "stops quietly": ("__main__.py", "    scrub_environment()\n    os.umask", "    return 0\n    os.umask", "stopped by itself"),
    "records don't open": ("ledger.py", "class Ledger:\n", "class Ledger:\n    def __new__(cls, *a, **k): raise OSError('x')\n", "started degraded"),
    "startup fails": ("controller.py", "        if not self.ledger.integrity_ok():", "        if self.nothing:", "startup failed (AttributeError"),
    "loop fails": ("controller.py", "        self.commands.handle_pending()", "        self.commands.nothing()", "tick failed (AttributeError"),
    "loop skips its work": ("controller.py", "        if not self._discord_ready():", "        if True:", "without doing its work"),
    "an error only logged, even in the stop": ("__main__.py", "        controller.drain_on_stop() ", "        log.error('x') ", "1 error line(s)"),
    "records don't move": ("migrate.py", "    check_steps(STEPS, ledger)\n    sweep =", "    raise OSError('x')\n    sweep =", "records didn't move over. "),
    "Cain can't reach it": ("handover.py", "    srv = ThreadingHTTPServer(", "    raise OSError('x')\n    srv = ThreadingHTTPServer(", "it says ok. "),
    "fails, and its scrub too": ("__main__.py", "    scrub_environment()\n    os.umask", "    from . import scrub; scrub.scrub = None; raise OSError('x')\n    os.umask", "the rehearsal failed (OSError)"),
    "hangs": ("controller.py", "        self.commands.handle_pending()", "        import time; time.sleep(999)", "Timeout"),
}
# Local time is New York's: month ends, both clock changes, New Year in both zones, a leap day, a far year.
DAYS = ["2026-02-01T04:59:59", "2026-03-08T06:59:59", "2026-11-01T05:59:59", "2026-12-31T23:59:59", "2027-01-01T04:59:59",
        "2028-02-29T04:59:59", "2039-12-31T12:00:00"]


def run(app: Path, *args) -> tuple[int, str]:
    env = {**os.environ, "TMPDIR": str(app.parent), "TZ": "Pacific/Kiritimati"}      # neither zone is the builder's
    r = subprocess.run([sys.executable, "-m", "harness.rehearse", *args], cwd=app, env=env, capture_output=True, text=True,
                       errors="replace", timeout=120)
    return r.returncode, r.stdout + r.stderr


@pytest.fixture(scope="module")
def ran(tmp_path_factory):
    def broken(name):
        file, was, now, _ = BROKEN[name]
        app = tmp_path_factory.mktemp("app") / "app"
        shutil.copytree(whole, app)
        limit = 15 if name == "hangs" else 100
        for f, a, b in ((file, was, now), ("rehearse.py", "LIMIT_S = 300", f"LIMIT_S = {limit}")):
            text = (app / "harness" / f).read_text(encoding="utf-8")
            assert text.count(a) == 1, (f, a)
            (app / "harness" / f).write_text(text.replace(a, b), encoding="utf-8")
        return run(app)
    whole = tmp_path_factory.mktemp("whole") / "app"
    shutil.copytree(APP, whole, ignore=shutil.ignore_patterns("__pycache__"))
    compileall.compile_dir(whole, quiet=2)
    with ThreadPoolExecutor(4) as pool:
        days = [pool.submit(run, whole, *a) for a in [(), *((d + "+00:00",) for d in DAYS)]]
        bad = {name: pool.submit(broken, name) for name in BROKEN}
        return [d.result() for d in days], {name: b.result() for name, b in bad.items()}


def test_this_version_passes_on_any_day(ran):
    for (code, out), day in zip(ran[0], ["2026-06-10T15", *DAYS]):
        assert code == 0 and "rehearsal passed" in out, (day, out[-1500:])
        at = datetime.fromisoformat(day)           # and it was that day: the log's own time, a few seconds later
        assert any(f", {(at + timedelta(minutes=m)).isoformat()[:13]}" in out for m in (0, 1)), (day, out[-1500:])


@pytest.mark.parametrize("name", BROKEN)
def test_a_version_that_cannot_run_fails_the_build(ran, name):
    code, out = ran[1][name]
    assert code != 0 and BROKEN[name][3] in out and "rehearsal passed" not in out, out[-1500:]


def test_nothing_reads_a_clock_the_rehearsal_does_not_set():
    other = re.compile(r"time_ns\(|localtime\(\)|gmtime\(\)|\bctime\(\)|datetime\.utcnow\(|from time import|CURRENT_TIMESTAMP|\(\s*'now'"
                       r"|time\.strftime\([^,()]*\)")
    for py in (APP / "harness").glob("*.py"):
        assert not other.findall(py.read_text(encoding="utf-8")), py.name


def test_nothing_runs_before_the_clock_and_the_network_are_set():
    """`python3 -m harness.rehearse` runs harness/__init__.py first: a docstring and the version, no more."""
    doc, version = ast.parse((APP / "harness" / "__init__.py").read_text(encoding="utf-8")).body
    assert isinstance(doc.value, ast.Constant) and isinstance(version.value, ast.Constant) and version.targets[0].id == "__version__"


def test_the_network_is_shut_whatever_is_called():
    calls = ["socket.create_connection(a)", "socket.socket().connect(a)", "socket.socket().connect_ex(a)", "socket.gethostbyname('localhost')",
             "socket.gethostbyname_ex('localhost')", "socket.gethostbyaddr('127.0.0.1')", "socket.getnameinfo(a, 0)", "socket.getaddrinfo(*a)",
             "socket.socket(type=socket.SOCK_DGRAM).sendto(b'x', a)", "http.client.HTTPConnection(*a).request('GET', '/')",
             "urllib.request.urlopen('http://%s:%d/' % a)", "imaplib.IMAP4_SSL(*a)", "subprocess.run([sys.executable, '-V'])", "os.system('exit')"]
    code = ("import http.client, imaplib, os, socket, subprocess, sys, urllib.error, urllib.request\nfrom harness import rehearse\n"
            "s = socket.create_server(('127.0.0.1', 0)); a = s.getsockname(); s.settimeout(1); sys.addaudithook(rehearse.shut)\n"
            f"for c in {calls!r}:\n    try: eval(c); print('WENT', c)\n"
            "    except ConnectionRefusedError: pass\n    except urllib.error.URLError as e: assert isinstance(e.reason, ConnectionRefusedError)\n"
            "try: s.accept(); print('WENT')\nexcept TimeoutError: print('nothing came')\nsocket.create_server(('127.0.0.1', 0))\n")
    r = subprocess.run([sys.executable, "-c", code], cwd=APP, capture_output=True, text=True, timeout=60)
    assert r.stdout.split("\n")[:-1] == ["nothing came"] and r.returncode == 0, r.stdout + r.stderr


def test_the_image_runs_it():
    docker = (APP.parent / "Dockerfile").read_text(encoding="utf-8")
    assert ('&& { TMPDIR=/tmp/rehearsal python3 -m harness.rehearse || { echo "REHEARSAL" FAILED: not installed; exit 1; }; } \\\n'
            "    && rm -rf /tmp/rehearsal\n") in docker
    assert "REHEARSAL FAILED" not in docker        # Docker prints lines of this file when any step fails; the log is searched for it
