"""0.29.0: the outward record (outward.py) and the report for the Keeper App (report.py)."""
import json
import logging
import threading
import urllib.request

import pytest

import harness
from harness import handover, net, outward, report
from harness.outbox import Outbox
from conftest import OWNER
from fakes import FakeBot, chat_error


class Now:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def lines(path):
    return [json.loads(x) for x in open(path, encoding="utf-8").read().splitlines()]


def enqueue(ledger, text, **kw):
    with ledger.tx() as db:
        return ledger.enqueue(chat_id=OWNER, kind=kw.pop("kind", "reply"), text=text, db=db, **kw)


# -- the record itself ------------------------------------------------------------------------------

def test_a_note_is_on_disk_at_once_and_a_new_start_reads_it(tmp_path):
    path, now = str(tmp_path / outward.NAME), Now()
    rec = outward.Record(path, now)
    rec.note("op-1", "pending", "message")
    assert rec.done("op-1") == (False, None) and rec.unsettled() == 1
    assert outward.Record(path, now).unsettled() == 1          # a stop between the send and its outcome is seen
    rec.note("op-1", "done", "message", 501)
    again = outward.Record(path, now)
    assert again.done("op-1") == (True, 501) and again.unsettled() == 0
    assert [(x["f"], x["state"]) for x in lines(path)] == [(1, "pending"), (1, "done")]


def test_old_lines_are_dropped_at_a_start_and_lines_it_cannot_read_are_kept(tmp_path):
    path, now = str(tmp_path / outward.NAME), Now()
    rec = outward.Record(path, now)
    rec.note("old", "done", "message", 1)
    with open(path, "a", encoding="utf-8") as f:
        f.write("not json\n")
        f.write(json.dumps({"f": 2, "key": "new", "state": "done", "at": int(now.t), "more": 1}) + "\n")
    now.t += outward.KEEP_S + 5
    rec = outward.Record(path, now)
    rec.note("fresh", "done", "message", 2)
    text = open(path, encoding="utf-8").read()
    assert '"old"' not in text and "not json" in text and '"more"' in text
    assert rec.done("old") == (False, None) and rec.done("new") == (False, None)   # a newer format is never guessed at
    assert outward.Record(path, now).done("fresh") == (True, 2)


def test_a_record_that_cannot_be_written_is_counted_and_never_raises(tmp_path, caplog):
    rec = outward.Record(str(tmp_path / "no-such-folder" / outward.NAME))
    with caplog.at_level(logging.ERROR, logger="harness.outward"):
        rec.note("op", "pending", "message")
        rec.note("op", "done", "message", 7)
    assert rec.errors == 2 and rec.done("op") == (True, 7)       # still known for this run
    assert len([r for r in caplog.records if "outward record" in r.getMessage()]) == 1   # said once


# -- calendar writes ----------------------------------------------------------------------------------

class Answer:
    def __init__(self, status):
        self.status = status


def test_recorded_notes_writes_only_with_their_outcome(tmp_path):
    path = str(tmp_path / outward.NAME)
    now = Now()
    rec = outward.Record(path, now)
    assert outward.recorded(rec, "caldav", "PROPFIND", "https://cal.example/x", None, lambda: Answer(207)).status == 207
    assert outward.recorded(None, "caldav", "PUT", "https://cal.example/x", b"ics", lambda: Answer(201)).status == 201
    assert not (tmp_path / outward.NAME).exists()               # a read, and a write with no record: nothing noted
    outward.recorded(rec, "caldav", "PUT", "https://cal.example/x", b"ics", lambda: Answer(201))
    outward.recorded(rec, "google", "DELETE", "https://cal.example/y", None, lambda: Answer(412))

    def cut():
        raise net.TransportError("timeout")
    with pytest.raises(net.TransportError):
        outward.recorded(rec, "google", "PATCH", "https://cal.example/z", b"{}", cut)
    got = [(x["kind"], x["state"], x.get("ref")) for x in lines(path)]
    assert got == [("caldav", "pending", None), ("caldav", "done", 201), ("google", "pending", None),
                   ("google", "refused", 412), ("google", "pending", None), ("google", "unknown", None)]
    assert rec.unsettled() == 1                                  # the one with no answer; a refusal is settled
    now.t += outward.RECENT_S + 1
    assert rec.unsettled() == 0                                  # counted for a day only
    assert "cal.example" not in open(path, encoding="utf-8").read()   # never a URL, an address or a body


def test_the_calendar_transports_note_writes_and_not_reads_or_the_sign_in(tmp_path, monkeypatch):
    path = str(tmp_path / outward.NAME)
    asked = []
    monkeypatch.setattr(net.UrllibTransport, "request",
                        lambda self, method, url, **kw: asked.append((method, url)) or Answer(200))
    g = net.GoogleTransport(frozenset({"oauth2.googleapis.com", "www.googleapis.com"}))
    c = net.CalDavTransport(lambda: "caldav.example")
    for t in (g, c):                         # no record, as in every other test: the call just goes
        assert t.record is None
    g.request("POST", "https://www.googleapis.com/calendar/v3/calendars/a/events", body=b"{}")
    g.record = c.record = outward.Record(path)
    g.request("POST", "https://oauth2.googleapis.com/token", body=b"grant")
    g.request("GET", "https://www.googleapis.com/calendar/v3/calendars/a/events")
    g.request("DELETE", "https://www.googleapis.com/calendar/v3/calendars/a/events/e1")
    c.request("REPORT", "https://caldav.example/cal/", body=b"<q/>")
    c.request("PUT", "https://caldav.example/cal/e2.ics", body=b"BEGIN:VCALENDAR")
    with pytest.raises(net.TransportError):
        c.request("PUT", "https://elsewhere.example/cal/e2.ics", body=b"x")     # blocked: nothing sent, nothing noted
    assert len(asked) == 6
    assert [(x["kind"], x["state"]) for x in lines(path)] == [("google", "pending"), ("google", "done"),
                                                              ("caldav", "pending"), ("caldav", "done")]


# -- messages -----------------------------------------------------------------------------------------

def test_a_send_is_noted_and_a_row_set_back_is_not_sent_again(ledger, tmp_path):
    path = str(tmp_path / outward.NAME)
    bot = FakeBot()
    rid = enqueue(ledger, "his words")
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = outward.Record(path)
    assert ob.flush() == 1 and bot.texts() == ["his words"]
    mid = bot.sent[0][3]
    assert [(x["kind"], x["state"], x.get("ref")) for x in lines(path)] == [("message", "pending", None),
                                                                           ("message", "done", mid)]
    assert lines(path)[0]["key"] == bot.ops[0] and "words" not in open(path, encoding="utf-8").read()
    # the records set back to before the send (a restore, or older code that reads the row as unsent), then a new start
    with ledger.tx() as db:
        db.execute("UPDATE outbox SET state='queued', sent_at=NULL, message_id=NULL WHERE id=?", (rid,))
        db.execute("DELETE FROM outbound")
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = outward.Record(path)
    assert ob.flush() == 1
    assert bot.texts() == ["his words"]                                # not sent a second time
    row = ledger.outbox_row(rid)
    assert row["state"] == "sent" and row["message_id"] == mid   # and its row is settled with the same message


def test_a_failed_send_is_noted_and_goes_again(ledger, clock, tmp_path):
    path = str(tmp_path / outward.NAME)
    bot = FakeBot()
    bot.fail_sends = [chat_error(0, "network: timeout")]
    enqueue(ledger, "hello")
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = outward.Record(path)
    assert ob.flush() == 0 and ob.record.unsettled() == 1        # no answer: it may have gone
    clock.advance(seconds=60)
    assert ob.flush() == 1 and bot.texts() == ["hello"] and ob.record.unsettled() == 0
    assert [x["state"] for x in lines(path)] == ["pending", "unknown", "pending", "done"]


def test_a_record_that_cannot_be_written_never_stops_a_send(ledger, tmp_path):
    bot = FakeBot()
    enqueue(ledger, "still goes")
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = outward.Record(str(tmp_path / "gone" / outward.NAME))
    assert ob.flush() == 1 and bot.texts() == ["still goes"] and ob.record.errors == 2


# -- the report ---------------------------------------------------------------------------------------

def test_the_report_names_the_build_and_counts_with_no_key(ledger, tmp_path):
    from harness.calendar_change import app_build
    inbox = handover.Inbox.for_tests(lambda: "tok", threading.Event())
    inbox.reporter.record = outward.Record(str(tmp_path / outward.NAME))
    srv = handover.serve(inbox, port=0, host="127.0.0.1")
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/report"
        first = json.loads(urllib.request.urlopen(url, timeout=5).read())
        assert first["format"] == 1 and first["app"] == "harness"
        assert first["version"] == harness.__version__ and first["build"] == app_build()
        assert first["status"] == "starting"
        assert first["invariants"]["outbox_queued"] is None and first["invariants"]["counts_age_s"] is None
        enqueue(ledger, "waiting")
        dead = enqueue(ledger, "given up")
        with ledger.tx() as db:
            db.execute("UPDATE outbox SET state='dead' WHERE id=?", (dead,))
        inbox.reporter.read(ledger)
        inbox.reporter.record.note("k", "unknown", "google")
        inbox.beat()
        got = json.loads(urllib.request.urlopen(url, timeout=5).read())
        inv = got["invariants"]
        assert got["status"] == "ok" and (inv["outbox_queued"], inv["outbox_dead"]) == (1, 1)
        assert inv["handover_queue"] == 0 and inv["outward_unsettled"] == 1 and inv["record_errors"] == 0
        assert isinstance(inv["errors"], int) and inv["counts_age_s"] == 0
        assert set(got) == {"format", "app", "version", "build", "status", "uptime_s", "invariants"}
        # /health still needs Cain's key
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(url.replace("/report", "/health"), timeout=5)
        assert e.value.code == 403
    finally:
        srv.shutdown()
        srv.server_close()


def test_the_outbox_counts_are_read_at_most_once_a_minute_and_never_raise(ledger):
    t = [100.0]
    r = report.Reporter(monotonic=lambda: t[0])
    r.read(ledger)
    enqueue(ledger, "one more")
    r.read(ledger)
    assert r.counts["outbox_queued"] == 0                       # inside the minute: not read again
    t[0] += report.READ_EVERY_S
    r.read(ledger)
    assert r.counts["outbox_queued"] == 1
    r.read(object())                                            # no records to read: the last counts stand
    assert r.counts["outbox_queued"] == 1 and r.report()["invariants"]["handover_queue"] is None


def test_error_lines_are_counted_once_per_process():
    report.count_errors()
    report.count_errors()
    root = logging.getLogger()
    try:
        assert root.handlers.count(report.ERRORS) == 1
        before = report.ERRORS.n
        logging.getLogger("harness.test").error("one")
        logging.getLogger("harness.test").warning("not one")
        assert report.ERRORS.n == before + 1
    finally:
        root.removeHandler(report.ERRORS)


# -- fix round: a malformed record never stops a start or skips a send --------------------------------

def good(key, state, ref=None, at=1_800_000_000):
    line = {"f": 1, "at": at, "key": key, "kind": "message", "state": state}
    return (json.dumps({**line, "ref": ref} if ref is not None else line) + "\n").encode()


def test_invalid_utf8_never_stops_the_start(tmp_path, caplog):
    path = tmp_path / outward.NAME
    path.write_bytes(good("a", "done", 7) + b"\xff\xfe secret-words \x80\n" + good("b", "pending"))
    with caplog.at_level(logging.ERROR, logger="harness.outward"):
        rec = outward.Record(str(path), Now())
    assert rec.done("a") == (True, 7) and rec.unsettled() == 1 and rec.malformed == 1
    said = [r.getMessage() for r in caplog.records]
    assert said == ["the outward record holds 1 line(s) that can't be read: ignored"]   # fixed words, no content


@pytest.mark.parametrize("bad", [
    {"f": 1, "at": "soon", "key": "k", "kind": "message", "state": "done", "ref": 5},
    {"f": 1, "at": None, "key": "k", "kind": "message", "state": "done", "ref": 5},
    {"f": 1, "at": True, "key": "k", "kind": "message", "state": "done", "ref": 5},
    {"f": 1, "at": 1_800_000_000, "key": "", "kind": "message", "state": "done", "ref": 5},
    {"f": 1, "at": 1_800_000_000, "key": "k", "kind": "message", "state": "sent", "ref": 5},
    {"f": 1, "at": 1_800_000_000, "key": "k", "kind": 3, "state": "done", "ref": 5},
    {"f": 1, "at": 1_800_000_000, "key": ["k"], "kind": "message", "state": "done", "ref": 5},
    ["f", 1], 7, "text"])
def test_a_line_that_is_not_a_whole_record_is_counted_and_never_used(tmp_path, bad):
    path, now = tmp_path / outward.NAME, Now()
    path.write_bytes((json.dumps(bad) + "\n").encode() + good("ok", "done", 9))
    rec = outward.Record(str(path), now)                         # never raises
    assert rec.malformed == 1 and rec.done("k") == (False, None) and rec.done("ok") == (True, 9)
    now.t += outward.KEEP_S + 5
    assert outward.Record(str(path), now).malformed == 1         # nor at the tidy: the line is kept, unread


@pytest.mark.parametrize("ref", [None, 0, -4, "501", 5.0, True, [501]])
def test_a_done_line_without_a_real_message_id_is_not_sent_already(ledger, tmp_path, ref):
    bot = FakeBot()
    rid = enqueue(ledger, "must go")
    row = ledger.outbox_row(rid)
    path = tmp_path / outward.NAME
    line = {"f": 1, "at": int(Now().t), "key": f"outbox-{rid}-{row['created_at']}", "kind": "message", "state": "done"}
    path.write_bytes((json.dumps({**line, "ref": ref}) + "\n").encode())
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = outward.Record(str(path), Now())
    assert ob.record.done(line["key"]) == (False, None)
    assert ob.flush() == 1 and bot.texts() == ["must go"] and bot.ops == [line["key"]]   # delivered as normal
    assert ledger.outbox_row(rid)["message_id"] == bot.sent[0][3]


def test_a_stale_tidy_file_is_removed_and_the_report_counts_what_cannot_be_read(tmp_path):
    path = tmp_path / outward.NAME
    path.write_bytes(b"{broken\n" + good("a", "done", 3))
    (tmp_path / (outward.NAME + ".tmp")).write_bytes(b"half a rewrite")
    rec = outward.Record(str(path), Now())
    assert not (tmp_path / (outward.NAME + ".tmp")).exists() and rec.done("a") == (True, 3)
    r = report.Reporter()
    r.record = rec
    assert r.report()["invariants"]["record_errors"] == 1


# -- fix round 2: every field is checked before a line is indexed -------------------------------------

def raw(**over):
    line = {"f": 1, "at": 1_800_000_000, "key": "k", "kind": "message", "state": "done", "ref": 5}
    line.update(over)
    return (json.dumps({k: v for k, v in line.items() if v != "absent"}) + "\n").encode()


def loaded(tmp_path, *data):
    path = tmp_path / outward.NAME
    path.write_bytes(b"".join(data))
    return outward.Record(str(path), Now())


def test_an_unknown_kind_is_never_sent_already(tmp_path):
    rec = loaded(tmp_path, raw(kind="telegram"))
    assert rec.done("k") == (False, None) and rec.malformed == 1


def test_a_boolean_format_id_is_not_format_one(tmp_path):
    rec = loaded(tmp_path, raw(f=True), raw(key="j", f=1.0))
    assert rec.done("k") == (False, None) and rec.done("j") == (False, None) and rec.malformed == 2


def test_a_time_that_is_not_finite_is_malformed(tmp_path):
    lines = [b'{"f":1,"at":%s,"key":"k%d","kind":"message","state":"done","ref":5}\n' % (v, i)
             for i, v in enumerate([b"Infinity", b"-Infinity", b"NaN", b"1e999"])]
    rec = loaded(tmp_path, *lines)
    assert rec.malformed == 4 and all(rec.done(f"k{i}") == (False, None) for i in range(4))


def test_a_message_id_past_what_the_records_can_hold_is_malformed_and_the_send_settles(ledger, tmp_path):
    rid = enqueue(ledger, "settles")
    key = f"outbox-{rid}-{ledger.outbox_row(rid)['created_at']}"
    bot, ob = FakeBot(), None
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = loaded(tmp_path, raw(key=key, ref=2 ** 63), raw(key="top", ref=2 ** 63 - 1))
    assert ob.record.malformed == 1 and ob.record.done(key) == (False, None)
    assert ob.record.done("top") == (True, 2 ** 63 - 1)          # the largest id the records hold is fine
    assert ob.flush() == 1 and ledger.outbox_row(rid)["state"] == "sent" and bot.texts() == ["settles"]


@pytest.mark.parametrize("over", [
    {"ref": "absent"}, {"ref": 0}, {"ref": -1}, {"ref": None}, {"ref": True}, {"ref": 5.0},     # a done message with no real id
    {"state": "pending", "ref": 5}, {"state": "unknown", "ref": 5}, {"state": "refused", "ref": 5},   # a message id only on done
    {"kind": "google", "ref": "absent"}, {"kind": "google", "ref": 99}, {"kind": "caldav", "ref": 600},   # a calendar answer is a status
    {"kind": "google", "state": "pending", "ref": 200}])
def test_a_reference_that_does_not_fit_its_state_makes_the_line_malformed(tmp_path, over):
    rec = loaded(tmp_path, raw(**over))
    assert rec.malformed == 1 and rec.done("k") == (False, None) and rec.unsettled() == 0     # counted, never indexed


def test_done_accepts_only_messages(tmp_path):
    rec = loaded(tmp_path, raw(kind="google", ref=200), raw(key="c", kind="caldav", ref=201))
    assert rec.malformed == 0 and rec.done("k") == (False, None) and rec.done("c") == (False, None)


@pytest.mark.parametrize("bad", [{"ref": 0}, {"ref": "absent"}, {"ref": 2 ** 63}, {"kind": "other"}, {"f": True},
                                 {"state": "sent"}, {"at": "now"}])
def test_an_invalid_done_line_after_a_valid_one_leaves_the_valid_one_in_force(tmp_path, bad):
    rec = loaded(tmp_path, raw(ref=501), raw(**bad), b"\xff not text\n")
    assert rec.done("k") == (True, 501) and rec.malformed == 2


@pytest.mark.parametrize("at", [b"1" + b"0" * 400, b"-1", b"99999999999999999999"])
def test_a_time_past_any_clock_is_malformed_and_the_lines_after_it_still_count(tmp_path, at):
    huge = b'{"f":1,"at":%s,"key":"j","kind":"message","state":"done","ref":5}\n' % at
    rec = loaded(tmp_path, huge, raw(ref=501))
    assert rec.malformed == 1 and rec.done("j") == (False, None) and rec.done("k") == (True, 501)


def test_harness_never_writes_a_line_it_would_not_read_back(ledger, tmp_path):
    path = tmp_path / outward.NAME
    rec = outward.Record(str(path), Now())
    rec.note("k", "done", "message", 0)                          # refused by the writer: counted, not written, not indexed
    rec.note("k2", "done", "telegram", 5)
    assert rec.errors == 2 and not path.exists() and rec.done("k") == (False, None)
    bot = FakeBot()
    bot.next_message_id = -1                                     # the chat answers with message id 0
    enqueue(ledger, "no id")
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.record = rec
    ob.flush()
    assert bot.texts() == ["no id"] and [x["state"] for x in lines(path)] == ["pending", "unknown"]
    assert outward.Record(str(path), Now()).malformed == 0
