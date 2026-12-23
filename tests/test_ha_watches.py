"""The Home Assistant notices (home-assistant/watches/): line, Apps, disk, backups.

The text checks run anywhere. The rest runs the very files in Home Assistant's own engine, on
a made-up clock that jumps from timer to timer, with made-up states and a fake phone. They
need Home Assistant, which CI does not install (it wants a newer Python), so CI skips them:

    pip install homeassistant freezegun        # Python 3.14, in a throwaway folder
    python -m pytest tests/test_ha_watches.py

Last run on 2026.12.2. On Windows that install does not finish: add --no-deps and then the few
packages the imports ask for.

WATCHES_DIR runs the same tests on another copy of the files, such as the one with the
house's own names (a names.json there maps the names used here to those).
"""

import asyncio
import json
import os
import random
import re
import selectors
import shutil
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "home-assistant" / "watches"
DIR = Path(os.environ.get("WATCHES_DIR") or HERE)
NAMES = json.loads((DIR / "names.json").read_text("utf-8")) if (DIR / "names.json").exists() else {}


class Blueprint(yaml.SafeLoader):
    pass


Blueprint.add_constructor("!input", lambda loader, node: f"!input {node.value}")


def load(name, folder=DIR):
    path = next(p for p in (folder / f"{name}.yaml", folder / f"{name}.json") if p.exists())
    return yaml.load(path.read_text("utf-8"), Blueprint)


def n(generic):
    return NAMES.get(generic, generic)


PHONE = n("notify.owner_phone")
A, B = n("sensor.line_check_a_packet_loss"), n("sensor.line_check_b_packet_loss")
A_UP, B_UP = n("binary_sensor.line_check_a_answers"), n("binary_sensor.line_check_b_answers")
DISK, GOOD = n("sensor.disk_use_percent"), n("sensor.last_good_backup")
CAIN, HARNESS, KEEPER = APPS = [n(f"binary_sensor.app_{i}_running") for i in ("one", "two", "three")]
TOLD = [x["use_blueprint"]["input"]["told"] for x in load("notices")]


def walk(x):
    if isinstance(x, dict):
        yield x
        x = list(x.values())
    if isinstance(x, list):
        for v in x:
            yield from walk(v)


def test_it_only_tells_and_only_his_phone():
    """The one push, its own helper, and the disk. No other action, and none in a notice."""
    steps = [s for s in walk(load("notice")["actions"]) if "action" in s]
    assert {s["action"] for s in steps} == {
        "notify.send_message", "input_select.select_option", "homeassistant.save_persistent_states"}
    for s in steps:
        assert "continue_on_error" not in s
        if s["action"] != "homeassistant.save_persistent_states":
            own = "phone" if s["action"] == "notify.send_message" else "told"
            assert s["target"] == {"entity_id": f"!input {own}"}
    for x in load("notices"):
        assert set(x) == {"alias", "use_blueprint"} and x["use_blueprint"]["input"]["phone"] == PHONE
        assert not [s for s in walk(x) if "action" in s or "service" in s]


def test_every_notice_has_a_helper_of_its_own_that_is_watched():
    assert len(set(TOLD)) == len(TOLD) == 7
    *others, blind = load("helpers")
    watched = set(re.findall(r"'(\w+\.\w+)'", blind["state"]))
    assert set(TOLD) - watched == {"input_select.told_blind"}
    text = json.dumps([x["use_blueprint"]["input"] for x in load("notices")] + [load("notice"), others])
    read = set(re.findall(r"\b(?:sensor|binary_sensor)\.\w+", text))
    assert read - watched == {"binary_sensor.a_watch_is_blind"}


def made_up_names():
    """The names here that stand for the house's own: all but the helpers helpers.yaml makes."""
    text = "".join((HERE / f"{f}.yaml").read_text("utf-8") for f in ("notices", "helpers"))
    return {x for x in re.findall(r"\b(?:sensor|binary_sensor|notify)\.\w+", text)
            if not re.search("line_is|disk_has_room|backup_is_late|watch_is_blind", x)}


def name_faults(folder):
    """What keeps the copy in folder from being a live one with the house's own names."""
    made_up, names = made_up_names(), folder / "names.json"
    if not names.exists():
        return [] if folder.resolve() == HERE.resolve() else ["no names.json"]
    mapped = json.loads(names.read_text("utf-8"))
    live = json.dumps([load("notices", folder), load("helpers", folder)])
    return ([f"not in names.json: {x}" for x in sorted(made_up - set(mapped))]
            + [f"not a name here: {x}" for x in sorted(set(mapped) - made_up)]
            + [f"left as it is: {x}" for x in sorted(made_up) if re.search(re.escape(x) + r"\b", live)]
            + ([] if load("notice", folder) == load("notice", HERE) else ["notice.yaml differs"]))


def test_a_live_copy_has_the_houses_own_names():
    """Made-up names in a live copy would silence a notice without a sound."""
    assert len(made_up_names()) == 10
    assert name_faults(DIR) == []


def live_copy(folder, keep=(), names=True):
    """A copy with every made-up name put in the house's own, but those in keep."""
    folder.mkdir()
    mapped = {x: x.replace(".", ".house_") for x in made_up_names()}
    for f in ("notice", "notices", "helpers"):
        text = (HERE / f"{f}.yaml").read_text("utf-8")
        for old, new in mapped.items():
            if old not in keep:
                text = re.sub(re.escape(old) + r"\b", new, text)
        (folder / f"{f}.yaml").write_text(text, "utf-8")
    if names:
        (folder / "names.json").write_text(json.dumps({x: y for x, y in mapped.items() if x not in keep}))
    return folder


def test_the_name_check_covers_the_ping_sensors(tmp_path):
    assert name_faults(live_copy(tmp_path / "all")) == []
    for ping in [f"sensor.line_check_{x}_packet_loss" for x in "ab"] + [
            f"binary_sensor.line_check_{x}_answers" for x in "ab"]:
        faults = name_faults(live_copy(tmp_path / ping, keep=[ping]))
        assert faults == [f"not in names.json: {ping}", f"left as it is: {ping}"]


def test_a_copy_elsewhere_with_no_names_json_fails(tmp_path):
    assert name_faults(live_copy(tmp_path / "copy", names=False)) == ["no names.json"]


# -- the engine ------------------------------------------------------------------------------

try:
    import freezegun

    _early = freezegun.freeze_time("2026-12-14 12:00:00")
    _early.start()  # before Home Assistant is imported, which keeps its own hold on the clock
    try:
        from homeassistant import config_entries, core, loader
        from homeassistant.exceptions import HomeAssistantError
        from homeassistant.helpers import (
            area_registry, category_registry, condition, device_registry, entity, entity_registry,
            floor_registry, frame, issue_registry, label_registry, restore_state, template,
            translation, trigger,
        )
        from homeassistant.setup import async_setup_component
        from homeassistant.util import dt as dt_util
    finally:
        _early.stop()
    WHY = ""
except ImportError as e:
    WHY = f"needs Home Assistant and freezegun ({e.name})"
engine = pytest.mark.skipif(bool(WHY), reason=WHY or "-")

ZONE = ZoneInfo("America/New_York")


class Jump(selectors.SelectSelector):
    """A selector that moves the clock on instead of waiting."""

    clock = None

    def select(self, timeout=None):
        ready = super().select(0 if self.clock else timeout)
        if self.clock and not ready:  # a hair past it, and never standing still, as in life
            self.clock.tick(timedelta(seconds=(timeout or 0) + 0.0001))
        return ready


class House:
    """A Home Assistant with the notices in it and a fake phone."""

    def __init__(self, selector):
        self.selector, self.hass = selector, None
        self.told, self.tries, self.answers, self.push_takes = [], [], [], 0
        self.apps, self.lost, self.polls = {}, False, None

    def now(self):
        return dt_util.now()

    async def wait(self, minutes):
        await asyncio.sleep(minutes * 60)

    async def until(self, day_time):
        """Lets time pass to "DD HH:MM" of December 2026."""
        day, clock = day_time.split()
        h, m = clock.split(":")
        end = datetime(2026, 12, int(day), int(h), int(m), 1, tzinfo=ZONE)
        await asyncio.sleep((end - self.now()).total_seconds())

    def set(self, entity_id, state, attrs=None):
        self.hass.states.async_set(entity_id, str(state), attrs)

    def gone(self, entity_id):
        self.hass.states.async_remove(entity_id)

    def loss(self, a, b):
        for loss, up, value in ((A, A_UP, a), (B, B_UP, b)):
            self.set(loss, value)
            self.set(up, value if isinstance(value, str) else "on" if value < 100 else "off")

    def no_way_out(self, loss):
        """The router is off: nothing answers, but the loss is not read as 100."""
        self.loss(loss, loss)
        self.set(A_UP, "off")
        self.set(B_UP, "off")

    async def lossy(self, minutes, share, rng):
        """5 packets to each address every 30 seconds, each lost with the given chance."""
        for _ in range(minutes * 2):
            self.loss(*(sum(rng.random() < share for _ in range(5)) * 20.0 for _ in "ab"))
            await self.wait(0.5)

    def good(self, when):
        """The last good backup, as the backup sensor writes it."""
        self.set(GOOD, when.astimezone(ZoneInfo("UTC")).isoformat("T", "seconds"))

    def app(self, app, state):
        """An App starts or stops. The Supervisor sends that at once, unless its message is lost."""
        self.apps[app] = state
        if not self.lost:
            self.set(app, state)

    def only_polled(self, first):
        """From now on every such message is lost, and only the reading Home Assistant fetches
        every 15 minutes is left (hassio/const.py), the first one after so many minutes."""

        async def poll():
            await self.wait(first)
            while True:
                for app, state in self.apps.items():
                    self.set(app, state)
                await self.wait(15)

        self.lost, self.polls = True, asyncio.ensure_future(poll())

    async def power_cut(self, minutes):
        """Home Assistant starts again on what it had on disk. For a while it knows nothing."""
        jumping, self.selector.clock = self.selector.clock, None
        states = {s.entity_id: (s.state, s.attributes) for s in self.hass.states.async_all()}
        await self.hass.async_block_till_done()  # files written long before, by this clock
        disk = Path(self.hass.config.config_dir) / ".storage" / "core.restore_state"
        kept = disk.read_bytes() if disk.exists() else None
        await self.hass.async_stop(force=True)
        disk.unlink(missing_ok=True)  # a clean goodbye would have written it; a power cut does not
        if kept:
            disk.write_bytes(kept)
        fresh = [A, B, A_UP, B_UP, DISK, GOOD, PHONE, *APPS]
        await make(self, self.hass.config.config_dir, {e: ("unavailable", {}) for e in fresh})
        self.selector.clock = jumping
        await self.wait(minutes)
        for e in fresh:
            self.set(e, *states[e])


async def make(house, tmp, states):
    hass = core.HomeAssistant(str(tmp))
    hass.config.config_dir = str(tmp)
    hass.config.time_zone = "America/New_York"
    dt_util.set_default_time_zone(ZONE)
    # The same base Home Assistant's own start-up loads (bootstrap.py), without its web parts.
    for part in (loader, entity, frame, template, translation, device_registry):
        part.async_setup(hass)
    hass.config_entries = config_entries.ConfigEntries(hass, {})
    await hass.config_entries.async_initialize()
    for part in (area_registry, category_registry, device_registry, entity_registry, floor_registry,
                 issue_registry, label_registry, restore_state):
        await part.async_load(hass)
    await condition.async_setup(hass)
    await trigger.async_setup(hass)
    house.hass = hass

    async def send(call):
        if house.hass is not hass:  # a house that lost its power keeps its timers here, but no hands
            return
        assert call.data["entity_id"] in (PHONE, [PHONE])
        house.tries.append(house.now())
        phone = hass.states.get(PHONE)
        if not phone or phone.state == "unavailable":
            return  # Home Assistant drops it with no error
        await house.wait(house.push_takes)
        answer = house.answers.pop(0) if house.answers else "ok"
        if answer != "failed":
            house.told.append((house.now(), call.data["message"].strip()))
        if answer != "ok":
            raise HomeAssistantError(f"push service: {answer}")

    async def save(call):
        if house.hass is hass:
            jumping, house.selector.clock = house.selector.clock, None  # a real thread writes it
            await restore_state.RestoreStateData.async_save_persistent_states(hass)
            house.selector.clock = jumping

    hass.services.async_register("homeassistant", "save_persistent_states", save)
    hass.services.async_register("notify", "send_message", send)
    hass.set_state(core.CoreState.running)
    for entity_id, state in states.items():
        house.set(entity_id, *state)
    own = {t.split(".")[1]: {"options": ["clear", "telling", "told", "ending"]} for t in TOLD}
    assert await async_setup_component(hass, "input_select", {"input_select": own})
    sensors = [{k: v for k, v in x.items() if k != "additional_options"} | x.get("additional_options", {})
               for x in load("helpers")]
    assert await async_setup_component(hass, "template", {"template": [{"binary_sensor": sensors}]})
    folder = Path(tmp) / "blueprints" / "automation" / "HyndeSyte"
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(DIR / "notice.yaml", folder)
    cfg = json.dumps(load("notices"))
    if sys.platform == "win32":  # Windows spells "no leading zero" another way
        cfg = re.sub(r"%-(?=[A-Za-z])", "%#", cfg)
    cfg = [x | {"id": str(i)} for i, x in enumerate(json.loads(cfg))]
    assert await async_setup_component(hass, "automation", {"automation": cfg})
    loaded = [s.state for s in hass.states.async_all("automation")]
    assert loaded == ["on"] * 7, "Home Assistant refused a file"
    await hass.async_block_till_done()


@pytest.fixture
def play(tmp_path, caplog):
    """play(start, story): runs the story in a new house whose clock starts there."""

    def run(start, story):
        at = datetime.strptime("2026-12-" + start, "%Y-%m-%d %H:%M").replace(tzinfo=ZONE)
        selector = Jump()
        loop = asyncio.SelectorEventLoop(selector)

        async def main(clock):
            house = House(selector)
            # A quiet house: every reading in, a good backup overnight.
            good = house.now().replace(hour=5, minute=20).astimezone(ZoneInfo("UTC"))
            quiet = {A: "0.0", B: "0.0", A_UP: "on", B_UP: "on", DISK: "21.7", PHONE: "unknown", GOOD: good.isoformat()}
            await make(house, tempfile.mkdtemp(dir=tmp_path),
                       {e: (s, {}) for e, s in (quiet | dict.fromkeys(APPS, "on")).items()})
            house.apps = dict.fromkeys(APPS, "on")
            selector.clock = clock
            await story(house)
            seen = house.told[:], house.tries[:]  # its shutting down is not part of the story
            selector.clock = None  # its last writes use real threads
            if house.polls:
                house.polls.cancel()
            await house.hass.async_stop(force=True)
            house.told, house.tries = seen
            return house

        with freezegun.freeze_time(at.astimezone(ZoneInfo("UTC")).replace(tzinfo=None)) as clock:
            try:
                seen = loop.run_until_complete(main(clock))
                wrong = [r.getMessage() for r in caplog.records if r.levelname in ("WARNING", "ERROR")
                         and re.match(r"homeassistant\.(comp|help)", r.name) and "push service:" not in r.getMessage()]
                assert not wrong  # else a quiet house proves nothing, and his log fills up
                return seen
            finally:
                loop.close()

    return run


def told(house):
    return [m for _, m in house.told]


def minutes(house, since):
    """When each message came, in minutes after a time of day of the first message's day."""
    h, m = since.split(":")
    zero = house.told[0][0].replace(hour=int(h), minute=int(m), second=0, microsecond=0)
    return [(t - zero).total_seconds() / 60 for t, _ in house.told]


def steps(*what):
    """Numbers: minutes to let pass. The rest: a House method and its arguments."""

    async def story(h):
        for step in what:
            if isinstance(step, tuple):
                done = getattr(h, step[0])(*step[1:])
                if asyncio.iscoroutine(done):
                    await done
            else:
                await h.wait(step)

    return story


# -- the line


BAD = "Home internet has been dropping packets for 15 minutes. Restart the router."
FINE = "Home internet has been good again for two hours."


@engine
@pytest.mark.parametrize("seed", range(5))
def test_the_november_fault_is_told_once(play, seed):
    house = play("15 14:00", steps(("lossy", 47, 0.67, random.Random(seed)), ("loss", 0.0, 0.0), 180))
    assert told(house) == [BAD, FINE]
    first, second = minutes(house, "14:00")
    assert 15 <= first <= 40 and 165 <= second <= 180


@engine
@pytest.mark.parametrize("bad, good", [(25, 20), (20, 37), (20, 110)])
def test_a_line_that_comes_and_goes_is_told_once(play, bad, good):
    house = play("15 08:00", steps(*(("loss", 60, 60), bad, ("loss", 0, 0), good) * 6, 130))
    assert told(house) == [BAD, FINE]


@engine
def test_bad_for_three_days_is_one_message(play):
    async def story(h):
        h.loss(60, 60)
        for day in (16, 17, 18):
            await h.until(f"{day} 05:20")
            h.good(h.now())

    assert told(play("15 08:00", story)) == [BAD]


@engine
@pytest.mark.parametrize("a, b", [
    (100, 100), (100, 0), (80, 0), (20, 80), ("unknown", "unknown"), ("unavailable", 60), ("unknown", 100),
])
def test_not_a_bad_line(play, a, b):
    """A full outage, one address having a bad day, light loss, no reading."""
    assert not play("15 14:00", steps(("loss", a, b), 55, ("loss", 0, 0), 60)).tries


@engine
@pytest.mark.parametrize("a, b", [(100, 100), ("unavailable", "unavailable")])
def test_an_outage_is_not_the_end_of_a_bad_line(play, a, b):
    story = steps(("loss", 60, 60), 30, ("loss", a, b), 150, ("loss", 60, 60), 120, ("loss", 0, 0), 130)
    house = play("15 14:00", story)
    house.told = [x for x in house.told if x[1] in (BAD, FINE)]  # long enough to be blind too
    assert told(house) == [BAD, FINE] and minutes(house, "14:00")[1] >= 320


@engine
def test_a_bad_line_that_comes_back_after_a_full_outage_is_told(play):
    """Both tries would fail in the outage; none is spent there, and the line is told when back."""
    async def story(h):
        h.loss(60, 60)
        await h.wait(16.5)  # "Line is bad" holds 6 minutes into the outage: two looks
        h.answers = ["failed"] * 2
        h.loss(100, 100)
        await h.wait(60)
        h.answers = []
        h.loss(60, 60)
        await h.wait(30)

    house = play("15 13:58", story)
    assert told(house) == [BAD] and len(house.tries) == 1


@engine
@pytest.mark.parametrize("a, b, messages", [
    (100, 60, [BAD]), (60, 100, [BAD]), ("unavailable", "unavailable", []), ("unknown", 100, []),
])
def test_a_bad_line_is_held_only_with_no_packet_back_from_either(play, a, b, messages):
    """One address that no longer answers does not hide a bad line."""
    story = steps(("loss", 60, 60), 16.5, ("loss", a, b), 30)
    assert told(play("15 13:58", story)) == messages


@engine
def test_what_starts_in_a_full_outage_is_told_after_it(play):
    """No try is spent on a push that cannot go, and nothing is said of what came and went."""
    async def story(h):
        h.loss(100, 100)
        await h.wait(2)
        h.answers = ["failed"] * 9
        h.app(CAIN, "off")
        h.app(KEEPER, "off")
        h.set(DISK, 90)
        await h.wait(200)
        h.app(KEEPER, "on")
        await h.wait(60)
        h.answers = []
        h.loss(0, 0)
        await h.wait(60)

    house = play("15 10:00", story)
    assert sorted(told(house)) == sorted([stopped("Cain"), FULL.format(90)])
    assert len(house.tries) == 2


@engine
def test_what_ping_reads_when_no_packet_can_be_sent(monkeypatch):
    """Home Assistant's own Ping code with no route: 0% loss, and only "answers" is off."""
    from homeassistant.components.ping.helpers import PingDataICMPLib
    ping = sys.modules["icmplib.ping"]

    class NoRoute:
        def __init__(self, *_):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def send(self, _):
            raise ping.ICMPLibError("Network is unreachable")

    monkeypatch.setattr(ping, "ICMPv4Socket", NoRoute)
    monkeypatch.setattr(ping, "AsyncSocket", NoRoute)
    check = PingDataICMPLib(None, "192.0.2.1", 1, True)
    asyncio.run(check.async_update())
    assert (check.is_alive, check.data) == (False, {"loss": 0.0})


@engine
@pytest.mark.parametrize("loss", [0, "unavailable"])  # unavailable: a Ping entry set up by name
def test_an_app_that_stops_with_the_router_off_is_told_after(play, loss):
    async def story(h):
        h.no_way_out(loss)
        h.answers = ["failed"] * 20
        h.app(CAIN, "off")
        await h.wait(180)
        h.answers = []
        h.loss(0, 0)
        await h.wait(60)

    house = play("15 10:00", story)
    assert told(house) == [stopped("Cain")] and len(house.tries) == 1


@engine
def test_a_router_that_is_off_is_no_good_line(play):
    """Two good hours count from when packets come back."""
    async def story(h):
        h.loss(60, 60)
        await h.wait(30)
        h.no_way_out(0)
        await h.wait(200)
        h.loss(0, 0)
        await h.wait(130)

    house = play("15 10:00", story)
    assert told(house) == [BAD, FINE] and minutes(house, "10:00")[1] >= 350


@engine
def test_ping_addresses_that_never_answer_hold_a_notice_for_a_day_only(play):
    story = steps(("loss", 100, 100), ("app", CAIN, "off"), 1000, ("set", GOOD, "2026-12-16T02:00:00"), 500)
    house = play("15 10:00", story)
    assert [(t.day, t.hour, t.minute, m) for t, m in house.told] == [(16, 10, 0, stopped("Cain"))]


# -- the phone and the memory


@engine
@pytest.mark.parametrize("down, up", [
    (("set", PHONE, "unavailable"), ("set", PHONE, "unknown")),
    (("gone", PHONE), ("set", PHONE, "2026-12-15T10:00:00+00:00")),
])
def test_with_the_phones_entity_down_each_notice_waits_and_comes_once(play, down, up):
    """No other way is used, and one waiting notice holds up no other."""
    story = steps(down, ("app", CAIN, "off"), ("set", DISK, 90), 300, ("app", HARNESS, "off"), 60, up, 300)
    house = play("15 10:00", story)
    assert sorted(told(house)) == sorted([stopped("Cain"), stopped("Harness"), FULL.format(90)])
    assert len(house.tries) == 3 and all(360 <= m <= 365.1 for m in minutes(house, "10:00"))


@engine
def test_the_end_waits_for_the_phones_entity_too(play):
    story = steps(("app", CAIN, "off"), 60, ("set", PHONE, "unavailable"), ("app", CAIN, "on"), 120,
                  ("set", PHONE, "unknown"), 120)
    assert told(play("15 10:00", story)) == [stopped("Cain"), back("Cain")]


@engine
def test_what_came_and_went_with_the_phone_down_is_not_told(play):
    story = steps(("set", PHONE, "unavailable"), ("app", CAIN, "off"), 60, ("app", CAIN, "on"), 60,
                  ("set", PHONE, "unknown"), 120)
    assert not play("15 10:00", story).tries


@engine
@pytest.mark.parametrize("starts, ends, started, ended", [
    (["late"], ["late"], 2, 2),  # it arrived, but the answer came too late
    (["late"] * 2, ["late"] * 2, 2, 2),
    (["failed"], ["failed"], 1, 1),
    (["failed"] * 2, ["failed"] * 2, 0, 0),  # given up
    (["failed"] * 2, ["ok"], 0, 1),
])
def test_a_push_with_an_error_is_sent_once_more_and_never_again(play, starts, ends, started, ended):
    async def story(h):
        h.answers = starts[:]
        await steps(("app", CAIN, "off"), 400)(h)
        assert not h.answers and h.hass.states.get(TOLD[1]).state == "told"
        h.answers = ends[:]
        await steps(("app", CAIN, "on"), 400)(h)
        assert not h.answers and h.hass.states.get(TOLD[1]).state == "clear"

    house = play("15 08:00", story)
    assert told(house) == [stopped("Cain")] * started + [back("Cain")] * ended
    assert len(house.tries) == (3 if ends == ["ok"] else 4)


@engine
def test_trouble_that_ends_after_one_failed_push_is_still_ended(play):
    """The start may have arrived, so the end is said; the start is not sent again."""
    async def story(h):
        h.answers = ["late"]
        h.app(CAIN, "off")
        while h.answers:
            await h.wait(0.5)
        h.app(CAIN, "on")
        await h.wait(120)

    assert told(play("15 10:00", story)) == [stopped("Cain"), back("Cain")]


@engine
@pytest.mark.parametrize("phone_down", [False, True])
def test_trouble_again_during_a_failed_end_is_told_afresh_with_no_end(play, phone_down):
    """Never a false all-clear: no "running again" is sent while the App is stopped."""
    async def story(h):
        await steps(("app", CAIN, "off"), 60)(h)
        h.answers = ["failed"]
        h.app(CAIN, "on")
        while h.answers:
            await h.wait(0.5)
        if phone_down:
            h.set(PHONE, "unavailable")
        h.app(CAIN, "off")
        await h.wait(60)
        h.set(PHONE, "unknown")
        await h.wait(60)

    house = play("15 10:00", story)
    assert told(house) == [stopped("Cain"), stopped("Cain")]
    assert len(house.tries) == 3


@engine
@pytest.mark.parametrize("how", ["unavailable", "unknown", "gone"])
def test_a_retried_end_waits_while_there_is_no_reading(play, how):
    back_at = []

    async def story(h):
        await steps(("app", CAIN, "off"), 60)(h)
        h.answers = ["failed"]
        h.app(CAIN, "on")
        while h.answers:
            await h.wait(0.5)
        h.gone(CAIN) if how == "gone" else h.set(CAIN, how)
        await h.wait(40)
        assert h.hass.states.get(TOLD[1]).state == "ending"
        h.set(CAIN, "on")
        back_at.append(h.now())
        await h.wait(60)

    house = play("15 10:00", story)
    assert told(house) == [stopped("Cain"), back("Cain")] and len(house.tries) == 3
    assert house.told[1][0] - back_at[0] >= timedelta(minutes=20)


@engine
@pytest.mark.parametrize("answer", ["failed", "late"])
@pytest.mark.parametrize("cut_at", ["telling", "ending"])
def test_a_power_cut_between_the_two_tries(play, cut_at, answer):
    async def story(h):
        h.answers = [answer] if cut_at == "telling" else ["ok", answer]
        h.app(CAIN, "off")
        await h.wait(40 if cut_at == "ending" else 0)
        if cut_at == "ending":
            h.app(CAIN, "on")
        while h.answers:
            await h.wait(0.5)
        await h.power_cut(3)
        assert h.hass.states.get(TOLD[1]).state == cut_at
        await steps(120, ("app", CAIN, "on"), 120)(h)

    house = play("15 10:00", story)
    extra = answer == "late"
    assert told(house) == ([stopped("Cain")] * (1 + (extra and cut_at == "telling"))
                           + [back("Cain")] * (1 + (extra and cut_at == "ending")))
    assert len(house.tries) == 3


@engine
@pytest.mark.parametrize("state, message", [
    ("telling", "Cain is running again."), ("told", "Cain is running again."),
    ("ending", "Cain is running again."), ("clear", None),
    ("unknown", None), ("unavailable", None), ("off", None), ("", None),
])
@pytest.mark.parametrize("push", ["ok", "late"])
def test_a_helper_set_by_hand_sends_one_message_at_most(play, state, message, push):
    """Two if the push is answered late. A state it does not know is no reading: nothing is sent."""
    async def story(h):
        await h.wait(30)
        h.answers = [push] if message else []
        h.set(TOLD[1], state)
        await h.wait(50)

    want = [message] * (1 if push == "ok" or state == "ending" else 2) if message else []
    assert told(play("15 10:00", story)) == want


@engine
def test_a_slow_push_is_one_push(play):
    async def story(h):
        h.push_takes = 12
        await steps(("app", CAIN, "off"), 120, ("app", CAIN, "on"), 120)(h)

    house = play("15 14:00", story)
    assert told(house) == [stopped("Cain"), back("Cain")] and len(house.tries) == 2


@engine
@pytest.mark.parametrize("after", [1, 200])
def test_a_power_cut_repeats_nothing_and_loses_no_end(play, after):
    story = steps(("app", CAIN, "off"), ("loss", 60, 60), 37 + after, ("power_cut", 3), 240,
                  ("app", CAIN, "on"), ("loss", 0, 0), 130)
    assert sorted(told(play("15 10:00", story))) == sorted([stopped("Cain"), BAD, FINE, back("Cain")])


@engine
def test_a_restart_with_all_well_says_nothing(play):
    down = [("app", app, "off") for app in APPS]
    up = [("app", app, "on") for app in APPS]
    assert not play("15 10:00", steps(20, ("power_cut", 3), *down, 6, *up, 180)).tries


# -- Apps


def stopped(name):
    return f"{name} has stopped. In Home Assistant, open Settings, Apps, {name} and tap Start."


def back(name):
    return f"{name} is running again."


@engine
@pytest.mark.parametrize("polled", [None, 0, 7, 14])
@pytest.mark.parametrize("app, name", [(CAIN, "Cain"), (HARNESS, "Harness"), (KEEPER, "Keeper")])
def test_a_stopped_app_is_told_once_and_once_when_back(play, app, name, polled):
    lost = [("only_polled", polled)] if polled is not None else []
    house = play("15 10:00", steps(*lost, ("app", app, "off"), 200, ("app", app, "on"), 100))
    assert told(house) == [stopped(name), back(name)]
    first, second = minutes(house, "10:00")
    late = 15 if lost else 0
    assert 30 <= first <= 35.1 + late and 220 <= second <= 225.1 + late


@engine
@pytest.mark.parametrize("polled", [0.5, 1, 2.9, 3, 9, 14])
def test_a_nightly_backup_is_no_stop_though_a_poll_lands_in_it(play, polled):
    """3 minutes down for the backup; the word that it is up again never comes."""
    story = steps(("app", CAIN, "off"), ("only_polled", polled), 3, ("app", CAIN, "on"), 90)
    assert not play("15 04:55", story).tries


@engine
@pytest.mark.parametrize("what", [
    (("app", CAIN, "off"), 29, ("app", CAIN, "on"), 90),  # a slow update
    (*[("app", app, "unavailable") for app in APPS], 15.5, *[("app", app, "on") for app in APPS], 90),
])
def test_not_a_stopped_app(play, what):
    assert not play("15 14:00", steps(*what)).tries


@engine
@pytest.mark.parametrize("up", [1.5, 14, 19])
def test_starting_and_dying_again_is_not_back(play, up):
    loop = (("app", CAIN, "on"), up, ("app", CAIN, "off"), 5) * 6
    house = play("15 14:00", steps(("app", CAIN, "off"), 40, *loop, ("app", CAIN, "on"), 60))
    assert told(house) == [stopped("Cain"), back("Cain")]
    assert minutes(house, "14:00")[1] >= 40 + 6 * (up + 5) + 20


# -- the disk and the backups


FULL = "The Pi's disk is {} percent full. Ask Cain to find what grew and clear it this week."
ROOM = "The Pi's disk has room again."


@engine
def test_the_disk_is_told_once_by_day(play):
    async def story(h):
        for day, use in ((15, 85.0), (16, 86.2), (17, 97), (18, 82), (19, 79.9), (20, 79.9)):
            h.good(h.now())
            h.set(DISK, use)
            await h.until(f"{day} 23:00")

    house = play("14 23:00", story)
    assert [(t.day, t.hour, t.minute, m) for t, m in house.told] == [
        (16, 9, 30, FULL.format(86)), (19, 9, 30, ROOM)]


@engine
def test_a_disk_that_goes_up_and_down_is_told_once(play):
    story = steps(*(("set", DISK, 90), 7, ("set", DISK, 70), 23) * 8, 60)
    assert told(play("15 10:00", story)) == [FULL.format(90), ROOM]


@engine
@pytest.mark.parametrize("last, lands, messages", [
    ("14 05:20", None, ["15 09:30"]),            # last night's never came
    ("14 05:20", "15 08:10", []),                # late, but there
    ("14 05:20", "15 13:00", ["15 09:30", "15 13:00"]),
    ("14 12:00", None, ["15 14:00"]),            # by its age, whatever the hour of the day
])
def test_an_old_backup(play, last, lands, messages):
    def at(text):
        return datetime.strptime("2026-12-" + text, "%Y-%m-%d %H:%M").replace(tzinfo=ZONE)

    async def story(h):
        h.good(at(last))
        if lands:
            await h.until(lands)
            h.good(at(lands))
        await h.until("15 23:00")

    house = play("15 07:00", story)
    behind = ("Backups are behind. The last good one was " + ("Monday, Dec 14, 5:20 AM. " if last[3:] == "05:20"
              else "Monday, Dec 14, 12:00 PM. ") + "Open Settings, System, Backups, tap Backup now and choose Automatic backup.")
    assert told(house) == [behind, "Backups are up to date again."][:len(messages)]
    for (t, _), want in zip(house.told, messages):
        assert timedelta(0) <= t - at(want) <= timedelta(minutes=5.1)


@engine
@pytest.mark.parametrize("last, messages", [
    ("2026-12-14T07:00:00", 1),  # older than 26 hours before the 9:30 look: behind
    ("2026-12-14T11:00:00", 0),  # newer than 26 hours before any look till noon; as UTC, 6 AM: behind
])
def test_a_backup_time_with_no_offset_is_read_as_local(play, last, messages):
    async def story(h):
        h.set(GOOD, last)
        await h.until("15 12:00")

    house = play("15 07:00", story)
    behind = ("Backups are behind. The last good one was Monday, Dec 14, 7:00 AM. "
              "Open Settings, System, Backups, tap Backup now and choose Automatic backup.")
    assert told(house) == [behind][:messages]
    assert [(t.day, t.hour, t.minute) for t, _ in house.told] == [(15, 9, 30)][:messages]


@engine
@pytest.mark.parametrize("behind", [False, True])
@pytest.mark.parametrize("value", [
    "last Tuesday", "2026-12-14T25:00:00", "unknown", "unavailable", "", "21", "1765000000",
    "0001-01-01T00:00:00+00:00", "2026-12-16T05:20:00+00:00", "2099-01-01T00:00:00",
])
def test_a_backup_time_that_does_not_read_is_told_once_as_blind(play, value, behind):
    """Never as "up to date again", nor as behind."""
    async def story(h):
        if behind:
            h.set(GOOD, "2026-12-14T05:20:00+00:00")
            await h.wait(10)
        h.set(GOOD, value)
        await h.wait(240)
        assert told(h)[behind:] == [BLIND]
        h.good(h.now())
        await h.wait(120)

    house = play("15 10:00", story)
    assert sorted(told(house)[behind + 1:]) == sorted(["Backups are up to date again."] * behind + [SEES])
    assert len(house.tries) == 2 + 2 * behind
    assert 60 <= minutes(house, "10:00")[behind] - 10 * behind <= 65.1


@engine
def test_a_quiet_week_says_nothing(play):
    async def story(h):
        for day in range(15, 22):
            await h.until(f"{day} 05:05")
            h.app(CAIN, "off")
            h.set(DISK, 24)
            await h.wait(3)
            h.app(CAIN, "on")
            await h.until(f"{day} {5 + day % 2}:20")  # it does not end at the same time each night
            h.good(h.now())

    assert not play("14 12:00", story).tries


# -- blind


BLIND = ("For an hour Home Assistant has had no reading of something it watches: the home internet, "
         "the disk, the backups or an App. Ask Cain to find which one.")
SEES = "Everything Home Assistant watches has a reading again."


@engine
@pytest.mark.parametrize("what", [A, A_UP, DISK, GOOD, KEEPER, "input_select.told_cain", "binary_sensor.line_is_bad",
                                  "binary_sensor.line_is_good", "binary_sensor.line_is_down", "binary_sensor.disk_has_room", "binary_sensor.backup_is_late"])
@pytest.mark.parametrize("how", ["unknown", "unavailable", "gone"])
def test_a_lost_reading_or_helper_is_told_once(play, what, how):
    async def story(h):
        await h.wait(10)  # "Line is bad" is unknown for its first 6 minutes
        before = h.hass.states.get(what).state
        h.gone(what) if how == "gone" else h.set(what, how)
        await h.wait(300)
        h.set(what, before)
        await h.wait(120)

    house = play("15 10:00", story)
    assert told(house) == [BLIND, SEES]
    assert 70 <= minutes(house, "10:00")[0] <= 75.1


@engine
@pytest.mark.parametrize("what", [A, B, DISK])
def test_a_reading_that_is_no_number_is_told_as_blind(play, what):
    assert told(play("15 10:00", steps(("set", what, "error"), 300))) == [BLIND]


@engine
@pytest.mark.parametrize("how", ["unavailable", "gone"])
def test_an_end_left_pending_with_no_reading_is_told_as_blind(play, how):
    async def story(h):
        await steps(("app", CAIN, "off"), 60)(h)
        h.answers = ["failed"]
        h.app(CAIN, "on")
        while h.answers:
            await h.wait(0.5)
        h.gone(CAIN) if how == "gone" else h.set(CAIN, how)
        await h.wait(70)
        assert h.hass.states.get(TOLD[1]).state == "ending"
        assert h.hass.states.get("binary_sensor.a_watch_is_blind").state == "on"

    assert told(play("15 10:00", story)) == [stopped("Cain"), BLIND]


@engine
def test_an_hour_blind_counts_across_every_kind_of_blind(play):
    async def story(h):
        for _ in range(12):
            for how in ("unavailable", "unknown"):
                h.set(CAIN, how)
                await h.wait(5)
            h.gone(CAIN)
            await h.wait(5)

    house = play("15 10:00", story)
    assert told(house) == [BLIND] and 60 <= minutes(house, "10:00")[0] <= 65.1


@engine
def test_a_short_gap_is_not_blind(play):
    assert not play("15 09:00", steps(("set", A, "unavailable"), 50, ("set", A, 0), 120)).tries


@engine
def test_a_stop_is_told_when_its_lost_helper_is_back(play):
    story = steps(("gone", "input_select.told_cain"), ("app", CAIN, "off"), 120,
                  ("set", "input_select.told_cain", "clear"), 30)
    assert told(play("15 10:00", story)) == [BLIND, stopped("Cain")]
