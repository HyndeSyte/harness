"""Harness 0.25.0, review round 4 of the check after installing (pull request 126).

1. While Gmail is open on its check, the one Gmail writer never sends an edit or removal without If-Match: a read that
   gives a weak version or none sends nothing, and the change comes back on one card. His Open without protection is
   the one path that still sends without it.
2. The check writes only on the brand new calendar its try made ("Harness check"), never shared, deleted whole after.
3. Its test series is bounded: COUNT=3, every day inside January 2001.
(Since the disposable design, its once-made hidden calendar and its durable cleanup are gone, with their tests.)
All names and ids invented.
"""
import json
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from harness import calendar_change, google_cal
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (GMAIL, TZ, Morning, ask,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round5 import HAIRCUT, MOVE_HAIRCUT, haircut_at, seed_haircut
from test_handover_round9 import labels_of
from test_reopen_after_update import SELF_CHECK, _approved_before, _kept_receipts, _writes, run_check
from fake_caldav import no_network  # noqa: F401  (autouse)

CC = calendar_change.CalendarChange


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _test_events(m):
    return [e for e in m.gmail.events.values()
            if (e.get("extendedProperties") or {}).get("private", {}).get(calendar_change.SMOKE_PROP, "")
            .startswith("install-") and e.get("status") != "cancelled"]


def _new_approve_cards(m, before):
    return [c for cid, c in m.link.cards.items() if cid not in before and "Approve" in labels_of(c)]


def _haircut_sent(sent):
    return [x for x in sent if x[1] == HAIRCUT or str(x[1]).startswith(HAIRCUT + "_")]


def _loosen_haircut(m, how):
    m.gmail.events[HAIRCUT]["etag"] = 'W/"h"' if how == "weak" else ""


# -- 1. never written without If-Match while Gmail is open on its check -----------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["weak", "missing"])
def test_after_a_pass_a_real_move_whose_target_reads_a_loose_version_writes_nothing_and_comes_back_on_one_card(
        m, monkeypatch, how):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"] and m.cc.gmail_check_passed()
    _loosen_haircut(m, how)
    sent = _writes(m, monkeypatch)
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    before = set(m.link.cards)
    m.tap("Approve")
    m.cc.join_abandoned()
    m.c.outbox.flush()
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00"          # nothing sent at all
    back = _new_approve_cards(m, before)
    assert len(back) == 1 and "Move Haircut to 10:30" in back[0]["text"]   # back on one card for his tap
    assert any("loose version" in t and "nothing was sent without its safety check" in t for t in m.seen())
    # Approving that card again still sends nothing: Gmail stays protected at every write.
    before = set(m.link.cards)
    m.tap("Approve")
    m.cc.join_abandoned()
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00"
    assert len(_new_approve_cards(m, before)) <= 1


@pytest.mark.card_only
@pytest.mark.install_gate
@pytest.mark.parametrize("how", ["weak", "missing"])
def test_after_a_pass_a_pre_update_replay_whose_target_reads_a_loose_version_writes_nothing_and_comes_back_on_one_card(
        m, monkeypatch, how):
    seed_haircut(m)
    _loosen_haircut(m, how)                       # the same version at his approval and after the update
    pid = _approved_before(m, monkeypatch, "haircut moved to 10:30 today", MOVE_HAIRCUT)
    sent = _writes(m, monkeypatch)
    before = set(m.link.cards)
    monkeypatch.setattr(CC, "self_check", SELF_CHECK)
    m.c.tick()                                    # this build's check passes on its own calendar, Gmail opens
    assert m.cc.gmail_check_passed()
    for _ in range(2):
        m.c.tick()
    m.cc.join_abandoned()
    m.c.outbox.flush()
    p = m.ledger.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    assert m.cc.approval_holds(p, pid) is False
    assert _haircut_sent(sent) == [] and haircut_at(m) == "10:00" and not _kept_receipts(m)
    back = _new_approve_cards(m, before)
    assert len(back) == 1 and "approved this before Harness was updated" in back[0]["text"]


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_one_writer_refuses_a_loose_version_before_sending_and_undo_and_revert_do_too(m, monkeypatch):
    seed_haircut(m)
    assert run_check(m, monkeypatch) == ["gmail"]
    sent = _writes(m, monkeypatch)
    for version in ('W/"h"', "", None):
        with pytest.raises(calendar_change.Stopped) as e:
            m.cc._gmail_write("change", GMAIL, HAIRCUT, {"summary": "x"}, version)
        assert e.value.kind == "stale" and e.value.loose and e.value.unsent
        with pytest.raises(calendar_change.Stopped):
            m.cc._gmail_write("drop", GMAIL, HAIRCUT, None, version)
    _loosen_haircut(m, "weak")
    step = {"cal": "gmail", "how": "change", "id": HAIRCUT, "fields": {"summary": "Other"}, "etag": 'W/"h"'}
    monkeypatch.setattr(m.cc, "_undo_attempt", lambda s: True)
    assert m.cc._undo_gmail(step, {}) == "loose"
    assert m.cc._revert_one({"cal": "gmail", "id": HAIRCUT, "wrote": {"summary": "Haircut"}}) == "failed"
    assert sent == []


@pytest.mark.card_only
@pytest.mark.install_gate
def test_open_without_protection_still_sends_a_loose_version_without_if_match_as_before(m, monkeypatch):
    seed_haircut(m)
    _loosen_haircut(m, "weak")
    gate = calendar_change.card_gate(m.ledger)
    gate.setdefault("override", {})["gmail"] = {"by": "owner", "at": "2026-11-11T12:00:00+00:00", "unprotected": True}
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    seen = []
    chg = m.gmail.change
    monkeypatch.setattr(m.gmail, "change", lambda a, uid, f, etag: seen.append(etag) or chg(a, uid, f, etag))
    monkeypatch.setattr(CC, "self_check", lambda self: [])
    m.tells("haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    m.tap("Approve")
    m.cc.join_abandoned()
    assert haircut_at(m) == "10:30" and seen == [None]               # his tap's path: unchanged


# -- 2. its own hidden calendar ------------------------------------------------------------------------------------

def _spy_addresses(m, monkeypatch):
    calls = []
    for name in ("insert", "change", "drop", "look"):
        real = getattr(m.gmail, name)
        monkeypatch.setattr(m.gmail, name, lambda *a, _r=real, _n=name: calls.append((_n, a[0])) or _r(*a))
    return calls


@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_probe_writes_only_on_the_brand_new_calendar_its_try_made_and_deletes_it_whole(m, monkeypatch):
    seed_haircut(m)
    calls = _spy_addresses(m, monkeypatch)
    assert run_check(m, monkeypatch) == ["gmail"]
    made = [x[1] for x in m.gmail.log if x[0] == "make_calendar"]
    assert [x.split(" install-")[0] for x in made] == ["Harness check"]
    ident = next(iter(m.gmail.made))
    assert ident != GMAIL and ("delete_calendar", ident) in m.gmail.log and m.gmail.calendars == {}
    writes = [c for c in calls if c[0] != "look"]
    assert writes and {a for _, a in writes} == {ident}                    # nothing on his calendar
    assert [c for c in calls if c[1] != ident] == []                        # not even a read of his
    assert calendar_change.card_gate(m.ledger)["self_check"]["gmail"]["where"]["calendar"] == GMAIL
    assert ident not in json.dumps(calendar_change.card_gate(m.ledger))     # its id is never kept
    # A second check (a newer install, say) makes a brand new one: never one from before, never shared.
    gate = calendar_change.card_gate(m.ledger)
    gate["self_check"]["gmail"] = {**gate["self_check"]["gmail"], "tries": 1, "kind": "unfinished",
                                   "retry_at": "2000-01-01T00:00:00+00:00"}
    gate["verified"].pop("gmail")
    with m.ledger.tx() as db:
        m.ledger.set_meta(calendar_change.CARD_GATE, json.dumps(gate), db)
    assert m.cc.self_check() == ["gmail"]
    assert len(m.gmail.made) == 2 and m.gmail.calendars == {}
    assert not hasattr(google_cal.GoogleCalendar, "share_calendar") and not any(
        "acl" in name.lower() for name in dir(google_cal.GoogleCalendar))


# -- 3. its test series is bounded ---------------------------------------------------------------------------------

@pytest.mark.card_only
@pytest.mark.install_gate
def test_the_probe_series_is_count_3_inside_january_2001(m, monkeypatch):
    inserted = []
    ins = m.gmail.insert
    monkeypatch.setattr(m.gmail, "insert", lambda a, ev: inserted.append(ev) or ins(a, ev))
    assert run_check(m, monkeypatch) == ["gmail"]
    series = [ev for ev in inserted if ev.get("recurrence")]
    assert len(series) == 1 and series[0]["recurrence"] == ["RRULE:FREQ=DAILY;COUNT=3"]
    first = datetime.fromisoformat(series[0]["start"]["dateTime"])
    days = [(first + timedelta(days=i)).astimezone(ZoneInfo(TZ)) for i in range(3)]
    assert all(d.year == 2001 and d.month == 1 for d in days)
    assert all(d.astimezone(timezone.utc).year == 2001 and d.astimezone(timezone.utc).month == 1 for d in days)


# -- 5. the docs --------------------------------------------------------------------------------------------------

def test_the_docs_say_the_probe_series_is_bounded():
    import pathlib
    docs = (pathlib.Path(__file__).resolve().parents[1] / "harness" / "DOCS.md").read_text()
    assert "COUNT=3" in docs and "January 2001" in docs
