"""Harness 0.25.0: Harness's own school-run blocks taken off by a rule, on one card.

He asked to take off every school-run block on his Gmail calendar after a date, keeping Friday pickups (his
standing rule: only Friday pickups are blocked ahead), and was refused: "that's 63 dates in one message, and one
message can change at most 12". Now a removal of Harness's own school-run blocks by a rule (after a day, and which
runs stay) is one change on one card: it lists every date it takes off, one Approve takes them all off, and each is
read back like any removal. The 12-date limit stands for everything else, his own events' removals included. All
names and ids invented.
"""
import re
from datetime import datetime, timedelta

import pytest

from harness import calendar_change, effects, google_cal
from harness.calendar_change import keep_words, runs_listing, runs_messages
from harness.family_gmail import DROP_TITLE, PICK_TITLE
from harness.ledger import iso
from test_discord_keeper import OWNER
from test_plain_commands import NY, Morning, ask, change, plain_prompt  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _at(day, hour, minute=0):
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=NY)


def _plant(m, count, first=datetime(2026, 11, 12).date()):
    """`count` school-run blocks of Harness's on his Gmail calendar, a drop-off and a pickup each school day (Monday
    to Friday) from `first`, with their records (family_gmail.py). Their ids by (day, run)."""
    out = {}
    day = first
    now = m.clock()
    while len(out) < count:
        if day.weekday() < 5:
            for run, title, start, end in (("drop", DROP_TITLE, _at(day, 8), _at(day, 8, 45)),
                                           ("pick", PICK_TITLE, _at(day, 14, 45), _at(day, 15, 30))):
                if len(out) == count:
                    break
                key = f"{run}{day:%Y%m%d}".ljust(32, "0")
                uid = google_cal.event_id(f"{key}:0")
                m.gmail.events[uid] = {**google_cal._body(uid, title, start, end), "etag": f'"{run}{day:%m%d}"'}
                with m.ledger.tx() as db:
                    db.execute("INSERT INTO family_gmail(key, event_id, generation, intent, title, start, end, state,"
                               " missing, created_at, updated_at, place) VALUES(?,?,0,'',?,?,?,'live',0,?,?,'')",
                               (key, uid, title, start.isoformat(), end.isoformat(), iso(now), iso(now)))
                out[(day, run)] = uid
        day += timedelta(days=1)
    return out


def _live(m, uid):
    e = m.gmail.events.get(uid)
    return e is not None and e.get("status") != "cancelled"


def _approve_cards(m):
    return [cid for cid in m.link.cards
            if any(c["label"] == "Approve" for r in m.link.cards[cid]["rows"] for c in r["components"])]


CLEAR = change("gmail", "remove_runs", "school runs", dates="2026-11-11")
CLEAR["days"] = "pickup:FR"
HIS = "take off every school run after today, keep the friday pickups"


# -- the shape -----------------------------------------------------------------------------------------

def test_a_removal_of_school_runs_by_a_rule_is_one_change_toward_the_limit():
    check = effects.REGISTRY["calendar_change"].validate
    assert effects.change_dates(CLEAR) == 1
    assert check({"changes": [CLEAR]}) == {"changes": [CLEAR]}
    # With eleven more dates beside it, it's twelve: still inside the limit.
    others = change("gmail", "remove", "PT", dates=",".join(f"2026-12-{d:02d}" for d in range(1, 12)))
    assert check({"changes": [CLEAR, others]})
    for bad in ({"calendar": "family"}, {"dates": "2026-11-11,2026-11-12"}, {"days": "fridays"},
                {"until": "2026-11-01"}):
        with pytest.raises(effects.ParamError):
            check({"changes": [{**CLEAR, **bad}]})
    with pytest.raises(effects.ParamError):
        check({"changes": [{**CLEAR, "start": "2026-11-12T08:00:00-05:00"}]})


def test_what_stays_and_every_date_read_plainly():
    assert keep_words("pickup:FR") == "Friday pickups"
    assert keep_words("dropoff,pickup:FR") == "every drop-off and Friday pickups"
    d = datetime(2026, 12, 7).date()
    blocks = [(d, "dropoff"), (d, "pickup"), (d + timedelta(days=4), "dropoff"), (d + timedelta(days=29), "dropoff"),
              (d + timedelta(days=29), "pickup")]
    assert runs_listing(blocks) == "Drop-off and pickup: Dec 7; Jan 5. Drop-off only: Dec 11."
    # Too many for one message: split, every date kept, each part saying where it is.
    many = [(d + timedelta(days=n), "dropoff") for n in range(400)]
    parts = runs_messages(many, limit=600)
    assert len(parts) > 1 and all(len(x) <= 600 for x in parts) and "part 1 of" in parts[0]


# -- the refusal he got, now one card ------------------------------------------------------------------

def test_sixty_three_school_run_blocks_after_a_date_are_one_card_one_approve_and_read_back(m):
    ids = _plant(m, 63)
    assert len(ids) == 63
    fridays = {k: v for k, v in ids.items() if k[0].weekday() == 4 and k[1] == "pick"}
    assert fridays                                         # Friday pickups are among them
    others = {k: v for k, v in ids.items() if k not in fridays}
    out = m.tells(HIS, ask(CLEAR))
    assert out["status"] == "waiting for his tap"
    assert len(_approve_cards(m)) == 1                     # one card, never split, never refused
    card = m.seen()[-1]
    assert "that's" not in card and "dates in one message" not in card
    n = len(others)
    assert card.startswith(f"Change your calendar? Take off {n} school-run blocks from your Gmail calendar after "
                           f"Wed Nov 11, keeping Friday pickups ({len(fridays)} left as they are). Drop-off and "
                           "pickup: Nov 12, 16, 17,")
    # Every date it takes off is on the card: the Fridays as drop-off only, since their pickups stay.
    assert "Drop-off only: Nov 13, 20, 27; Dec 4," in card
    assert "(applies to each date; any that fail are listed)" in card
    assert all(_live(m, uid) for uid in ids.values())      # nothing before his tap
    before = len(m.seen())
    m.tap("Approve")
    assert not any(_live(m, uid) for uid in others.values())
    assert all(_live(m, uid) for uid in fridays.values())  # Friday pickups stay
    after = m.seen()[before:]
    assert sum("Doing it now" in x for x in after) == 1
    receipts = [x for x in after if x.startswith(("Done.", "Only part", "Not "))]
    assert len(receipts) == 1
    assert receipts[0].startswith(f"Done. Took off {n} school-run blocks from your Gmail calendar after Wed Nov 11, "
                                  "keeping Friday pickups. Drop-off and pickup: Nov 12,")
    assert m.labels().count("Undo") == 1
    # Each one's record says he took it off, so the school-run sync never puts it back.
    states = {r["event_id"]: r["state"] for r in m.ledger.db.execute("SELECT event_id, state FROM family_gmail")}
    assert all(states[uid] == "removed" for uid in others.values())
    assert all(states[uid] == "live" for uid in fridays.values())


def test_a_block_whose_removal_does_not_read_back_is_not_confirmed_and_the_rest_are_done(m, monkeypatch):
    ids = _plant(m, 10)
    stuck = ids[(datetime(2026, 11, 12).date(), "drop")]
    real = m.gmail.drop

    def drops(address, uid, etag):
        out = real(address, uid, etag)
        if uid == stuck:
            m.gmail.events[uid]["status"] = "confirmed"      # the calendar still lists that one
        return out
    monkeypatch.setattr(m.gmail, "drop", drops)
    m.gmail.really_gone = lambda address, uid: True
    m.tells(HIS, ask(CLEAR))
    m.tap("Approve")
    said = m.seen()[-1]
    assert said.startswith("Only part of that went through. Took off 8 school-run blocks")
    assert "Not confirmed: Take off tomorrow's 8:00 drop-off" in said and "still shows it there" in said
    assert _live(m, stuck)
    assert not any(_live(m, uid) for k, uid in ids.items()
                   if uid != stuck and not (k[0].weekday() == 4 and k[1] == "pick"))


def test_runs_under_their_new_names_are_found_by_their_record(m):
    """Harness 0.27.2 names the runs on Gmail "School drop-off" and "School pickup": a run is known by its record,
    never by its words, so the rule still finds every one."""
    ids = _plant(m, 10)
    new = {DROP_TITLE: "School drop-off", PICK_TITLE: "School pickup"}
    for uid in ids.values():
        m.gmail.events[uid]["summary"] = new[m.gmail.events[uid]["summary"]]
    with m.ledger.tx() as db:
        db.execute("UPDATE family_gmail SET shown=CASE title WHEN ? THEN 'School drop-off' ELSE 'School pickup' END",
                   (DROP_TITLE,))
    fridays = {k: v for k, v in ids.items() if k[0].weekday() == 4 and k[1] == "pick"}
    m.tells(HIS, ask(CLEAR))
    assert f"Take off {len(ids) - len(fridays)} school-run blocks" in m.seen()[-1]
    m.tap("Approve")
    assert not any(_live(m, uid) for k, uid in ids.items() if k not in fridays)
    assert all(_live(m, uid) for uid in fridays.values())


def test_only_harness_blocks_go_and_a_block_written_after_the_card_stays(m):
    ids = _plant(m, 4)
    # His own event titled like a run, not made by Harness: never taken off by the rule.
    mine = dict(google_cal._body("hisown1", DROP_TITLE, _at(datetime(2026, 11, 16).date(), 8),
                                 _at(datetime(2026, 11, 16).date(), 8, 45)), etag='"h"')
    mine.pop("extendedProperties", None)
    m.gmail.events["hisown1"] = mine
    friday = ids.pop((datetime(2026, 11, 13).date(), "pick"))
    m.tells(HIS, ask(CLEAR))
    assert "Take off 3 school-run blocks" in m.seen()[-1] and "(1 left as it is)" in m.seen()[-1]
    late = _plant(m, 2, first=datetime(2026, 11, 17).date())     # the sync writes more before his tap
    m.tap("Approve")
    assert m.seen()[-1].startswith("Done. Took off 3 school-run blocks")
    assert not any(_live(m, uid) for uid in ids.values()) and _live(m, friday)
    assert all(_live(m, uid) for uid in late.values()) and _live(m, "hisown1")


# -- the limit stands for everything else ------------------------------------------------------------

def test_a_thirteen_date_removal_of_ordinary_events_is_still_refused(m):
    days = [(datetime(2026, 11, 13) + timedelta(weeks=n)).date() for n in range(13)]
    off = change("gmail", "remove", "PT", dates=",".join(d.isoformat() for d in days))
    with pytest.raises(effects.ChangeRefusal) as e:
        effects.REGISTRY["calendar_change"].validate({"changes": [off]})
    assert "13 dates" in str(e.value) and "at most 12" in str(e.value)
    # Nor does a removal of school-run blocks by naming dates escape it.
    runs = change("gmail", "remove", "school drop-off", dates=",".join(d.isoformat() for d in days))
    with pytest.raises(effects.ChangeRefusal):
        effects.REGISTRY["calendar_change"].validate({"changes": [runs]})
    m.tells("take PT off the next thirteen fridays", ask(off))
    assert m.seen()[-1].startswith("Nothing changed: that's 13 dates in one message")
    assert not _approve_cards(m)


def test_a_long_list_goes_just_above_the_card_whole(m, monkeypatch):
    # Too many dates for the card's own line (a short limit here, so a few weeks of blocks are "many").
    monkeypatch.setattr(calendar_change, "RUNS_LIST_MAX", 100)
    monkeypatch.setattr(calendar_change, "RUNS_PART_LIMIT", 200)
    ids = _plant(m, 63)
    m.tells(HIS, ask(CLEAR))
    card = m.seen()[-1]
    assert len(_approve_cards(m)) == 1
    assert "Every one is listed in the message just above" in card
    lists = [r["text"] for r in m.ledger.db.execute("SELECT text FROM outbox WHERE kind='quote' ORDER BY id")]
    assert lists and lists[0].startswith("Every school-run block the card below takes off")
    whole = " ".join(re.sub(r"^Every school-run block the card below takes off \(\d+\), part \d+ of \d+: ", "", x)
                     for x in lists)
    fridays = sorted(d for d, run in ids if run == "pick" and d.weekday() == 4)
    assert len(lists) > 1 and all(len(x) <= 200 for x in lists) and ", part 1 of " in lists[0]
    assert whole == runs_listing(sorted((d, "dropoff" if run == "drop" else "pickup") for d, run in ids
                                       if not (run == "pick" and d.weekday() == 4)))
    assert "Drop-off only: Nov 13, 20, 27; Dec 4, 11, 18, 25." in whole
    # Posted, in order, right before the card.
    assert [x.strip() for x in m.seen()[-1 - len(lists):-1]] == [x.strip() for x in lists]
    m.tap("Approve")
    assert sum(_live(m, uid) for uid in ids.values()) == len(fridays)
