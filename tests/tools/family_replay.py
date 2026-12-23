"""Family writes against the installed release (Harness 0.24.0, sixth round).

One scenario of recorded reads of his Gmail calendar's secret feed (full reads, one cut short, a
"this and following" split, a single cancellation, five appointments gone at once), with a Family
event he goes to, through the real sync loop. What it records: every write to Google (method,
title, start, end), read by read, and how many map lookups were made.

Run on main's code it is what the installed release writes for Family. Run on this head with the
drive dry run on, it must be exactly the same: his own appointments' drives are only logged.

Main's commit is chosen by mains_code.baseline. installed() takes its harness and tests from git into a
temporary folder, puts this file beside them and runs it there with pytest, so main's code runs with its
own test doubles. If that can't be done the test fails. Nothing here touches the network: Google, the map
and Family are the tests' fakes.

Only the Family path is compared: writes of blocks marked as his own appointments' drives, and the
map lookups made for his own appointments (drive.Drives.lookups, per path), are reported apart.
"""
from __future__ import annotations

import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

OUT_ENV = "FAMILY_REPLAY_OUT"
FEED_URL = "https://calendar.google.com/calendar/ical/parent%40gmail.com/private-0123456789abcdef/basic.ics"


def scenario(rig, monkeypatch, *, dry: bool = True) -> dict:
    """The recorded reads through the rig's real sync loop: {"writes": [[...], ...], "lookups": n}."""
    from urllib.parse import unquote, urlsplit

    from harness import calendar_feed, drive, google_cal
    from harness.net import HttpResponse
    from fakes import SyncExecutor
    from test_family_copy import GMAIL, NY, TZ, seed, when
    from test_meaning_live import CLINIC, PARK, goes, judged

    monkeypatch.setattr(drive, "MAX_REQUESTS_PER_READ", 2)       # lookups scarce: who goes first matters
    if dry:
        rig.gm.own_dry_fn = lambda: True

    def u(t):
        return t.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")

    def vev(uid, title, start, hours=1, place="", rrule=""):
        lines = ["BEGIN:VEVENT", f"UID:{uid}", f"DTSTAMP:{u(start)}", f"DTSTART:{u(start)}",
                 f"DTEND:{u(start + timedelta(hours=hours))}", f"SUMMARY:{title}"]
        if place:
            lines.append("LOCATION:" + place.replace(",", "\\,"))
        if rrule:
            lines.append("RRULE:" + rrule)
        return "\r\n".join([*lines, "END:VEVENT"])

    padding = [vev(f"old-{i}", f"Old thing {i}", datetime(2020, 1, 1, 9, tzinfo=NY) + timedelta(days=i))
               for i in range(40)]

    class FeedServer:
        status, headers, body = 200, {}, b""

        def request(self, method, url, *, headers=None, timeout=30, **kw):
            return HttpResponse(self.status, dict(self.headers), self.body)

    server = FeedServer()
    cal = calendar_feed.CalendarFeeds(rig.ledger, server, SyncExecutor(), lambda: FEED_URL, TZ, ahead_days=60)

    seen, orig = [], rig.google.request

    def request(method, url, *, headers=None, json_body=None, body=None, timeout=30):
        answer = orig(method, url, headers=headers, json_body=json_body, body=body, timeout=timeout)
        if method in ("POST", "PUT", "PATCH", "DELETE") and url != google_cal.TOKEN_URL:
            sent = json.loads(body) if body else {}
            key = sent.get("id") or unquote(urlsplit(url).path).rsplit("/", 1)[-1]
            event = rig.google.events.get(key, {})
            kind = ((event.get("extendedProperties") or {}).get("private") or {}).get("harness_kind", "")
            seen.append([method, event.get("summary"), (event.get("start") or {}).get("dateTime"),
                         (event.get("end") or {}).get("dateTime"), kind])
        return answer

    rig.google.request = request

    def fetch(events, cut, etag):
        body = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", "X-WR-CALNAME:" + GMAIL, *events, *padding,
                            "END:VCALENDAR"]) + "\r\n"
        if cut:
            body = body[:len(body) * 3 // 5]
        server.body, server.headers, server.status = body.encode(), {"etag": etag}, 200
        cal.start()
        cal.collect()
        rig.feeds.snapshot = cal.snapshot
        rig.feeds.generation += 1
        rig.tick()

    seed(rig, "Book club", when(rig, days=9))                       # Family isn't empty
    rig.judge.by["Book club"] = judged()
    day1 = when(rig, days=1, hour=8)
    goes(rig, "Eye doctor", when(rig, days=3, hour=11, minute=30), CLINIC)
    haircut = vev("haircut", "Haircut", when(rig, days=3, hour=10), place=PARK)
    series = vev("series-u", "PT", day1, place=CLINIC, rrule="FREQ=DAILY;COUNT=6")
    old = vev("series-u", "PT", day1, place=CLINIC, rrule=f"FREQ=DAILY;UNTIL={u(day1 + timedelta(days=2, hours=12))}")
    new = vev("series-u_R1", "PT", day1 + timedelta(days=3, hours=6), place=CLINIC, rrule="FREQ=DAILY;COUNT=3")
    dentist = vev("dentist", "Dentist", when(rig, days=2, hour=14), place=CLINIC)
    many = [vev(f"one-{i}", f"Thing {i}", when(rig, days=4 + i, hour=9), place=PARK) for i in range(5)]
    reads = [dict(events=[haircut, series, dentist, *many]),                # full
             dict(events=[haircut, series, dentist, *many]),
             dict(events=[haircut, series, dentist, *many], cut=True),      # cut short
             dict(events=[haircut, old, new, dentist, *many]),              # split, at a new time
             dict(events=[haircut, old, new, *many]),                       # the dentist cancelled
             dict(events=[haircut, old, new, *many]),
             dict(events=[haircut, old, new]),                              # five gone at once
             dict(events=[haircut, old, new]),
             dict(events=[haircut, old, new], advance=3),
             dict(events=[haircut, old, new], advance=3),
             dict(events=[haircut, old, new], cut=True)]
    counted = getattr(rig.gm.drives, "lookups", None)     # per path on this head; main counts them all as one
    before = len(rig.maps.urls)
    family_before = dict(counted) if counted is not None else {}
    out, own = [], []
    for n, r in enumerate(reads):
        if r.get("advance"):
            rig.clock.advance(hours=r["advance"])
        fetch(r["events"], r.get("cut", False), f'"v{n}"')
        out.append([w[:4] for w in seen if w[4] != "own_drive"])
        own.extend(w[:4] for w in seen if w[4] == "own_drive")
        seen.clear()
    if counted is None:
        return {"writes": out, "lookups": len(rig.maps.urls) - before}
    return {"writes": out, "lookups": counted["family"] - family_before.get("family", 0),
            "own_lookups": counted["own"] - family_before.get("own", 0), "own_writes": own}


# -- run inside a tree's tests folder by pytest (main's, for installed()) -----------------------------------

if os.environ.get(OUT_ENV):
    from fake_caldav import no_network  # noqa: F401,E402  (autouse)
    from test_family_add import on, plain_prompt, rig  # noqa: F401,E402
    from test_family_gmail import g  # noqa: F401,E402
    from test_meaning_live import drives, live  # noqa: F401,E402

    def test_record(drives, monkeypatch):  # noqa: F811
        import harness
        assert Path(harness.__file__).resolve().is_relative_to(Path.cwd().resolve())     # this tree's code, no other
        Path(os.environ[OUT_ENV]).write_text(json.dumps(scenario(drives, monkeypatch), indent=1) + "\n")


def installed(commit: str, tmp: Path) -> dict:
    """What the scenario writes on main's own code at `commit`, run now."""
    from mains_code import ROOT, git                  # here only: this file's copy in main's tree has no use for it
    tree, out = tmp / "main", tmp / "main.json"
    with tarfile.open(fileobj=io.BytesIO(git(ROOT, "archive", commit, "harness", "tests").stdout)) as archive:
        archive.extractall(tree, filter="data")
    target = tree / "tests" / "family_replay_case.py"
    shutil.copy(__file__, target)
    env = {**os.environ, OUT_ENV: str(out), "PYTHONHASHSEED": "0"}
    done = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", str(target)],
                          cwd=tree, env=env, capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError(f"the replay failed on main's code at {commit}:\n{done.stdout[-4000:]}{done.stderr[-4000:]}")
    return json.loads(out.read_text())
