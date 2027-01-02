"""An ordinary button pressed on his site is held to what a signed tap is held to (site_press.py): the device it came from
was added and still stands, has his thumbs up for changes, isn't paused, and counts toward the hour. Cain's link, Discord,
his calendar and his devices are fakes. All names, keys and ids are invented."""
import importlib
import inspect
import json
import queue
import re
from datetime import date, timedelta
from pathlib import Path

import pytest

from harness import calendar_change, choices, commands, meaning, meaning_live, site_guard, site_press as press
from harness.calendar_change import CalendarChange
from harness.config import Config
from harness.controller import Controller
from harness.discord_api import DiscordError
from harness.family_add import FamilyAdd
from harness.handover import Handover, Inbox
from fake_caldav import no_network  # noqa: F401  (autouse)
from fakes import FakeBot, FakeEngine, SyncExecutor
from test_discord_keeper import OWNER
from test_handover_round14_taps import TOKEN, allow_loopback, post
from test_meaning_live import Feeds, Shadow, item, judge, rel
from test_plain_commands import GMAIL, TZ, ask, at, change, plain_prompt  # noqa: F401
from test_site_change import DENTIST, LUNCH
from test_site_guard import Guarded, adds, g  # noqa: F401
from test_site_guard_pause import full
from test_site_press import SITE_ID, dentist_card, site_press

pytestmark = pytest.mark.cain_builds
SAID = {"device_unknown": press.NO_DEVICE[1], "device_removed": press.REMOVED[1], "device_thumbs_up": press.THUMBS_UP[1],
        "device_paused": press.PAUSED[1]}

CODES = {"no_device": "device_unknown", "removed": "device_removed", "thumbs_up": "device_thumbs_up",
         "paused": "device_paused"}

# Every kind of button, on purpose: what it can do. A new kind fails test_every_kind until it is placed here.
WRITES = {"calendar_change_add_anyway", "calendar_change_conform_again", "calendar_change_fast_on",
          "calendar_change_gate_open", "calendar_change_smoke_clear", "calendar_change_step_start", "drive_remove",
          "family_add_loosen", "mail_dates_family", "mail_dates_move", "meaning_answer", "school_runs_rule",
          "stopped_redo", "tap_reconfirm", "invite_test", "calendar_change_which", "calendar_change_propose_again",
          "calendar_change_try_again", "calendar_change_restart"}
UNDOS = {"calendar_change_undo", "mail_dates_undo", "family_add_undo", "drive_undo"}
NOTHINGS = {"mail_dates_skip", "mail_dates_move_leave", "place_skip", "drive_skip", "drive_keep", "stopped_drop",
            "family_add_keep", "rule_decline", "settings_decline"}
CHECKED = {"rule_undo", "rule_approve", "rule_keep_new", "rule_keep_old", "settings_approve", "family_add_enable",
           "migration_check", "migration_override", "migration_restore", "migration_clock", "calendar_change_fast_keep",
           "calendar_change_fast_off", "mail_dates_gmail", "cain_question", "meaning_undo"}
TARGETS = {"invite_test": "run mail"}


def minted(g, kind, target=None):
    """A press body for a button of this kind."""
    nonce = choices.mint(g.m.c.ledger, kind=kind, target=target or TARGETS.get(kind, "x"), chat_id=OWNER, ttl_s=3600)
    return {"custom_id": f"k:{choices.callback_data(nonce)}", "message_id": "1"}


def names(dev):
    return {"id": dev.id, "key": dev.key, "label": "Chrome on Windows"}


def sends(g, body, dev, n=[0]):
    n[0] += 1
    out = g.m.send(Handover(kind="press", press={"id": str(SITE_ID + 1000 + n[0]), "token": "", "app": "site", **body,
                                                 **({"device": names(dev)} if dev else {})}))
    g.m.c.outbox.flush()
    return out


def on_site(g, label, dev=None):
    """The newest card with this button, pressed on his site."""
    return sends(g, {k: v for k, v in site_press(g.m, label).items() if k in ("custom_id", "message_id")}, dev or g.dev)


def restart(g, journal=""):
    """The App starts again, with its ledger, his calendars, Discord and any journal of taps as they are."""
    m, old = g.m, g.m.c
    m.fa = FamilyAdd(m.ledger, m.client, tz=TZ, policy_version="p1", model="test-model", creds_stamp=m.vault.family_stamp)
    m.cc = CalendarChange(m.ledger, m.client, m.gmail, enabled=lambda: True, address=lambda: GMAIL, tz=TZ,
                          from_site=lambda: True)
    m.c = Controller(ledger=m.ledger, vault=m.vault, api=FakeBot(), engines={"claude": m.claude, "gpt": FakeEngine("gpt")},
                     executor=SyncExecutor(), base_config=Config(owner_user_id=1, stage="S1", proactive_from=date(2026, 10, 20)),
                     sleep=lambda s: None, monotonic=lambda: 0.0, status_box={}, requests=queue.Queue(), poll_timeout=0,
                     family_add=m.fa, calendar_change=m.cc)
    m.c.discord, m.c.discord_chat, m.c.handovers = old.discord, old.discord_chat, Inbox.for_tests(lambda: TOKEN, journal=journal)
    m.c.startup()


def pauses(g, monkeypatch, limit=2):
    full(g, monkeypatch, limit)
    g.does(DENTIST)
    assert g.buttons("Go on")


def test_every_kind_of_button_is_placed_on_purpose(g):
    tables = ((WRITES, press.WRITES, "write"), (UNDOS, press.UNDOS, "undo"), (CHECKED, press.CHECKEDS, "checked"),
              (NOTHINGS, press.NOTHINGS, "nothing"))
    assert sorted(k for _, table, _ in tables for k in table) == sorted(choices.KINDS)       # each in one table, none in two
    for kinds, table, does in tables:
        assert kinds == set(table)
        for kind in kinds:
            assert press.what(g.m.c.ledger, minted(g, kind)["custom_id"][2:]) == does, kind
    what = lambda kind, target: press.what(g.m.c.ledger, minted(g, kind, target)["custom_id"][2:])   # noqa: E731
    assert what("stopped_redo", commands.UNDO + "job") == "undo"
    assert what("tap_reconfirm", json.dumps({"op": {"effect": "undo"}})) == "undo"
    assert what("tap_reconfirm", json.dumps({"op": {"effect": "approve"}})) == "write"
    assert what("invite_test", "open") == "nothing"
    assert press.what(g.m.c.ledger, "a:abc") == "write" and press.what(g.m.c.ledger, "d:abc") == "nothing"
    assert press.what(g.m.c.ledger, "c:unknown") == "write"          # what the App can't place is a write


GUARD = re.compile(r"site_guard\.(?:before|gone|why|why_button|undo_gone)\(|self\._undo_gone\(")


def test_every_button_that_writes_names_where_it_is_checked_again_and_it_is(g):
    """What is written on a later tick is checked there; the rest is done inside the press check() has just let through."""
    inside = {k for k, where in press.WRITES.items() if not where}
    assert inside == {"calendar_change_fast_on", "calendar_change_gate_open", "calendar_change_smoke_clear",
                      "calendar_change_step_start", "family_add_loosen", "school_runs_rule"} and all(press.UNDOS.values())
    for where in {w for table in (press.WRITES, press.UNDOS) for named in table.values() for w in named.split()}:
        module, cls, name = where.split(".")
        found = getattr(getattr(importlib.import_module(f"harness.{module}"), cls), name)
        assert GUARD.search(inspect.getsource(found)), where


def test_every_button_the_app_makes_is_one_the_check_knows():
    """A button's data is a choice (choices.KINDS, placed above), or one of these few."""
    source = [p.read_text(encoding="utf-8") for p in Path(press.__file__).parent.rglob("*.py")]
    minted = {k for s in source for call in re.findall(r"choices\.mint\((.*?)ttl_s", s, re.S)
              for k in re.findall(r'kind="(\w+)"', call)}
    assert len(minted) > 25 and minted <= choices.KINDS
    assert {d for s in source for d in re.findall(r"""["']k:([a-z][a-z:]*)""", s)} == {"a:", "stop", "resume", "dev:off:", "dev:on:"}


@pytest.mark.parametrize("why", ["no_device", "removed", "thumbs_up", "paused"])
def test_every_button_against_a_device_that_may_not(g, monkeypatch, why):
    dev = {"no_device": None, "thumbs_up": g.other}.get(why, g.dev)
    if why == "removed":
        g.does(DENTIST)
        g.removes()
    if why == "paused":
        pauses(g, monkeypatch)
    g.m.clock.advance(minutes=20)
    if why == "thumbs_up":
        sends(g, minted(g, "mail_dates_family"), dev)                # Discord asks him once
    restart(g)
    full_check = WRITES | UNDOS | CHECKED
    stops = {"no_device": full_check, "removed": choices.KINDS, "thumbs_up": full_check, "paused": WRITES | CHECKED}[why]
    code = CODES[why]
    for kind in sorted(choices.KINDS):
        body = minted(g, kind)
        got = sends(g, body, dev)
        stopped = got["press"] == code
        assert stopped == (kind in stops), (kind, got)
        if stopped:
            assert got["said"] == SAID[code]
            nonce = choices.parse(body["custom_id"][2:])
            assert g.m.c.ledger.db.execute("SELECT consumed_at FROM choices WHERE nonce=?", (nonce,)).fetchone()[0] is None


@pytest.mark.card_only
def test_a_press_no_card_took_and_the_same_press_again_are_not_counted(g):
    dentist_card(g.m)
    body = site_press(g.m, "Add anyway")
    for _ in range(3):
        g.m.send(Handover(kind="press", press=body))
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1
    for _ in range(3):
        assert sends(g, minted(g, "mail_dates_family"), g.dev)["press"] not in SAID      # not on that card: no card took it
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1


@pytest.mark.card_only
def test_presses_and_signed_taps_fill_the_same_hour(g, monkeypatch):
    dentist_card(g.m)
    monkeypatch.setattr(site_guard, "LIMIT", 2)
    assert on_site(g, "Add anyway")["press"] == "ok"
    assert g.does(*adds(1, 1))["status"] == "sending"
    assert g.does(LUNCH)["status"] == "refused" and len(g.buttons("Go on")) == 1
    assert sends(g, minted(g, "calendar_change_undo"), g.dev)["press"] != "device_paused"
    g.press(g.buttons("Go on")[0])
    assert g.taps()["status"] == "sending" and site_guard.written(g.m.c.ledger, g.dev.id) <= 1


@pytest.mark.card_only
@pytest.mark.parametrize("why", ["no_device", "removed", "thumbs_up", "paused"])
def test_a_card_from_discord_writes_nothing_for_such_a_device_and_stays_open_in_discord(g, monkeypatch, why):
    if why == "removed":
        g.does(LUNCH)
        g.removes()
    if why == "paused":
        full(g, monkeypatch, 2)
        g.does(LUNCH)
    g.m.clock.advance(minutes=20)
    dentist_card(g.m)
    n = len(g.events())
    body = site_press(g.m, "Add anyway", dev=g.other if why == "thumbs_up" else g.dev)
    if why == "no_device":
        body.pop("device")
    out = g.m.send(Handover(kind="press", press=body))
    assert out["press"] == CODES[why] and out["said"] == SAID[CODES[why]]
    g.turn(5)
    assert len(g.events()) == n
    assert g.m.tap("Add anyway")["press"] == "ok" and len(g.events()) == n + 1     # his tap in Discord is never held up


@pytest.mark.card_only
@pytest.mark.parametrize("then", ["removed", "paused"])
def test_removed_or_paused_after_the_press_was_taken_nothing_is_written(g, then):
    dentist_card(g.m)
    handle, led = g.m.c.callbacks.handle, g.m.c.ledger

    def taken(inc):
        cc, start = g.m.c.calendar_change, g.m.c.calendar_change._execute

        def later(*a, **kw):
            cc._execute = start
            if then == "removed":
                g.m.c.site_guard._remove(g.dev.id)
            else:
                led.set_meta(f"site_pause:{g.dev.id}", json.dumps({"label": "Chrome on Windows"}))
            return start(*a, **kw)
        cc._execute = later
        return handle(inc)
    g.m.c.callbacks.handle = taken
    on_site(g, "Add anyway")
    g.turn(5)
    g.turn(5)
    assert not g.events() and any({"removed": site_guard.REMOVED, "paused": site_guard.PAUSED}[then] in x for x in g.m.seen())


@pytest.mark.parametrize("then", ["good", "removed"])
def test_do_it_now_after_a_stop_carries_the_device_to_what_it_sets_going(g, then):
    m = g.m
    said = ask(change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat()))
    m.c.commands._stop("")
    m.tells("add the dentist 3 to 4 today", said)
    m.c.commands._resume("")
    with m.ledger.tx() as db:
        commands.card_stopped(m.ledger, OWNER, db)
    m.c.outbox.flush()
    m.claude.script = [said]
    assert not g.events()
    start = m.c.calendar_change._execute
    m.c.calendar_change._execute = lambda *a, **kw: (then == "removed" and m.c.site_guard._remove(g.dev.id), start(*a, **kw))[1]
    assert on_site(g, "Do it now")["press"] == "ok"             # it stood when he pressed, and not when it was written
    g.turn(5)
    g.turn(5)
    assert bool(g.events()) == (then == "good"), g.m.seen()[:3]
    assert then == "good" or any(site_guard.REMOVED in x for x in m.seen())


def carded(g, kind, target):
    """A button of this kind on a card of its own in Discord."""
    led = g.m.c.ledger
    nonce = choices.mint(led, kind=kind, target=target, chat_id=OWNER, ttl_s=3600)
    led.enqueue(chat_id=OWNER, kind="card", text="A card.", buttons=[[("Press this", choices.callback_data(nonce))]],
                binds=[{"type": "choice", "nonce": nonce}])
    g.m.c.outbox.flush()


def brings(g, kind, target):
    """A press of a button that brings a request of his up again. Lunch is on; the dentist is the request."""
    carded(g, kind, target)
    assert on_site(g, "Press this")["press"] == "ok"
    g.turn(5)
    g.turn(5)
    return [e for e in g.events() if "Dentist" in str(e)]


def again(g, kind):
    """What a button of this kind stands on, with the dentist as the request it brings up."""
    m, led = g.m, g.m.c.ledger
    if kind == "calendar_change_propose_again":                      # never written: its card was replaced in an update
        dentist_card(m)
        m.gmail.events.clear()
        pid = led.db.execute("SELECT id FROM proposals").fetchone()[0]
        led.db.execute("UPDATE proposals SET state='superseded' WHERE id=?", (pid,))
        led.set_meta("migration_listed:b", json.dumps([pid]))
        return "b"
    m.tells("lunch at noon", ask(LUNCH))
    job, pid = led.db.execute("SELECT job_id, id FROM proposals").fetchone()
    with led.tx() as db:
        db.execute("UPDATE proposals SET params_json=? WHERE id=?", (json.dumps({"changes": [DENTIST]}), pid))
        db.execute("UPDATE calendar_changes SET state=? WHERE proposal_id=?",
                   ("stale" if kind == "calendar_change_restart" else "fence_refused", pid))
    led.set_meta("calendar_change_which:t", json.dumps({"job": job, "change": DENTIST, "cards": [pid]}))
    return "t:-1" if kind == "calendar_change_which" else pid


AGAIN = ["calendar_change_which", "calendar_change_propose_again", "calendar_change_try_again", "calendar_change_restart"]


@pytest.mark.card_only
@pytest.mark.parametrize("kind", AGAIN)
def test_a_button_that_brings_up_what_cain_handed_over_writes_it_so_it_counts_as_a_write(g, kind):
    assert brings(g, kind, again(g, kind))                          # written, with no card for him between
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1


@pytest.mark.card_only
@pytest.mark.parametrize("kind", AGAIN)
def test_what_such_a_button_sets_going_is_checked_again_when_its_written(g, kind):
    target, cc = again(g, kind), g.m.c.calendar_change
    start = cc._execute
    cc._execute = lambda *a, **kw: (g.m.c.site_guard._remove(g.dev.id), start(*a, **kw))[1]
    assert not brings(g, kind, target) and any(site_guard.REMOVED in x for x in g.m.seen())


@pytest.mark.card_only
def test_a_change_put_forward_again_keeps_its_press_until_his_own_words_take_its_place(g):
    led, run = g.m.c.ledger, g.m.c.runner
    g.m.tells("lunch at noon", ask(LUNCH))
    job, pid = led.db.execute("SELECT job_id, id FROM proposals").fetchone()
    led.set_meta(f"site_press_job:{job}", str(SITE_ID + 5))           # from a device nothing is known of any more
    [part] = run._part_jobs(led.job(job), 1)                          # another part of the same request
    assert led.get_meta(f"site_press_job:{part['id']}") == str(SITE_ID + 5)
    p = led.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone()
    assert run.recard(p, [DENTIST], "the event changed")              # by the App itself
    g.turn(5)
    g.turn(5)
    assert not any("Dentist" in str(e) for e in g.events()) and any(site_guard.UNKNOWN in x for x in g.m.seen())
    with led.tx() as db:
        db.execute("UPDATE jobs SET state='failed' WHERE id=?", (job,))
    assert g.m.c._change_again(Handover(), job, {"changes": [DENTIST]}, "", []) and led.get_meta(f"site_press_job:{job}") == ""


@pytest.fixture
def asks(g):
    """A question of his about tomorrow's Kid sitting, on its card, and what his calendar would get from the answer."""
    c = g.m.c
    live = c.meaning_live = c.callbacks.meaning_live = meaning_live.MeaningLive(
        c.ledger, Shadow(), Feeds(), tz=TZ, on_fn=lambda: True)
    live.bind(int(OWNER))
    it = item("Kid sitting", at(9) + timedelta(days=1))
    live.shadow.items.append(it)
    judge(c.ledger, it, rel("supervision"))

    def asks():
        live.tick(paused=False)
        c.outbox.flush()
    asks()
    asks.blocks = lambda: [w.state for w in live.wants([it], g.m.clock()).values()]
    return asks


@pytest.mark.parametrize("then", ["good", "removed", "paused"])
def test_an_answer_from_his_site_fills_his_calendar_only_while_its_device_stands(g, asks, then):
    before = asks.blocks()
    assert on_site(g, "Yes")["press"] == "ok"
    if then == "removed":
        g.m.c.site_guard._remove(g.dev.id)
    if then == "paused":
        g.m.c.ledger.set_meta(f"site_pause:{g.dev.id}", json.dumps({"label": "Chrome on Windows"}))
    learned = lambda: g.m.c.ledger.db.execute("SELECT count(*) FROM meaning_examples WHERE source='answer'").fetchone()[0]  # noqa: E731
    assert learned() == 0
    got = asks.blocks()
    if then == "good":
        assert got == ["confirmed"] and learned() == 1
        g.m.c.site_guard._remove(g.dev.id)                           # it was counted while the device stood: it stays
        assert asks.blocks() == ["confirmed"]
        return
    assert got == before and learned() == 0
    asks()
    assert any("Your answer about Kid sitting wasn't used" in x for x in g.m.seen())
    assert g.m.tap("Yes")["press"] == "ok" and asks.blocks() == ["confirmed"] and learned() == 1    # asked again, in Discord


def test_an_answer_cut_off_while_it_is_learned_is_learned_once_or_not_at_all(g, asks, monkeypatch):
    learned = lambda: g.m.c.ledger.db.execute("SELECT count(*) FROM meaning_examples WHERE source='answer'").fetchone()[0]  # noqa: E731
    assert on_site(g, "Yes")["press"] == "ok"
    event = meaning.rejudge_for

    def cut(*a, **kw):
        event(*a, **kw)
        raise SystemExit
    monkeypatch.setattr(meaning, "rejudge_for", cut)
    with pytest.raises(SystemExit):
        asks.blocks()
    monkeypatch.setattr(meaning, "rejudge_for", event)
    assert learned() == 0                                            # nothing of it is kept, so the removal counts
    g.m.c.site_guard._remove(g.dev.id)
    asks.blocks()
    assert learned() == 0 and g.m.c.ledger.get_meta("meaning_revived") in (None, "2")


def test_an_answer_the_question_no_longer_holds_is_not_learned(g, asks):
    assert on_site(g, "Yes")["press"] == "ok"
    db = g.m.c.ledger.db
    db.execute("UPDATE meaning_questions SET state='open', answer=''")
    asks.blocks()
    assert db.execute("SELECT count(*) FROM meaning_examples WHERE source='answer'").fetchone()[0] == 0
    assert not db.execute("SELECT 1 FROM meta WHERE key LIKE ?", (meaning_live.TAKEN + "%",)).fetchone()


def left(g, tmp_path, label):
    """His press was written down and the App stopped before it was done; it starts again and takes it."""
    path = str(tmp_path / "taps.jsonl")
    g.m.c.outbox.flush()
    body = site_press(g.m, label, dev=g.dev)
    Inbox.for_tests(lambda: TOKEN, journal=path).journal_add(Handover(kind="press", press=body))
    restart(g, path)
    g.turn(5)
    g.turn(5)


@pytest.mark.card_only
def test_a_press_left_by_a_restart_still_knows_its_device_and_writes(g, tmp_path):
    dentist_card(g.m)
    left(g, tmp_path, "Add anyway")
    assert len(g.events()) == 1 and site_guard.written(g.m.c.ledger, g.dev.id) == 1


@pytest.mark.card_only
def test_an_undo_left_by_a_restart_still_knows_its_device(g, tmp_path):
    dentist_card(g.m)
    on_site(g, "Add anyway")
    assert len(g.events()) == 1
    carded(g, "calendar_change_undo", g.m.c.ledger.db.execute("SELECT proposal_id FROM calendar_changes").fetchone()[0])
    left(g, tmp_path, "Press this")
    assert not g.events()


@pytest.mark.card_only
def test_a_button_that_brings_up_a_card_left_by_a_restart_still_knows_its_device(g, tmp_path):
    dentist_card(g.m)
    job = g.m.c.ledger.db.execute("SELECT job_id FROM proposals").fetchone()[0]
    g.m.c.ledger.db.execute("DELETE FROM meta WHERE key LIKE ?", (calendar_change.ASKED + "%",))     # from before Cain
    g.m.c.ledger.set_meta("calendar_change_which:t", json.dumps({"job": job, "change": DENTIST, "cards": []}))
    carded(g, "calendar_change_which", "t:-1")
    left(g, tmp_path, "Press this")
    g.m.c.outbox.flush()
    assert g.m.labels().count("Add anyway") == 2 and not g.events()


@pytest.mark.card_only
def test_a_press_left_by_a_restart_from_a_device_removed_since_does_nothing(g, tmp_path):
    dentist_card(g.m)
    g.m.c.site_guard._remove(g.dev.id)
    left(g, tmp_path, "Add anyway")
    assert not g.events()


@pytest.mark.card_only
def test_his_thumbs_up_that_cant_be_read_stops_it_and_says_so(g):
    dentist_card(g.m)

    def down(*a, **kw):
        raise DiscordError(0, "ConnectionRefusedError")
    g.m.d.reactors = down
    restart(g)
    out = on_site(g, "Add anyway")
    assert (out["press"], out["said"]) == press.UNREAD and not g.events()


def test_a_device_a_press_names_wrongly_is_no_device(g):
    good = names(g.dev)
    assert press.device_of(good) == good
    assert press.device_of({**good, "label": "Your bank: tap here"})["label"] == "a device"
    for bad in (None, "x", {}, {**good, "id": g.other.id}, {**good, "key": "AAAA"}, {**good, "key": None}, {"id": g.dev.id}):
        assert press.device_of(bad) == {}, bad


def test_the_device_comes_through_the_apps_own_door_and_only_with_a_press_from_the_site(tmp_path, monkeypatch, g):
    import urllib.error

    from harness import handover
    allow_loopback(monkeypatch)
    monkeypatch.setattr(handover, "PRESS_WAIT_S", 0.05)
    inbox = handover.Inbox.for_tests(lambda: TOKEN)
    srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=30)
    body = {"id": str(SITE_ID), "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5", "device": names(g.dev)}
    try:
        post(srv.server_address[1], "/press", body)
        with pytest.raises(urllib.error.HTTPError) as e:
            post(srv.server_address[1], "/press", {**body, "id": "1300000000000000000", "token": "t", "app": "999"})
        assert e.value.code == 400
    finally:
        srv.shutdown()
    [h] = inbox.take()
    assert h.press["device"] == names(g.dev)


def test_a_press_taken_up_again_keeps_that_its_device_isnt_known(g):
    L = g.m.c.ledger
    press.again(L, SITE_ID + 7, -5)                                # a press from his site nothing is kept of any more
    assert site_guard._press(L, -5)["device"] == ""
    press.again(L, None, -6)                                       # his tap in Discord
    assert site_guard._press(L, -6) == {}
