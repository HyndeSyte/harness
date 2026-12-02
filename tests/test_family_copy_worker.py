"""0.25.0, round 2 item 5: the label worker over a real socket, on the loopback only.

A server that takes the connection and never answers stands in for an engine that hangs. Each call
runs in a child process (round 2 item 3) and is ended by the HTTP client itself (connect and read,
inside net.deadline), or killed at the whole-call deadline: one connection open at a time, every one
closed when its call ends, and no process left behind. No outside host is ever reached.
"""
import socket
import threading
import time
from types import SimpleNamespace

from harness import policy
from harness.engines import AnthropicEngine, EngineResult
from harness.family_copy import CALL_TIMEOUT_S, FamilyCopy, facts
from harness.net import UrllibTransport

from test_family_copy import _calls_running, occ


class Silent:
    """Accepts, reads the request, and never answers. Counts what is open at once."""

    def __init__(self):
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(8)
        self.port = self.srv.getsockname()[1]
        self.open = self.most = self.seen = 0
        self.lock = threading.Lock()
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while True:
            try:
                conn, _ = self.srv.accept()
            except OSError:
                return
            threading.Thread(target=self._hold, args=(conn,), daemon=True).start()

    def _hold(self, conn):
        with self.lock:
            self.open += 1
            self.seen += 1
            self.most = max(self.most, self.open)
        try:
            conn.settimeout(30)
            while conn.recv(65536):            # until the client closes it
                pass
        except OSError:
            pass
        finally:
            conn.close()
            with self.lock:
                self.open -= 1

    def close(self):
        self.srv.close()


def test_repeated_timeouts_leave_no_calls_in_flight(tmp_path, ledger):
    srv = Silent()
    try:
        engine = AnthropicEngine(policy.MODELS["claude"], lambda: "test-key",
                                 UrllibTransport(use_env_proxy=False), base=f"http://127.0.0.1:{srv.port}")
        copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York",
                          engine_fn=lambda: engine, call_timeout_s=0.4)
        batch = [(f"k{i}", facts(occ(f"Lunch {i}", uid=f"u{i}"))) for i in range(4)]
        began = time.monotonic()
        out = copy._judge(engine, batch)
        took = time.monotonic() - began
        assert [(lk, res, tried) for lk, res, _, tried in out] == [(f"k{i}", None, True) for i in range(4)]
        assert took < 4 * 0.4 + 1.5                  # each ended at its deadline, not 120 s
        assert srv.seen == 4 and srv.most == 1       # one call in flight at a time
        for _ in range(50):                          # the client closed each socket as it gave up
            if srv.open == 0:
                break
            time.sleep(0.02)
        assert srv.open == 0
        assert not _calls_running()
    finally:
        srv.close()


def test_the_default_is_ten_seconds_on_the_client():
    assert CALL_TIMEOUT_S == 10


class Drip:
    """Answers with HTTP headers, then one body byte at a time, slower than any deadline: an answer
    that never ends but never goes quiet. Counts what is open at once."""

    def __init__(self, every=0.05, bytes_=400):
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(8)
        self.port = self.srv.getsockname()[1]
        self.every, self.bytes = every, bytes_
        self.open = 0
        self.lock = threading.Lock()
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        while True:
            try:
                conn, _ = self.srv.accept()
            except OSError:
                return
            threading.Thread(target=self._drip, args=(conn,), daemon=True).start()

    def _drip(self, conn):
        with self.lock:
            self.open += 1
        try:
            conn.settimeout(5)
            conn.recv(65536)
            conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                         + f"Content-Length: {self.bytes}\r\n\r\n".encode())
            for _ in range(self.bytes):
                conn.sendall(b" ")
                time.sleep(self.every)
        except OSError:
            pass
        finally:
            conn.close()
            with self.lock:
                self.open -= 1

    def close(self):
        self.srv.close()


def test_a_dripping_answer_over_a_real_socket_ends_at_the_deadline(ledger):
    """Gated round, item 2: bytes keep coming, so no single read times out; the call still ends
    within its deadline plus a small margin, as no answer, and closes its socket."""
    srv = Drip()
    try:
        engine = AnthropicEngine(policy.MODELS["claude"], lambda: "test-key",
                                 UrllibTransport(use_env_proxy=False), base=f"http://127.0.0.1:{srv.port}")
        copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York",
                          engine_fn=lambda: engine, call_timeout_s=0.5)
        began = time.monotonic()
        out = copy._judge(engine, [("k0", facts(occ("Lunch")))])
        took = time.monotonic() - began
        assert [(lk, res, tried) for lk, res, _, tried in out] == [("k0", None, True)]
        assert took < 0.5 + 0.5
        for _ in range(100):
            if srv.open == 0:
                break
            time.sleep(0.02)
        assert srv.open == 0
    finally:
        srv.close()


class Stuck:
    """An engine whose call for "slow" never ends and ignores every deadline the HTTP client keeps
    (as a blocked read or a bug in the client would): only the kill from outside can end it."""
    spec = SimpleNamespace(provider="anthropic")

    def complete(self, *, system, user, schema):
        if '"slow"' in user:
            while True:
                time.sleep(60)
        return EngineResult("ok", {"category": "social"}, "claude", "fake-model", 1, 1, 0.0)


def test_a_call_past_the_deadline_is_killed_and_the_next_call_completes(ledger):
    """The deadline is kept from outside the call: the stuck call's process is killed within the
    deadline plus a small margin, as no answer, its slot freed, and the worker goes straight on: the
    following call answers, in the same batch and in a later one on a one-worker pool."""
    from concurrent.futures import ThreadPoolExecutor
    engine = Stuck()
    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="family_copy")
    copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York",
                      engine_fn=lambda: engine, executor=pool, call_timeout_s=0.3)
    try:
        began = time.monotonic()
        out = pool.submit(copy._judge, engine, [("slow", {"title": "slow"}), ("next", {"title": "b"})]).result(timeout=5)
        took = time.monotonic() - began
        assert took < 0.3 + 0.5
        assert [(lk, res is None, tried) for lk, res, _, tried in out] == [("slow", True, True), ("next", False, True)]
        assert out[1][1].output == {"category": "social"}
        assert not _calls_running() and copy._stuck == []
        later = pool.submit(copy._judge, engine, [("later", {"title": "slow"}), ("after", {"title": "c"})]).result(timeout=5)
        assert later[0][1] is None and later[1][1].output == {"category": "social"}
        assert not _calls_running() and copy._stuck == []
    finally:
        pool.shutdown(wait=True)


def test_calls_that_outlive_their_kill_are_bounded(ledger):
    """At most MAX_STUCK call processes still alive after their kill; with that many, the rest of the
    batch waits, with no try counted, and goes on the next read."""
    from harness.family_copy import MAX_STUCK

    class Alive:
        def is_alive(self):
            return True

    engine = Stuck()
    copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York",
                      engine_fn=lambda: engine, call_timeout_s=0.1)
    copy._stuck = [Alive() for _ in range(MAX_STUCK)]
    out = copy._judge(engine, [(f"k{i}", {"title": str(i)}) for i in range(3)])
    assert [tried for *_, tried in out] == [False] * 3


def test_an_answer_too_long_for_one_write_is_a_failure_not_a_hang(ledger):
    """The child's answer is one write of at most MAX_ANSWER bytes, so it arrives whole; a longer
    one comes back as a failure."""
    from harness.family_copy import CallFailed

    class Long:
        spec = SimpleNamespace(provider="anthropic")

        def complete(self, *, system, user, schema):
            return EngineResult("ok", {"category": "x" * 10000}, "claude", "fake-model", 1, 1, 0.0)

    copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York", call_timeout_s=2)
    try:
        copy._call(Long(), "<event>\n{}\n</event>")
        raise AssertionError("no failure")
    except CallFailed as e:
        assert str(e) == "AnswerTooLong"
    assert not _calls_running()


def test_a_connect_that_never_completes_is_ended_by_the_client_itself(ledger):
    """Pull request 133, round 1 item 3: the client's own deadline bounds the connect too, not only
    each read. A listener whose backlog is full never completes the handshake; the call ends inside
    the client's total deadline (before the kill from outside), as no answer, and no call process is
    left behind or counted as stuck."""
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(0)
    port = srv.getsockname()[1]
    filler = socket.create_connection(("127.0.0.1", port), timeout=1)   # fills the backlog
    try:
        engine = AnthropicEngine(policy.MODELS["claude"], lambda: "test-key",
                                 UrllibTransport(use_env_proxy=False), base=f"http://127.0.0.1:{port}")
        copy = FamilyCopy(ledger, SimpleNamespace(client=None), None, tz="America/New_York",
                          engine_fn=lambda: engine, call_timeout_s=1.0)
        began = time.monotonic()
        out = copy._judge(engine, [("k0", facts(occ("Lunch")))])
        took = time.monotonic() - began
        assert [(lk, res, tried) for lk, res, _, tried in out] == [("k0", None, True)]
        assert 0.5 < took < 1.0 + 0.5                 # it did hang, and not for the client's usual 120 s
        assert not _calls_running()
        assert not copy._stuck_full()
    finally:
        filler.close()
        srv.close()
