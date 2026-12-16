"""USDA farm program bulk mail (the GovDelivery list) is a built-in skipped kind: any subject from that
sender is skipped, a person at a USDA office is not, and the Amazon kind is unchanged."""
import pytest

from harness.mail_dates import skip_kinds, skipped_kind
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_mail_dates import msg, read
from test_mail_skip import AMAZON, RETURN_SUBJECT, SAVE, rig_skip, rows

USDA = "USDA Farm Service Agency <usdafarmers@public.govdelivery.com>"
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
    assert [k["name"] for k in kinds] == ["Amazon delivery management", KIND]
    for subject in SUBJECTS + ["", "Anything at all"]:
        assert skipped_kind(USDA, subject, kinds) == KIND, subject
    assert skipped_kind("usdafarmers@public.govdelivery.com", SUBJECTS[0], kinds) == KIND   # bare address
    assert skipped_kind(COUNTY, SUBJECTS[0], kinds) == ""                  # a person at a county office
    assert skipped_kind("FSA <someone@usda.gov>", "ARC/PLC enrollment deadline", kinds) == ""
    assert skipped_kind("Other list <news@public.govdelivery.com>", SUBJECTS[2], kinds) == ""


def test_the_amazon_kind_is_unchanged():
    kinds = skip_kinds(None)
    assert skipped_kind(AMAZON, SAVE, kinds) == "Amazon delivery management"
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
