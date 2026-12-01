"""0.25.0, round 2 item 5: the label worker over a real socket, on the loopback only.

A server that takes the connection and never answers stands in for an engine that hangs. Each call
is ended by the HTTP client itself (connect and read, inside net.deadline), in the worker's own
thread: one connection open at a time, every one closed when its call ends, and no thread left
behind. No outside host is ever reached.
"""
import socket
import threading
import time
from types import SimpleNamespace

from harness import policy
from harness.engines import AnthropicEngine
from harness.family_copy import CALL_TIMEOUT_S, FamilyCopy, facts
from harness.net import UrllibTransport

from test_family_copy import occ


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
        assert not [t for t in threading.enumerate() if t.name == "family_copy_call"]
    finally:
        srv.close()


def test_the_default_is_ten_seconds_on_the_client():
    assert CALL_TIMEOUT_S == 10
