"""Every job says where it came from: his words or his tap in Discord, words typed on his site, or a button pressed there. One
with nothing kept is nobody's, never his words. Cain's link, Discord, his calendar and his devices are fakes. All names, keys
and ids are invented."""
import ast
import json
from pathlib import Path

import pytest

from harness import choices, controller, effects, ledger as ledger_mod, runner, site_guard
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_handover_round20_taps import FailingHoldReads
from test_site_change import DENTIST, LUNCH
from test_site_guard import g  # noqa: F401
from test_site_guard_points import newest
from test_site_guard_restore import Older, journal  # noqa: F401
from test_site_press import SITE_ID
from test_site_press_device import restart
from test_plain_commands import ask, at, change, gmail_event

pytestmark = pytest.mark.cain_builds
KEY = "site_press_job:"


def says(g, *changes, text="lunch at noon"):  # noqa: F811
    """His words in Discord, with the change Cain built from them. Its job."""
    g.m.he_says(text)
    g.m.handover(paired=OWNER, change={"changes": list(changes)})
    return g.m.ledger.db.execute("SELECT id FROM jobs ORDER BY rowid DESC").fetchone()[0]


def held(g):  # noqa: F811
    """Nothing is written for now, as when the App stops before its next turn."""
    cc = g.m.c.calendar_change
    run, cc.run_pending = cc.run_pending, lambda **kw: None
    return lambda: setattr(cc, "run_pending", run)


def turns(g):  # noqa: F811
    for _ in range(3):
        g.turn(5)
    g.m.c.outbox.flush()


def before(L, *also):
    """The records as the version before left them: no job says where it came from."""
    L.db.execute("DELETE FROM meta WHERE key LIKE ?", (KEY + "%",))
    for key in also:
        L.db.execute("DELETE FROM meta WHERE key LIKE ?", (key + "%",))


def no_card(L, pid):
    L.db.execute("UPDATE approvals SET consumed_update_id=NULL WHERE proposal_id=?", (pid,))
    L.db.execute("DELETE FROM meta WHERE key=?", (f"site_change_by:{pid}",))


def test_every_job_the_app_makes_names_where_it_came_from():
    """And what is kept about it is written in one place."""
    made = 0
    for path in Path(runner.__file__).parent.rglob("*.py"):
        source = path.read_text(encoding="utf-8")
        for call in ast.walk(ast.parse(source)):
            if isinstance(call, ast.Call) and getattr(call.func, "attr", "") == "made_job":
                made += 1
                assert "origin" in [k.arg for k in call.keywords], f"{path.name}:{call.lineno}"
        assert path.name == "ledger.py" or f'"{KEY}' not in source, path.name
    assert made >= 6


def test_his_words_in_discord_are_written_and_a_job_nobody_knows_is_not(g):  # noqa: F811
    job, L = says(g, LUNCH), g.m.ledger
    assert L.origin(job) == ""
    turns(g)
    assert len(g.events("Lunch")) == 1
    goes = held(g)
    job = says(g, DENTIST, text="the dentist at 3")
    L.db.execute("DELETE FROM meta WHERE key=?", (KEY + job,))
    goes()
    turns(g)
    assert not g.events("Dentist") and any(site_guard.UNKNOWN in x for x in g.m.seen())
    assert not any(site_guard.REMOVED in x for x in g.m.seen())   # no device of his was removed, so he isn't told so


def test_words_typed_on_his_site_follow_their_device_when_no_card_came_between(g):  # noqa: F811
    g.does(DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    L, p = g.m.ledger, newest(g)
    no_card(L, p["id"])
    assert L.origin(p["job_id"]) == ledger_mod.TYPED and site_guard.why(L, p["id"]) == ""
    L.set_meta(f"site_pause:{g.dev.id}", "1")
    assert site_guard.why(L, p["id"]) == site_guard.PAUSED and site_guard.gone(L, p["id"]) == ""
    g.m.c.site_guard._remove(g.dev.id)
    assert site_guard.why(L, p["id"]) == site_guard.gone(L, p["id"]) == site_guard.REMOVED


@pytest.mark.parametrize("at", ["job_change:", "job_flags:", "site_from:", "job_origin:"])
def test_a_stop_while_the_words_are_taken_leaves_no_half_of_them(g, monkeypatch, at):  # noqa: F811
    """The request and where it was typed are one save: none is there after the stop, and handed over again it is the site's."""
    L, real = g.m.ledger, g.m.ledger.set_meta

    def stops(key, *a, **kw):
        if key.startswith(at):
            raise OSError("disk full")
        return real(key, *a, **kw)
    monkeypatch.setattr(L, "set_meta", stops)
    assert g.types("add lunch 12 to 1 today", LUNCH)["status"] == "error"
    monkeypatch.setattr(L, "set_meta", real)
    restart(g)
    turns(g)
    assert not L.db.execute("SELECT id FROM jobs").fetchone() and not g.events("Lunch")
    g.m.handover(paired=OWNER, message=g.m.d.hist[0]["id"], change={"changes": [LUNCH]})
    [job] = [r[0] for r in L.db.execute("SELECT id FROM jobs")]
    assert L.origin(job) == ledger_mod.TYPED and L.get_meta(f"site_from:{job}") == g.dev.id and not g.events("Lunch")


@pytest.mark.parametrize("origin", ["", "site", str(SITE_ID + 5), None])
def test_what_is_made_from_a_job_keeps_where_that_came_from(g, origin):  # noqa: F811
    goes = held(g)
    job, L = says(g, LUNCH), g.m.ledger
    with L.tx() as db:
        L.set_origin(job, origin, db)
        part = L.part_job(job, db=db)
    assert L.origin(part) == origin
    [other] = g.m.c.runner._part_jobs(L.job(job), 1)
    assert L.origin(other["id"]) == origin
    pid = newest(g)["id"]
    assert g.m.c.runner.recard(L.db.execute("SELECT * FROM proposals WHERE id=?", (pid,)).fetchone(), [DENTIST], "it changed")
    assert newest(g)["id"] != pid and L.origin(newest(g)["job_id"]) == f"of:{pid}"
    goes()
    turns(g)
    assert bool(g.events("Dentist")) == (origin == "")


def site_button(L, clock_iso, kind="calendar_change_try_again"):
    nonce = choices.mint(L, kind=kind, target="some change", chat_id=OWNER, ttl_s=3600)
    L.db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE nonce=?", (clock_iso, SITE_ID + 9, nonce))


@pytest.mark.parametrize("case,goes_on", [
    ("his words", True), ("a part of his words", True), ("his words, a button on his site before", True),
    ("his words, a button on his site since", False), ("a part, a button on his site since", False),
    ("typed on his site", False), ("handover not kept in full", False), ("made by the app", False),
    ("offered again", True), ("offered again, a button on his site since", False)])
def test_an_open_job_from_before_the_update_is_his_words_only_when_its_rows_say_so(g, case, goes_on):  # noqa: F811
    L = g.m.ledger
    if case.endswith("before"):
        site_button(L, ledger_mod.iso(L.now()))
        g.m.clock.advance(minutes=5)
    held(g)
    if "typed" in case:
        g.types("add lunch 12 to 1 today", LUNCH)
        job = newest(g)["job_id"]
        no_card(L, newest(g)["id"])
    else:
        job = says(g, LUNCH)
    if "part" in case:
        with L.tx() as db:
            part = L.part_job(job, db=db)
            db.execute("UPDATE proposals SET job_id=? WHERE job_id=?", (part, job))
            db.execute("UPDATE jobs SET state=(SELECT state FROM jobs WHERE id=?) WHERE id=?", (job, part))
            db.execute("UPDATE jobs SET state='answered' WHERE id=?", (job,))
        job = part
    elif "offered again" in case:
        old = L.db.execute("SELECT * FROM proposals WHERE job_id=?", (job,)).fetchone()
        L.db.execute("UPDATE jobs SET state='failed' WHERE id=?", (job,))
        L.db.execute("UPDATE proposals SET state='expired' WHERE id=?", (old["id"],))
        job = g.m.c.runner.start_again(old, [LUNCH], "it changed", press="")
    elif case == "made by the app":
        L.db.execute("UPDATE jobs SET message_id=-message_id, kind='message_again' WHERE id=?", (job,))
    if case.endswith("since"):
        g.m.clock.advance(minutes=1)
        site_button(L, ledger_mod.iso(L.now()))
    before(L, *(["job_origin:"] if "in full" in case else []))
    pid = newest(g)["id"]
    assert site_guard.why(L, pid) == site_guard.UNKNOWN           # until the start has looked
    restart(g)
    turns(g)                                                      # the start looks before anything is written
    assert L.origin(job) == ("" if goes_on else None)
    assert bool(g.events("Lunch")) == (goes_on and case[:6] not in ("a part", "offere"))     # those a start cut short aren't run by itself
    assert (site_guard.why(L, pid) == "") == goes_on
    site_guard.fill_origins(L)                                    # and a second start changes nothing
    assert L.origin(job) == ("" if goes_on else None)


def test_a_database_error_while_the_start_looks_stops_nothing_and_leaves_the_job_unknown(g, monkeypatch):  # noqa: F811
    L = g.m.ledger
    held(g)
    job = says(g, LUNCH)
    before(L)
    restart(g)
    held(g)                                                       # only the start's own look is tried here
    with monkeypatch.context() as mp:
        mp.setattr(L, "db", FailingHoldReads(L.db))
        g.m.c.tick()
    assert g.m.c._reconciled and L.origin(job) is None and not g.events("Lunch")
    assert site_guard.why(L, newest(g)["id"]) == site_guard.UNKNOWN
    restart(g)                                                    # and the next start looks again
    turns(g)
    assert L.origin(job) == "" and not g.events("Lunch")        # cut short twice, it isn't done, and he hears it


def test_a_removed_devices_typed_words_stay_stopped_over_restarts_and_older_records(g, journal):  # noqa: F811
    """From both halves: what he typed there, the device taken off, the App started again, and older records put back."""
    g.does(DENTIST)
    goes = held(g)
    g.types("add lunch 12 to 1 today", LUNCH)
    L, pid = g.m.ledger, newest(g)["id"]
    no_card(L, pid)
    L.db.execute("UPDATE proposals SET state='approved' WHERE id=?", (pid,))
    L.db.execute("UPDATE jobs SET state='approved' WHERE id=(SELECT job_id FROM proposals WHERE id=?)", (pid,))
    older = Older(g, journal)
    goes()
    g.removes()
    older.turns()
    for again in (older.start, older.back, older.start):
        again()
        older.turns()
        assert site_guard.why(L, pid) == site_guard.REMOVED and not g.events("Lunch")


def last_job(L, kind):
    return L.db.execute("SELECT id FROM jobs WHERE kind=? ORDER BY rowid DESC", (kind,)).fetchone()[0]


@pytest.mark.parametrize("press", [77, SITE_ID + 9])
def test_what_a_button_makes_is_kept_as_that_buttons_press(g, press, monkeypatch):  # noqa: F811
    """A date from his mail, Add anyway and a change put forward again: in Discord and on his site."""
    L, c, cc = g.m.ledger, g.m.c, g.m.c.calendar_change
    goes = held(g)

    def pressed(kind, target):
        nonce = choices.mint(L, kind=kind, target=target, chat_id=OWNER, ttl_s=3600)
        L.db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE nonce=?",
                     (ledger_mod.iso(L.now()), press, nonce))
    monkeypatch.setattr(controller, "gone_on", lambda *a: True)       # that date's own row, which isn't what this is about
    pressed("mail_dates_family", "some-date")
    c._mail_to_family("Dentist", at(15).date(), at(15), ("mail_dates_family", "some-date"))
    made = [r[0] for r in L.db.execute("SELECT id FROM jobs WHERE kind='mail_family'")]
    says(g, LUNCH)
    p = L.db.execute("SELECT * FROM proposals WHERE id=?", (newest(g)["id"],)).fetchone()
    L.db.execute("INSERT INTO calendar_changes(proposal_id, job_id, state, undo_state, undo_json, created_at, updated_at, "
                 "settle_json) VALUES (?, ?, 'done', 'none', '[]', ?, ?, ?)", (
                     p["id"], p["job_id"], ledger_mod.iso(L.now()), ledger_mod.iso(L.now()),
                     json.dumps({"parts": [{"already": True, "change": LUNCH}]})))
    pressed("calendar_change_add_anyway", p["id"])
    cc.add_anyway(p["id"])
    made.append(last_job(L, "add_anyway"))
    made.append(c.runner.start_again(p, [LUNCH], "it changed", press=str(press)))
    made.append(c.runner._again(p, "it changed", str(press)))
    assert len(made) == 4 and [L.origin(j) for j in made] == [str(press)] * 4
    goes()


def test_a_step_of_the_apps_own_check_is_nobodys(g):  # noqa: F811
    L = g.m.ledger
    job = g.m.c.runner.script_card(OWNER, "a step", effects.REGISTRY[effects.CALENDAR_CHANGE].validate({"changes": [LUNCH]}),
                                   lambda *a: None)
    assert L.origin(job) is None and site_guard.why(L, newest(g)["id"]) == site_guard.UNKNOWN


@pytest.mark.parametrize("how", ["the missing fact", "a change built anew"])
def test_an_open_request_from_before_gets_its_origin_when_his_message_is_read_again(g, how):  # noqa: F811
    """He asked in Discord, it waits on a question, he used a button on his site, and then the update went in. The start
    can't tell whose it is then; his message, read again in Discord with what was missing, can."""
    m, L = g.m, g.m.ledger
    gmail_event(m, "ptone1111", "Indoor PT session", at(18), at(19))
    gmail_event(m, "pttwo1111", "PT stretch", at(20), at(21))
    remove = change("gmail", "remove", "PT")
    m.claude.script = [ask(remove)]
    mid = m.he_says("PT is off")
    assert m.handover(paired=OWNER, message=mid)["status"] == "needs_clarification"
    job = L.db.execute("SELECT id FROM jobs ORDER BY rowid DESC").fetchone()[0]
    g.m.clock.advance(minutes=1)
    site_button(L, ledger_mod.iso(L.now()))
    before(L)
    restart(g)
    assert L.origin(job) is None                                  # that button could have been for it
    if "anew" in how:
        out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(remove, title="Indoor PT session")]})
    else:
        m.claude.script = [ask(remove)]
        out = m.handover(paired=OWNER, message=mid, suggestion="He means event ptone1111.")
    assert L.origin(job) == "" and site_guard.UNKNOWN not in " ".join(m.seen()), out
    if m.ledger.db.execute("SELECT 1 FROM proposals WHERE state='proposed'").fetchone():
        m.tap("Approve")
    turns(g)
    assert m.gmail.events["ptone1111"]["status"] == "cancelled" and m.gmail.events["pttwo1111"]["status"] == "confirmed"


def test_one_that_gets_lost_between_two_writes_goes_back_and_he_hears_why(g, monkeypatch):  # noqa: F811
    """The same as for a device removed midway, with its own sentence."""
    real, asked = site_guard.gone, []

    def gone(ledger, proposal):
        asked.append(proposal)
        return site_guard.UNKNOWN if len(asked) > 1 else real(ledger, proposal)
    monkeypatch.setattr(site_guard, "gone", gone)
    says(g, LUNCH, DENTIST)
    turns(g)
    said = " ".join(g.m.seen())
    assert len(asked) > 1 and site_guard.UNKNOWN in said and site_guard.REMOVED not in said
