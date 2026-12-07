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
from fake_caldav import no_network  # noqa: F401  (autouse)

DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
SITE_ID = 2 ** 52 + 12345


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    m.told = []
    m.c.handovers.answer = lambda callback, text: m.told.append((callback, text))
    return m


def site_press(m, label, uid=SITE_ID):
    card = next(cid for cid in sorted(m.link.cards, reverse=True)
                if any(c["label"] == label for r in m.link.cards[cid]["rows"] for c in r["components"]))
    custom = next(c["custom_id"] for r in m.link.cards[card]["rows"] for c in r["components"] if c["label"] == label)
    return {"id": str(uid), "token": "", "app": "site", "custom_id": custom, "message_id": str(card)}


def dentist_card(m):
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
    out = m.send(Handover(kind="press", press=site_press(m, "Approve")))
    assert out["status"] == "ok" and out["press"] == "ok", out
    assert [e for e in m.gmail.events.values() if e.get("summary") == "Dentist"]
    # Nothing answered through an interaction: there is none.
    assert not [a for a in m.link.answers if str(a[0]).startswith("site:")]


@pytest.mark.card_only
def test_a_second_site_press_on_the_same_card_is_refused_with_its_words_in_the_reply_not_his_dm(m):
    dentist_card(m)
    first = site_press(m, "Approve")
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
