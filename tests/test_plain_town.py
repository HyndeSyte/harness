"""An event's place that is only a town and its state is found on the map, never asked about; anything it could be
two of, or that says more than the town, is asked about as before. All names and places are invented."""
import json
from datetime import timedelta
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from harness import drive
from harness.ledger import Ledger
from harness.net import HttpResponse, TransportError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import when
from test_family_gmail import g  # noqa: F401
from test_meaning_live import blocks, drives, fetch, feed_rig, go, goes, live, lv, quiet_family, vev  # noqa: F401
from test_places import drove_to, place_cards

HERE = "38.4, -78.4"                                                           # a point the rig's map has a drive to
TOWN = {"addresstype": "town", "name": "Maple Hollow", "lat": "38.4", "lon": "-78.4",
        "address": {"town": "Maple Hollow", "ISO3166-2-lvl4": "US-VA", "state": "Virginia", "country_code": "us"}}


AREA = {**TOWN, "osm_type": "relation", "lat": "38.43", "boundingbox": ["38.35", "38.45", "-78.5", "-78.3"]}


def moved(lat, **other):
    return {**TOWN, "lat": lat, **other}


def looked_up(tmp_path, text, answer, home="38.5, -78.5"):
    """What the map gives for a place, twice (the second from what's kept), and how often a town was asked for.
    The map knows nothing by that name near home. An answer of None: it can't be reached."""
    asked = []

    def request(method, url, **kw):
        if "bounded" in url:
            return HttpResponse(200, {}, b"[]")
        asked.append(parse_qs(urlsplit(url).query)["q"][0])
        if answer is None:
            raise TransportError("timeout")
        return HttpResponse(200, {}, json.dumps(answer).encode())
    d = drive.Drives(Ledger(str(tmp_path / "ledger.db")), SimpleNamespace(request=request), lambda: "",
                     home_fn=lambda: home, sleep=lambda s: None)
    found = d.find_where(text)
    d.begin()
    assert d.find_where(text) == found
    return found, len(asked)


@pytest.mark.parametrize("text", ["Maple Hollow, VA", "Maple Hollow va", "maple hollow, Virginia", "Maple Hollow, VA 24999",
                                  "Maple Hollow, VA 24999, United States", "Maple Hollow, VA, USA"])
def test_a_town_with_its_state_is_found_and_goes_out_once(tmp_path, text):
    assert looked_up(tmp_path, text, [TOWN]) == (HERE, 1)


def test_a_town_far_from_home_is_found_too(tmp_path):
    """He wrote its state, so it is that town, as a street address that far off is that address."""
    assert looked_up(tmp_path, "Maple Hollow, VA", [moved("36.7")]) == ("36.7, -78.4", 1)


@pytest.mark.parametrize("answer", [
    [], [TOWN, moved("36.7")],                                                 # none, or two in the state
    [TOWN, moved("38.41")],                                                    # two points near each other are still two
    [TOWN, {**AREA, "boundingbox": ["36.6", "36.8", "-78.5", "-78.3"]}],       # and so are a town and another's area
    [TOWN, {**AREA, "boundingbox": None}], [AREA, {**AREA, "lat": "36.7"}],
    [TOWN, moved("")],                                                         # a second one with no point
    [TOWN] + [moved("36.7", name=f"Maple Hollow {n}") for n in "abcdefghijklmnopqrstuvwxyz" * 2][:39],   # cut short
    [moved("38.4", addresstype="road")], [moved("38.4", name="Maple Hollow Heights")],
    [moved("38.4", address={"ISO3166-2-lvl4": "US-OH", "state": "Ohio"})], [moved("38.4", address=None)], ["garbled"]])
def test_no_town_or_more_than_one_it_could_be_is_asked_about(tmp_path, answer):
    assert looked_up(tmp_path, "Maple Hollow, VA", answer) == (drive.NO_ADDRESS, 1)


def test_the_same_town_given_twice_is_one(tmp_path):
    assert looked_up(tmp_path, "Maple Hollow, VA", [TOWN, TOWN])[0] == HERE


@pytest.mark.parametrize("answer", [
    [TOWN, AREA], [AREA, TOWN], [{**TOWN, "osm_type": "node"}, {**AREA, "name": "Town of Maple Hollow", "addresstype": "city"}]])
def test_a_towns_point_and_its_area_are_one_town_at_its_point(tmp_path, answer):
    assert looked_up(tmp_path, "Maple Hollow, VA", answer) == (HERE, 1)


@pytest.mark.parametrize("kind", ["locality", "neighbourhood", "quarter", "city_district", "isolated_dwelling", "railway", None])
def test_another_place_of_that_name_in_the_state_is_asked_about_whatever_its_kind(tmp_path, kind):
    """It was dropped before the count, so the one town left was taken for it, and kept."""
    twin = moved("36.7", addresstype=kind)
    for n, answer in enumerate(([TOWN, twin], [twin, TOWN], [twin], [TOWN, {**twin, "name": "Village of Maple Hollow"}])):
        (tmp_path / f"{n}").mkdir()
        assert looked_up(tmp_path / f"{n}", "Maple Hollow, VA", answer) == (drive.NO_ADDRESS, 1)


def test_a_second_town_under_its_legal_name_is_asked_about(tmp_path):
    assert looked_up(tmp_path, "Maple Hollow, VA", [TOWN, moved("36.7", name="Town of Maple Hollow")])[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("other", [
    {"addresstype": "road"}, {"addresstype": "shop"}, {"addresstype": "highway"}, {"addresstype": "yes", "category": "shop"},
    {"addresstype": "county", "name": "Maple Hollow County"}, {"addresstype": "locality", "address": {"state": "Ohio"}}])
def test_a_road_a_shop_or_another_name_or_state_is_no_second_place(tmp_path, other):
    assert looked_up(tmp_path, "Maple Hollow, VA", [TOWN, moved("36.7", **other)]) == (HERE, 1)


@pytest.mark.parametrize("text, state, asked", [
    ("Elm Park NE", "NE", 0), ("Elm Park CT", "CT", 0), ("Elm Park St", "ST", 0), ("Elm Park, NE", "NE", 1), ("Elm Park WV", "WV", 1)])
def test_two_letters_with_no_comma_are_a_state_only_when_they_can_be_nothing_else(tmp_path, text, state, asked):
    there = moved("38.4", name="Elm Park", address={"ISO3166-2-lvl4": f"US-{state}"})
    assert looked_up(tmp_path, text, [there]) == (HERE if asked else drive.NO_ADDRESS, asked)


@pytest.mark.parametrize("short, whole", [("Mt", "Mount"), ("Mt.", "Mount"), ("St.", "Saint"), ("Ft", "Fort")])
def test_a_first_word_written_short_is_the_same_town(tmp_path, short, whole):
    his, maps = f"{short} Maple", f"{whole} Maple"
    assert looked_up(tmp_path, f"{his}, VA", [moved("38.4", name=maps)]) == (HERE, 1)
    assert looked_up(tmp_path, f"{maps}, OH", [moved("38.4", name=his, address={"state": "OH"})]) == (HERE, 1)
    both = [moved("38.4", name=his, address={"state": "Ohio"}), moved("38.6", name=maps, address={"state": "Ohio"})]
    assert looked_up(tmp_path, f"{his}, Ohio", both)[0] == drive.NO_ADDRESS   # the map has two: he's asked


def test_only_the_first_word_is_read_that_way(tmp_path):
    assert looked_up(tmp_path, "Maple St, VA", [moved("38.4", name="Maple Saint")])[0] == drive.NO_ADDRESS


def test_a_place_in_a_town_is_not_the_town(tmp_path):
    assert looked_up(tmp_path, "Mill House, Maple Hollow, VA", [TOWN])[0] == drive.NO_ADDRESS


@pytest.mark.parametrize("text, home", [("Maple Hollow", "38.5, -78.5"), ("Room 4, Maple Hollow, VA", "38.5, -78.5"),
                                        ("Maple Hollow, VA", "")])
def test_words_with_no_state_or_with_a_number_or_no_home_ask_for_no_town(tmp_path, text, home):
    assert looked_up(tmp_path, text, [TOWN], home) == (drive.NO_ADDRESS, 0)


def test_a_map_that_cant_be_reached_is_asked_again_and_he_isnt(tmp_path):
    assert looked_up(tmp_path, "Maple Hollow, VA", None) == (drive.FAILED, 2)


@pytest.fixture
def map_with_a_town(drives):  # noqa: F811
    real = drives.maps.request
    drives.maps.request = lambda method, url, **kw: (
        HttpResponse(200, {}, json.dumps([TOWN]).encode())
        if "addressdetails" in url and "bounded" not in url else real(method, url, **kw))
    return drives


@pytest.mark.parametrize("place, cards", [("Maple Hollow, VA", 0), ("Mill House, Maple Hollow, VA", 1)])
def test_a_family_event_in_a_plain_town_gets_its_drives_and_no_card(map_with_a_town, place, cards):
    start = when(map_with_a_town, days=3, hour=10)
    goes(map_with_a_town, "Winter parade", start, place)
    go(map_with_a_town)
    go(map_with_a_town)
    assert len(place_cards(map_with_a_town)) == cards
    assert (blocks(map_with_a_town) == drove_to(start, HERE)) == (cards == 0)


@pytest.mark.parametrize("place, cards", [("Maple Hollow, VA", 0), ("Mill House, Maple Hollow, VA", 1)])
def test_his_own_appointment_in_a_plain_town_gets_its_drives_and_no_card(map_with_a_town, place, cards):
    feed_rig(map_with_a_town)
    quiet_family(map_with_a_town)
    start = when(map_with_a_town, days=3, hour=10)
    for _ in range(3):
        fetch(map_with_a_town, vev("market", "Craft market", start, place=place))
    assert len(place_cards(map_with_a_town)) == cards
    there = ("Busy (drive there)", start - timedelta(minutes=30), start)
    assert (there in [b[:3] for b in blocks(map_with_a_town)]) == (cards == 0)
