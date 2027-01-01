"""Cain 0.28.0: an answer from his site on a specialist's card, pressed by Cain's link with app "site".

The press has no interaction token and an id in [2^52, 2^53) made from the answer's nonce. The reply carries the
press's result, so the link counts the answer as applied only on the specialist's yes; a refusal's words go back in
the reply (for the site's answers list), never to his DM; and a note with no token goes through the link's site
branch. All names and ids invented.
"""
import pytest

from harness import handover
from harness.callbacks import REFUSALS
from harness.handover import Handover
from test_discord_keeper import OWNER  # noqa: F401
from test_plain_commands import (TZ, Morning, ask, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)
from test_handover_round14_taps import TOKEN, allow_loopback, post
from test_site_words import Device, Discord
from fake_caldav import no_network  # noqa: F401  (autouse)

pytestmark = pytest.mark.cain_builds

DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
SITE_ID = 2 ** 52 + 12345
PHONE = Device(0x1D0C5)                  # the device his site is on, as the link names it with each press


def let_in(m, dev=PHONE, d=None):
    """His thumbs up for changes from this device."""
    if d is None:
        d = Discord()
        for name in ("send", "message", "reactors", "bot_id"):
            setattr(m.d, name, getattr(d, name))
    assert not m.c.site_taps.devices().cleared(dev.signed(), changes=True)
    d.thumbs_up(OWNER)


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    m.told = []
    m.c.handovers.answer = lambda callback, text: m.told.append((callback, text))
    let_in(m)
    return m


def site_press(m, label, uid=SITE_ID, dev=PHONE):
    card = next(cid for cid in sorted(m.link.cards, reverse=True)
                if any(c["label"] == label for r in m.link.cards[cid]["rows"] for c in r["components"]))
    custom = next(c["custom_id"] for r in m.link.cards[card]["rows"] for c in r["components"] if c["label"] == label)
    return {"id": str(uid), "token": "", "app": "site", "custom_id": custom, "message_id": str(card),
            "device": {"id": dev.id, "key": dev.key, "label": "Chrome on Windows"}}


def like_it(m, title, start, end, uid):
    """0.28.0: a change he asks for just happens; the one card left for a calendar change is his own choice, such
    as an event like it already in that slot (Add anyway, Leave it)."""
    m.gmail.events[uid] = {"id": uid, "summary": f"{title} appointment", "status": "confirmed", "etag": '"5"',
                           "start": {"dateTime": start, "timeZone": TZ}, "end": {"dateTime": end, "timeZone": TZ}}


def dentist_card(m):
    like_it(m, "Dentist", at(15).isoformat(), at(16).isoformat(), "dentist-own")
    out = m.tells("add the dentist 3 to 4 today", ask(DENTIST))
    assert out["status"] == "waiting for his tap", out
    m.c.outbox.flush()


def test_a_site_press_names_itself_by_its_app_its_empty_token_and_its_id_range():
    ok = {"id": str(SITE_ID), "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5"}
    assert handover.site_press_problem(ok) == ""
    assert handover.site_press_problem({**ok, "token": "t"}) != ""
    assert handover.site_press_problem({**ok, "id": "91000"}) != ""
    assert handover.site_press_problem({**ok, "id": str(2 ** 53)}) != ""
    assert handover.site_press_problem({**ok, "id": "-5"}) != ""
    # A Discord tap (a snowflake, far above the range) and a replay (negative) pass; a Discord tap in the range doesn't.
    assert handover.site_press_problem({**ok, "app": "999", "token": "t", "id": "1300000000000000000"}) == ""
    assert handover.site_press_problem({**ok, "app": "999", "token": "t", "id": "-1700000000000"}) == ""
    assert handover.site_press_problem({**ok, "app": "999", "token": "t"}) != ""


def test_a_press_naming_itself_wrongly_is_refused_at_once_and_never_queued(tmp_path, monkeypatch):
    allow_loopback(monkeypatch)
    told = []
    inbox = handover.Inbox(lambda: TOKEN, journal=str(tmp_path / "taps.jsonl"),
                           answer=lambda callback, text: told.append((callback, text)))
    srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=30)
    try:
        import urllib.error
        for press in ({"id": str(SITE_ID), "token": "t", "app": "site", "custom_id": "hx:1", "message_id": "5"},
                      {"id": "7", "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5"},
                      {"id": str(SITE_ID), "token": "t", "app": "999", "custom_id": "hx:1", "message_id": "5"}):
            with pytest.raises(urllib.error.HTTPError) as e:
                post(srv.server_address[1], "/press", press)
            assert e.value.code == 400
    finally:
        srv.shutdown()
    assert inbox.pending() == 0 and inbox.journaled() == [] and told == []


@pytest.mark.card_only
def test_a_site_press_on_his_card_is_taken_and_the_reply_says_so(m):
    dentist_card(m)
    out = m.send(Handover(kind="press", press=site_press(m, "Add anyway")))
    assert out["status"] == "ok" and out["press"] == "ok", out
    assert [e for e in m.gmail.events.values() if e.get("summary") == "Dentist"]   # added, as he chose
    # Nothing answered through an interaction: there is none.
    assert not [a for a in m.link.answers if str(a[0]).startswith("site:")]


@pytest.mark.card_only
def test_a_second_site_press_on_the_same_card_is_refused_with_its_words_in_the_reply_not_his_dm(m):
    dentist_card(m)
    first = site_press(m, "Add anyway")
    assert m.send(Handover(kind="press", press=first))["press"] == "ok"
    again = m.send(Handover(kind="press", press={**first, "id": str(SITE_ID + 1)}))
    assert again["status"] == "ok" and again["press"] != "ok"
    assert again["said"] == REFUSALS.get(again["press"], "Not valid.")
    assert not [a for a in m.link.answers if str(a[0]).startswith("site:")]
    assert m.told == []


def test_a_note_with_no_token_goes_through_the_links_site_branch(tmp_path):
    told = []
    inbox = handover.Inbox(lambda: TOKEN, journal=str(tmp_path / "taps.jsonl"),
                           answer=lambda callback, text: told.append((callback, text)))
    h = Handover(kind="press", press={"id": str(SITE_ID), "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5"})
    assert inbox.tell(h, "Still working on it.")
    assert told == [(f"site:{SITE_ID}", "Still working on it.")]
    # A Discord press with no token still says nothing (as before).
    assert not inbox.tell(Handover(kind="press", press={"id": "1", "token": "", "app": "999", "custom_id": "hx:1",
                                                         "message_id": "5"}), "x")


# -- review round 2 ------------------------------------------------------------------------------------------------

@pytest.mark.card_only
def test_his_cards_tell_the_link_which_choices_his_site_may_answer_without_his_passkey(m):
    dentist_card(m)
    card = max(m.link.cards)
    ids = [c["custom_id"] for r in m.link.cards[card]["rows"] for c in r["components"]]
    labels = {c["custom_id"]: c["label"] for r in m.link.cards[card]["rows"] for c in r["components"]}
    # The two choices on a calendar change's card are ordinary; Stop is never listed.
    assert sorted(labels[i] for i in m.link.cards[card]["ordinary"]) == ["Add anyway", "Leave it"]
    assert all(i in ids and i.startswith("k:") for i in m.link.cards[card]["ordinary"])


@pytest.mark.card_only
def test_a_card_whose_choices_cant_be_read_still_tells_the_link_it_takes_site_presses_all_strong(m, monkeypatch):
    # Review round 3: the list goes even empty; its presence is how the link knows this specialist takes presses
    # from his site (an older one never sends it, so its cards aren't offered there).
    from harness import choices

    def broken(db, buttons):
        raise RuntimeError("unreadable")
    monkeypatch.setattr(choices, "ordinary_ids", broken)
    dentist_card(m)
    assert m.link.cards[max(m.link.cards)]["ordinary"] == []


def calendar_change_approval(ledger, effect_type="calendar_change"):
    import uuid
    from harness import approvals
    from harness.ledger import iso
    job = str(uuid.uuid4())
    with ledger.tx() as db:
        db.execute("INSERT INTO jobs(id, bot_id, chat_id, message_id, kind, state, text_hash, created_at, updated_at)"
                   " VALUES(?,?,?,?,?,?,?,?,?)", (job, ledger.bot_id(), 1, 100 + len(db.execute(
                       "SELECT id FROM jobs").fetchall()), "message", "answered", "h", iso(ledger.now()),
                       iso(ledger.now())))
    pid = approvals.create_proposal(ledger, job_id=job, effect_type=effect_type, params={"x": 1},
                                    policy_version="p1", ttl_s=600)
    return approvals.mint(ledger, proposal_id=pid, owner_user_id=1, ttl_s=600)


def test_choices_with_effects_past_the_calendar_stay_strong(ledger):
    from harness import choices
    strong = choices.callback_data(choices.mint(ledger, kind="settings_approve", target="{}", chat_id=1, ttl_s=600))
    plain = choices.callback_data(choices.mint(ledger, kind="place_skip", target="{}", chat_id=1, ttl_s=600))
    n = calendar_change_approval(ledger)
    rows = [[("Apply", strong), ("Skip it", plain)], [("Approve", f"a:{n}"), ("Decline", f"d:{n}")], [("Odd", "zz:1")]]
    assert choices.ordinary_ids(ledger.db, rows) == ["k:" + plain, f"k:a:{n}", f"k:d:{n}"]
    # A choice the ledger can't place stays strong.
    assert choices.ordinary_ids(ledger.db, [[("Gone", "c:" + "0" * 20)]]) == []
    assert {"settings_approve", "rule_approve", "rule_keep_new", "family_add_enable", "family_add_loosen",
            "calendar_change_fast_on", "calendar_change_gate_open", "migration_override", "migration_restore",
            "migration_clock", "invite_test"} == choices.STRONG_KINDS


# -- review round 4 ------------------------------------------------------------------------------------------------

def test_an_approve_or_decline_with_no_matching_calendar_change_comes_out_strong(ledger):
    from harness import choices
    family = calendar_change_approval(ledger, effect_type="family_event_add")
    rows = [[("Approve", "a:n1"), ("Decline", "d:n1")],              # no such approval in the ledger
            [("Approve", f"a:{family}"), ("Decline", f"d:{family}")],  # an approval, but not of a calendar change
            [("Approve", "a:"), ("Odd", "a")]]
    assert choices.ordinary_ids(ledger.db, rows) == []


def test_every_kind_is_either_ordinary_or_strong_and_an_unknown_kind_is_strong(ledger):
    from harness import choices
    for kind in choices.KINDS:
        assert (kind in choices.ORDINARY_KINDS) != (kind in choices.STRONG_KINDS), kind
    assert choices.ORDINARY_KINDS | choices.STRONG_KINDS == choices.KINDS
    # A kind in neither set (one added later and not yet sorted) is strong.
    odd = choices.callback_data(choices.mint(ledger, kind="place_skip", target="{}", chat_id=1, ttl_s=600))
    ledger.db.execute("UPDATE choices SET kind='some_new_kind' WHERE nonce=?", (choices.parse(odd),))
    assert choices.ordinary_ids(ledger.db, [[("New", odd)]]) == []


@pytest.mark.card_only
def test_a_site_press_that_says_nothing_reports_nothing_after_one_that_said_something(m):
    dentist_card(m)
    first = site_press(m, "Add anyway")
    assert m.send(Handover(kind="press", press=first))["press"] == "ok"
    refused = m.send(Handover(kind="press", press={**first, "id": str(SITE_ID + 1)}))
    assert refused["press"] != "ok" and refused["said"]
    like_it(m, "Vet", at(17).isoformat(), at(18).isoformat(), "vet-own")
    out = m.tells("add the vet 3 to 4 today",
                  ask(change("gmail", "add", "Vet", dates="", start=at(17).isoformat(), end=at(18).isoformat())))
    assert out["status"] == "waiting for his tap", out
    m.c.outbox.flush()
    second = m.send(Handover(kind="press", press=site_press(m, "Add anyway", uid=SITE_ID + 2)))
    assert second["press"] == "ok" and second["said"] == "", second


def test_a_site_answer_keeps_its_reason_within_a_press_when_a_later_call_says_nothing():
    from types import SimpleNamespace
    from harness.callbacks import Callbacks
    cb = Callbacks.__new__(Callbacks)
    cb.site_said = ""
    site = SimpleNamespace(callback_id=f"site:{SITE_ID}")
    cb._answer(site, "Not valid.")
    assert cb.site_said == "Not valid."
    cb._answer(site, None)
    assert cb.site_said == "Not valid."
    cb._answer(site, "")
    assert cb.site_said == "Not valid."
    cb._answer(site, "That change still waits.")
    assert cb.site_said == "That change still waits."


@pytest.mark.card_only
def test_a_handler_that_answers_a_reason_then_nothing_reports_the_reason_and_the_next_press_starts_clear(m, monkeypatch):
    dentist_card(m)
    cb = m.c.callbacks
    real = cb.handle

    def reason_then_nothing(inc):
        cb._answer(inc, "That change still waits.")
        cb._answer(inc, None)
        return "expired"

    monkeypatch.setattr(cb, "handle", reason_then_nothing)
    first = site_press(m, "Add anyway")
    out = m.send(Handover(kind="press", press=first))
    assert out["press"] == "expired" and out["said"] == "That change still waits.", out
    monkeypatch.setattr(cb, "handle", real)
    second = m.send(Handover(kind="press", press={**first, "id": str(SITE_ID + 1)}))
    assert second["press"] == "ok" and second["said"] == "", second


def test_the_ordinary_list_reaches_the_links_card_body_empty_or_not():
    from harness import cain_relay, discord_chat
    link = cain_relay.CainLink(lambda: "token")
    sent = []
    link._call = lambda method, path, body=None, **kw: sent.append((path, body)) or {"id": 7}
    chat = discord_chat.LinkChat(link)
    rows = [[("Approve", "a:n1"), ("Decline", "d:n1")]]
    chat.send_message(1, "Dentist?", rows, ordinary=["k:a:n1", "k:d:n1"])
    chat.send_message(1, "Dentist?", rows, ordinary=[])
    chat.send_message(1, "Hello", None)
    assert [p for p, _ in sent] == ["/card"] * 3
    assert sent[0][1]["ordinary"] == ["k:a:n1", "k:d:n1"]
    assert "ordinary" in sent[1][1] and sent[1][1]["ordinary"] == []
    assert "ordinary" not in sent[2][1]


@pytest.mark.card_only
def test_a_late_site_press_sends_its_own_result_once_it_has_one(m):
    dentist_card(m)
    got = []
    m.c.handovers.site_result = lambda callback, press, said: got.append((callback, press))
    first = site_press(m, "Add anyway")
    h = Handover(kind="press", press=first)
    h.on_late = m.c.handovers.site_late
    assert h.mark_late()
    assert m.send(h)["press"] == "ok"
    assert got == [(f"site:{SITE_ID}", "ok")]
    # A second press on the same card, late too: its refusal goes, never "ok".
    again = Handover(kind="press", press={**first, "id": str(SITE_ID + 1)})
    again.on_late = m.c.handovers.site_late
    assert again.mark_late()
    m.send(again)
    assert got[-1][0] == f"site:{SITE_ID + 1}" and got[-1][1] not in ("", "ok")


def test_a_press_that_isnt_late_sends_nothing_and_an_unknown_outcome_never_goes(tmp_path):
    got = []
    inbox = handover.Inbox.for_tests(lambda: TOKEN, site_result=lambda callback, press, said: got.append((callback, press)))
    press = {"id": str(SITE_ID), "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5"}
    on_time = Handover(kind="press", press=press, on_late=inbox.site_late)
    on_time.finish("ok", "", press="ok")
    assert got == [] and not on_time.mark_late()      # finished first: the reply carries it
    unknown = Handover(kind="press", press=press, on_late=inbox.site_late)
    assert unknown.mark_late()
    unknown.finish("error", "can't tell yet", outcome="unknown")
    kept = Handover(kind="press", press=press, on_late=inbox.site_late)
    assert kept.mark_late()
    kept.finish("working", "Harness is stopping.")
    assert got == []
    refused = Handover(kind="press", press=press, on_late=inbox.site_late)
    assert refused.mark_late()
    refused.finish("refused", "Not taken: Harness is stopping. Nothing changed.")
    assert got == [(f"site:{SITE_ID}", "refused")]


def test_the_202_marks_a_site_press_late_and_its_outcome_follows(tmp_path, monkeypatch):
    allow_loopback(monkeypatch)
    monkeypatch.setattr(handover, "PRESS_WAIT_S", 0.05)
    got = []
    inbox = handover.Inbox.for_tests(lambda: TOKEN, site_result=lambda callback, press, said: got.append((callback, press)))
    srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=30)
    try:
        status, body = post(srv.server_address[1], "/press", {"id": str(SITE_ID), "token": "", "app": "site",
                                                              "custom_id": "hx:1", "message_id": "5"})
    finally:
        srv.shutdown()
    assert status == 202 and body["status"] == "working"
    [h] = inbox.take()
    assert h.late
    h.finish("ok", "", press="stale")
    assert got == [(f"site:{SITE_ID}", "stale")]


def test_the_links_answer_route_carries_the_press_result():
    from harness import discord_chat

    class Link:
        def __init__(self):
            self.calls = []

        def answer(self, callback, text, press=None):
            self.calls.append((callback, text, press))

    link = Link()
    chat = discord_chat.LinkChat(link)
    chat.site_result(f"site:{SITE_ID}", "ok")
    chat.site_result("999:tok", "ok")                 # never for a Discord tap
    assert link.calls == [(f"site:{SITE_ID}", "", "ok")]
