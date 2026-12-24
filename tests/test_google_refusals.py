"""Google's 403s said for what they are, and tried again slowly."""
import json
import logging
from datetime import timedelta

import pytest

from harness import calendar_change, google_cal, inputs, sync_engine, sync_read
from harness.google_cal import AWAY, DENIED, LIMIT, OFF, ORGANIZER, READ_ONLY
from harness.net import HttpResponse
from conftest import OWNER
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401
from test_calendar_change import change, r as his  # noqa: F401
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import GMAIL, KEY, FakeGoogle, g, go, problem, sit  # noqa: F401
from test_input_alerts import readable, sent, watch
from test_sync_engine import TOMORROW, activate, at, classify, fam_ics, store, tick, w  # noqa: F401

DAY = timedelta(days=1)
BLOCK = google_cal.event_id("the sync's own")


def says(reason="", info="", status=403):
    error = {"message": "Quota exceeded. Not shared.", "errors": [{"reason": reason}] if reason else []}
    error["details"] = [{"reason": info}] if info else []
    return HttpResponse(status, {}, json.dumps({"error": error}).encode())


SHARE, BUSY, GONE_OFF = says("requiredAccessLevel"), says("userRateLimitExceeded"), says("accessNotConfigured")


@pytest.mark.parametrize("r, words", [
    (BUSY, LIMIT), (says("quotaExceeded"), LIMIT), (says(status=429), LIMIT),
    (says("forbidden", "RATE_LIMIT_EXCEEDED"), LIMIT), (GONE_OFF, OFF), (says("forbidden", "SERVICE_DISABLED"), OFF),
    (SHARE, READ_ONLY), (says("forbidden"), AWAY), (says("forbiddenForNonOrganizer"), ORGANIZER),
    (says("forbidden", "NEW_REASON"), AWAY), (says(), AWAY)])
def test_a_refusal_is_read_from_its_code_never_its_text(clock, r, words):
    assert google_cal.refusal(r)[1] == words
    c = client(clock, r)
    assert sync_read.read_personal(c, GMAIL, {}).why == (DENIED if words == READ_ONLY else words)
    assert c.seen.take()["google"][0] == {LIMIT: "unreachable", OFF: "off", READ_ONLY: "denied"}.get(words, "error")
    sync_read.read_personal(c, GMAIL, {})
    assert c.seen.take() == {}  # held


def client(clock, r):
    fake = FakeGoogle()
    real, fake.r, fake.n = fake.request, r, 0

    def request(method, url, **kw):
        if url == google_cal.TOKEN_URL or fake.r is None:
            return real(method, url, **kw)
        fake.n += 1
        return fake.r
    fake.request = request
    c = google_cal.GoogleCalendar(fake, lambda: KEY, clock, seen=inputs.Seen())
    c.mine, c.fake = lambda: GMAIL, fake
    return c


def test_a_limit_holds_every_write_longer_each_time(clock, caplog):
    caplog.set_level(logging.WARNING, logger="harness.google")
    c, at_s = client(clock, BUSY), []
    for s in range(0, 1500, 10):
        before = c.fake.n
        assert c.drop(GMAIL, f"b{s}", None).why == LIMIT == c.holding()
        at_s += [s] * (c.fake.n - before)
        clock.advance(seconds=10)
    assert at_s == [0, 10, 30, 70, 150, 310, 610, 910, 1210]
    assert [x.getMessage() for x in caplog.records] == ["google: refused with 403: userRateLimitExceeded"]
    c.fake.r = None
    assert c.look(GMAIL, "a")[0] == "gone" and c.holding()
    clock.advance(minutes=5)
    assert c.drop(GMAIL, "a", None).status == 404 and c.holding() == ""


def test_a_refusal_after_a_limit_is_over_takes_the_limits_place(clock):
    c = client(clock, BUSY)
    assert c.drop(GMAIL, "a", None).why == LIMIT == c.holding()
    clock.advance(minutes=5)
    c.fake.r = says("forbiddenForNonOrganizer")
    assert c.drop(GMAIL, "a", None).why == ORGANIZER and c.holding() == ""


def test_a_clock_set_back_doesnt_make_the_wait_longer(clock):
    c = client(clock, BUSY)
    c.drop(GMAIL, "a", None)
    c.drop(GMAIL, "a", None)
    assert c.fake.n == 1
    clock.advance(hours=-1)
    c.drop(GMAIL, "a", None)
    assert c.fake.n == 2


def test_words_for_a_limit_end_with_its_wait_though_no_write_cleared_it(clock):
    c = client(clock, BUSY)
    c.drop(GMAIL, "a", None)
    clock.advance(hours=1)
    c.fake.r = HttpResponse(503, {}, b"{}")
    assert c.drop(GMAIL, "b", None).kind == "unknown" and c.holding() == ""


@pytest.mark.parametrize("no", [GONE_OFF, BUSY])
def test_a_change_he_asks_for_is_sent_though_the_sync_waits(his, no):
    """He turned access back on: his change, and its Undo, go to Google at once."""
    c = client(his.clock, None)
    his.gmail = c
    his.start()
    his.cc.address = lambda: GMAIL

    def insert(event):                                         # an event of his, not a block
        c.fake.events[event["id"]] = {**event, "etag": c.fake._etag()}
        return HttpResponse(200, {}, json.dumps(c.fake.events[event["id"]]).encode())
    c.fake._insert = insert

    def held():
        c.fake.r = no
        c.drop(GMAIL, BLOCK, None)
        c.list_ours(GMAIL, his.clock(), his.clock() + DAY)
        n = c.fake.n
        c.drop(GMAIL, BLOCK, None)
        assert c.fake.n == n and c.holding()                   # the sync waits
    held()
    c.fake.r = None
    his.tell(change("gmail", "add", "Haircut", start="2026-11-12T10:00:00-05:00", end="2026-11-12T11:00:00-05:00"))
    his.approve()
    his.tick()
    assert c.fake.titles() == ["Haircut"]
    held()
    c.fake.r = None
    assert his.cc.undo_by_words("last")[0] == "undoing"         # in words: no tap that asks Google again first
    his.tick()
    assert c.fake.titles() == []


def test_what_he_cancels_is_asked_for_though_its_id_is_one_of_harnesss(his):
    """An appointment added from his mail has a block's id: access is back, so it comes off, and Undo puts it back."""
    c = his_rig(his, None)
    c.fake.events[BLOCK] = {
        "id": BLOCK, "iCalUID": BLOCK + "@google.com", "status": "confirmed", "summary": "Dentist",
        "etag": c.fake._etag(), "start": {"dateTime": "2026-11-12T10:00:00-05:00"},
        "end": {"dateTime": "2026-11-12T11:00:00-05:00"}}

    c.fake.full_tombstones = True

    def off_then_on():
        c.fake.r = GONE_OFF
        c.drop(GMAIL, google_cal.event_id("another"), None)
        c.fake.r = None
        assert c.holding() == OFF
    off_then_on()
    his.tell(change("gmail", "remove", "Dentist", "2026-11-12"))
    assert c.fake.titles() == [], his.bot.sent[-1][1]
    off_then_on()
    his.press(his.with_button("Undo"), "Undo")
    his.tick()
    assert c.fake.titles() == ["Dentist"], his.bot.sent[-1][1]


def test_the_one_retry_of_his_add_is_sent_however_long_the_wait(his):
    """Six refused writes make the wait five minutes; his add, refused too, is tried again a minute later."""
    c = his_rig(his, None)
    c.fake.r = BUSY
    for _ in range(6):
        c.drop(GMAIL, "his-own", None)
        c.drop(GMAIL, BLOCK, None)
        his.clock.advance(minutes=5)
    c.fake.r, writes = None, c.fake._insert
    c.fake._insert = lambda event: BUSY            # it gives reads, and is over its limit for writes
    his.tell(change("gmail", "add", "Haircut", start="2026-11-12T10:00:00-05:00", end="2026-11-12T11:00:00-05:00"))
    assert c.fake.titles() == [] and c.holding() == LIMIT
    c.fake._insert = writes
    his.clock.advance(seconds=61)
    his.tick()
    assert c.fake.titles() == ["Haircut"], his.bot.sent[-1][1]


def test_a_late_landing_is_read_from_google_so_its_undo_works(his):
    """The reads that give a write found late its Undo are asked for, not answered with an old refusal."""
    c = his_rig(his, GONE_OFF)
    c.fake.r = BUSY
    c.look(GMAIL, "a")
    c.fake.r = None
    assert c.look(GMAIL, "a")[0] == "unknown"
    his.cc._follow_up({"proposal_id": "p", "state": "lapsed"}, {"parts": []}, ["x"], his.clock())
    assert c.look(GMAIL, "a")[0] == "gone"


def test_his_change_still_refused_is_sent_once_and_the_wait_goes_on(clock):
    c = client(clock, BUSY)
    for _ in range(3):
        c.drop(GMAIL, "a", None)
    c.ask_again()
    for i in "abc":
        assert c.drop(GMAIL, i, None).why == LIMIT
    assert c.fake.n == 2


@pytest.mark.parametrize("r", [SHARE, says("forbiddenForNonOrganizer")])
def test_any_other_refusal_holds_only_that_request(clock, r):
    c = client(clock, r)
    assert {c.insert(GMAIL, {"id": i}).why for i in "aab"} == {google_cal.refusal(r)[1]}
    assert c.fake.n == 2


def test_access_turned_off_is_told_once_with_what_he_can_do(ledger, clock):
    c = client(clock, GONE_OFF)
    ow, told = watch(ledger, c.seen), 0
    for _ in range(200):
        c.list_ours(GMAIL, clock(), clock() + DAY)
        ow.drain()
        told += ow.tell(OWNER)
        clock.advance(seconds=30)
    text = sent(ledger)[0]["text"]
    assert told == 1 and f": {OFF}. Blocks" in text and "tap Enable" in text and "Shared with" not in text
    readable(text)
    assert calendar_change.WORDS["off"] == OFF


def test_the_blocks_line_says_share_it_only_for_that(g):
    real = g.google.request
    sit(g)
    for r, words in ((GONE_OFF, OFF), (BUSY, LIMIT), (says(), AWAY), (SHARE, "needs to be shared")):
        g.google.request = lambda m, url, **kw: r if m == "POST" and "/events" in url else real(m, url, **kw)
        g.clock.advance(minutes=6)
        go(g)
        assert "nothing changed" not in problem(g)                 # earlier writes in the pass may have landed
        assert words in problem(g) and ("shared" in problem(g)) == (r is SHARE)


@pytest.mark.parametrize("r, words", [(SHARE, READ_ONLY), (BUSY, LIMIT), (HttpResponse(503, {}, b"{}"), "changes; it")])
def test_the_sync_tries_a_stuck_write_slowly_and_tells_him_once(w, monkeypatch, r, words):
    classify(w, monkeypatch, {"Doctor visit": "kids"})
    activate(w)
    monkeypatch.setattr(sync_engine, "ROLLBACK_WINDOW", timedelta(0))
    w.ic.seed(FAMILY_PATH + "doc.ics", fam_ics("doc", "Doctor visit", at(TOMORROW, 9), at(TOMORROW, 10)))
    real, asked = w.g.request, []

    def request(method, url, **kw):
        if method == "POST" or "/events/" in url and r is not BUSY:
            asked.append(method)
            return r
        return real(method, url, **kw)
    w.g.request = request
    w.told.clear()
    tick(w, 3, 2600)          # two hours
    assert 5 <= len(asked) <= 40
    assert len(w.told) == 1 and words in w.told[0], w.told
    w.g.request = real
    tick(w, 30, 40)
    assert len(w.g.ours()) == 1 and store(w).unresolved() == [] and store(w).waits._at == {}


def his_rig(his, no):
    """His Gmail, whose adds Google answers with `no` (None: taken)."""
    c = client(his.clock, None)
    his.gmail = c
    his.start()
    his.cc.address = lambda: GMAIL

    def insert(event):
        if no is not None:
            return no
        c.fake.events[event["id"]] = {**event, "etag": c.fake._etag()}
        return HttpResponse(200, {}, json.dumps(c.fake.events[event["id"]]).encode())
    c.fake._insert = insert
    return c


def test_his_preview_leaves_the_syncs_held_write_held(his):
    c = his_rig(his, None)
    c.fake.r = BUSY
    c.drop(GMAIL, BLOCK, None)
    c.list_ours(GMAIL, his.clock(), his.clock() + DAY)
    assert c.look(GMAIL, "a")[0] == "unknown"
    c.fake.r = None
    his.tell(change(op="end_series", dates="2027-03-08"))                # a card first
    assert his.with_button("Approve") and c.look(GMAIL, "a")[0] == "gone"       # it asked for reads again
    n = c.fake.n
    assert c.drop(GMAIL, BLOCK, None).why == LIMIT == c.holding() and c.fake.n == n


@pytest.mark.parametrize("no, words", [(GONE_OFF, OFF), (says("forbiddenForNonOrganizer"), ORGANIZER),
                                       (says("forbidden"), AWAY)])
def test_his_change_refused_is_told_with_googles_reason(his, no, words):
    his_rig(his, no)
    his.tell(change("gmail", "add", "Haircut", start="2026-11-12T10:00:00-05:00", end="2026-11-12T11:00:00-05:00"))
    his.approve()
    his.tick()
    assert words in his.bot.sent[-1][1], his.bot.sent[-1][1]


def test_every_kind_has_words():
    assert calendar_change.WORDS["refused"] and calendar_change.WORDS["off"] == OFF
    assert calendar_change._no(google_cal.Outcome("refused", 403), None).words == ""     # then WORDS says it


@pytest.mark.parametrize("r, words", [(BUSY, LIMIT), (GONE_OFF, OFF)])
def test_a_read_held_is_told_too(clock, r, words):
    c = client(clock, r)
    c.list_ours(GMAIL, clock(), clock() + DAY)
    assert c.holding() == words


def test_the_wait_starts_when_the_refusal_came(clock):
    c = client(clock, BUSY)
    real = c.fake.request
    c.fake.request = lambda m, url, **kw: (clock.advance(seconds=8), real(m, url, **kw))[1]
    c.drop(GMAIL, BLOCK, None)
    n = c.fake.n
    clock.advance(seconds=4)                      # 12 seconds after it was sent, 4 after Google answered
    c.drop(GMAIL, BLOCK, None)
    assert c.fake.n == n
    clock.advance(seconds=6)
    c.drop(GMAIL, BLOCK, None)
    assert c.fake.n == n + 1


def test_old_refusals_are_forgotten_and_never_kept_by_their_text(clock):
    c = client(clock, says("forbiddenForNonOrganizer"))
    for i in range(5):
        c.insert(GMAIL, {"id": f"e{i}", "summary": "Dentist with Dr Quill"})
    assert len(c._refused) == 5 and "Quill" not in repr(list(c._refused))
    clock.advance(hours=1)
    c.fake.r = None
    c.look(GMAIL, "a")
    assert c._refused == {} and c._waits._at == {}
