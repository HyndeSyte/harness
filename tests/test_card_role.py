"""Harness 0.27.1 (Cain 0.27.5, round 1 of review): each card says what it is, read from what its buttons do, never
from their words, and Cain's link keeps it per message for Needs you on his site (feed/core.ts asksChoice).

- Every button label the specialist can put on a card is read from its own builders (card_labels.py walks their
  syntax), each with the choice kind or approval behind it, and none is left unread.
- The link's fallback for a record with no role (RECEIPT_ONLY_LABELS, RECEIPT_ONLY_PATTERNS, TOGGLE_LABELS in
  feed/core.ts) names only labels proven here to sit on a receipt's Undo alone, or the toggle row: a NO_CHOICE label
  reused on a real question fails, and so does a new "Stored:" option anywhere but the school-runs card's used-up
  button.
- card_role reads the kind from the ledger: approval, question, receipt, answered or notice; the outbox sends it with
  every card and every edit of a card's buttons, and LinkChat hands it on to the link.
- Round 2 of review: a role never holds a card back (any failure reading it, and the card goes exactly as before with
  none); answered only on the edit that puts up the used-up "Stored: ..." button from the saved choice; the fallback is
  exact labels only, for records from before roles; every builder of a receipt kind or a fallback label is pinned here,
  and a new kind or label fails until it is classified.
All names invented.
"""
import json
import pathlib
import re

import pytest

from harness import choices, school_rule
from harness.cain_relay import CainLink
from harness.discord_chat import LinkChat
from harness.outbox import Outbox
from conftest import OWNER
from fakes import FakeBot
import card_labels

ROOT = pathlib.Path(__file__).resolve().parents[1]
FEED = (ROOT / "cain/rootfs/opt/cain/feed/core.ts").read_text()
LINK = (ROOT / "cain/rootfs/opt/cain/link/core.ts").read_text()


def _ts_strings(name: str) -> list[str]:
    body = re.search(r"export const " + name + r": readonly string\[\] = \[(.*?)\];", FEED, re.S).group(1)
    return re.findall(r'"([^"]*)"', body)


def _ts_patterns() -> list[re.Pattern]:
    body = re.search(r"export const RECEIPT_PATTERNS: readonly RegExp\[\] = \[(.*?)\];", FEED, re.S).group(1)
    return [re.compile(p) for p in re.findall(r"/((?:[^/\\]|\\.)+)/", body)]


def _sample(pattern: str) -> str:
    """One label an f-string label can make: each placeholder a count."""
    return re.sub(r"\\(.)", r"\1", pattern.replace(".+", "3"))


@pytest.fixture(scope="module")
def buttons():
    return card_labels.Walk().buttons()


def _texts(labels) -> list[str]:
    """A button's possible labels as text, exactly as the link compares them (round 2: no folding); a pattern by its
    sample."""
    out = []
    for v in labels:
        if isinstance(v, str):
            out.append(v.strip())
        elif isinstance(v, tuple) and v[0] == "pattern":
            out.append(_sample(v[1]).strip())
    return out


def test_every_label_and_kind_the_specialist_can_emit_is_read_from_its_builders(buttons):
    assert len(buttons) > 30
    unread = [b["where"] for b in buttons if card_labels.UNKNOWN in b["labels"] or card_labels.UNKNOWN in b["kinds"]]
    assert unread == [], f"button labels or kinds the walk can't read: {unread}"
    kinds = set().union(*(b["kinds"] for b in buttons))
    assert kinds - {"approval"} <= choices.KINDS
    assert choices.RECEIPT_KINDS <= choices.KINDS
    # The builders do put Undo on each receipt kind they mint (all but meaning_undo, which nothing mints).
    assert {k for k in kinds if k in choices.RECEIPT_KINDS} == choices.RECEIPT_KINDS - {"meaning_undo"}
    assert set(card_labels.toggle_labels()) == {"Stop", "Turn back on"}


def test_the_links_fallback_labels_sit_on_a_receipt_alone(buttons):
    on_receipt, elsewhere = set(), set()
    for b in buttons:
        (on_receipt if b["kinds"] <= choices.RECEIPT_KINDS else elsewhere).update(_texts(b["labels"]))
        assert not (b["kinds"] & choices.RECEIPT_KINDS and b["kinds"] - choices.RECEIPT_KINDS), b["where"]
    proven = on_receipt - elsewhere
    toggles = set(card_labels.toggle_labels())
    assert set(_ts_strings("TOGGLE_LABELS")) == toggles
    fallback = set(_ts_strings("RECEIPT_ONLY_LABELS"))
    # Every label the link drops on is one the specialist puts on a receipt's Undo, and on nothing else.
    assert fallback <= proven, f"not proven receipt-only: {sorted(fallback - proven)}"
    assert not toggles & (on_receipt | elsewhere), "a builder reuses the toggle row's words"
    patterns = _ts_patterns()
    assert patterns
    for p in patterns:
        assert any(p.fullmatch(t) for t in on_receipt), f"{p.pattern} matches no receipt label"
        assert not [t for t in elsewhere if p.fullmatch(t)], f"{p.pattern} matches a label that asks a choice"
    # And every Undo label of a receipt is on the link's list or its receipt-only pattern (read only on a card named a
    # receipt, never in the fallback: round 2).
    assert all(t in fallback or any(p.fullmatch(t) for p in patterns) for t in on_receipt)


def test_stored_is_only_the_school_runs_cards_used_up_button(buttons):
    stored = [b for b in buttons for t in _texts(b["labels"]) if t.lower().startswith("stored")]
    assert stored == [], f"a label that starts with Stored: {[b['where'] for b in stored]}"
    calls = [(b["where"], v[1]) for b in buttons for v in b["labels"] if isinstance(v, tuple) and v[0] == "call"]
    assert [c for _, c in calls] == ["_label"] and calls[0][0].startswith("school_rule.py:")
    src = (ROOT / "harness/app/harness/school_rule.py").read_text()
    show = src[src.index("def _show("):src.index("def retire(")]
    assert "consumed_at=?" in show                 # minted used up: card_role reads it as answered
    # The feed reads a "Stored:" label only beside the role answered (round 2), never as a stored choice by itself.
    rule = FEED[FEED.index("export const TOGGLE_LABELS"):FEED.index("const SNOWFLAKE")]
    assert [ln for ln in rule.splitlines() if "STORED" in ln and "const STORED" not in ln] == \
        [ln for ln in rule.splitlines() if 'role === "answered"' in ln]


def test_both_sides_name_the_same_roles():
    body = re.search(r"export const CARD_ROLES = \[(.*?)\] as const;", LINK, re.S).group(1)
    assert tuple(re.findall(r'"([^"]*)"', body)) == choices.ROLES


def _mint(ledger, kind, *, used=False, target="T1"):
    with ledger.tx() as db:
        n = choices.mint(ledger, kind=kind, target=target, chat_id=OWNER, ttl_s=600, db=db)
        if used:
            db.execute("UPDATE choices SET consumed_at=? WHERE nonce=?", ("2026-01-01T00:00:00+00:00", n))
    return choices.callback_data(n)


def _store(ledger, spec):
    """His school-runs rule saved, as school_rule.put leaves it (the meta row card_role reads)."""
    with ledger.tx() as db:
        ledger.set_meta(school_rule.RULE, spec, db)


def test_card_role_reads_what_the_buttons_do(ledger):
    db = ledger.db
    _store(ledger, "none")
    undo = _mint(ledger, "calendar_change_undo")
    which = _mint(ledger, "calendar_change_which")
    stored = _mint(ledger, "school_runs_rule", used=True, target=json.dumps({"id": "a1", "shown": "none"}))
    assert choices.card_role(db, None) == "notice"
    assert choices.card_role(db, [[("Undo", undo)]]) == "receipt"
    assert choices.card_role(db, [[("Undo", which), ("Undo", _mint(ledger, "calendar_change_which"))]]) == "question"
    assert choices.card_role(db, [[("Undo", undo), ("Try again", _mint(ledger, "calendar_change_try_again"))]]) == "question"
    assert choices.card_role(db, [[("Approve", "a:x"), ("Decline", "d:x")]]) == "approval"
    assert choices.card_role(db, [[("Stored: None", stored)]], edit=True) == "answered"
    assert choices.card_role(db, [[("Stored: None", _mint(ledger, "school_runs_rule"))]], edit=True) == "question"
    assert choices.card_role(db, [[("Undo", "c:nosuchnonce")]]) == "question"   # one it can't place counts


def test_the_outbox_sends_each_card_and_each_edit_with_its_role(ledger):
    bot = FakeBot()
    undo = _mint(ledger, "drive_undo")
    which = _mint(ledger, "calendar_change_which")
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="card", text="Moved Swim to 4:30.", buttons=[[["Undo", undo]]], db=db)
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.flush()
    assert bot.roles == ["receipt"]
    mid = bot.sent[-1][3]
    with ledger.tx() as db:      # the same card, edited in place to ask which
        ledger.enqueue(chat_id=OWNER, kind="rebutton", text=str(mid), buttons=[[["Card 1", which], ["Neither", which]]], db=db)
        ledger.enqueue(chat_id=OWNER, kind="unbutton", text=str(mid), db=db)
    ob.flush()
    assert bot.edit_roles == ["question", "notice"]


def test_linkchat_hands_the_role_to_the_link():
    seen = []

    class Link(CainLink):
        def __init__(self):
            pass

        def _call(self, method, path, body=None, **kw):
            seen.append((path, body))
            return {"id": 7} if path == "/card" else {}
    chat = LinkChat(Link())
    chat.send_message(OWNER, "Moved Swim.", [[("Undo", "c:abc")]], kind="card", role="receipt")
    chat.edit_reply_markup(OWNER, 7, [[("Card 1", "c:def")]], role="question")
    chat.edit_reply_markup(OWNER, 7, None)
    assert seen[0][0] == "/card" and seen[0][1]["role"] == "receipt"
    assert seen[1] == ("/buttons", {"card": 7, "rows": seen[1][1]["rows"], "role": "question"})
    assert "role" not in seen[2][1]
    json.dumps(seen)


# -- round 2 of review --------------------------------------------------------------------------------------------

# Item 5: every choice kind, classified. A receipt's button only takes back something already done; any other kind
# asks him something. A new kind fails here until it is put in one column (and in choices.RECEIPT_KINDS if a receipt).
CLASSIFIED = {
    "receipt": {"calendar_change_undo", "rule_undo", "drive_undo", "family_add_undo", "mail_dates_undo", "meaning_undo"},
    "choice": {"rule_keep_new", "rule_keep_old", "settings_approve", "settings_decline", "family_add_enable",
               "family_add_loosen", "family_add_keep", "rule_approve", "rule_decline", "mail_dates_family",
               "mail_dates_gmail", "mail_dates_skip", "cain_question", "meaning_answer", "place_skip", "stopped_redo",
               "stopped_drop", "drive_skip", "drive_remove", "drive_keep", "calendar_change_add_anyway",
               "calendar_change_propose_again", "calendar_change_which", "calendar_change_fast_on",
               "calendar_change_fast_keep", "calendar_change_fast_off", "calendar_change_smoke_clear",
               "calendar_change_try_again", "calendar_change_restart", "calendar_change_gate_open",
               "calendar_change_conform_again", "calendar_change_step_start", "migration_check",
               "migration_override", "migration_restore", "migration_clock", "tap_reconfirm", "school_runs_rule"},
}
# Every builder that puts a receipt kind or a fallback label on a button, by the function that builds it (Harness
# 0.27.2: by function, never by file, so a new builder in a file already listed fails here), with the labels it can
# carry, the choice kinds behind them and how many call sites it has, each asserted on its own.
RECEIPT_BUILDERS = {
    "calendar_change.py:CalendarChange._undo_button": {"labels": {"Undo", "Undo both", "Undo all 3"},
                                                        "kinds": {"calendar_change_undo"}, "sites": 1},
    "callbacks.py:Callbacks._keep_rule": {"labels": {"Undo"}, "kinds": {"rule_undo"}, "sites": 1},
    "drive_cards.py:DriveCards.send_receipts": {"labels": {"Undo"}, "kinds": {"drive_undo"}, "sites": 1},
    "family_add.py:FamilyAdd._undo_button": {"labels": {"Undo"}, "kinds": {"family_add_undo"}, "sites": 1},
    "mail_dates.py:MailDates._tell": {"labels": {"Undo these"}, "kinds": {"mail_dates_undo"}, "sites": 1},
}


def test_test_card_role_every_kind_is_classified():
    assert not CLASSIFIED["receipt"] & CLASSIFIED["choice"]
    assert CLASSIFIED["receipt"] | CLASSIFIED["choice"] == choices.KINDS, \
        f"unclassified: {sorted(choices.KINDS - CLASSIFIED['receipt'] - CLASSIFIED['choice'])}"
    assert CLASSIFIED["receipt"] == choices.RECEIPT_KINDS


def _receipt_builders(buttons) -> dict:
    fallback = set(_ts_strings("RECEIPT_ONLY_LABELS"))
    found: dict[str, dict] = {}
    for b in buttons:
        texts = set(_texts(b["labels"]))
        if b["kinds"] & choices.RECEIPT_KINDS or texts & fallback:
            got = found.setdefault(b["builder"], {"labels": set(), "kinds": set(), "sites": 0})
            got["labels"] |= texts
            got["kinds"] |= set(b["kinds"])
            got["sites"] += 1
    return found


def test_every_builder_of_a_receipt_kind_or_fallback_label_is_pinned(buttons):
    found = _receipt_builders(buttons)
    assert set(found) == set(RECEIPT_BUILDERS), \
        f"a receipt builder not classified here: {sorted(set(found) ^ set(RECEIPT_BUILDERS))}"
    for name, want in RECEIPT_BUILDERS.items():
        assert found[name]["kinds"] == want["kinds"], f"{name}: callback kinds {found[name]['kinds']}"
        assert found[name]["labels"] == want["labels"], f"{name}: labels {found[name]['labels']}"
        assert found[name]["sites"] == want["sites"], f"{name}: {found[name]['sites']} call sites"
    # Each receipt kind has exactly one builder: a second one, even in a file already listed, fails here.
    for kind in choices.RECEIPT_KINDS:
        assert len([n for n, w in found.items() if kind in w["kinds"]]) <= 1, kind


def test_a_new_builder_in_a_listed_file_reusing_a_receipt_kind_is_caught(buttons):
    """The inventory by function: a second builder in calendar_change.py putting Undo on calendar_change_undo is a new
    entry, not merged into the listed one (the check by file couldn't see it)."""
    extra = dict(buttons[0])
    extra.update(builder="calendar_change.py:CalendarChange._another_undo", labels=frozenset({"Undo"}),
                 kinds={"calendar_change_undo"}, where="calendar_change.py:1")
    found = _receipt_builders(list(buttons) + [extra])
    assert set(found) - set(RECEIPT_BUILDERS) == {"calendar_change.py:CalendarChange._another_undo"}
    # and a listed builder that starts minting another receipt kind fails on its kinds alone, labels unchanged
    moved = [dict(b, kinds={"rule_undo"}) if b["builder"] == "drive_cards.py:DriveCards.send_receipts" else b
             for b in buttons]
    got = _receipt_builders(moved)["drive_cards.py:DriveCards.send_receipts"]
    assert got["labels"] == RECEIPT_BUILDERS["drive_cards.py:DriveCards.send_receipts"]["labels"]
    assert got["kinds"] != RECEIPT_BUILDERS["drive_cards.py:DriveCards.send_receipts"]["kinds"]


def test_a_new_choice_kind_not_in_the_receipt_set_is_a_question(ledger, monkeypatch):
    monkeypatch.setattr(choices, "KINDS", choices.KINDS | {"some_new_undo"})
    data = _mint(ledger, "some_new_undo")
    assert choices.card_role(ledger.db, [[("Undo", data)]]) == "question"
    assert choices.card_role(ledger.db, [[("Undo", data)]], edit=True) == "question"


BOTH = school_rule._label("both")          # "Stored: Both runs every school day"


def test_answered_only_on_the_edit_that_puts_up_the_saved_choice(ledger):
    db = ledger.db
    _store(ledger, "both")
    saved = _mint(ledger, "school_runs_rule", used=True, target=json.dumps({"id": "a1", "shown": "both"}))
    open_ = _mint(ledger, "school_runs_rule", used=True, target=json.dumps({"id": "a1"}))
    assert choices.card_role(db, [[(BOTH, saved)]]) == "question"            # a fresh post or a retry
    assert choices.card_role(db, [[(BOTH, saved)]], edit=True) == "answered"
    assert choices.card_role(db, [[("Both", saved)]], edit=True) == "question"         # no Stored: button
    assert choices.card_role(db, [[(BOTH, open_)]], edit=True) == "question"  # a used nonce, no saved choice


# Harness 0.27.2, point 3: answered only for the school-runs card's display button made from the saved choice.
def test_answered_needs_the_school_runs_kind_the_saved_choice_and_its_own_label(ledger):
    db = ledger.db
    shown = json.dumps({"id": "a1", "shown": "both"})
    saved = _mint(ledger, "school_runs_rule", used=True, target=shown)
    assert choices.card_role(db, [[(BOTH, saved)]], edit=True) == "question"       # nothing saved yet
    _store(ledger, "none")
    assert choices.card_role(db, [[(BOTH, saved)]], edit=True) == "question"       # another choice is saved
    _store(ledger, "both")
    assert choices.card_role(db, [[(BOTH, saved)]], edit=True) == "answered"
    assert choices.card_role(db, [[("Stored: Both", saved)]], edit=True) == "question"   # not the label _show makes
    odd = _mint(ledger, "school_runs_rule", used=True, target=json.dumps({"id": "a1", "shown": "sometimes"}))
    assert choices.card_role(db, [[(school_rule._label("sometimes"), odd)]], edit=True) == "question"


def test_an_unrelated_consumed_choice_carrying_shown_stays_a_question(ledger):
    """The negative case: any other kind, used up, its target naming "shown" and its label "Stored: ...", is a real
    choice still asking, so the card stays a row in Needs you."""
    _store(ledger, "both")
    for kind in ("calendar_change_which", "cain_question", "meaning_answer"):
        other = _mint(ledger, kind, used=True, target=json.dumps({"id": "a1", "shown": "both"}))
        assert choices.card_role(ledger.db, [[(BOTH, other)]], edit=True) == "question", kind
    bot = FakeBot()
    other = _mint(ledger, "calendar_change_which", used=True, target=json.dumps({"shown": "both"}))
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="rebutton", text="42", buttons=[[[BOTH, other]]], db=db)
    Outbox(ledger, bot, sleep=lambda s: None).flush()
    assert bot.edit_roles == ["question"]


class _BrokenDb:
    def execute(self, *a, **k):
        raise RuntimeError("disk I/O error")


@pytest.mark.parametrize("breakage", ["ledger", "tuple_rows", "odd_button", "no_import"])
def test_a_card_role_failure_still_delivers_the_card_and_the_edit_unchanged(ledger, monkeypatch, caplog, breakage):
    import sqlite3
    import harness.outbox as outbox_mod
    monkeypatch.setattr(outbox_mod, "_role_warned", False)
    bot = FakeBot()
    undo = _mint(ledger, "drive_undo")
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="card", text="Moved Swim to 4:30.", buttons=[[["Undo", undo]]], db=db)
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    real = choices.card_role
    if breakage == "ledger":
        monkeypatch.setattr(choices, "card_role", lambda db, b, **k: real(_BrokenDb(), b, **k))
    elif breakage == "tuple_rows":
        def plain(db, b, **k):
            db.row_factory = None          # a connection that hands back plain tuples
            try:
                return real(db, b, **k)
            finally:
                db.row_factory = sqlite3.Row
        monkeypatch.setattr(choices, "card_role", plain)
    elif breakage == "odd_button":
        monkeypatch.setattr(choices, "card_role", lambda db, b, **k: real(db, [[object()]], **k))
    else:
        monkeypatch.delattr(outbox_mod, "choices")
    caplog.set_level("WARNING", logger="harness.outbox")
    ob.flush()
    assert [(t, b) for _, t, b, _ in bot.sent] == [("Moved Swim to 4:30.", [[("Undo", undo)]])]
    assert bot.roles == [None]
    mid = bot.sent[-1][3]
    which = _mint(ledger, "calendar_change_which") if breakage != "no_import" else "c:x"
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="rebutton", text=str(mid), buttons=[[["Card 1", which]]], db=db)
    ob.flush()
    assert bot.edits == [(OWNER, mid, [[("Card 1", which)]])]
    assert bot.edit_roles == [None]
    assert ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE state='sent'").fetchone()[0] == 2
    warned = [r for r in caplog.records if "couldn't read what a card is" in r.getMessage()]
    assert len(warned) == 1                 # 0.27.2: one line for the post; the edit's failure says nothing more


def test_the_role_warning_is_once_per_process_until_a_lookup_works_again(ledger, monkeypatch, caplog):
    """Harness 0.27.2, point 7: the first failed lookup warns, later ones don't, a lookup that works re-arms it."""
    import harness.outbox as outbox_mod
    monkeypatch.setattr(outbox_mod, "_role_warned", False)
    real = choices.card_role
    broken = {"on": True}
    monkeypatch.setattr(choices, "card_role",
                        lambda db, b, **k: real(_BrokenDb() if broken["on"] else db, b, **k))
    caplog.set_level("WARNING", logger="harness.outbox")
    ob = Outbox(ledger, FakeBot(), sleep=lambda s: None)
    rows = [[("Undo", _mint(ledger, "drive_undo"))]]

    def warned():
        return len([r for r in caplog.records if "couldn't read what a card is" in r.getMessage()])
    for _ in range(3):
        assert ob._role(rows) is None
    assert warned() == 1
    broken["on"] = False
    assert ob._role(rows) == "receipt"           # works again: re-armed
    assert warned() == 1
    broken["on"] = True
    assert ob._role(rows, edit=True) is None
    assert ob._role(rows) is None
    assert warned() == 2
    other = Outbox(ledger, FakeBot(), sleep=lambda s: None)   # per process, not per outbox
    assert other._role(rows) is None
    assert warned() == 2


def test_the_edit_payload_without_a_role_is_what_it_was_before(ledger, monkeypatch):
    seen = []

    class Api(FakeBot):
        def edit_reply_markup(self, chat_id, message_id, buttons, **kw):
            seen.append(kw)
            super().edit_reply_markup(chat_id, message_id, buttons, **kw)
    bot = Api()
    monkeypatch.setattr(choices, "card_role", lambda *a, **k: (_ for _ in ()).throw(KeyError("kind")))
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="unbutton", text="42", db=db)
    Outbox(ledger, bot, sleep=lambda s: None).flush()
    assert seen == [{}]                       # no role key at all: the call is the one from before roles


def test_the_school_runs_card_is_answered_only_on_its_stored_edit(ledger):
    bot = FakeBot()
    _store(ledger, "both")
    saved = _mint(ledger, "school_runs_rule", used=True, target=json.dumps({"id": "a1", "shown": "both"}))
    with ledger.tx() as db:    # a retry of a post whose nonce was used up meanwhile: still a question
        ledger.enqueue(chat_id=OWNER, kind="card", text="Which school runs?", buttons=[[[BOTH, saved]]], db=db)
    ob = Outbox(ledger, bot, sleep=lambda s: None)
    ob.flush()
    assert bot.roles == ["question"]
    with ledger.tx() as db:
        ledger.enqueue(chat_id=OWNER, kind="rebutton", text=str(bot.sent[-1][3]), buttons=[[[BOTH, saved]]], db=db)
    ob.flush()
    assert bot.edit_roles == ["answered"]
