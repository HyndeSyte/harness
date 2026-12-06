"""0.27.0: the digest's waiting lines say what each one is and why it waits (Dec 6).

The morning digest listed eight lines like "a change you asked for at 7:12 AM Mon, waiting for your
tap (waiting 5d)": no event, no calendar, no change, and no way to tell whether a card with buttons
was still up. Each line now names the change, the event as the calendar has it, its day and time,
the calendar and why it waits; one whose card expired or never went out says nothing changed, every
morning until Cain clears it on purpose (keeper.sh waiting expire <id>, review round 1: nothing is
expired by a timer or a digest). All titles here are invented.
"""
import inspect
import json
import re
from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from harness import approvals, daily, effects, migrate, waiting
from harness.config import Config
from harness.handover import Handover, _job_ref, waiting_body
from harness.ledger import OUTBOX_DONE, OUTBOX_OPEN, Ledger, iso

TZ = "America/New_York"
CONFIG = Config(owner_user_id=4242, stage="S1", proactive_from=date(2026, 10, 1), family_entity="")
ISO = re.compile(r"\d{4}-\d{2}-\d{2}")
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-")


def change(calendar, op, title, *, dates="", start="", end=""):
    return {"calendar": calendar, "op": op, "title": title, "dates": dates, "start": start, "end": end,
            "days": "", "until": "", "location": ""}


MOVE_PT = change("gmail", "move", "PT", dates="2026-10-23", start="2026-10-23T11:30:00-04:00",
                 end="2026-10-23T12:30:00-04:00")
PT_FOUND = {"calendar": "gmail", "op": "move", "title": "PT — Example Clinic", "start": "2026-10-23T11:00:00-04:00",
            "series": "pt1", "instance": "pt1", "id": "pt1", "etag": "\"1\""}
ADD_DENTIST = change("family", "add", "Dentist", start="2026-10-27T15:00:00-04:00", end="2026-10-27T16:00:00-04:00")
DROP_RECITAL = change("gmail", "remove", "recital", dates="2026-10-24")
RECITAL_FOUND = {"calendar": "gmail", "op": "remove", "title": "Piano recital", "start": "2026-10-24T18:00:00-04:00"}


def offer(ledger, changes, *, bound=(), card=True, bind=True, ttl_s=5 * 24 * 3600, effect=effects.CALENDAR_CHANGE,
          params=None):
    """A request of his on a card: its job proposed, its proposal, and (card) its Approve bound to a posted message."""
    with ledger.tx() as db:
        job = ledger.made_job(4242, "please do it", kind="message", db=db)
        pid = approvals.create_proposal(ledger, job_id=job, effect_type=effect,
                                        params=params or {"changes": list(changes)},
                                        policy_version="p1", ttl_s=ttl_s, db=db)
        ledger.transition(job, "proposed", db=db)
        if bound:
            ledger.set_meta(f"calendar_change_bound:{pid}", json.dumps({"bound": list(bound)}), db)
        nonce = approvals.mint(ledger, proposal_id=pid, owner_user_id=4242, ttl_s=ttl_s, db=db) if card else None
        if card:
            ledger.enqueue(chat_id=4242, kind="card", text="Change your calendar?", job_id=job, db=db,
                           binds=[{"type": "approval", "nonce": nonce}])
    if card and bind:
        posted(ledger, nonce, 1439000000000000777)
    return job, pid


def posted(ledger, nonce, message_id):
    """The card went out, as the outbox leaves it: its row sent with the message id, and its Approve bound to it."""
    ledger.db.execute("UPDATE outbox SET state='sent', message_id=? WHERE binds_json LIKE ?", (message_id, f"%{nonce}%"))
    approvals.bind_message(ledger, nonce, message_id)


def lines(ledger):
    return [line for _, line in waiting.for_digest(ledger, CONFIG)]


def digest(ledger):
    return daily.gather(ledger, CONFIG, paused=False)


def test_a_card_up_names_the_change_the_event_as_the_calendar_has_it_its_time_and_calendar(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 12, tzinfo=timezone.utc)          # Wed 7:12 AM there
    offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    clock.advance(days=2)
    d = digest(ledger)
    want = ("1. Move “PT - Example Clinic” on Gmail, Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM, "
            "asked 7:12 AM Wed: card up, waiting for your tap (waiting 2d)")
    assert want in d.text
    assert not ISO.search(d.text) and not UUID.search(d.text) and "1439000000000000777" not in d.text


def test_an_add_on_family_and_a_removal_read_by_its_card(ledger, clock):
    offer(ledger, [ADD_DENTIST])
    offer(ledger, [DROP_RECITAL], bound=[RECITAL_FOUND])
    got = lines(ledger)
    assert got[0].startswith("Add “Dentist” on Family, Tue Oct 27 at 3:00 PM, asked ")
    assert got[1].startswith("Remove “Piano recital” on Gmail, Sat Oct 24 at 6:00 PM, asked ")
    assert all(x.endswith(": card up, waiting for your tap") for x in got)


def test_a_family_add_proposal_reads_from_its_own_params(ledger):
    offer(ledger, [], effect=effects.FAMILY_ADD,
          params={"title": "Swim lesson", "start": "2026-10-25T09:00:00-04:00", "end": "2026-10-25T10:00:00-04:00"})
    assert lines(ledger)[0].startswith("Add “Swim lesson” on Family, Sun Oct 25 at 9:00 AM, asked ")


def test_card_expired(ledger, clock):
    offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    clock.advance(hours=2)
    assert lines(ledger)[0].endswith(": card expired, nothing changed")
    assert "waiting for your tap" not in lines(ledger)[0]


def test_no_card(ledger):
    offer(ledger, [ADD_DENTIST], card=False)
    assert lines(ledger)[0].endswith(": no card, nothing changed")


def test_a_card_not_posted_yet_is_on_its_way(ledger):
    offer(ledger, [ADD_DENTIST], bind=False)
    assert lines(ledger)[0].endswith(": card on its way, waiting for your tap")


def test_held_until_the_post_install_check(ledger, clock):
    job, pid = offer(ledger, [MOVE_PT], bound=[PT_FOUND], card=False)
    ledger.set_meta(f"calendar_change_held:{pid}", json.dumps({"job": job, "providers": ["gmail"], "at": iso(clock.t)}))
    assert lines(ledger)[0].endswith(": held until the post-install check")


def test_a_work_title_is_kept_as_a_slot(ledger):
    offer(ledger, [change("gmail", "add", "Review with lee@corp.example", start="2026-10-27T15:00:00-04:00",
                          end="2026-10-27T16:00:00-04:00")])
    got = waiting.for_digest(ledger, replace(CONFIG, work_domains=("corp.example",)))[0][1]
    assert "corp" not in got and got.startswith("Add \u201c(work item, title not kept)\u201d on Gmail")


def test_the_controller_answers_cain_through_the_route(ledger):
    from types import SimpleNamespace
    from harness.controller import Controller
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    me = SimpleNamespace(ledger=ledger, config=CONFIG)
    h = Handover(kind="waiting")
    Controller._waiting(me, h)
    assert h.result["status"] == "ok" and [r["id"] for r in h.result["waiting"]] == [up]
    h = Handover(kind="waiting", state="expire", expire=up)
    Controller._waiting(me, h)
    assert h.result["status"] == "refused" and ledger.job(up)["state"] == "proposed"
    h = Handover(kind="waiting", state="expire")                  # an id that wasn't one: nothing named
    Controller._waiting(me, h)
    assert h.result["status"] == "refused"


NOSCREEN = waiting.screen_for(CONFIG)


def _state(ledger):
    """Every row of the tables expire may touch, keyed, so a test can see exactly what it changed."""
    out = {}
    for table, key in (("jobs", "id"), ("proposals", "id"), ("approvals", "nonce"), ("meta", "key"),
                       ("outbox", "id"), ("events", "rowid"), ("receipts", "id")):
        for r in ledger.db.execute(f"SELECT rowid AS rowid_, * FROM {table}"):
            out[(table, r[key] if key != "rowid" else r["rowid_"])] = tuple(r)
    return out


def test_the_digest_never_drops_or_expires_anything_across_two_digests(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 0, tzinfo=timezone.utc)
    stale, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    nocard, _ = offer(ledger, [ADD_DENTIST], card=False)
    up, _ = offer(ledger, [DROP_RECITAL], bound=[RECITAL_FOUND], ttl_s=5 * 24 * 3600)
    clock.advance(hours=2)
    for _ in range(2):
        d = digest(ledger)
        assert not hasattr(d, "stale")
        daily.deliver(ledger, CONFIG, d)
        assert "card expired, nothing changed" in d.text and "no card, nothing changed" in d.text
        assert "Piano recital" in d.text
        for job in (stale, nocard, up):
            assert ledger.job(job)["state"] == "proposed"
        clock.advance(days=1)
    assert ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE kind='unbutton'").fetchone()[0] == 0
    assert not ledger.db.execute("SELECT 1 FROM events WHERE kind='waiting_expired'").fetchone()
    assert not ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'waiting_shown%'").fetchone()
    assert len(lines(ledger)) == 3
    assert not hasattr(waiting, "settle_digest") and not hasattr(waiting, "SHOWN")


def _second_card(ledger, job, *, post, ttl_s=3 * 24 * 3600):
    """A fresh proposal and card for the same request, after an older one ran out."""
    with ledger.tx() as db:
        pid = approvals.create_proposal(ledger, job_id=job, effect_type=effects.CALENDAR_CHANGE,
                                        params={"changes": [ADD_DENTIST]}, policy_version="p1", ttl_s=ttl_s, db=db)
        nonce = approvals.mint(ledger, proposal_id=pid, owner_user_id=4242, ttl_s=ttl_s, db=db)
        ledger.enqueue(chat_id=4242, kind="card", text="Change your calendar?", job_id=job, db=db,
                       binds=[{"type": "approval", "nonce": nonce}])
    if post:
        posted(ledger, nonce, 1439000000000000888)
    return pid


def test_an_old_posted_card_that_ran_out_never_hides_a_fresh_one_on_its_way(ledger, clock):
    job, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    clock.advance(hours=2)
    _second_card(ledger, job, post=False)
    item = waiting.items(ledger, TZ, screen=NOSCREEN)[0]
    assert item.reason == waiting.CARD_SENDING and item.message_id is None
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"
    assert ledger.job(job)["state"] == "proposed"


def test_an_old_posted_card_that_ran_out_never_hides_a_fresh_one_posted(ledger, clock):
    job, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    clock.advance(hours=2)
    _second_card(ledger, job, post=True)
    item = waiting.items(ledger, TZ, screen=NOSCREEN)[0]
    assert item.reason == waiting.CARD_UP and item.message_id == 1439000000000000888
    status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "refused" and "1439000000000000888" in said
    assert ledger.job(job)["state"] == "proposed"


def test_the_outbox_states_are_the_ones_the_code_writes():
    """OUTBOX_OPEN and OUTBOX_DONE name every state an outbox row is ever given, and split them."""
    assert set(OUTBOX_OPEN).isdisjoint(OUTBOX_DONE)
    src = "\n".join(p.read_text() for p in (Path(__file__).resolve().parents[1] / "harness" / "app" / "harness")
                    .glob("*.py"))
    written = set(re.findall(r"UPDATE outbox SET state='(\w+)'", src))
    written |= set(re.findall(r'"(\w+)" if held else "(\w+)"', src)[0])
    assert written and written <= set(OUTBOX_OPEN) | set(OUTBOX_DONE)
    assert not re.search(r"UPDATE outbox SET[^\"']*\bstate=\?", src)       # none written from a variable


def _ran_out_unposted(ledger, clock):
    """A request whose one Approve ran out before its card was posted: only its outbox row can say more."""
    job, _ = offer(ledger, [ADD_DENTIST], bind=False, ttl_s=3600)
    clock.advance(hours=2)
    return job


@pytest.mark.parametrize("state", OUTBOX_OPEN)
def test_a_card_send_in_each_unfinished_outbox_state_is_on_its_way(ledger, clock, state):
    job = _ran_out_unposted(ledger, clock)
    ledger.db.execute("UPDATE outbox SET state=? WHERE kind='card'", (state,))
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.CARD_SENDING
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"
    assert ledger.job(job)["state"] == "proposed"


@pytest.mark.parametrize("state", OUTBOX_DONE)
def test_a_card_send_that_finished_is_not(ledger, clock, state):
    job = _ran_out_unposted(ledger, clock)
    ledger.db.execute("UPDATE outbox SET state=? WHERE kind='card'", (state,))
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.NO_CARD


def test_a_card_sent_again_is_on_its_way(ledger, clock):
    """A resend puts its row back to queued with one more attempt (Outbox._resend): on its way again."""
    job = _ran_out_unposted(ledger, clock)
    ledger.db.execute("UPDATE outbox SET state='sent', message_id=1439000000000000555 WHERE kind='card'")
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.NO_CARD
    ledger.db.execute("UPDATE outbox SET state='queued', message_id=NULL, attempts=attempts+1 WHERE kind='card'")
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.CARD_SENDING
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"


def test_one_whose_card_comes_back_is_up_again(ledger, clock):
    job, pid = offer(ledger, [ADD_DENTIST], card=False)
    daily.deliver(ledger, CONFIG, digest(ledger))
    with ledger.tx() as db:                                      # a fresh card for it before the next digest
        nonce = approvals.mint(ledger, proposal_id=pid, owner_user_id=4242, ttl_s=3 * 24 * 3600, db=db)
    posted(ledger, nonce, 1439000000000000999)
    clock.advance(days=1)
    daily.deliver(ledger, CONFIG, digest(ledger))
    assert ledger.job(job)["state"] == "proposed"
    assert lines(ledger)[0].endswith(": card up, waiting for your tap")


def test_cain_lists_every_waiting_request(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 12, tzinfo=timezone.utc)
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    none, _ = offer(ledger, [ADD_DENTIST], card=False)
    rows = waiting.listing(ledger, TZ, screen=NOSCREEN)
    assert [r["id"] for r in rows] == [up, none]
    assert rows[0] == {
        "id": up, "change": "move", "event": "PT - Example Clinic",
        "when": "Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM", "calendar": "Gmail", "why": "card up",
        "card_message": "1439000000000000777", "asked": "Wed Oct 21 at 7:12 AM", "asked_at": iso(clock.t),
        "line": rows[0]["line"]}
    assert rows[1]["why"] == "no card" and rows[1]["card_message"] is None and rows[1]["calendar"] == "Family"


def test_the_screen_is_required():
    for fn in (waiting.classify, waiting.items, waiting.listing, waiting.expire):
        p = inspect.signature(fn).parameters["screen"]
        assert p.kind is p.KEYWORD_ONLY and p.default is p.empty


def test_a_work_title_never_reaches_the_listing_its_line_or_the_expire_reply(ledger, tmp_path):
    from types import SimpleNamespace
    from harness.controller import Controller
    work = replace(CONFIG, work_domains=("corp.example",))
    job, _ = offer(ledger, [change("gmail", "add", "Review with lee@corp.example", start="2026-10-27T15:00:00-04:00",
                                   end="2026-10-27T16:00:00-04:00")], card=False)
    me = SimpleNamespace(ledger=ledger, config=work)
    h = Handover(kind="waiting")
    Controller._waiting(me, h)
    text = json.dumps(h.result)
    assert "corp" not in text and "lee@" not in text and "Review with" not in text
    row = h.result["waiting"][0]
    assert row["event"] == waiting.WORK_TITLE and waiting.WORK_TITLE in row["line"]
    h = Handover(kind="waiting", state="expire", expire=job)
    Controller._waiting(me, h)
    assert h.result["status"] == "ok" and "corp" not in json.dumps(h.result)
    assert waiting.WORK_TITLE in h.result["said"]


def test_the_controller_answers_cain_through_the_route(ledger):
    from types import SimpleNamespace
    from harness.controller import Controller
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    me = SimpleNamespace(ledger=ledger, config=CONFIG)
    h = Handover(kind="waiting")
    Controller._waiting(me, h)
    assert h.result["status"] == "ok" and [r["id"] for r in h.result["waiting"]] == [up]
    h = Handover(kind="waiting", state="expire", expire=up)
    Controller._waiting(me, h)
    assert h.result["status"] == "refused" and ledger.job(up)["state"] == "proposed"
    h = Handover(kind="waiting", state="expire")                  # no id: nothing named
    Controller._waiting(me, h)
    assert h.result["status"] == "refused"
    h = Handover(kind="waiting", expire=up)                       # an id with no expire action
    Controller._waiting(me, h)
    assert h.result["status"] == "refused" and ledger.job(up)["state"] == "proposed"


def test_cain_expires_one_but_never_one_whose_card_is_up(ledger, clock):
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    stale, _ = offer(ledger, [ADD_DENTIST], card=False)
    status, said = waiting.expire(ledger, TZ, up, screen=NOSCREEN)
    assert status == "refused" and "still up with buttons" in said and "1439000000000000777" in said
    assert ledger.job(up)["state"] == "proposed"
    status, said = waiting.expire(ledger, TZ, stale, screen=NOSCREEN)
    assert status == "ok" and "Nothing was written to a calendar" in said
    assert ledger.job(stale)["state"] == "expired"
    assert json.loads(ledger.receipts(stale)[-1]["detail"])["by"] == "cain"
    assert waiting.expire(ledger, TZ, stale, screen=NOSCREEN)[0] == "refused"                  # once
    assert [r["id"] for r in waiting.listing(ledger, TZ, screen=NOSCREEN)] == [up]


def test_a_card_on_its_way_is_not_expired_either(ledger):
    job, _ = offer(ledger, [ADD_DENTIST], bind=False)
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"
    assert ledger.job(job)["state"] == "proposed"


def test_a_held_one_is_not_expired(ledger, clock):
    job, pid = offer(ledger, [MOVE_PT], bound=[PT_FOUND], card=False)
    ledger.set_meta(f"calendar_change_held:{pid}", json.dumps({"job": job, "providers": ["gmail"], "at": iso(clock.t)}))
    before = _state(ledger)
    status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "refused" and "post-install check" in said
    assert _state(ledger) == before


def test_one_it_cant_classify_is_not_expired(ledger, clock):
    # A proposed request with no proposal at all, and one whose approval's time doesn't read.
    with ledger.tx() as db:
        bare = ledger.made_job(4242, "please do it", kind="message", db=db)
        ledger.transition(bare, "proposed", db=db)
    broken, pid = offer(ledger, [ADD_DENTIST], bind=False)
    ledger.db.execute("UPDATE approvals SET expires_at='not a time'")
    got = {it.job_id: it.reason for it in waiting.items(ledger, TZ, screen=NOSCREEN)}
    assert got == {bare: waiting.UNKNOWN, broken: waiting.UNKNOWN}
    before = _state(ledger)
    for job in (bare, broken):
        status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
        assert status == "refused" and "Nothing changed" in said
    assert _state(ledger) == before
    assert all(r["why"] == "can't tell" for r in waiting.listing(ledger, TZ, screen=NOSCREEN))


def test_expire_writes_only_rows_of_the_one_named_job(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 0, tzinfo=timezone.utc)
    other, other_pid = offer(ledger, [DROP_RECITAL], bound=[RECITAL_FOUND], ttl_s=3600)
    job, old_pid = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    clock.advance(hours=2)
    # Its second card ran out too, never posted; its first one was posted (buttons to take off).
    new_pid = _second_card(ledger, job, post=False, ttl_s=3600)
    ledger.db.execute("UPDATE outbox SET state='sent' WHERE kind='card'")
    clock.advance(hours=2)
    assert {it.job_id: it.reason for it in waiting.items(ledger, TZ, screen=NOSCREEN)} == {
        other: waiting.CARD_EXPIRED, job: waiting.CARD_EXPIRED}
    before = _state(ledger)
    status, _ = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "ok"
    after = _state(ledger)
    changed = {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)}
    pids = {old_pid, new_pid}
    nonces = {r["nonce"] for r in ledger.db.execute("SELECT nonce, proposal_id FROM approvals")
              if r["proposal_id"] in pids}
    for table, key in changed:
        if table == "jobs":
            assert key == job
        elif table == "proposals":
            assert key in pids and after[(table, key)] is not None
        elif table == "approvals":
            assert key in nonces
        elif table == "meta":
            assert any(x in key for x in pids | {job}), key
        elif table == "outbox":
            row = ledger.db.execute("SELECT * FROM outbox WHERE id=?", (key,)).fetchone()
            assert row["job_id"] == job
        elif table in ("events", "receipts"):
            text = json.dumps(list(after[(table, key)]))
            assert job in text and other not in text
        else:
            raise AssertionError(table)
    # Every proposal and approval of it used up; one unbutton, for its posted card; the other request untouched.
    assert {r["state"] for r in ledger.db.execute("SELECT state FROM proposals WHERE job_id=?", (job,))} == {"expired"}
    assert ledger.db.execute("SELECT COUNT(*) FROM approvals a JOIN proposals p ON p.id=a.proposal_id"
                             " WHERE p.job_id=? AND a.consumed_at IS NULL", (job,)).fetchone()[0] == 0
    assert [r["text"] for r in ledger.db.execute("SELECT text FROM outbox WHERE kind='unbutton'")] == [
        "1439000000000000777"]
    assert ledger.job(other)["state"] == "proposed"
    assert not [k for k in changed if other in str(k[1]) or other_pid in str(k[1])]


def test_expire_drops_its_own_card_sends_not_finished(ledger, clock):
    """A card row of its own still queued, that binds no approval (a note card), goes with it."""
    job, _ = offer(ledger, [ADD_DENTIST], card=False)
    other, _ = offer(ledger, [DROP_RECITAL], card=False)
    with ledger.tx() as db:
        ledger.enqueue(chat_id=4242, kind="card", text="note", job_id=job, db=db, held=True)
    # Unbound, held: it counts as on its way, so it is refused while it is.
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"
    ledger.db.execute("UPDATE outbox SET state='dropped' WHERE job_id=?", (job,))
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "ok"
    assert ledger.job(other)["state"] == "proposed"


@pytest.mark.parametrize("body", [
    {"expire": "0f1e2d3c-4b5a-4697-8877-665544332211"},                                  # no action
    {"state": "expire"},                                                                 # no id
    {"state": "expire", "expire": ""},
    {"state": "expire", "expire": "P31"},
    {"state": "expire", "expire": ["0f1e2d3c-4b5a-4697-8877-665544332211"]},             # a list
    {"state": "expire", "expire": "0f1e2d3c-4b5a-4697-8877-665544332211 0f1e2d3c-4b5a-4697-8877-665544332211"},
    {"state": "clear", "expire": "0f1e2d3c-4b5a-4697-8877-665544332211"},                # another action
    {"state": "expire", "expire": "0f1e2d3c-4b5a-4697-8877-665544332211", "run": "x"},   # another key
    {"state": "EXPIRE", "expire": "0f1e2d3c-4b5a-4697-8877-665544332211"},
    {"state": "expire", "expire": " 0f1e2d3c-4b5a-4697-8877-665544332211"},
    {"state": ""},
])
def test_the_route_refuses_any_body_but_an_explicit_expire_of_one_id(body):
    assert waiting_body(body) is None


def test_the_route_takes_a_listing_or_one_explicit_expire():
    assert waiting_body({}) == ("", "")
    assert waiting_body({"state": "expire", "expire": "0f1e2d3c-4b5a-4697-8877-665544332211"}) == (
        "expire", "0f1e2d3c-4b5a-4697-8877-665544332211")
    assert _job_ref("0F1E2D3C-4B5A-4697-8877-665544332211") == "0f1e2d3c-4b5a-4697-8877-665544332211"
    assert _job_ref("P31") == "" and _job_ref("x" * 36) == "" and _job_ref(None) == ""
    assert Handover(kind="waiting").expire == ""


def test_the_http_route_refuses_a_bad_body_before_anything_is_queued():
    import http.client
    import threading
    from harness.handover import Inbox, key_for, serve
    TOKEN = ".".join(["x" * 26, "y" * 6, "z" * 38])           # not a real token

    def post(port, body):
        c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        c.request("POST", "/waiting", body=json.dumps(body),
                  headers={"content-type": "application/json", "x-harness-key": key_for(TOKEN)})
        r = c.getresponse()
        out = r.status, json.loads(r.read() or b"{}")
        c.close()
        return out

    inbox = Inbox.for_tests(lambda: TOKEN)
    srv = serve(inbox, port=0, host="127.0.0.1", wait_s=2)
    port = srv.server_address[1]
    job = "0f1e2d3c-4b5a-4697-8877-665544332211"
    try:
        for body in ({"expire": job}, {"state": "expire"}, {"state": "expire", "expire": [job]},
                     {"state": "expire", "expire": job, "path": "/x"}, {"state": "list"}):
            code, got = post(port, body)
            assert code == 400 and got["status"] == "refused", body
            assert inbox.queue.empty()

        def answer():
            h = inbox.queue.get(timeout=3)
            assert (h.kind, h.state, h.expire) == ("waiting", "expire", job)
            h.finish("ok", "done")
        threading.Thread(target=answer, daemon=True).start()
        assert post(port, {"state": "expire", "expire": job})[0] == 200
    finally:
        srv.shutdown()


# -- review round 2 ------------------------------------------------------------------------------------------------


def test_each_line_names_the_change_of_the_proposal_whose_card_it_shows(ledger, clock):
    """Two open proposals of one request with different changes, the older with a live posted card: each is its own
    line and listing row, and the card's message id sits beside the older one's change, never the newest's."""
    clock.t = datetime(2026, 10, 21, 11, 12, tzinfo=timezone.utc)
    job, old_pid = offer(ledger, [MOVE_PT], bound=[PT_FOUND])                  # card 777, live for 5 days
    with ledger.tx() as db:                                                    # a newer change of it, no card
        new_pid = approvals.create_proposal(ledger, job_id=job, effect_type=effects.CALENDAR_CHANGE,
                                            params={"changes": [ADD_DENTIST]}, policy_version="p1",
                                            ttl_s=3 * 24 * 3600, db=db)
    got = waiting.items(ledger, TZ, screen=NOSCREEN)
    assert [(it.proposal_id, it.reason, it.message_id) for it in got] == [
        (new_pid, waiting.NO_CARD, None), (old_pid, waiting.CARD_UP, 1439000000000000777)]
    assert lines(ledger) == [
        "Add “Dentist” on Family, Tue Oct 27 at 3:00 PM, asked 7:12 AM Wed: no card, nothing changed",
        "Move “PT - Example Clinic” on Gmail, Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM, asked 7:12 AM Wed: "
        "card up, waiting for your tap"]
    rows = waiting.listing(ledger, TZ, screen=NOSCREEN)
    assert [r["id"] for r in rows] == [job, job]
    card = [r for r in rows if r["card_message"] == "1439000000000000777"]
    assert len(card) == 1 and card[0]["change"] == "move" and card[0]["event"] == "PT - Example Clinic"
    assert card[0]["why"] == "card up" and "Dentist" not in card[0]["line"]
    assert [r for r in rows if r is not card[0]][0]["card_message"] is None
    # Expire acts on the request as a whole: refused while any card of it is up.
    status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "refused" and "1439000000000000777" in said and ledger.job(job)["state"] == "proposed"


def test_an_outbox_state_not_known_here_is_a_card_on_its_way(ledger, clock):
    """Unfinished is anything but the outbox's finished states (OUTBOX_DONE): a made-up state is never clearable."""
    job = _ran_out_unposted(ledger, clock)
    ledger.db.execute("UPDATE outbox SET state='parked_by_a_later_version' WHERE kind='card'")
    assert "parked_by_a_later_version" not in OUTBOX_OPEN + OUTBOX_DONE
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.CARD_SENDING
    before = _state(ledger)
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "refused"
    assert _state(ledger) == before and ledger.job(job)["state"] == "proposed"


def test_expire_is_refused_while_the_clock_cant_be_trusted(ledger, clock):
    """A forward clock jump while a posted card is live: the records stamped while the clock was ahead hold expire
    off once it comes back, with a plain reason, until the clock is taken as right."""
    t0 = clock.t
    job, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=5 * 24 * 3600)    # card 777, live for 5 days
    clock.advance(days=6)                                                         # the jump: the card reads run out
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.CARD_EXPIRED
    ledger.event("tick", {"n": 1})                                                # a record stamped while ahead
    clock.t = t0 + timedelta(hours=1)                                             # the clock comes back
    before = _state(ledger)
    status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "refused" and "clock can't be trusted" in said and "Nothing changed" in said
    assert _state(ledger) == before and ledger.job(job)["state"] == "proposed"
    migrate.accept_clock(ledger, "test")                                         # once taken as right: card up again
    status, said = waiting.expire(ledger, TZ, job, screen=NOSCREEN)
    assert status == "refused" and "still up with buttons" in said and ledger.job(job)["state"] == "proposed"


def test_expiring_a_card_expired_request_queues_its_unbutton_with_its_job_id(ledger, clock):
    assert "job_id" in inspect.signature(Ledger.enqueue).parameters
    job, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    clock.advance(hours=2)
    assert waiting.items(ledger, TZ, screen=NOSCREEN)[0].reason == waiting.CARD_EXPIRED
    assert waiting.expire(ledger, TZ, job, screen=NOSCREEN)[0] == "ok"
    rows = ledger.db.execute("SELECT * FROM outbox WHERE kind='unbutton'").fetchall()
    assert [(r["job_id"], r["text"], r["chat_id"]) for r in rows] == [(job, "1439000000000000777", 4242)]
