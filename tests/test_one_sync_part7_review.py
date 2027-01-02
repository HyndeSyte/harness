"""Review fixes for the one calendar sync, part 7: it stays inert until part 8 (a handed-over change goes the card
path while taps_off is off), and an undo by words rests on his own message, once per message. All names invented."""
import pytest

from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (MOVE_PT, PT_ID, Morning, ask, at, change,  # noqa: F401
                                 plain_prompt)  # noqa: F401  (autouse)


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())


def dentists(m):
    return [e for e in m.gmail.events.values() if e.get("summary") == "Dentist" and e.get("status") != "cancelled"]


def test_a_handed_over_change_before_part_8_goes_the_card_path(m):
    assert m.cc.taps_off is False
    mid = m.he_says("add the dentist 3 to 4 today")
    out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(DENTIST, every="", kind="")]})
    job = m.ledger.db.execute("SELECT id FROM jobs WHERE message_id=?", (int(mid),)).fetchone()["id"]
    assert m.ledger.get_meta(f"job_change:{job}") is not None
    assert m.cc.asked(job) is False, "the new no-card path is out of reach until taps_off is on"
    # The old path, as every change went before part 8: its fast path and gates, and a receipt with Undo.
    m.c.outbox.flush()
    assert "Undo" in m.labels(), out
    m.cc.taps_off = True                                               # what part 8 turns on
    assert m.cc.asked(job) is True


def test_an_undo_with_no_message_or_with_a_change_is_refused(m):
    assert m.tells("PT moved to 11:30 today", ask(MOVE_PT))["status"] == "executed"
    out = m.handover(paired=OWNER, undo="last")
    assert out["status"] == "refused" and "--message" in out["said"], out
    mid = m.he_says("undo that")
    both = m.handover(paired=OWNER, message=mid, undo="last", change={"changes": [dict(DENTIST, every="", kind="")]})
    assert both["status"] == "refused" and "never both" in both["said"], both
    assert m.gmail_times(PT_ID) == ("11:30", "12:30") and dentists(m) == []


def test_a_retried_undo_for_one_message_undoes_one_change(m):
    assert m.tells("add the dentist 3 to 4 today", ask(DENTIST))["status"] == "executed"
    assert m.tells("PT moved to 11:30 today", ask(MOVE_PT))["status"] == "executed"
    which = m.he_says("undo that")
    for _ in range(2):                                               # two can be undone: he is asked, once, by both tries
        assert m.handover(paired=OWNER, message=which, undo="last")["status"] == "which"
        m.c.tick()
    assert [r[0] for r in m.ledger.db.execute("SELECT undo_state FROM calendar_changes")] == ["open", "open"]
    assert m.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE text LIKE '%Which one%'").fetchone()[0] == 1
    mid = m.he_says("undo the PT one")
    moved = m.ledger.db.execute("SELECT j.message_id FROM calendar_changes x JOIN jobs j ON j.id=x.job_id"
                                " ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1").fetchone()[0]
    first = m.handover(paired=OWNER, message=mid, undo=str(moved))
    assert first["status"] in ("undone", "undoing"), first
    for _ in range(3):
        m.c.tick()
    assert m.gmail_times(PT_ID) == ("12:00", "13:00")
    again = m.handover(paired=OWNER, message=mid, undo=str(moved))   # Cain's retry of the same message
    assert "Nothing more was undone" in again["said"], again
    for _ in range(3):
        m.c.tick()
    assert len(dentists(m)) == 1, "the older change stays"
    states = [r[0] for r in m.ledger.db.execute("SELECT undo_state FROM calendar_changes ORDER BY created_at, rowid")]
    assert states[0] == "open", states
