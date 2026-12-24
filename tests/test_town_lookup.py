"""A plain town, or a street with no number, is found on the map instead of asked about, and never a wrong one:
one far from home, one of two alike, or one away from his zip is asked about. All names are invented."""
import json
import re
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from harness import drive, sync_plan
from harness.ledger import Ledger
from harness.net import HttpResponse, TransportError
from harness.places import PlaceBook
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import when
from test_family_gmail import g  # noqa: F401
from test_meaning_live import CLINIC, blocks, drives, go, goes, live, lv  # noqa: F401
from test_places import drove_to, place_cards
from test_sync_engine import FAMILY_PATH, TOMORROW, at, classify, fam_ics, tick, w  # noqa: F401

TOWN = {"addresstype": "town", "name": "Maple Hollow", "lat": "38.4", "lon": "-78.4", "osm_type": "relation", "osm_id": 7,
        "address": {"town": "Maple Hollow", "ISO3166-2-lvl4": "US-VA", "state": "Virginia"}}  # the rig's known point
STREET = {**TOWN, "addresstype": "road", "category": "highway", "name": "North Main Street"}
NEXT_TOWN = {**STREET, "address": {**TOWN["address"], "town": "Birch Falls"}}  # the same street, past the town line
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
    ("12 Oak St, Maple Hollow, VA", TOWN), ("Mill House, Maple Hollow, VA", TOWN), ("Maple Hollow, OH", TOWN),
    ("Maple Hollow, VA", {**TOWN, "addresstype": "peak"}), ("Maple Hollow, VA", "garbled"),
    ("Maple Hollow, VA", {**TOWN, "name": "Maple Hollow Heights"}),
    ("Main St, Maple Hollow, VA", {**STREET, "addresstype": "highway"}),  # a bus stop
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
    ("Maple Hollow, VA", [{k: v for k, v in TOWN.items() if k != "address"}, {**TOWN, "address": None}, TOWN], HERE),
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "38.6")], None),
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "36.7", "-76.9")], None),  # the other one far off
    ("Main St, Maple Hollow, VA", [STREET, moved(STREET, "38.6")], None),
    ("Main St, Maple Hollow, VA", [STREET, STREET, NEXT_TOWN], None),
    ("Main St, Maple Hollow, VA", [STREET, {**NEXT_TOWN, "name": "Mill Lane"}], HERE),
    ("Maple Hollow, VA", [TOWN, {**NEXT_TOWN, "name": "Maple Hollow"}], HERE),  # a street named as the town is
    ("Maple Hollow, VA", [TOWN, moved(TOWN, "38.41")], HERE),  # one town, on the map twice
    ("Main St, Maple Hollow, VA", [STREET, {**moved(STREET, "38.41"), "osm_id": 8}], HERE)])  # one street, two pieces
def test_two_places_of_one_name_are_told_apart_by_the_zip_or_asked_about(tmp_path, written, answers, found):
    assert find(tmp_path, written, *answers)[0] == (found or drive.NO_ADDRESS)


@pytest.mark.parametrize("written, answers", [
    ("Main St, Maple Hollow, VA 24999", [STREET, moved(NEXT_TOWN, "38.6")]),  # his zip is by the piece filed wrong
    ("Main St, Maple Hollow, VA 24999", [moved(STREET, "38.42", zip_="24999"), NEXT_TOWN]),
    ("Maple Hollow, VA 24999", [TOWN] * 40),                                     # cut off, his zip or not
    ("Maple Hollow, VA 24999", [moved(TOWN, "38.42", zip_="24999")] + [moved(TOWN, "36.7", "-76.9")] * 39)])
def test_a_zip_never_gets_past_a_street_in_two_towns_or_a_cut_off_list(tmp_path, written, answers):
    assert find(tmp_path, written, *answers) == (drive.NO_ADDRESS, [True, False])  # and his zip isn't looked up


SOUTH = {**moved(STREET, "38.41"), "name": "South Main Street", "osm_id": 8}


@pytest.mark.parametrize("written, answers", [
    ("Main St, Maple Hollow, VA", [STREET, SOUTH]),  # North Main and South Main: two streets
    ("Main St, Maple Hollow, VA 24999", [STREET, SOUTH]),
    ("Maple Hollow, VA", [TOWN, {**moved(TOWN, "38.427"), "osm_id": 8}]),  # two of that name 3 km apart
    ("Maple Hollow, VA", [TOWN, {**moved(TOWN, "38.4"), "osm_type": "node"}]),
    ("Maple Hollow, VA", [{**TOWN, "osm_id": None}, {**TOWN, "osm_id": None}])])  # no id: never the same
def test_two_places_are_never_one_for_being_near(tmp_path, written, answers):
    assert find(tmp_path, written, *answers)[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("address, found", [
    ({"town": "Maple Hollow", "state": "Virginia", "country_code": "us"}, HERE),
    ({"town": "Maple Hollow", "state": "Virginia"}, None), ({"town": "Maple Hollow", "ISO3166-2-lvl4": None}, None),
    ({"town": "Maple Hollow", "state": "Virginia", "country_code": "ca"}, None)])
def test_a_result_with_no_state_code_is_read_by_its_state_in_the_us(tmp_path, address, found):
    assert find(tmp_path, "Maple Hollow, Virginia", {**TOWN, "address": address})[0] == (found or drive.NO_ADDRESS)


def test_two_zips_of_one_town_name_are_two_answers(tmp_path):
    both = [moved(TOWN, "38.6", zip_="24111"), moved(TOWN, "38.4", zip_="24999")]
    assert find(tmp_path, "Maple Hollow, VA 24999", *both)[0] == HERE
    assert find(tmp_path, "Maple Hollow, VA 24111", *both) == ("38.6, -78.4", [True, False, "24111"])


def test_a_town_far_from_home_is_asked_about(tmp_path):
    assert find(tmp_path, "Maple Hollow, VA", moved(TOWN, "36.7", "-76.9"))[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("place, spot, cards", [
    ("Maple Hollow va", HERE, 0), (CLINIC, CLINIC, 0), ("Mill House, Maple Hollow, VA", None, 1)])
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


class Map:
    """The map as the App asks it: each kind of search answers its list, or "down"."""

    def __init__(self):
        self.named, self.area = [], [TOWN, STREET]

    def request(self, method, url, **kw):
        got = self.named if "bounded" in url else self.area
        if got == "down":
            raise TransportError("timeout")
        return HttpResponse(200, {}, json.dumps(got).encode())


@pytest.fixture
def school(w, monkeypatch):  # noqa: F811
    """plan(): one pass over "School trip" (school runs) and "Fair" (he goes), both at `place`. It gives the
    place the planner was given for the trip, and everywhere drives were worked out to."""
    classify(w, monkeypatch, {"School trip": "school", "Fair": "attend"})
    seen, real = [], sync_plan.plan
    monkeypatch.setattr(sync_plan, "plan", lambda world, **kw: seen.append(world) or real(world, **kw))

    def set_up(place, all_day=False, address=SCHOOL, titles=("School trip", "Fair")):
        for n, title in enumerate(titles):
            start = at(TOMORROW, 9) + timedelta(days=n)
            ics = fam_ics(f"e{n}", title, start, start + timedelta(hours=5)).replace(
                "END:VEVENT", "LOCATION:" + place.replace(",", "\\,") + "\r\nEND:VEVENT")
            if all_day:
                ics = re.sub(r"DT(START|END):(\d{8})T\d+Z",
                             lambda m: f"DT{m[1]};VALUE=DATE:{int(m[2]) + (m[1] == 'END')}", ics)
            w.ic.seed(f"{FAMILY_PATH}e{n}.ics", ics)
        tick(w)
        assert len(w.e.store.source("family")) == len(titles)
        w.map = Map()
        w.e.home_fn, w.e.school_fn = lambda: "38.5, -78.5", lambda: address
        w.e.places = PlaceBook(w.ledger, tz="America/Chicago")
        w.e.drives = drive.Drives(w.ledger, w.map, w.e.school_fn, home_fn=w.e.home_fn, sleep=lambda s: None)
        w.to = set()
        w.e.drives.between = lambda a, b: w.to.add(b) or 20.0

    def plan():
        w.to.clear()
        w.issues = w.e.plan_now(w.clock())[0].issues
        return next(s.location for s in seen[-1].family if s.title == "School trip"), w.to - {drive.HOME}
    w.set_up, w.plan = set_up, plan
    return w


MUSEUM = "Fossil Museum, Maple Hollow, VA"


@pytest.mark.parametrize("place", ["Maple Hollow, VA", "Main St, Maple Hollow, VA"])
def test_a_school_day_at_only_a_town_or_a_street_still_runs_to_the_school(school, place):
    """What he goes to there is a drive to the town; the school runs are to the school. Each pass alike."""
    school.set_up(place)
    assert [school.plan(), school.plan()] == [("", {SCHOOL, HERE})] * 2


@pytest.mark.parametrize("area", [[STREET, {**moved(STREET, "38.41"), "osm_id": 8}], [TOWN, moved(TOWN, "38.41")]])
def test_a_school_event_keeps_its_place_when_the_map_gave_more_than_one_match(school, area):
    """Found, from a few results taken as one place, but that's no plain match: the place stays on it."""
    place = "Main St, Maple Hollow, VA" if area[0] is STREET else "Maple Hollow, VA"
    school.set_up(place, titles=("School trip",))
    school.map.area = area
    assert school.e.drives.find_place(place) == HERE
    assert [school.plan()[0], school.plan()[0]] == [place] * 2


def test_a_town_point_kept_by_the_older_version_is_never_read_as_one_match(school, monkeypatch):
    """The older version kept a point from a few matches with no "+": it's looked up again, not believed."""
    school.set_up("Maple Hollow, VA", titles=("School trip",))
    with monkeypatch.context() as m:
        m.setattr(drive, "AREA_KEY", "drive_area:")                            # kept the old way, unmarked
        assert school.plan()[0] == ""
    school.map.area = [TOWN, moved(TOWN, "38.41")]                             # the map now gives two
    assert [school.plan()[0], school.plan()[0]] == ["Maple Hollow, VA"] * 2


def test_a_school_trip_to_a_place_the_map_doesnt_know_keeps_its_place(school):
    school.set_up(MUSEUM)
    assert [school.plan()[0], school.plan()[0]] == [MUSEUM] * 2
    assert HERE not in school.to


@pytest.mark.parametrize("place, then", [("Maple Hollow, VA", ""), ("Main St, Maple Hollow, VA", ""), (MUSEUM, MUSEUM)])
@pytest.mark.parametrize("trouble", ["no answer", "no answer on the town", "budget", "budget on the town"])
def test_a_lookup_that_failed_for_now_is_never_kept_as_only_a_town(school, monkeypatch, trouble, place, then):
    school.set_up(place, titles=("School trip",))
    with monkeypatch.context() as m:
        if trouble.startswith("budget"):
            m.setattr(drive, "MAX_REQUESTS_PER_READ", 1 if "town" in trouble else 0)
        else:
            setattr(school.map, "area" if "town" in trouble else "named", "down")
        assert school.plan() == (place, {SCHOOL})                              # as an unknown place goes today
    school.map.named, school.map.area = [], [TOWN, STREET]
    assert [school.plan(), school.plan()] == [(then, {SCHOOL})] * 2


@pytest.mark.parametrize("place", ["Maple Hollow, VA", MUSEUM])
def test_with_no_school_address_he_reads_the_same_words_as_for_any_unknown_place(school, place):
    school.set_up(place, address="", titles=("School trip",))
    for _ in range(2):
        assert school.plan()[1] == set()
        assert any("the place isn't known yet" in i.detail for i in school.issues.values())


def test_an_all_day_school_event_has_no_run(school):
    school.set_up("Maple Hollow, VA", all_day=True)
    assert school.plan()[1] == set()
