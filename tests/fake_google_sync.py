"""An in-process fake of Google Calendar's events.list as the one sync reads it (sync_read.py).

Strict on what the reader relies on: singleEvents=false and showDeleted=true, every event read whole
(a series as one event with its repeat lines, a changed day on its own with recurringEventId and
originalStartTime), deleted ones kept as tombstones, pages, sync tokens, and 410 for a token too old.
It can answer any one request with a status instead. All names and addresses are invented.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, unquote, urlsplit

from harness import google_cal
from harness.net import HttpResponse, TransportError

ADDRESS = "parent.example@gmail.com"
TOKEN = "tok-sync-abcdefgh"
KEY = "stored-key"


class FakeGoogleSync:
    def __init__(self, address: str = ADDRESS, page_size: int = 3):
        self.address = address
        self.page_size = page_size
        self.events: dict[str, dict] = {}       # id -> event, as Google keeps it
        self.changed_at: dict[str, int] = {}    # id -> the version it last changed at
        self.version = 0
        self.oldest_token = 0                   # a sync token older than this answers 410
        self.answers: list = []                 # per list request in turn: None (answer), a status, "drop"
        self.queries: list[dict] = []
        self.n = 0

    # -- what a test does to the calendar -----------------------------------------------------
    def put(self, event: dict) -> dict:
        self.n += 1
        event = {"kind": "calendar#event", "status": "confirmed", **event, "etag": f'"{self.n}"'}
        event.setdefault("iCalUID", f"{event['id']}@google.com")
        self.events[event["id"]] = event
        self.version += 1
        self.changed_at[event["id"]] = self.version
        return event

    def cancel(self, eid: str) -> None:
        """Deleted: Google keeps the id, its status and, for a changed day, which day it was."""
        old = self.events[eid]
        kept = {k: old[k] for k in ("id", "recurringEventId", "originalStartTime", "extendedProperties")
                if k in old and (k != "extendedProperties" or "recurringEventId" in old)}
        self.put({**kept, "status": "cancelled"})

    def expire_tokens(self) -> None:
        self.oldest_token = self.version + 1

    # -- the transport ----------------------------------------------------------------------------
    def request(self, method, url, *, headers=None, json_body=None, body=None, timeout=30):
        parts = urlsplit(url)
        assert parts.scheme == "https" and parts.hostname in google_cal.HOSTS
        assert headers["Authorization"] == "Bearer " + TOKEN
        assert method == "GET", "the reader only reads"
        assert unquote(parts.path) == f"/calendar/v3/calendars/{self.address}/events"
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        self.queries.append(query)
        assert query["singleEvents"] == "false" and query["showDeleted"] == "true"
        assert "timeMin" not in query and "timeMax" not in query
        answer = self.answers.pop(0) if self.answers else None
        if answer == "drop":
            raise TransportError("timeout")
        if answer:
            return HttpResponse(answer, {}, b'{"error": {"code": %d}}' % answer)
        since = 0
        if "syncToken" in query:
            since = int(query["syncToken"].removeprefix("s"))
            if since < self.oldest_token:
                return HttpResponse(410, {}, b'{"error": {"errors": [{"reason": "fullSyncRequired"}]}}')
        offset = int(query.get("pageToken", "p0").removeprefix("p"))
        ids = sorted(i for i, at in self.changed_at.items() if at > since)
        if since == 0:
            ids = sorted(self.events)
        page = ids[offset:offset + self.page_size]
        out = {"kind": "calendar#events"}
        if page:
            out["items"] = [self.events[i] for i in page]
        if offset + self.page_size < len(ids):
            out["nextPageToken"] = f"p{offset + self.page_size}"
        else:
            out["nextSyncToken"] = f"s{self.version}"
        return HttpResponse(200, {}, json.dumps(out).encode())


def client(fake: FakeGoogleSync) -> google_cal.GoogleCalendar:
    """A client already signed in, so no key has to be made for these tests."""
    now = datetime(2026, 12, 10, 12, tzinfo=timezone.utc)
    g = google_cal.GoogleCalendar(fake, lambda: KEY, lambda: now)
    g._token = (KEY, TOKEN, now + timedelta(days=1))
    return g
