"""A plain town, or a street with no number, is found on the map instead of asked about, and never a wrong one:
one far from home, one of two alike, or one away from his zip is asked about. All names are invented."""
import json
import re
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from harness import drive
from harness.ledger import Ledger
from harness.net import HttpResponse
from harness.places import PlaceBook
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import when
from test_family_gmail import g  # noqa: F401
from test_meaning_live import CLINIC, blocks, drives, go, goes, live, lv  # noqa: F401
from test_places import drove_to, place_cards
from test_sync_engine import FAMILY_PATH, TOMORROW, at, classify, fam_ics, tick, w  # noqa: F401

TOWN = {"addresstype": "town", "name": "Maple Hollow", "lat": "38.4", "lon": "-78.4",  # the rig's known point
        "address": {"town": "Maple Hollow", "ISO3166-2-lvl4": "US-VA", "state": "Virginia"}}
STREET = {**TOWN, "addresstype": "road", "category": "highway", "name": "North Main Street"}
HERE, SCHOOL = "38.4, -78.4", "9 School Rd, Town, VA 24999"


ZIPS = {"24999": "38.42", "24111": "38.62"}                                    # each zip's own point; 24000 has none


def moved(row, lat, lon="-78.4", zip_=None):
    return {**row, "lat": lat, "lon": lon, "address": {**row["address"], **({"postcode": zip_} if zip_ else {})}}


def find(tmp_path, written, *answer, **how):
    """What's found for a place from home at 38.5, -78.5, and each search: held to near home or not, or a zip."""
    asked = []

    def request(method, url, **kw):
        zip_ = parse_qs(urlsplit(url).query).get("postalcode", [""])[0]
        asked.append(zip_ or "bounded" in url)
        spot = [{"addresstype": "postcode", "lat": ZIPS[zip_], "lon": "-78.4", "address": {"postcode": zip_}}] \
            if zip_ in ZIPS else []
        return HttpResponse(200, {}, json.dumps(spot if zip_ else answer).encode())
    d = drive.Drives(Ledger(str(tmp_path / "ledger.db")), SimpleNamespace(request=request), lambda: "",
                     home_fn=lambda: "38.5, -78.5", sleep=lambda s: None)
    d.find_place(written, **how)
    return d.find_place(written, **how), asked  # the second time from what's kept


@pytest.mark.parametrize("written, answer", [
    ("Maple Hollow va", TOWN), ("maple hollow, Virginia, USA", TOWN),
    ("Main St, Maple Hollow, VA", STREET), ("N. Main Street\nMaple Hollow, VA", STREET)])
def test_a_town_or_a_street_with_no_number_is_found(tmp_path, written, answer):
    assert find(tmp_path, written, answer) == (HERE, [True, False])


@pytest.mark.parametrize("written, answer", [
    ("12 Oak St, Maple Hollow, VA", TOWN), ("Rink House, Maple Hollow, VA", TOWN), ("Maple Hollow, OH", TOWN),
    ("Maple Hollow, VA", {**TOWN, "addresstype": "peak"}), ("Maple Hollow, VA", "garbled"),
    ("Maple Hollow, VA", {**TOWN, "name": "Maple Hollow Heights"}),
    ("S Main St, Maple Hollow, VA", STREET), ("Main St, Elsewhere, VA", STREET)])
def test_another_place_is_never_taken_for_it(tmp_path, written, answer):
    assert find(tmp_path, written, answer)[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("written, answers, found", [
    ("Maple Hollow, VA 24999", [moved(TOWN, "38.6", zip_="24111"), moved(TOWN, "38.4", zip_="24999")], HERE),
    ("Maple Hollow, VA 24999", [moved(TOWN, "38.6", zip_="24111")], None),
    ("Maple Hollow, VA 24999", [moved(TOWN, "38.6")], None),  # no postcode of its own proves nothing
    ("Maple Hollow, VA 24999, USA", [TOWN], HERE),  # but it's by his zip
    ("Maple Hollow, VA 24999", [moved(TOWN, "38.4", zip_="24998")], HERE),  # a town has a few zips
    ("Maple Hollow, VA 24000", [TOWN], None),  # a zip the map doesn't know
    ("Main St, Maple Hollow, VA 24999", [moved(STREET, "38.6"), STREET], HERE),
    ("Maple Hollow, VA", [TOWN] * 40, None),  # cut off: a second one may be missing
    ("Maple Hollow, VA 24999", [TOWN] * 40, HERE),
    ("Maple Hollow, VA", [{k: v for k, v in TOWN.items() if k != "address"}, {**TOWN, "address": None}, TOWN], HERE),
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "38.6")], None),
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "36.7", "-76.9")], None),  # the other one far off
    ("Main St, Maple Hollow, VA", [STREET, moved(STREET, "38.6")], None),
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "38.41")], HERE)])  # one town, on the map twice
def test_two_places_of_one_name_are_told_apart_by_the_zip_or_asked_about(tmp_path, written, answers, found):
    assert find(tmp_path, written, *answers)[0] == (found or drive.NO_ADDRESS)


def test_two_zips_of_one_town_name_are_two_answers(tmp_path):
    both = [moved(TOWN, "38.6", zip_="24111"), moved(TOWN, "38.4", zip_="24999")]
    assert find(tmp_path, "Maple Hollow, VA 24999", *both)[0] == HERE
    assert find(tmp_path, "Maple Hollow, VA 24111", *both) == ("38.6, -78.4", [True, False, "24111"])


def test_a_town_far_from_home_is_asked_about(tmp_path):
    assert find(tmp_path, "Maple Hollow, VA", moved(TOWN, "36.7", "-76.9"))[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("place, spot, cards", [
    ("Maple Hollow va", HERE, 0), (CLINIC, CLINIC, 0), ("Rink House, Maple Hollow, VA", None, 1)])
def test_a_town_gets_drives_and_no_card(drives, place, spot, cards):  # noqa: F811
    real = drives.maps.request
    drives.maps.request = lambda method, url, **kw: (
        HttpResponse(200, {}, json.dumps([TOWN]).encode())
        if "addressdetails" in url and "bounded" not in url else real(method, url, **kw))
    start = when(drives, days=3, hour=10)
    goes(drives, "Winter parade", start, place)
    go(drives)
    go(drives)
    assert len(place_cards(drives)) == cards
    assert spot is None or blocks(drives) == drove_to(start, spot)


@pytest.mark.parametrize("all_day", [False, True])
def test_a_school_day_at_only_a_town_still_runs_to_the_school(w, monkeypatch, all_day):  # noqa: F811
    """What he goes to in that town is a drive to the town; the school runs are to the school. An all-day
    event has no run at all."""
    asked = set()
    classify(w, monkeypatch, {"School trip": "school", "Fair": "attend"})
    w.e.home_fn, w.e.school_fn = lambda: "1 Home Rd, Town, VA 24999", lambda: SCHOOL
    w.e.places = PlaceBook(w.ledger, tz="America/Chicago")
    w.e.drives = SimpleNamespace(
        begin=lambda: None, between=lambda a, b: asked.add((a, b)) or 20.0,
        find_place=lambda text, area=True: HERE if area else drive.NO_ADDRESS)
    for n, title in enumerate(("School trip", "Fair")):
        start = at(TOMORROW, 9) + timedelta(days=n)
        ics = fam_ics(f"e{n}", title, start, start + timedelta(hours=5)).replace(
            "END:VEVENT", "LOCATION:Maple Hollow\\, VA\r\nEND:VEVENT")
        if all_day:
            ics = re.sub(r"DT(START|END):(\d{8})T\d+Z",
                         lambda m: f"DT{m[1]};VALUE=DATE:{int(m[2]) + (m[1] == 'END')}", ics)
        w.ic.seed(f"{FAMILY_PATH}e{n}.ics", ics)
    tick(w)
    assert len(w.e.store.source("family")) == 2
    if all_day:
        assert asked == set()
        return
    assert {(drive.HOME, SCHOOL), (SCHOOL, drive.HOME), (drive.HOME, HERE), (HERE, drive.HOME)} == asked
