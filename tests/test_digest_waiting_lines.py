"""0.27.0: the digest's waiting lines say what each one is and why it waits (Dec 6).

The morning digest listed eight lines like "a change you asked for at 7:12 AM Mon, waiting for your
tap (waiting 5d)": no event, no calendar, no change, and no way to tell whether a card with buttons
was still up. Each line now names the change, the event as the calendar has it, its day and time,
the calendar and why it waits; one whose card expired or never went out is said once as nothing
changed and then marked expired; and Cain can list them (keeper.sh waiting) and clear one whose card
isn't up (keeper.sh waiting expire <id>). All titles here are invented.
"""
import json
import re
from datetime import date, datetime, timedelta, timezone

from harness import approvals, daily, effects, waiting
from harness.config import Config
from harness.handover import Handover, _job_ref
from harness.ledger import iso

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
        approvals.bind_message(ledger, nonce, 1439000000000000777)
    return job, pid


def lines(ledger):
    return [line for _, line in waiting.for_digest(ledger, CONFIG)[0]]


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
    from dataclasses import replace
    offer(ledger, [change("gmail", "add", "Review with lee@corp.example", start="2026-10-27T15:00:00-04:00",
                          end="2026-10-27T16:00:00-04:00")])
    got = waiting.for_digest(ledger, replace(CONFIG, work_domains=("corp.example",)))[0][0][1]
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


def test_expired_after_one_digest_that_shows_it_and_never_a_calendar_write(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 0, tzinfo=timezone.utc)
    stale, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND], ttl_s=3600)
    nocard, _ = offer(ledger, [ADD_DENTIST], card=False)
    up, _ = offer(ledger, [DROP_RECITAL], bound=[RECITAL_FOUND], ttl_s=3 * 24 * 3600)
    clock.advance(hours=2)
    first = digest(ledger)
    assert set(first.stale) == {stale, nocard}
    daily.deliver(ledger, CONFIG, first)
    assert "card expired, nothing changed" in first.text and "no card, nothing changed" in first.text
    assert ledger.job(stale)["state"] == ledger.job(nocard)["state"] == "proposed"   # said once, still kept
    # The same morning composed again changes nothing; the next morning's digest no longer lists them.
    assert len(lines(ledger)) == 3
    clock.advance(days=1)
    second = digest(ledger)
    assert "nothing changed" not in second.text and "Piano recital" in second.text
    daily.deliver(ledger, CONFIG, second)
    for job in (stale, nocard):
        row = ledger.job(job)
        assert row["state"] == "expired"
        receipt = json.loads(ledger.receipts(job)[-1]["detail"])
        assert receipt["by"] == "digest" and receipt["calendar_write"] is False
    assert ledger.job(up)["state"] == "proposed"
    p = ledger.db.execute("SELECT state FROM proposals WHERE job_id=?", (stale,)).fetchone()
    assert p["state"] == "expired"
    # The expired card's buttons come off; nothing else is queued, and nothing for a calendar.
    kinds = [r["kind"] for r in ledger.db.execute("SELECT kind FROM outbox WHERE state='queued'")]
    assert kinds.count("unbutton") == 1
    assert lines(ledger) == [x for x in lines(ledger) if "Piano recital" in x]


def test_one_whose_card_comes_back_is_not_expired(ledger, clock):
    job, pid = offer(ledger, [ADD_DENTIST], card=False)
    d = digest(ledger)
    daily.deliver(ledger, CONFIG, d)
    with ledger.tx() as db:                                      # a fresh card for it before the next digest
        nonce = approvals.mint(ledger, proposal_id=pid, owner_user_id=4242, ttl_s=3 * 24 * 3600, db=db)
    approvals.bind_message(ledger, nonce, 1439000000000000999)
    clock.advance(days=1)
    daily.deliver(ledger, CONFIG, digest(ledger))
    assert ledger.job(job)["state"] == "proposed"
    assert lines(ledger)[0].endswith(": card up, waiting for your tap")


def test_cain_lists_every_waiting_request(ledger, clock):
    clock.t = datetime(2026, 10, 21, 11, 12, tzinfo=timezone.utc)
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    none, _ = offer(ledger, [ADD_DENTIST], card=False)
    rows = waiting.listing(ledger, TZ)
    assert [r["id"] for r in rows] == [up, none]
    assert rows[0] == {
        "id": up, "change": "move", "event": "PT - Example Clinic",
        "when": "Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM", "calendar": "Gmail", "why": "card up",
        "card_message": "1439000000000000777", "asked": "Wed Oct 21 at 7:12 AM", "asked_at": iso(clock.t),
        "line": rows[0]["line"]}
    assert rows[1]["why"] == "no card" and rows[1]["card_message"] is None and rows[1]["calendar"] == "Family"


def test_cain_expires_one_but_never_one_whose_card_is_up(ledger, clock):
    up, _ = offer(ledger, [MOVE_PT], bound=[PT_FOUND])
    stale, _ = offer(ledger, [ADD_DENTIST], card=False)
    status, said = waiting.expire(ledger, TZ, up)
    assert status == "refused" and "still up with buttons" in said and "1439000000000000777" in said
    assert ledger.job(up)["state"] == "proposed"
    status, said = waiting.expire(ledger, TZ, stale)
    assert status == "ok" and "Nothing was written to a calendar" in said
    assert ledger.job(stale)["state"] == "expired"
    assert json.loads(ledger.receipts(stale)[-1]["detail"])["by"] == "cain"
    assert waiting.expire(ledger, TZ, stale)[0] == "refused"                  # once
    assert [r["id"] for r in waiting.listing(ledger, TZ)] == [up]


def test_a_card_on_its_way_is_not_expired_either(ledger):
    job, _ = offer(ledger, [ADD_DENTIST], bind=False)
    assert waiting.expire(ledger, TZ, job)[0] == "refused"
    assert ledger.job(job)["state"] == "proposed"


def test_a_held_one_can_be_cleared_and_stays_cleared(ledger, clock):
    job, pid = offer(ledger, [MOVE_PT], bound=[PT_FOUND], card=False)
    ledger.set_meta(f"calendar_change_held:{pid}", json.dumps({"job": job, "providers": ["gmail"], "at": iso(clock.t)}))
    assert waiting.expire(ledger, TZ, job)[0] == "ok"
    assert ledger.get_meta(f"calendar_change_held:{pid}") is None


def test_the_route_takes_only_a_request_id():
    assert _job_ref("0F1E2D3C-4B5A-4697-8877-665544332211") == "0f1e2d3c-4b5a-4697-8877-665544332211"
    assert _job_ref("P31") == "" and _job_ref("x" * 36) == "" and _job_ref(None) == ""
    assert Handover(kind="waiting").expire == ""
