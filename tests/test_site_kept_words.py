"""What he typed on his site, or asked for, while it has to wait: kept over a restart, taken once, and never on behalf of a
device that may not change his calendar. And a change of his from Discord that rests on an answer he typed on his site since:
every device he typed it on must be allowed too. Cain's link, Discord, his calendar and his devices are fakes. All names, keys
and ids are invented."""
import json
import sqlite3
import urllib.request
from datetime import timedelta

import pytest

from harness import handover, site_guard, site_words
from harness.cain_relay import CainLink, LinkError
from harness.controller import Controller
from harness.handover import Handover
from harness.ledger import LedgerBusy
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import BOT, OWNER, TOKEN
from test_handover_round14_taps import allow_loopback
from test_plain_commands import MOVE_PT
from test_site_change import DENTIST, LUNCH
from test_site_guard import adds, g  # noqa: F401
from test_site_guard_restore import asking, fails, holds
from test_site_job_origin import says, turns
from test_site_press import SITE_ID
from test_site_press_device import pauses, restart

pytestmark = pytest.mark.cain_builds
NOT_THERE = {**MOVE_PT, "title": "Piano recital"}


def kept(g):  # noqa: F811
    return g.m.ledger.db.execute("SELECT key, value FROM meta WHERE key LIKE 'site_held:%' ORDER BY key").fetchall()


def jobs(g):  # noqa: F811
    return [r[0] for r in g.m.ledger.db.execute("SELECT id FROM jobs ORDER BY rowid")]


def waits(g, *changes):  # noqa: F811
    """He typed it on a device he let in, whose message can't be read now, so it waits."""
    g.does(DENTIST)
    hold = holds(g, g.dev)
    assert not g.types("add lunch 12 to 1 today", *(changes or (LUNCH,)))
    return hold


def again(g):  # noqa: F811
    """The App stops and starts."""
    restart(g)
    g.turn(20)


def missed(g):  # noqa: F811
    return [s for s in g.m.seen() if s == Controller.HELD_NOT]


def lunch_card(g):  # noqa: F811
    return [c for c in g.m.link.cards.values() if "site" in c and "Lunch" in str(c)]


# -- what waits is kept ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("stops", [1, 2])
def test_what_he_typed_goes_on_after_a_restart_on_a_card(g, stops):  # noqa: F811
    """Also when the App stops twice, and while Discord stays unreadable nothing is done."""
    hold = waits(g)
    for _ in range(stops):
        assert len(kept(g)) == 1 and not lunch_card(g) and not g.events("Lunch")
        again(g)
        g.turn(60)
    assert len(kept(g)) == 1 and not lunch_card(g)
    hold.ends()
    turns(g)
    assert not kept(g) and len(lunch_card(g)) == 1 and not g.events("Lunch") and not missed(g)
    assert g.taps()["status"] == "sending"
    g.turn(5)
    assert len(g.events("Lunch")) == 1


def test_a_device_removed_meanwhile_changes_nothing_after_the_restart(g):  # noqa: F811
    hold = waits(g)
    asking(g)["content"] = site_words.removed_text(g.dev.id)
    restart(g)
    hold.ends()
    turns(g)
    assert not kept(g)
    assert len(lunch_card(g)) == 1 and g.taps()["status"] != "sending"      # his tap in Discord alone can still do it
    turns(g)
    assert not g.events("Lunch")


def test_the_same_handed_over_again_is_done_once(g):  # noqa: F811
    hold = waits(g)
    copy = g.m.d.hist[0]["id"]
    same = lambda: g.m.handover(paired=OWNER, message=copy, change={"changes": [LUNCH]})  # noqa: E731
    assert same()["status"] == "waiting" and len(kept(g)) == 1
    restart(g)
    assert same()["status"] == "waiting" and len(kept(g)) == 1
    hold.ends()
    turns(g)
    assert same()["status"] == "already" and len(lunch_card(g)) == 1 and not kept(g)
    assert len(jobs(g)) == 2


class NoKeptReads:
    """The ledger's connection, with the read of what was kept failing as a database error."""

    def __init__(self, real):
        self.real = real

    def execute(self, sql, *a, **kw):
        if "'site_held:'" in sql:
            raise sqlite3.OperationalError("database disk image is malformed")
        return self.real.execute(sql, *a, **kw)

    def __getattr__(self, name):
        return getattr(self.real, name)


def test_a_database_error_on_what_was_kept_stops_no_turn_and_loses_nothing(g, monkeypatch):  # noqa: F811
    hold = waits(g)
    copy = g.m.d.hist[0]["id"]
    restart(g)
    L = g.m.ledger
    with monkeypatch.context() as mp:
        mp.setattr(L, "db", NoKeptReads(L.db))
        same = Handover(message=copy, paired=OWNER, change={"changes": [LUNCH]})       # the same comes again in that turn
        g.m.c.handovers.submit(same)
        g.turn(1)
        assert len(kept(g)) == 1 and not lunch_card(g) and not same.done.is_set()
    hold.ends()
    turns(g)
    assert not kept(g) and len(lunch_card(g)) == 1 and same.result["status"] == "already" and not missed(g)


@pytest.mark.parametrize("tear", ["half", "other", "other device", "no device", "no time", "older", "", "{}", "5"])
def test_what_was_kept_and_doesnt_read_whole_isnt_done_and_he_hears_it_once(g, tear):  # noqa: F811
    hold = waits(g)
    [(key, raw)] = kept(g)
    row = json.loads(raw)
    torn = {"half": raw[:len(raw) // 2], "other": raw.replace("Lunch", "Brunch"), "no device": json.dumps([*row[:4], "", *row[5:]]),
            "no time": json.dumps([*row[:5], "soon", row[6]]), "older": raw.replace(row[5][:4], "2020"),
            "other device": raw.replace(g.dev.id, g.other.id)}.get(tear, tear)
    g.m.ledger.db.execute("UPDATE meta SET value=? WHERE key=?", (torn, key))
    restart(g)
    hold.ends()
    turns(g)
    again(g)
    turns(g)
    assert len(missed(g)) == 1 and not kept(g) and not lunch_card(g) and not g.events("Lunch")


def test_a_stop_before_the_save_that_takes_it_up_keeps_it_and_after_it_does_it_once(g, monkeypatch):  # noqa: F811
    """The request, where it came from and the end of its wait are one save."""
    hold, L = waits(g), g.m.ledger
    real, n = L.set_meta, len(kept(g))

    def stops(key, *a, **kw):
        if key.startswith("job_origin:"):
            raise LedgerBusy("as if it stopped here")
        return real(key, *a, **kw)
    monkeypatch.setattr(L, "set_meta", stops)
    hold.ends()
    g.turn(5)
    assert len(kept(g)) == n and len(jobs(g)) == 1
    monkeypatch.setattr(L, "set_meta", real)
    again(g)
    turns(g)
    job = jobs(g)[-1]
    assert L.get_meta(f"site_from:{job}") == g.dev.id and not kept(g) and len(lunch_card(g)) == 1
    again(g)
    turns(g)
    assert len(lunch_card(g)) == 1 and len(jobs(g)) == 2


def test_one_that_cant_be_taken_any_more_is_said_once_after_a_restart(g):  # noqa: F811
    hold = waits(g)
    g.m.d.hist.clear()                                           # his message is gone from Discord
    hold.ends()
    again(g)
    again(g)
    turns(g)
    assert len(missed(g)) == 1 and not kept(g) and not g.events("Lunch")


def test_an_error_while_it_is_taken_is_said_too(g, monkeypatch):  # noqa: F811
    hold = waits(g)
    monkeypatch.setattr(Controller, "_discord_words", fails(0))
    hold.ends()
    turns(g)
    assert len(missed(g)) == 1 and not kept(g)


def test_it_still_waits_while_discord_itself_cant_be_read_after_the_restart(g):  # noqa: F811
    hold, real = waits(g), g.m.d.history
    g.m.d.history = fails(503)
    restart(g)
    hold.ends()
    assert len(kept(g)) == 1
    g.m.d.history = real
    turns(g)
    assert not kept(g) and len(lunch_card(g)) >= 1 and not missed(g)


@pytest.mark.parametrize("kept_as", ["", "site_held:x"])
def test_the_door_says_it_is_being_worked_on_only_of_what_is_written_down(kept_as, monkeypatch):
    """Anything else not taken yet would be lost by a stop, so Cain hears that, and to hand it over again."""
    allow_loopback(monkeypatch)
    inbox = handover.Inbox.for_tests(lambda: TOKEN)
    inbox.submit = lambda h: setattr(h, "kept", kept_as)
    srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=0.1)
    try:
        with urllib.request.urlopen(urllib.request.Request(
                f"http://127.0.0.1:{srv.server_address[1]}/handover", data=b'{"message": "1"}', method="POST",
                headers={"x-harness-key": handover.key_for(TOKEN)}), timeout=10) as r:
            said = json.loads(r.read())["said"]
    finally:
        srv.shutdown()
        srv.server_close()
    assert said.startswith("Still working on it") == bool(kept_as) and ("hand it over again" in said) != bool(kept_as)


# -- what he typed on his site since he asked in Discord ------------------------------------------------------------

def posts(g, text, who=OWNER):  # noqa: F811
    """The newest message in Discord."""
    mid = str(max([int(m["id"]) for m in g.m.d.hist] + [80000]) + 1)
    g.m.d.hist.insert(0, {"id": mid, "content": text, "timestamp": g.m.clock().isoformat(), "author": {"id": who}})
    return mid


def typed(g, dev, text="at noon"):  # noqa: F811
    """An answer of his typed on his site: the link's copy in Discord, and what the link says of it."""
    mid = posts(g, f"From your site: {text}", BOT)
    g.froms[mid] = dev if isinstance(dev, str) else dev.id
    g.m.link.typed_after = lambda m: [d for i, d in g.froms.items() if int(i) > int(m)]
    return mid


def asked(g, text="lunch at some time"):  # noqa: F811
    """He asks in Discord, and the App can't tell which event he means: its question. His message and its request."""
    job = says(g, NOT_THERE, text=text)
    g.m.ledger.db.execute("UPDATE jobs SET state='needs_clarification' WHERE id=?", (job,))
    return g.m.d.hist[0]["id"], job


def answers(g, message, *changes, **kw):  # noqa: F811
    out = g.m.handover(paired=OWNER, message=message, change={"changes": list(changes or (LUNCH,))}, **kw)
    turns(g)
    return out


def test_an_answer_in_discord_is_done_without_a_card(g):  # noqa: F811
    message, job = asked(g)
    g.m.he_says("at noon")
    answers(g, message)
    assert g.m.ledger.origin(job) == "" and "site" not in str(g.m.ledger.get_meta(f"job_flags:{job}"))


@pytest.mark.parametrize("wider", [False, True])
def test_an_answer_on_an_approved_device_is_done_on_his_tap_as_typed_there(g, wider):  # noqa: F811
    g.does(DENTIST)
    message, job = asked(g)
    typed(g, g.dev)
    answers(g, message, LUNCH, *(adds(1, 1) if wider else ()))
    L = g.m.ledger
    assert L.origin(job) == "site" and L.get_meta(f"site_from:{job}") == g.dev.id and not g.events("Lunch")
    assert g.taps(site=lunch_card(g)[0]["site"])["status"] == "sending"
    g.turn(5)
    assert g.events("Lunch")


@pytest.mark.parametrize("wider", [False, True])
@pytest.mark.parametrize("who, on", [("removed", True), ("paused", True), ("gone at the link", True), ("one of two", True),
                                     ("removed", False), ("paused", False), ("one of two", False)])
def test_an_answer_on_a_device_that_may_not_stops_it(g, monkeypatch, who, on, wider):  # noqa: F811
    """With the option for changes typed on his site off too: he was told that this device can't change his calendar any more."""
    if who == "paused":
        pauses(g, monkeypatch)
    elif who in ("removed", "one of two"):
        g.does(DENTIST)
        if who == "one of two":
            g.lets_in(g.other)
            g.does(*adds(5, 1), dev=g.other)
        g.removes()
    g.m.cc.from_site = lambda: on
    message, job = asked(g)
    before = len(g.events())
    if who == "one of two":
        typed(g, g.other, "yes")
    typed(g, "" if who == "gone at the link" else g.dev)
    if who == "one of two":
        typed(g, g.other, "thanks")
    out = answers(g, message, LUNCH, *(adds(1, 1) if wider else ()))
    why = {"paused": "that was on a device that is paused: it made ", "gone at the link": site_guard.UNKNOWN + "."}.get(
        who, "that was on a device that may not change your calendar. Ask for it again in Discord.")
    assert out["status"] == "refused" and f"you typed on your site after asking for this, and {why}" in out["said"]
    assert len(g.events()) == before and not lunch_card(g)
    answers(g, message, suggestion="at noon", **{})             # and no way round it with a note
    assert len(g.events()) == before


def test_two_approved_devices_make_it_nobodys_without_his_tap(g):  # noqa: F811
    g.does(DENTIST)
    g.lets_in(g.other)
    g.does(*adds(1, 1), dev=g.other)
    message, job = asked(g)
    typed(g, g.dev, "the one today")
    typed(g, g.other)
    answers(g, message)
    assert g.m.ledger.get_meta(f"site_from:{job}") == "" and not g.events("Lunch") and lunch_card(g)
    assert g.taps()["status"] == "sending"
    g.turn(5)
    assert g.events("Lunch")


def test_a_first_request_with_words_from_his_site_since_is_theirs_too(g):  # noqa: F811
    """No question before it: the same rule, for a request the App has not seen yet."""
    g.does(DENTIST)
    g.lets_in(g.other)
    g.does(*adds(1, 1), dev=g.other)
    g.removes(g.other)
    message = g.m.he_says("lunch at noon")
    had = len(jobs(g))
    typed(g, g.other)
    assert answers(g, message)["status"] == "refused"
    assert len(jobs(g)) == had
    g.froms.clear()
    typed(g, g.dev)
    answers(g, message)
    assert lunch_card(g) and not g.events("Lunch")


def test_words_typed_before_he_asked_dont_matter(g):  # noqa: F811
    typed(g, g.other, "hello")
    mid = posts(g, "lunch at noon")
    answers(g, mid)
    assert not lunch_card(g) and g.m.ledger.origin(jobs(g)[0]) == ""


@pytest.mark.parametrize("gone", [False, True])
@pytest.mark.parametrize("removed", [False, True])
def test_an_answer_on_a_device_not_read_yet_waits_over_a_restart(g, removed, gone):  # noqa: F811
    g.does(DENTIST)
    message, job = asked(g)
    hold = holds(g, g.dev)
    typed(g, g.dev)
    assert not g.m.handover(paired=OWNER, message=message, change={"changes": [LUNCH]})
    assert len(kept(g)) == 1
    if removed:
        asking(g)["content"] = site_words.removed_text(g.dev.id)
    restart(g)
    if gone:
        g.m.link.typed_after = lambda m: []                      # the link keeps what he typed for a while only
    hold.ends()
    turns(g)
    assert not kept(g) and not g.events("Lunch") and bool(lunch_card(g)) != removed
    assert any("that was on a device that may not" in s for s in g.m.seen()) == removed


UNSURE = "I can't tell whether you typed something on your site since"


@pytest.mark.parametrize("asked_first", [False, True])
@pytest.mark.parametrize("who", ["never", "asked about", "never, and a good one", "no answer", "gone at the link", "not read yet"])
def test_with_the_option_off_nothing_changes_for_what_he_asks_in_discord(g, who, asked_first):  # noqa: F811
    """What was typed on his site since was on no device he removed or that is paused: done at once, with no card."""
    message, job = asked(g) if asked_first else (g.m.he_says("lunch at noon"), None)
    if who == "not read yet":
        g.does(DENTIST)
        holds(g, g.dev)
    typed_since(g, who)
    g.m.cc.from_site = lambda: False
    answers(g, message)
    assert g.events("Lunch") and not lunch_card(g)
    job = job or jobs(g)[-1]
    assert g.m.ledger.origin(job) == "" and "site" not in str(g.m.ledger.get_meta(f"job_flags:{job}"))


def typed_since(g, who):  # noqa: F811
    if who == "asked about":
        g.m.ledger.set_meta(f"site_device:{g.other.id}", json.dumps({"state": "asked", "ask": "5"}))
    if who.endswith("a good one"):
        typed(g, g.dev, "hello")
    typed(g, {"gone at the link": "", "not read yet": g.dev}.get(who, g.other), "what is for dinner")
    if who == "no answer":
        g.m.link.typed_after = no_answer


@pytest.mark.parametrize("asked_first", [False, True])
@pytest.mark.parametrize("who", ["never", "asked about", "never, and a good one"])
def test_words_on_a_device_he_never_let_in_make_it_a_card_and_refuse_nothing(g, who, asked_first):  # noqa: F811
    """With the option on. It is nobody's until his tap in Discord, and the card says why it waits."""
    g.does(DENTIST)
    message, job = asked(g) if asked_first else (g.m.he_says("lunch at noon"), None)
    typed_since(g, who)
    answers(g, message)
    assert not g.events("Lunch") and "you typed on your site after asking for this" in str(lunch_card(g))
    assert g.m.ledger.get_meta(f"site_from:{job or jobs(g)[-1]}") == ""
    assert g.taps()["status"] == "sending"
    g.turn(5)
    assert len(g.events("Lunch")) == 1


@pytest.mark.parametrize("row, never", [
    (None, True), ({"state": "asked", "ask": "5"}, True), ({"state": "asked", "quiet": "x"}, False), ({"state": "removed"}, False),
    ({"state": "off"}, False), ({"state": "listed"}, False), ("{", False), ("known", False), ("mark", False)])
def test_only_a_device_he_never_let_in_counts_as_never_let_in(g, row, never):  # noqa: F811
    """One whose thumbs up he took off, one he removed here or there, and a row that can't be read are not that."""
    L, d = g.m.ledger, g.other.id
    if row in ("known", "mark"):
        L.set_meta({"known": f"site_known:{d}", "mark": f"site_device_off:{d}"}[row], "x")
    elif row is not None:
        L.set_meta(f"site_device:{d}", row if isinstance(row, str) else json.dumps(row))
    assert site_guard.never(L, d) is never and not site_guard.never(L, "")


@pytest.mark.parametrize("error", [LedgerBusy("x"), sqlite3.OperationalError("x"), ValueError("x")])
def test_a_request_that_was_saved_is_never_called_not_taken(g, monkeypatch, error):  # noqa: F811
    """The save after it, which only ends the wait, fails once."""
    hold, c, ends, said_to_cain = waits(g), g.m.c, [], []
    real, finish = c._settled, Handover.finish

    def fails_once(key, said=""):
        ends.append(said)
        if len(ends) == 1:
            raise error
        return real(key, said)
    monkeypatch.setattr(c, "_settled", fails_once)
    monkeypatch.setattr(Handover, "finish", lambda h, status, *a, **kw: (said_to_cain.append(status), finish(h, status, *a, **kw))[1])
    hold.ends()
    turns(g)
    assert ends == ["", ""] and not c._ended and not kept(g) and not missed(g) and len(lunch_card(g)) == 1
    assert len(jobs(g)) == 2 and "error" not in said_to_cain
    assert g.taps()["status"] == "sending"
    g.turn(5)
    assert len(g.events("Lunch")) == 1


def test_what_looks_like_work_is_never_written_down_to_wait(g, monkeypatch):  # noqa: F811
    g.does(DENTIST)
    holds(g, g.dev)
    monkeypatch.setattr(Controller, "_screen_text", lambda self, text: "work content (marker)" if "secretplan" in text else None)
    assert "wasn't kept" in g.types("add secretplan lunch 12 to 1 today", LUNCH)["said"] and not kept(g)
    message = g.m.he_says("secretplan lunch")
    typed(g, g.dev)
    assert "wasn't kept" in g.m.handover(paired=OWNER, message=message, change={"changes": [LUNCH]})["said"] and not kept(g)


@pytest.mark.parametrize("stops", [False, True])
def test_what_waits_ends_after_seven_days_and_he_hears_it_once(g, stops):  # noqa: F811
    hold, L = waits(g), g.m.ledger
    [(key, raw)] = kept(g)
    now = L.now()
    g.m.c.KEPT_FOR = now - now                                   # as if the seven days were over
    if stops:
        row = json.loads(raw)
        row[5] = (now - timedelta(days=7, minutes=1)).isoformat()
        L.set_meta(key, json.dumps([*row[:6], Controller._sum(row[:6])]))
        restart(g)
    turns(g)
    hold.ends()
    turns(g)
    assert [s for s in g.m.seen() if s == Controller.HELD_LONG] == [Controller.HELD_LONG] and not missed(g)
    assert not kept(g) and not lunch_card(g) and not g.events("Lunch")


@pytest.mark.parametrize("stops", [False, True])
@pytest.mark.parametrize("then", ["", "paused"])
def test_a_request_from_discord_that_waits_goes_on_when_the_option_goes_off(g, then, stops):  # noqa: F811
    """By the rule for the option off, whether or not the device's message can be read by then."""
    g.does(DENTIST)
    message, job = asked(g)
    hold = holds(g, g.dev)
    typed(g, g.dev)
    assert not g.m.handover(paired=OWNER, message=message, change={"changes": [LUNCH]}) and len(kept(g)) == 1
    if then:
        g.m.ledger.set_meta(f"site_pause:{g.dev.id}", json.dumps({"id": "1"}))
    if stops:
        restart(g)
    g.m.cc.from_site = lambda: False
    turns(g)
    hold.ends()
    turns(g)
    assert not kept(g) and not missed(g) and not lunch_card(g) and len(g.events("Lunch")) == (0 if then else 1)
    assert not any("say this one in Discord" in s for s in g.m.seen())
    assert any("that was on a device that is paused" in s for s in g.m.seen()) == bool(then)


def test_a_device_let_in_for_less_and_then_paused_is_paused(g, monkeypatch):  # noqa: F811
    pauses(g, monkeypatch)
    L, key = g.m.ledger, f"site_device:{g.dev.id}"
    L.set_meta(key, json.dumps({k: v for k, v in json.loads(L.get_meta(key)).items() if k != "gives"}))
    assert not site_guard.never(L, g.dev.id) and site_guard.why_device(L, g.dev.id) == site_guard.PAUSED
    L.db.execute("DELETE FROM meta WHERE key=?", (f"site_pause:{g.dev.id}",))
    assert site_guard.never(L, g.dev.id)


@pytest.mark.parametrize("same", ["typed again", "handed over again", "something else"])
def test_the_end_of_a_wait_is_silent_once_a_later_request_took_the_same_up(g, monkeypatch, same):  # noqa: F811
    """Saying how it ended keeps failing meanwhile."""
    hold, c, copy = waits(g), g.m.c, g.m.d.hist[0]["id"]
    real, words = c._settled, Controller._discord_words
    monkeypatch.setattr(c, "_settled", fails_to_save)
    monkeypatch.setattr(Controller, "_discord_words", fails(0))
    hold.ends()
    turns(g)
    assert len(kept(g)) == len(c._ended) == 1
    monkeypatch.setattr(Controller, "_discord_words", words)
    if same == "handed over again":
        g.m.handover(paired=OWNER, message=copy, change={"changes": [LUNCH]})
    else:
        g.types("add it 12 to 1 today", *([LUNCH] if same == "typed again" else adds(3, 1)))
    turns(g)
    assert len(c._ended) == 1 and bool(kept(g)) == (same == "something else")
    monkeypatch.setattr(c, "_settled", real)
    turns(g)
    assert not c._ended and not kept(g) and len(missed(g)) == (same == "something else")
    assert len(lunch_card(g)) == (same != "something else")


def fails_to_save(key, said=""):
    raise LedgerBusy("as if it couldn't be saved")


def no_answer(message):
    raise LinkError(404, "not found")


def test_when_the_link_cant_say_it_comes_on_a_card_only_if_something_stands_between(g):  # noqa: F811
    message, job = asked(g)
    g.m.link.typed_after = no_answer
    posts(g, "Which event?", BOT)
    answers(g, message)
    assert not g.events() and lunch_card(g)
    assert UNSURE in str(lunch_card(g)) and "you typed this" not in str(lunch_card(g))
    answers(g, posts(g, "the dentist at 3"), DENTIST)
    assert len(lunch_card(g)) == 1


@pytest.mark.parametrize("open_card", [False, True])
def test_a_note_is_his_own_words_again_or_those_of_the_device_he_typed_on(g, open_card):  # noqa: F811
    """After a press on his site: an answer of his since is not that press's any more."""
    message, job = asked(g)
    L = g.m.ledger
    if open_card:
        L.db.execute("UPDATE jobs SET state='proposed' WHERE id=?", (job,))
    with L.tx() as db:
        L.set_origin(job, str(SITE_ID + 5), db)
    c = g.m.c
    c._note_for_question(Handover(), job, "\n\n[note] noon", [])
    newest = L.get_meta(f"job_rerun:{job}") or job
    assert (newest != job) == open_card and L.origin(newest) == ""
    L.db.execute("UPDATE jobs SET state='needs_clarification' WHERE id=?", (job,))
    c._note_for_question(Handover(device=g.dev.id), job, "\n\n[note] no, one", ["site"])
    assert [L.origin(job), L.get_meta(f"site_from:{job}")] == ["site", g.dev.id]


def test_a_request_open_at_the_update_is_judged_by_the_same_rule(g):  # noqa: F811
    g.does(DENTIST)
    g.lets_in(g.other)
    g.does(*adds(1, 1), dev=g.other)
    g.removes(g.other)
    message, job = asked(g)
    g.m.ledger.db.execute("DELETE FROM meta WHERE key LIKE 'site_press_job:%'")
    restart(g)
    typed(g, g.other)
    assert answers(g, message)["status"] == "refused" and not g.events("Lunch")
    g.froms.clear()
    typed(g, g.dev)
    answers(g, message)
    assert lunch_card(g) and not g.events("Lunch")


def test_the_link_is_asked_once_and_an_older_one_cant_say():
    said = {"device": None, "after": ["0123456789abcdef", None, "x"]}
    link = CainLink(lambda: "token")
    link._call = lambda method, path, *a, **kw: said
    assert link.typed_after("5") == ["0123456789abcdef", "", ""]
    said.pop("after")
    with pytest.raises(LinkError):
        link.typed_after("5")
