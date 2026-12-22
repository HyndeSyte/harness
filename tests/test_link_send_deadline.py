"""0.24.7, round 1 of the review of the change that supersedes #117: a card's send to Cain's link has a deadline of
its own, well inside the outbox's in-flight lease, and the send is aborted when it fires, even while an answer
trickles in a byte at a time (which a socket timeout alone never stops). A local server only; no network."""
import http.server
import threading
import time

import pytest

from harness import cain_relay, outbox as outbox_mod
from harness.cain_relay import CainLink, LinkError


def test_the_send_deadline_is_inside_the_lease_and_aborts_a_trickling_answer():
    assert 2 * cain_relay.SEND_DEADLINE_S + 60 <= outbox_mod.LEASE_S

    class Slow(http.server.BaseHTTPRequestHandler):
        def do_POST(self):                                         # noqa: N802
            self.rfile.read(int(self.headers.get("content-length") or 0))
            self.send_response(200)
            self.send_header("content-length", "1000")
            self.end_headers()
            try:
                for _ in range(100):                               # a byte at a time, never a socket timeout
                    self.wfile.write(b" ")
                    self.wfile.flush()
                    time.sleep(0.05)
            except OSError:
                pass

        def log_message(self, *a):
            pass
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Slow)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        link = CainLink(lambda: "t" * 40, host="127.0.0.1", port=srv.server_address[1], timeout=2)
        began = time.monotonic()
        with pytest.raises(LinkError) as got:
            link._call("POST", "/card", {"text": "x"}, op="o", deadline=0.5)
        assert time.monotonic() - began < 2 and got.value.code == 0 and "Deadline" in got.value.description
    finally:
        srv.shutdown()
