"""USDA farm program bulk mail (the GovDelivery list) is a built-in skipped kind: any subject from that
sender is skipped, a person at a USDA office is not, and the Amazon kind is unchanged. 0.28.8: the sender is
one whole address matched exactly (parsed, never a substring), and "any subject" is said outright."""
import json

import pytest

from harness.mail_dates import SKIP_FILE, SKIP_KINDS, skip_file_check, skip_kinds, skipped_kind
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_mail_dates import msg, read
from test_mail_skip import AMAZON, AMAZON_KIND, BUILT_IN, RETURN_SUBJECT, SAVE, rig_skip, rows

LIST = "usdafarmers@public.govdelivery.com"
USDA = f"USDA Farm Service Agency <{LIST}>"
KIND = "USDA farm program mail"
SUBJECTS = [
    "Urgent Reminder: FSA Safety Net Enrollment Closes Dec. 18",
    "USDA Reminds Producers of Fast-Approaching December Deadlines to Enroll in Crop and Dairy Safety Net Programs",
    "November 2026 Virginia Newsletter Articles and Updates",
]
COUNTY = "Pat Example <pat.example@usda.gov>"
DUE = [{"what": "Due: FSA ARC/PLC enrollment deadline", "date": "2026-12-18", "kind": "deadline"}]


def test_usda_farm_program_mail_is_a_built_in_kind():
    kinds = skip_kinds(None)
    assert [k["name"] for k in kinds] == BUILT_IN and KIND in BUILT_IN
    for subject in SUBJECTS + ["", "Anything at all"]:
        assert skipped_kind(USDA, subject, kinds) == KIND, subject
    assert skipped_kind(LIST, SUBJECTS[0], kinds) == KIND                  # bare address
    assert skipped_kind(COUNTY, SUBJECTS[0], kinds) == ""                  # a person at a county office
    assert skipped_kind("FSA <someone@usda.gov>", "ARC/PLC enrollment deadline", kinds) == ""
    assert skipped_kind("Other list <news@public.govdelivery.com>", SUBJECTS[2], kinds) == ""


@pytest.mark.parametrize("sender", [
    f"Farm news <xyz{LIST}>",                                   # a longer local part on the same host
    f"xyz{LIST}",
    f"Farm news <{LIST}.example>",                              # a longer domain
    f"Farm news <{LIST}.mail.example>",
    f'"{LIST}" <someone@elsewhere.example>',                    # the address only in the display name
    f"{LIST} <someone@elsewhere.example>",
    f"Reply to {LIST} (via a forwarder) <forwarder@elsewhere.example>",
    "",
])
def test_only_the_exact_parsed_address_is_the_list(sender):
    kinds = skip_kinds(None)
    for subject in SUBJECTS + [""]:
        assert skipped_kind(sender, subject, kinds) == "", (sender, subject)


@pytest.mark.parametrize("sender", [
    LIST, f"<{LIST}>", USDA, f'"USDA, Farm Service Agency" <{LIST}>', f"usda <{LIST.upper()}>", f"  {LIST}  ",
])
def test_the_exact_address_matches_however_it_is_written(sender):
    assert skipped_kind(sender, "Anything at all", skip_kinds(None)) == KIND


def test_any_subject_is_said_outright_and_no_built_in_kind_leans_on_an_empty_word():
    usda = next(k for k in SKIP_KINDS if k["name"] == KIND)
    assert usda["any_subject"] is True and usda["address"] == [LIST]
    assert "subject" not in usda and "from" not in usda
    for k in SKIP_KINDS:                                        # no word that would match every string
        for field in ("from", "subject", "unless", "marker", "address"):
            assert all(isinstance(w, str) and w.strip() for w in k.get(field) or ()), (k["name"], field)
        assert k.get("any_subject") is True or k.get("subject"), k["name"]      # any-subject only when marked
        assert k.get("address") or k.get("from"), k["name"]
    # Only True marks it: a kind with no subject words and no mark matches nothing, and neither does a truthy
    # value that isn't True.
    for mark in ({}, {"any_subject": False}, {"any_subject": "yes"}, {"subject": []}):
        assert skipped_kind(USDA, "Anything", [{"name": "x", "address": [LIST], **mark}]) == "", mark
    # A kind with whole addresses and subject words still needs the subject.
    kind = [{"name": "x", "address": [LIST], "subject": ["newsletter"]}]
    assert skipped_kind(USDA, SUBJECTS[2], kind) == "x" and skipped_kind(USDA, SUBJECTS[0], kind) == ""


def test_the_skip_file_keeps_its_own_rules(tmp_path):
    """The two new fields are for built-in kinds: the file still refuses a field it doesn't know and an empty
    word, and its "from" words are still matched anywhere in the sender."""
    good = {"name": "Pet shop points", "from": ["pawsclub.example"], "subject": ["points statement"]}
    for bad, why in ((dict(good, address=["news@pawsclub.example"]), "doesn't know (address)"),
                     (dict(good, any_subject=True), "doesn't know (any_subject)"),
                     (dict(good, subject=[""]), "shorter than 3")):
        (tmp_path / SKIP_FILE).write_text(json.dumps({"skip": [bad]}))
        kinds, problem = skip_file_check(str(tmp_path))
        assert [k["name"] for k in kinds] == BUILT_IN and why in problem, bad
    (tmp_path / SKIP_FILE).write_text(json.dumps({"skip": [good]}))
    kinds = skip_kinds(str(tmp_path))
    assert skipped_kind("Paws Club <news@mail.pawsclub.example>", "Your points statement", kinds) == "Pet shop points"
    assert skipped_kind(USDA, "Your points statement", kinds) == KIND


def test_the_amazon_kind_is_unchanged():
    kinds = skip_kinds(None)
    assert skipped_kind(AMAZON, SAVE, kinds) == AMAZON_KIND
    assert skipped_kind(AMAZON, RETURN_SUBJECT, kinds) == ""
    assert skipped_kind(AMAZON, "Your order of PC parts has shipped", kinds) == ""
    assert skipped_kind(USDA, SAVE, kinds) == KIND                         # matched by its own kind, not Amazon's


@pytest.mark.parametrize("subject", SUBJECTS)
def test_each_usda_mail_is_skipped_before_the_engine(g, tmp_path, subject):
    rig_skip(g, tmp_path, [msg(1, subject, "Enrollment closes Dec. 18.", sender=USDA)], {subject: DUE})
    read(g)
    assert g.engine.asked == [] and g.box.texts_read == []                 # never sent, its text never read
    assert rows(g) == []                                                   # no card
    assert g.google.live() == {}                                           # no calendar entry
    got = g.md.skipped_status()                                            # logged as skipped
    assert got["count"] == 1
    assert got["recent"] == [{"sender": USDA, "subject": subject[:100], "rule": KIND}]
    assert "FSA" not in g.md.digest_line()


def test_a_person_at_a_usda_office_still_goes_through(g, tmp_path):
    subject = "Your ARC/PLC enrollment appointment"
    rig_skip(g, tmp_path, [msg(1, subject, "See you Dec. 18.", sender=COUNTY)], {subject: DUE})
    read(g)
    assert g.engine.asked == [subject]
    assert [r["what"] for r in rows(g)] == ["Due: FSA ARC/PLC enrollment deadline"]
    assert not g.md.skipped_status().get("count")
