"""The Home Assistant watches (home-assistant/watches/): line, disk, backup age and Apps.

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
import copy
import json
import os
import random
import re
import selectors
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
DIR = Path(os.environ.get("WATCHES_DIR") or ROOT / "home-assistant" / "watches")
NAMES = json.loads((DIR / "names.json").read_text("utf-8")) if (DIR / "names.json").exists() else {}
FILES = ("line-is-bad", "line-watch", "morning-check", "app-watch")


def load(name):
    for ext in (".yaml", ".json"):
        if (DIR / (name + ext)).exists():
            return yaml.safe_load((DIR / (name + ext)).read_text("utf-8"))
    raise FileNotFoundError(name)


def n(generic):
    return NAMES.get(generic, generic)


PHONE, BAD = n("notify.owner_phone"), "binary_sensor.line_is_bad"
OLDER = n("notify.mobile_app_owner_phone")  # the older notify action, for a phone entity that is gone
A, B = n("sensor.line_check_a_packet_loss"), n("sensor.line_check_b_packet_loss")
DISK, GOOD = n("sensor.disk_use_percent"), n("sensor.last_good_backup")
MANAGER, EVENT = n("sensor.backup_manager_state"), n("event.backup")
CAIN, HARNESS, KEEPER = (n(f"binary_sensor.app_{i}_running") for i in ("one", "two", "three"))
UPDATE = {a: n(f"update.app_{i}_update") for a, i in ((CAIN, "one"), (HARNESS, "two"), (KEEPER, "three"))}
DRIVE, LEFT = n("sensor.cloud_drive_state"), n("sensor.cloud_drive_free_gb")
MEMORY, DAY, QUIET = "input_text.app_watch_told", "input_text.morning_check", "timer.line_told"


def walk(x):
    if isinstance(x, dict):
        yield x
        x = list(x.values())
    if isinstance(x, list):
        for v in x:
            yield from walk(v)


SAVE = "homeassistant.save_persistent_states"
OTHER_ACTIONS = {
    "line-watch": {"timer.start", "timer.cancel", SAVE},
    "morning-check": {"backup.create_automatic", "input_text.set_value", SAVE},
    "app-watch": {"input_text.set_value", SAVE},
}
PHONE_IS_THERE = (f"{{{{ states['{PHONE}'] is not none and not is_state('{PHONE}', 'unavailable') }}}}")


def test_only_the_owners_phone_is_told():
    for name in FILES[1:]:
        for step in walk(load(name)):
            action = step.get("action", "")
            if action == "notify.send_message":
                assert step["target"] == {"entity_id": PHONE}
            elif action:
                assert action in OTHER_ACTIONS[name] | {OLDER}, "another phone, or a new way to change the house"
        # It would show on the shared Home Assistant, to every user of the house.
        assert "persistent_notification" not in json.dumps(load(name))


@pytest.mark.parametrize("name", FILES[1:])
def test_every_push_has_its_way_round_a_phone_entity_that_is_gone(name):
    """A missing or unavailable notify entity takes the push without an error and sends nothing:
    then the older action as a best effort, once an hour at most, and nothing noted as told."""
    sends = [step for step in walk(load(name)) if step.get("action") == "notify.send_message"]
    ways = [step for step in walk(load(name)) if "else" in step and any(
        s.get("action") == "notify.send_message" for s in step["then"])]
    assert len(ways) == len(sends)
    for way in ways:
        assert way["if"] == PHONE_IS_THERE
        push = way["then"][0]
        (older,), = [x["then"] for x in way["else"] if x.get("then", [{}])[0].get("action") == OLDER]
        assert older["data"] == push["data"]
        assert OLDER not in json.dumps(way["then"]) and "notify.send_message" not in json.dumps(way["else"])
        noted = {"timer.start", "input_text.set_value"} & {x.get("action") for x in walk(way["else"])}
        assert not noted or name == "app-watch"  # which writes back only what was not told


@pytest.mark.parametrize("name", FILES[1:])
def test_a_push_may_fail_loudly_and_comes_before_the_note(name):
    """Its error is what makes the next try happen, so nothing may swallow it."""
    def sequences(x):
        for step in walk(x):
            yield from (v for v in step.values() if isinstance(v, list))

    pushes = 0
    for steps in sequences({"all": load(name)["actions"]}):
        actions = [s.get("action") for s in steps if isinstance(s, dict)]
        if "notify.send_message" in actions:
            pushes += 1
            assert actions[0] == "notify.send_message"
    assert pushes == {"line-watch": 1, "morning-check": 2, "app-watch": 1}[name]
    olders = [s for s in sequences({"all": load(name)["actions"]}) if any(
        isinstance(x, dict) and x.get("action") == OLDER for x in s)]
    assert len(olders) == pushes and all(s[-1]["action"] == OLDER for s in olders)
    for step in walk(load(name)):
        assert not step.get("continue_on_error") or step["action"] == "backup.create_automatic"


def test_a_live_copy_has_the_houses_own_names():
    """Made-up names in a live copy would silence a warning without a sound."""
    text = "".join((ROOT / f"home-assistant/watches/{f}.yaml").read_text("utf-8") for f in FILES)
    names = set(re.findall(r"\b(?:sensor|binary_sensor|event|update|notify|timer|input_text)\.\w+", text))
    made_here = {A, B, BAD, MEMORY, DAY, QUIET, "notify.send_message", "input_text.set_value",
                 "timer.start", "timer.cancel"}
    house = names - made_here
    assert len(house) == 13
    if NAMES:
        assert house <= set(NAMES)
        live = "".join(json.dumps(load(f)) for f in FILES)
        assert not [x for x in house if re.search(re.escape(x) + r"\b", live)]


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
    """A Home Assistant with the watches in it, a fake phone and a fake backup manager."""

    def __init__(self, hass, selector):
        self.hass, self.selector = hass, selector
        self.told, self.tries, self.backups, self.older = [], [], [], []
        self.push_down, self.push_takes = False, 0
        self.on_backup = self.running = None
        self.apps, self.lost, self.polls = {}, False, None

    def now(self):
        return dt_util.now()

    async def until(self, day_time):
        """Lets time pass to "DD HH:MM" of December 2026."""
        day, clock = day_time.split()
        h, m = clock.split(":")
        end = datetime(2026, 12, int(day), int(h), int(m), 1, tzinfo=ZONE)
        await self.wait((end - self.now()).total_seconds())

    async def wait(self, seconds):
        await asyncio.sleep(seconds)

    def set(self, entity_id, state, attrs=None):
        self.hass.states.async_set(entity_id, str(state), attrs)

    def loss(self, a, b):
        self.set(A, a)
        self.set(B, b)

    async def lose_helper(self, entity_id, left):
        await self.hass.data["input_text"].component.async_remove_entity(entity_id)
        assert self.hass.states.get(entity_id).state == "unavailable"
        if left == "nothing":
            self.hass.states.async_remove(entity_id)

    async def lossy(self, minutes, share, rng):
        """5 packets to each address every 30 seconds, each lost with the given chance."""
        for _ in range(minutes * 2):
            self.loss(*(sum(rng.random() < share for _ in range(5)) * 20.0 for _ in "ab"))
            await self.wait(30)

    def good(self, when):
        """The last good backup, as the backup sensor writes it. when: a datetime or text."""
        self.set(GOOD, when if isinstance(when, str) else when.astimezone(ZoneInfo("UTC")).isoformat("T", "seconds"))

    def backup_event(self, kind):
        at = dt_util.utcnow().isoformat("T", "milliseconds")
        self.set(EVENT, at, {"event_type": kind})

    def app(self, app, state, updating=None):
        """An App starts or stops. The Supervisor sends that at once, unless its message is lost."""
        self.apps[app] = state
        if not self.lost:
            self.set(app, state)
        if updating is not None:
            self.set(UPDATE[app], "on", {"in_progress": updating})

    def only_polled(self, first):
        """From now on every such message is lost, and only the reading Home Assistant fetches
        every 15 minutes is left (hassio/const.py), the first one after so many minutes."""

        async def poll():
            await self.wait(first * 60)
            while True:
                for app, state in self.apps.items():
                    self.set(app, state)
                await self.wait(15 * 60)

        self.lost, self.polls = True, asyncio.ensure_future(poll())

    async def power_cut(self, minutes, *watches):
        """Home Assistant dies with no goodbye and starts again on what it had on disk."""
        jumping, self.selector.clock = self.selector.clock, None
        if self.running:
            self.running.cancel()
        await self.hass.async_block_till_done()  # files written long before, by this clock
        await self.hass.async_stop(force=True)
        await make(self.selector, self.hass.config.config_dir, self)
        for app in UPDATE:  # nothing is known of the Apps until the Supervisor has answered
            self.app(app, "unavailable")
        self.selector.clock = jumping
        await self.wait(minutes * 60)
        await self.add(*watches)

    async def add(self, *names):
        """All automations of a house go in with one call: Home Assistant sets each part up once."""
        jumping, self.selector.clock = self.selector.clock, None  # setting up uses real threads
        automations = []
        if "morning-check" in names and BAD not in names and not self.hass.states.get(BAD):
            names = ("line-is-bad", *names)  # the morning check looks at it every day
        for name in names:
            cfg = load(name)
            if name == "line-is-bad":
                sensor = {k: v for k, v in cfg.items() if k in ("name", "state")} | cfg["additional_options"]
                assert await async_setup_component(self.hass, "template", {"template": [{"binary_sensor": [sensor]}]})
                continue
            if sys.platform == "win32":  # Windows spells "no leading zero" another way
                cfg = json.loads(re.sub(r"%-(?=[A-Za-z])", "%#", json.dumps(cfg)))
            automations.append(cfg | {"id": name})
        if automations:
            assert await async_setup_component(self.hass, "automation", {"automation": automations})
            loaded = [s.state for s in self.hass.states.async_all("automation")]
            assert loaded == ["on"] * len(automations), "Home Assistant refused a file"
        await self.hass.async_block_till_done()
        self.selector.clock = jumping


async def make(selector, tmp, house=None):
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
    house = house or House(hass, selector)
    house.hass = hass
    texts = {MEMORY: "App watch told", DAY: "Morning check"}
    helpers = {"input_text": {e.split(".")[1]: {"name": name} for e, name in texts.items()},
               "timer": {QUIET.split(".")[1]: {"name": "Line told", "restore": True}}}
    for part in helpers:
        assert await async_setup_component(hass, part, helpers)

    async def send(call):
        house.tries.append(house.now())
        if house.push_down:
            await house.wait(10)
            raise HomeAssistantError("push service did not answer")
        await house.wait(house.push_takes)
        assert call.data["entity_id"] in (PHONE, [PHONE])
        house.told.append((house.now(), call.data["message"].strip()))

    async def older(call):  # the older notify action: returns as if it went, and nothing came
        await house.wait(house.push_takes)
        house.older.append((house.now(), call.data["message"].strip()))

    async def create(call):
        house.backups.append(house.now())
        if house.on_backup:
            house.running = asyncio.ensure_future(house.on_backup(house))
            try:
                await house.running
            except asyncio.CancelledError:
                raise HomeAssistantError("the power went") from None

    async def save(call):
        jumping, selector.clock = selector.clock, None  # writing a file uses a real thread
        await restore_state.RestoreStateData.async_save_persistent_states(hass)
        selector.clock = jumping

    def alive(what):  # a house that lost its power keeps its timers in this test, but no hands
        async def run(call):
            if house.hass is hass:
                await what(call)

        return run

    hass.services.async_register("homeassistant", "save_persistent_states", alive(save))
    hass.services.async_register("notify", "send_message", alive(send))
    hass.services.async_register("backup", "create_automatic", alive(create))
    hass.services.async_register(*OLDER.split("."), alive(older))
    hass.set_state(core.CoreState.running)
    # A quiet house: every reading in, a good backup overnight, a phone never told before.
    house.set(PHONE, "unknown")
    house.loss(0.0, 0.0)
    house.set(DISK, 21.7)
    house.set(MANAGER, "idle")
    house.backup_event("completed")
    house.good(house.now().replace(hour=5, minute=20))
    for app in UPDATE:
        house.app(app, "on", updating=False)
    house.set(DRIVE, "normal")
    house.set(LEFT, 257.7)
    return house


@pytest.fixture
def play(tmp_path, caplog):
    """play(start, story): runs the story in a new house whose clock starts there."""

    def run(start, story, *watches):
        at = start if isinstance(start, datetime) else datetime.strptime(
            "2026-12-" + start, "%Y-%m-%d %H:%M").replace(tzinfo=ZONE)
        selector = Jump()
        loop = asyncio.SelectorEventLoop(selector)

        async def main(clock):
            house = await make(selector, tempfile.mkdtemp(dir=tmp_path))
            await house.add(*watches)
            selector.clock = clock
            await story(house)
            seen = copy.copy(house)  # what happens while it shuts down is not part of the story
            seen.told, seen.tries, seen.backups = house.told[:], house.tries[:], house.backups[:]
            seen.older = house.older[:]
            selector.clock = None  # its last writes use real threads
            if house.polls:
                house.polls.cancel()
            await house.hass.async_stop(force=True)
            return seen

        with freezegun.freeze_time(at.astimezone(ZoneInfo("UTC")).replace(tzinfo=None)) as clock:
            try:
                seen = loop.run_until_complete(main(clock))
                assert "Error rendering" not in caplog.text  # else a quiet house proves nothing
                return seen
            finally:
                loop.close()

    return run


LINE = ("line-is-bad", "line-watch")


def told(house):
    return [m for _, m in house.told]


def minutes(house, since):
    """When each message came, in minutes after a time of day of the first day."""
    h, m = since.split(":")
    zero = house.told[0][0].replace(hour=int(h), minute=int(m), second=0, microsecond=0)
    return [(t - zero).total_seconds() / 60 for t, _ in house.told]


@engine
@pytest.mark.parametrize("seed", range(5))
def test_the_november_fault_is_told_once(play, seed):
    async def story(h):
        await h.lossy(47, 0.67, random.Random(seed))
        h.loss(0.0, 0.0)
        await h.wait(3 * 3600)

    house = play("15 14:00", story, *LINE)
    assert told(house) == ["Home internet has been dropping packets for 15 minutes. Restart the router."]
    assert 15 <= minutes(house, "14:00")[0] <= 35


@engine
def test_a_push_that_cannot_get_out_is_tried_until_it_does(play):
    async def story(h):
        h.push_down = True
        await h.lossy(47, 0.67, random.Random(1))
        h.loss(0.0, 0.0)
        h.push_down = False
        await h.wait(3 * 3600)

    house = play("15 14:00", story, *LINE)
    assert len(house.told) == 1 and len(house.tries) >= 5
    assert 47 <= minutes(house, "14:00")[0] <= 53


@engine
def test_already_bad_when_the_watch_is_switched_on(play):
    async def story(h):
        h.loss(60.0, 80.0)
        await h.wait(40 * 60)
        await h.add("line-watch")
        await h.wait(3 * 3600)

    house = play("15 14:00", story, "line-is-bad")
    assert len(house.told) == 1 and 40 <= minutes(house, "14:00")[0] <= 46


@engine
def test_a_line_that_comes_and_goes_is_told_once(play):
    async def story(h):
        for _ in range(12):
            h.loss(60.0, 60.0)
            await h.wait(25 * 60)
            h.loss(0.0, 0.0)
            await h.wait(20 * 60)

    assert len(play("15 08:00", story, *LINE).told) == 1


@engine
def test_a_second_fault_after_a_good_spell_is_told(play):
    async def story(h):
        for _ in range(2):
            h.loss(60.0, 60.0)
            await h.wait(25 * 60)
            h.loss(0.0, 0.0)
            await h.wait(60 * 60)

    assert len(play("15 08:00", story, *LINE).told) == 2


@engine
def test_bad_for_13_hours_is_told_twice_12_hours_apart(play):
    async def story(h):
        h.loss(60.0, 60.0)
        await h.wait(13 * 3600)

    first, second = minutes(play("15 08:00", story, *LINE), "08:00")
    assert 720 <= second - first <= 726


@engine
def test_the_line_turning_good_while_the_push_goes_out_leaves_it_listening(play):
    async def story(h):
        h.push_takes = 200
        h.loss(60.0, 60.0)
        await h.wait(9 * 60 + 100)
        h.loss(0.0, 0.0)  # "bad" ends 6 minutes later, 100 seconds after the push has started
        await h.wait(2 * 3600)
        h.loss(60.0, 60.0)
        await h.wait(30 * 60)

    assert len(play("15 08:00", story, *LINE).told) == 2


@engine
@pytest.mark.parametrize("bad_minutes, down", [(20, 1), (20, 5), (120, 90)])
def test_a_power_cut_in_a_long_fault_does_not_tell_it_again(play, bad_minutes, down):
    """Told, then the power goes within minutes: the 12 quiet hours still count from the push."""

    async def story(h):
        h.loss(60.0, 60.0)
        await h.wait(bad_minutes * 60)
        await h.power_cut(down, *LINE)
        h.loss(60.0, 60.0)
        await h.wait(13 * 3600)

    first, second = minutes(play("15 08:00", story, *LINE), "08:00")
    assert first <= 21 and 719.9 <= second - first <= 726


@engine
def test_a_line_mended_while_the_power_was_out_is_listened_to_again(play):
    async def story(h):
        h.loss(60.0, 60.0)
        await h.wait(25 * 60)
        await h.power_cut(10, *LINE)
        h.loss(0.0, 0.0)
        await h.wait(50 * 60)
        h.loss(60.0, 60.0)
        await h.wait(30 * 60)

    assert len(play("15 08:00", story, *LINE).told) == 2


@engine
@pytest.mark.parametrize("a, b", [
    (100.0, 100.0), (100.0, 0.0), (80.0, 0.0), (20.0, 80.0),
    ("unknown", "unknown"), ("unavailable", 60.0), ("unknown", 100.0),
])
def test_not_a_bad_line(play, a, b):
    """A full outage, one address having a bad day, light loss, no reading."""

    async def story(h):
        h.loss(a, b)
        await h.wait(3600)
        h.loss(0.0, 0.0)
        await h.wait(3600)

    assert not play("15 08:00", story, *LINE).tries


@engine
def test_just_restarted(play):
    async def good_line(h):
        h.loss("unknown", "unknown")
        await h.wait(60)
        h.loss(0.0, 0.0)
        await h.wait(3600)

    async def bad_line(h):
        h.loss("unavailable", "unavailable")
        await h.wait(60)
        h.loss(60.0, 60.0)
        await h.wait(3600)

    assert not play("15 08:00", good_line, *LINE).tries
    assert len(play("15 08:00", bad_line, *LINE).told) == 1


# December 14 and 21, 2026 are Mondays. The check starts at 7:30.


@engine
@pytest.mark.parametrize("disk, monday, tuesday", [
    (84.9, "", ""), (86.2, "this week", ""), (96.4, "today", "today"),
])
def test_disk(play, disk, monday, tuesday):
    async def story(h):
        h.set(DISK, disk)
        await h.until("14 23:00")
        h.good(h.now())
        await h.until("15 12:00")

    house = play("14 07:00", story, "morning-check")
    want = [f"The Pi's disk is {round(disk)} percent full. Ask Cain to find what grew and clear it {w}."
            for w in (monday, tuesday) if w]
    assert told(house) == want


@engine
@pytest.mark.parametrize("state", ["unknown", "unavailable", "missing"])
def test_a_missing_disk_reading_is_told_once_on_mondays(play, state):
    async def story(h):
        h.hass.states.async_remove(DISK) if state == "missing" else h.set(DISK, state)
        await h.until("14 23:00")
        h.good(h.now())
        await h.until("15 12:00")

    house = play("14 07:00", story, "morning-check")
    assert told(house) == ["The disk watch has no reading. Ask Cain to repair it."]


NO_LINE = "The line watch can't work: Line is bad has no reading. Ask Cain to repair it."
NO_TIMER = "The line watch can't work: its Line told timer is missing or paused. Ask Cain to repair it."
NO_APP_MEMORY = ("The App watch's text helper is gone, so a stopped App is told only in its first "
                 "minute and never when it is back. Ask Cain to repair it.")


@engine
@pytest.mark.parametrize("dead, state, message", [
    (A, "unknown", NO_LINE), (A, "unavailable", NO_LINE), (B, "not a number", NO_LINE), (A, "missing", NO_LINE),
    (BAD, "unavailable", NO_LINE), (BAD, "missing", NO_LINE),
    (QUIET, "paused", NO_TIMER), (QUIET, "unavailable", NO_TIMER), (QUIET, "missing", NO_TIMER),
    (MEMORY, "unavailable", NO_APP_MEMORY), (MEMORY, "missing", NO_APP_MEMORY),
])
def test_a_watch_that_cannot_work_is_told_every_day(play, dead, state, message):
    """On a Tuesday and a Wednesday: not only on Mondays."""

    async def story(h):
        await h.wait(10 * 60)  # Line is bad has had its first reading
        if dead == MEMORY:
            await h.lose_helper(MEMORY, "nothing" if state == "missing" else state)
        elif state == "missing":
            h.hass.states.async_remove(dead)
        else:
            h.set(dead, state)
        for day in (15, 16):
            await h.until(f"{day} 05:20")
            h.good(h.now())
            await h.until(f"{day} 12:00")

    house = play("14 23:00", story, "morning-check")
    assert [(t.day, m) for t, m in house.told] == [(15, message), (16, message)]
    assert all(t.hour == 7 and t.minute in (30, 35) for t, _ in house.told)


@engine
@pytest.mark.parametrize("since, message", [
    ("06:25", NO_LINE), ("06:45", "Line is bad has had no reading since 6:45 AM.")])
def test_the_line_watch_is_said_not_to_work_only_after_an_hour_without_a_reading(play, since, message):
    async def story(h):
        await h.until("15 " + since)
        h.set(A, "unavailable")
        await h.until("15 12:00")

    house = play("15 06:00", story, "morning-check")
    assert told(house) == [message]


@engine
def test_the_line_helper_is_unavailable_while_a_reading_is_not_a_number(play):
    async def story(h):
        await h.wait(10 * 60)
        states = [h.hass.states.get(BAD).state]
        for a in ("unknown", "unavailable", "abc", 60.0):
            h.loss(a, 60.0)
            await h.wait(60)
            states.append(h.hass.states.get(BAD).state)
        assert states == ["off", "unavailable", "unavailable", "unavailable", "on"]

    play("15 08:00", story, "line-is-bad")


@engine
def test_the_line_helper_is_what_the_helper_form_takes(play):
    """Its keys are the template helper's fields, so Home Assistant makes it from them."""

    async def story(h):
        flows = h.hass.config_entries.flow
        jumping, h.selector.clock = h.selector.clock, None
        step = await flows.async_init("template", context={"source": "user"})
        step = await flows.async_configure(step["flow_id"], {"next_step_id": "binary_sensor"})
        step = await flows.async_configure(step["flow_id"], load("line-is-bad"))
        assert step["type"] == "create_entry"
        await h.hass.async_block_till_done()
        h.selector.clock = jumping
        h.loss(60.0, 60.0)
        await h.wait(60)
        assert h.hass.states.get(BAD).state == "on"
        h.loss(0.0, 0.0)
        await h.wait(5 * 60)
        assert h.hass.states.get(BAD).state == "on"  # delay_off
        await h.wait(2 * 60)
        assert h.hass.states.get(BAD).state == "off"
        h.loss("unavailable", 0.0)
        await h.wait(60)
        assert h.hass.states.get(BAD).state == "unavailable"

    play("15 08:00", story)


CLOUD_GONE = ("Home Assistant can't reach the cloud drive, so backups get no copy there. The fix: "
              "Settings, Devices & services, the cloud drive, and sign in again.")
CLOUD_FULL = (". Backups need about 6 GB, and your files stop syncing when it is full. "
              "The fix: empty its recycle bin or clear large files.")


def cloud(text):
    return text.replace("the cloud drive", n("the cloud drive"))


@engine
@pytest.mark.parametrize("state, left, message", [
    ("unavailable", "unavailable", CLOUD_GONE), ("unknown", 200, CLOUD_GONE),
    ("nearing", 24.6, "There is little room left on the cloud drive (25 GB)" + CLOUD_FULL),
    ("exceeded", "unknown", "There is little room left on the cloud drive" + CLOUD_FULL),
    ("normal", 9.4, "There is little room left on the cloud drive (9 GB)" + CLOUD_FULL),
    ("normal", 10, None), ("normal", "unavailable", None),
])
def test_the_cloud_drive_is_told_every_day(play, state, left, message):
    """What the check it replaces told of it."""

    async def story(h):
        h.set(DRIVE, state)
        h.set(LEFT, left)
        for day in (15, 16):
            await h.until(f"{day} 05:20")
            h.good(h.now())
            await h.until(f"{day} 12:00")

    house = play("14 23:00", story, "morning-check")
    assert told(house) == ([cloud(message)] * 2 if message else [])


@engine
def test_two_things_are_one_message(play):
    async def story(h):
        h.set(DISK, 97)
        h.set(DRIVE, "unavailable")
        await h.until("14 12:00")

    message, = told(play("14 07:00", story, "morning-check"))
    assert "97 percent" in message and cloud(CLOUD_GONE) in message


@engine
def test_restarted_just_before_the_check(play):
    """Readings and backup manager not up yet at 7:30 on a Monday: they are waited for."""

    async def story(h):
        for e in (DISK, A, B, DRIVE):
            h.set(e, "unknown")
        h.set(MANAGER, "blocked")
        await h.until("14 07:33")
        h.loss(0.0, 0.0)
        h.set(DISK, 96.0)
        h.set(DRIVE, "normal")
        h.set(MANAGER, "idle")
        await h.until("14 12:00")

    house = play("14 07:29", story, "morning-check")
    assert len(house.told) == 1 and "96 percent" in told(house)[0] and not house.backups


@engine
@pytest.mark.parametrize("cut, down, at", [
    ("07:29", 5, "07:40"),   # off at 7:30
    ("07:29", 300, "12:30"),  # off all morning; last night's backup is no older for that
    ("07:32", 3, "07:30"),   # off right after it spoke
])
def test_a_restart_makes_the_check_late_and_never_double(play, cut, down, at):
    async def story(h):
        await h.until("14 " + cut)
        h.set(DISK, 88)
        await h.power_cut(down, "morning-check")
        h.set(DISK, 88)
        await h.until("14 23:00")

    async def at_once(h):
        h.set(DISK, 88)
        await story(h)

    house = play("14 07:00", at_once if cut == "07:32" else story, "morning-check")
    assert len(house.told) == 1 and "88 percent" in told(house)[0] and not house.backups
    assert abs(minutes(house, at)[0]) <= 1


@engine
def test_a_restart_during_its_backup_starts_no_second_one(play):
    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.on_backup = backup("lands", 30)
        await h.until("15 07:45")
        await h.power_cut(2, "morning-check")
        h.good(yesterday(h, 6, 6))
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.backups) == 1 and told(house) == [BEHIND]


@engine
def test_a_monday_with_the_power_out_is_made_up_on_tuesday(play):
    async def story(h):
        h.set(DISK, 88)
        await h.until("14 12:00")  # told for this week
        await h.until("20 23:00")
        await h.power_cut(26 * 60, "morning-check")
        h.set(DISK, 88)
        await h.until("23 12:00")

    house = play("14 07:00", story, "morning-check")
    assert [(t.day, "this week" in m) for t, m in house.told if "88 percent" in m] == [(14, True), (22, True)]


@engine
@pytest.mark.parametrize("back_at, told_at", [
    ("14 09:05", (14, 9, 10)),   # the same morning
    ("15 03:00", (15, 7, 30)),   # the next one, though it is a Monday message
])
def test_a_push_that_fails_is_tried_again_and_kept_for_the_next_morning(play, back_at, told_at):
    async def story(h):
        h.set(DISK, 88)
        h.push_down = True
        await h.until(back_at)
        h.push_down = False
        for day in (15, 16):
            await h.until(f"{day} 05:20")
            h.good(h.now())
        await h.until("16 12:00")

    house = play("14 07:00", story, "morning-check")
    (when, message), = house.told
    assert "88 percent" in message and (when.day, when.hour, when.minute) == told_at
    assert len(house.tries) <= 77  # every 10 minutes until 8 PM, and then no more


@engine
def test_a_backup_message_that_fails_is_tried_again_and_starts_no_second_backup(play):
    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.on_backup = backup("refused")
        h.push_down = True
        await h.until("15 10:05")
        h.push_down = False
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert told(house) == [BEHIND] and len(house.backups) == 1 and len(house.tries) > 5


@engine
@pytest.mark.parametrize("left", ["unavailable", "nothing"])
def test_without_its_helper_the_check_speaks_once_a_day_and_starts_nothing(play, left):
    async def story(h):
        await h.lose_helper(DAY, left)
        h.good(yesterday(h, 6, 6))
        await h.until("16 23:00")

    house = play("15 07:00", story, "morning-check")
    assert [t.day for t, _ in house.told] == [15, 16] and not house.backups
    assert "text helper is gone" in told(house)[0]


def yesterday(h, hour, minute):
    return (h.now() - timedelta(days=1)).replace(hour=hour, minute=minute)


@engine
def test_a_quiet_week_says_nothing(play):
    async def story(h):
        for day in range(15, 22):
            await h.until(f"{day} 04:58")
            h.set(MANAGER, "create_backup")
            await h.until(f"{day} 05:20")
            h.good(h.now())
            h.set(MANAGER, "idle")
            await h.until(f"{day} 07:28")  # an App update's own backup, minutes before
            h.set(MANAGER, "create_backup")
            h.backup_event("in_progress")
            await h.until(f"{day} 07:31")
            h.backup_event("completed")
            h.set(MANAGER, "idle")

    house = play("14 12:00", story, *FILES)
    assert not house.tries and not house.backups, house.told


def backup(what, after=0):
    """The backup action: what happens in the backup manager, and how the action ends."""

    async def run(h):
        if what == "refused":
            raise HomeAssistantError("Backup manager busy")
        h.set(MANAGER, "create_backup")
        h.backup_event("in_progress")
        await h.wait(after * 60)
        if what == "lands":
            h.good(h.now())
        if what == "unreadable":
            h.set(GOOD, "unknown")
        h.backup_event("failed" if what == "fails" else "completed")
        h.set(MANAGER, "idle")
        if what == "fails":
            raise HomeAssistantError("upload failed")

    return run


BEHIND = ("Backups are behind. The last good one was Monday, Dec 14, 6:06 AM. "
          "Open Settings, System, Backups and tap Back up now.")
FULL = ("Backups are behind. The last good one was Monday, Dec 14, 6:06 AM. "
        "The Pi's disk is too full to make one now. Ask Cain to clear it.")
LOST = "Home Assistant can't say when the last good backup was."


@engine
@pytest.mark.parametrize("what, after, message, at", [
    ("lands", 23, None, None),       # the skipped night, 25 hours 24 minutes old at 7:30
    ("lands", 80, None, None),       # a slow upload is not a fault
    ("fails", 0, BEHIND, "7:50"),    # the backup-failed alert may tell these two as well
    ("fails", 90, BEHIND, "9:20"),
    ("refused", 0, BEHIND, "7:50"),
    ("unreadable", 5, LOST, "7:50"),
    ("lands", 60 * 47, BEHIND, "9:40"),  # hung
])
def test_an_old_backup(play, what, after, message, at):
    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.on_backup = backup(what, after)
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.backups) == 1
    assert told(house) == ([message] if message else [])
    if message:
        assert abs(minutes(house, at)[0]) <= 1.5


@engine
@pytest.mark.parametrize("disk, message", [(84.9, None), (85.0, FULL), (91, FULL), ("unavailable", BEHIND)])
def test_no_backup_is_started_when_the_disk_is_short(play, disk, message):
    async def story(h):
        h.set(DISK, disk)
        h.set(DAY, "2026-12-14 done")  # this week's part is told
        h.good(yesterday(h, 6, 6))
        h.on_backup = backup("lands", 23)
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert told(house) == ([message] if message else [])
    assert len(house.backups) == (0 if message else 1)


@engine
def test_a_hung_backup_does_not_cost_the_next_morning(play):
    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.on_backup = backup("lands", 60 * 47)
        await h.until("16 07:00")
        h.set(DISK, 97.0)
        await h.until("16 12:00")

    house = play("15 07:00", story, "morning-check")
    assert [m for m in told(house) if "97 percent" in m]


@engine
@pytest.mark.parametrize("ends, message", [("08:10", None), (None, BEHIND)])
def test_the_nightly_backup_is_still_running(play, ends, message):
    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.set(MANAGER, "create_backup")
        if ends:
            await h.until("15 " + ends)
            h.good(h.now())
            h.set(MANAGER, "idle")
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert told(house) == ([message] if message else []) and not house.backups


@engine
@pytest.mark.parametrize("state", ["unknown", "unavailable", "yesterday", "missing"])
def test_no_reading_of_the_last_backup_starts_none(play, state):
    async def story(h):
        h.hass.states.async_remove(GOOD) if state == "missing" else h.set(GOOD, state)
        h.on_backup = backup("lands", 20)
        await h.until("15 20:00")

    house = play("15 07:00", story, "morning-check")
    assert not house.backups and told(house) == [LOST]
    assert abs(minutes(house, "7:40")[0]) <= 1


@engine
def test_a_reading_that_comes_in_the_first_minutes_is_waited_for(play):
    async def story(h):
        h.set(GOOD, "unknown")
        h.on_backup = backup("lands", 20)
        await h.until("15 07:32")
        h.good(yesterday(h, 6, 6))
        await h.until("15 20:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.backups) == 1 and not house.told


@engine
def test_a_nightly_backup_that_failed_is_still_told_behind(play):
    """The failure event proves a failure, not that he heard of it."""

    async def story(h):
        h.good(yesterday(h, 6, 6))
        h.backup_event("failed")
        h.on_backup = backup("fails", 1)
        await h.until("15 23:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.backups) == 1 and told(house) == [BEHIND]


@engine
@pytest.mark.parametrize("day", ["2026-12-13 done", "2026-12-14 done", "nonsense", ""])
def test_the_week_is_counted_by_the_calendar(play, day):
    """A Tuesday: told on Sunday or never is this week's to tell; told on Monday is not."""

    async def story(h):
        h.set(DISK, 88)
        h.set(DAY, day)
        await h.until("15 12:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.told) == (0 if day.startswith("2026-12-14") else 1)


@engine
def test_the_backup_cutoff_is_7_30_pm_by_the_clock_across_a_time_change(play):
    """Sunday, March 8, 2026: the clocks went forward at 2 AM, so 12 hours back is 6:30 PM."""

    async def story(h):
        h.good(datetime(2026, 3, 7, 19, 0, tzinfo=ZONE))
        h.on_backup = backup("lands", 20)
        await h.wait(5 * 3600)

    house = play(datetime(2026, 3, 8, 7, 0, tzinfo=ZONE), story, "morning-check")
    assert len(house.backups) == 1 and not house.told


# The App watch.


def stopped(name, verb="has"):
    return f"{name} {verb} stopped. In Home Assistant, open Settings, Apps, {name} and tap Start."


def back(name, verb="is"):
    return f"{name} {verb} running again."


def unsure(names, verb="is", missing=False):
    if missing:  # Cain's Running sensor is gone: it needs to be enabled, not restarted
        return (f"Home Assistant can't tell if {names} {verb} running. Its Running sensor is missing: "
                "open Settings, Devices & services, Home Assistant Supervisor, Cain, its Running entity, "
                "the gear, and enable it.")
    if "Cain" in names:  # he can't look at himself
        return (f"Home Assistant can't tell if {names} {verb} running. Open Settings, Apps, Cain and "
                "tap Restart. If it still can't be checked, restart Home Assistant.")
    return (f"Home Assistant can't tell if {names} {verb} running. Ask Cain to look. "
            "If he doesn't answer, restart Home Assistant.")


def app_story(*steps, polled=None):
    """Steps: minutes to let pass, or the arguments of House.app. polled: see only_polled."""

    async def story(h):
        if polled is not None:
            h.only_polled(polled)
        for step in steps:
            if isinstance(step, tuple):
                h.app(*step)
            else:
                await h.wait(step * 60)

    return story


@engine
@pytest.mark.parametrize("app, name", [(CAIN, "Cain"), (HARNESS, "Harness"), (KEEPER, "Keeper")])
def test_a_stopped_app_is_told_once_and_once_when_back(play, app, name):
    house = play("15 14:00", app_story(5, (app, "off"), 300, (app, "on"), 300), "app-watch")
    assert told(house) == [stopped(name), back(name)]
    first, second = minutes(house, "14:00")
    assert 25 <= first <= 26.1 and 325 <= second <= 326.1


@engine
@pytest.mark.parametrize("polled", [0, 1, 7, 14])
def test_a_stop_only_a_poll_sees(play, polled):
    steps = (5, (CAIN, "off"), 300, (CAIN, "on"), 300)
    house = play("15 14:00", app_story(*steps, polled=polled), "app-watch")
    assert told(house) == [stopped("Cain"), back("Cain")]
    first, second = minutes(house, "14:00")
    assert 25 <= first <= 41.1 and 325 <= second <= 341.1


@engine
@pytest.mark.parametrize("lost", ["both", "the start"])
@pytest.mark.parametrize("polled", [0.5, 1, 2, 2.9, 3, 9, 14])
def test_a_nightly_backup_is_no_stop_though_a_poll_lands_in_it(play, polled, lost):
    """3 minutes down for the backup; the word that it is up again never comes."""

    async def story(h):
        if lost == "the start":
            h.app(CAIN, "off")
        h.only_polled(polled)
        h.app(CAIN, "off")
        await h.wait(3 * 60)
        h.app(CAIN, "on")
        await h.wait(3600)

    assert not play("15 04:55", story, "app-watch").tries


@engine
@pytest.mark.parametrize("steps", [
    ((CAIN, "off"), 19.5, (CAIN, "on"), 60),                          # a backup stops it for 3 minutes
    ((CAIN, "off"), 8, (CAIN, "on"), 1, (CAIN, "off"), 8, (CAIN, "on"), 60),
    ((CAIN, "off", True), 29, (CAIN, "on", False), 60),               # a slow update
    ((CAIN, "on", True), 90, (CAIN, "on", False), 60),                # one still downloading, App up
    # One missed fetch blanks every App for the 15 minutes until the next.
    ((CAIN, "unavailable"), (HARNESS, "unavailable"), (KEEPER, "unavailable"), 15.5,
     (CAIN, "on"), (HARNESS, "on"), (KEEPER, "on"), 60),
])
def test_not_a_stopped_app(play, steps):
    assert not play("15 14:00", app_story(*steps), "app-watch").tries


@engine
def test_a_hung_update_is_told_after_30_minutes(play):
    house = play("15 14:00", app_story((CAIN, "off", True), 180), "app-watch")
    assert told(house) == [stopped("Cain")] and 30 <= minutes(house, "14:00")[0] <= 31.1


@engine
def test_an_update_that_ends_with_the_app_down_is_told(play):
    house = play("15 14:00", app_story((CAIN, "off", True), 4, (CAIN, "off", False), 60), "app-watch")
    assert told(house) == [stopped("Cain")] and 20 <= minutes(house, "14:00")[0] <= 21.1


@engine
def test_one_app_updating_does_not_hide_another_that_died(play):
    steps = ((CAIN, "off", True), (HARNESS, "off"), 25, (CAIN, "on", False), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Harness")] and 20 <= minutes(house, "14:00")[0] <= 21.1


@engine
def test_two_at_once_are_one_message(play):
    steps = ((CAIN, "off"), (HARNESS, "off"), 60, (CAIN, "on"), (HARNESS, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Cain and Harness", "have"), back("Cain and Harness", "are")]


@engine
def test_one_back_as_another_stops_is_one_message(play):
    steps = ((CAIN, "off"), 30, (HARNESS, "off"), (CAIN, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Cain"), f"{stopped('Harness')} {back('Cain')}"]


@engine
def test_only_the_told_are_told_back(play):
    """Harness was down too, but never long enough to be told. Keeper's push never got out."""

    async def story(h):
        h.app(CAIN, "off")
        await h.wait(25 * 60)
        h.push_down = True
        h.app(KEEPER, "off")
        await h.wait(12 * 60)
        h.app(HARNESS, "off")
        await h.wait(15 * 60)
        for app in UPDATE:
            h.app(app, "on")
        await h.wait(5 * 60)
        h.push_down = False
        await h.wait(3600)

    assert told(play("15 14:00", story, "app-watch")) == [stopped("Cain"), back("Cain")]


@engine
def test_a_note_he_never_heard_of_brings_no_running_again(play):
    """The watch was switched off in the middle of a sensor's 20 minutes, and the sensor is back."""

    async def story(h):
        await h.wait(1800)
        h.set(MEMORY, "Keeper!")
        await h.wait(3600)
        assert h.hass.states.get(MEMORY).state == ""

    assert not play("15 14:00", story, "app-watch").tries


@engine
@pytest.mark.parametrize("state", ["unavailable", "unknown"])
def test_no_reading_has_its_own_words_and_a_real_stop_is_still_told(play, state):
    """The Supervisor is gone for an hour; when it answers, Cain turns out to be stopped."""
    steps = ((CAIN, state), (HARNESS, state), (KEEPER, state), 60,
             (CAIN, "off"), (HARNESS, "on"), (KEEPER, "on"), 60, (CAIN, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [unsure("Cain and Harness and Keeper", "are"),
                           f'{stopped("Cain")} {back("Harness and Keeper", "are")}', back("Cain")]
    assert 20 <= minutes(house, "14:00")[0] <= 21.1


@engine
def test_a_stopped_app_that_loses_its_reading_is_not_told_twice(play):
    steps = ((CAIN, "off"), 30, (CAIN, "unavailable"), 60, (CAIN, "off"), 60, (CAIN, "on"), 60)
    assert told(play("15 14:00", app_story(*steps), "app-watch")) == [stopped("Cain"), back("Cain")]


@engine
def test_a_sensor_left_switched_off_is_told_once(play):
    async def story(h):
        h.hass.states.async_remove(KEEPER)
        await h.wait(5 * 3600)

    house = play("15 14:00", story, "app-watch")
    assert told(house) == [unsure("Keeper")] and 20 <= minutes(house, "14:00")[0] <= 21.1


@engine
@pytest.mark.parametrize("away, messages", [(15, []), (60, [unsure("Keeper"), back("Keeper")])])
def test_a_sensor_that_goes_away_hours_later_gets_its_20_minutes_too(play, away, messages):
    async def story(h):
        for _ in range(2):  # the second time starts from nothing again
            await h.wait(5 * 3600)
            h.hass.states.async_remove(KEEPER)
            await h.wait(away * 60)
            h.app(KEEPER, "on")
        await h.wait(3600)

    house = play("15 06:00", story, "app-watch")
    assert told(house) == messages * 2
    if messages:
        assert 320 <= minutes(house, "06:00")[0] <= 321.1


@engine
@pytest.mark.parametrize("up", [1.5, 5, 14])
def test_starting_and_dying_again_is_not_back(play, up):
    loop = ((CAIN, "on"), up, (CAIN, "off"), 5) * 10
    house = play("15 14:00", app_story((CAIN, "off"), 25, *loop, (CAIN, "on"), 60), "app-watch")
    assert told(house) == [stopped("Cain"), back("Cain")]
    last = 25 + 10 * (up + 5)
    assert last + 20 <= minutes(house, "14:00")[1] <= last + 21.1  # after the last start


@engine
@pytest.mark.parametrize("after", ["on", "off"])
def test_a_power_cut_right_after_the_message(play, after):
    """What he was told is on disk: "back" still comes, and "stopped" does not come again."""

    async def story(h):
        h.app(CAIN, "off")
        await h.wait(22 * 60)
        await h.power_cut(1, "app-watch")
        for app in UPDATE:
            h.app(app, "on" if app != CAIN else after)
        await h.wait(3 * 3600)
        h.app(CAIN, "on")
        await h.wait(3600)

    assert told(play("15 14:00", story, "app-watch")) == [stopped("Cain"), back("Cain")]


@engine
def test_a_restart_with_every_app_up_says_nothing(play):
    async def story(h):
        await h.power_cut(3, "app-watch")
        await h.wait(5 * 60)
        for app in UPDATE:
            h.app(app, "off")  # the Pi is still starting them
        await h.wait(5 * 60)
        for app in UPDATE:
            h.app(app, "on")
        await h.wait(3600)

    assert not play("15 14:00", story, "app-watch").tries


@engine
def test_a_stop_that_a_restart_interrupts_is_still_told_once(play):
    async def story(h):
        h.app(HARNESS, "off")
        await h.wait(6 * 60)
        await h.power_cut(1, "app-watch")
        for app in UPDATE:
            h.app(app, "on" if app != HARNESS else "off")
        await h.wait(3 * 3600)

    assert told(play("15 14:00", story, "app-watch")) == [stopped("Harness")]


@engine
def test_an_app_message_that_cannot_get_out_is_tried_until_it_does(play):
    async def story(h):
        h.push_down = True
        h.app(CAIN, "off")
        await h.wait(60 * 60)
        h.push_down = False
        await h.wait(60 * 60)

    house = play("15 14:00", story, "app-watch")
    assert told(house) == [stopped("Cain")] and len(house.tries) > 30
    assert 60 <= minutes(house, "14:00")[0] <= 61.1


@engine
@pytest.mark.parametrize("left", ["unavailable", "nothing"])
def test_without_its_helper_each_stop_is_told_once(play, left):
    async def story(h):
        await h.lose_helper(MEMORY, left)
        for _ in range(2):
            h.app(CAIN, "off")
            await h.wait(5 * 3600)
            h.app(CAIN, "on")
            h.app(HARNESS, "unavailable")
            await h.wait(3600)
            h.app(HARNESS, "on")

    house = play("15 08:00", story, "app-watch")
    assert told(house) == [stopped("Cain"), unsure("Harness")] * 2


@engine
def test_a_missing_sensor_is_timed_from_when_it_went_missing(play):
    """The helper changes for another App in its 20 minutes, and a blank reading comes and goes."""

    async def story(h):
        h.app(HARNESS, "off")  # told at 14:20, which changes the helper
        await h.wait(5 * 60)
        h.hass.states.async_remove(KEEPER)  # 14:05
        await h.wait(10 * 60)
        h.set(KEEPER, "unavailable")
        await h.wait(3 * 60)
        h.set(KEEPER, "unknown")
        await h.wait(2 * 60)
        h.hass.states.async_remove(KEEPER)
        await h.wait(3600)

    house = play("15 14:00", story, "app-watch")
    assert told(house) == [stopped("Harness"), unsure("Keeper")]
    assert 25 <= minutes(house, "14:00")[1] <= 26.1


@engine
@pytest.mark.parametrize("state", ["missing", "unavailable", "unknown"])
def test_cain_alone_that_cannot_be_checked_is_not_left_to_cain(play, state):
    """A missing sensor is one to enable; a blank one asks for a restart."""

    async def story(h):
        h.hass.states.async_remove(CAIN) if state == "missing" else h.set(CAIN, state)
        await h.wait(3600)

    assert told(play("15 14:00", story, "app-watch")) == [unsure("Cain", missing=state == "missing")]


# A phone entity that is gone.


async def line_story(h):
    h.loss(60.0, 60.0)
    await h.wait(3 * 3600)


async def morning_story(h):
    h.set(DISK, 97)
    await h.until("15 12:00")


async def app_story_gone(h):
    h.app(CAIN, "off")
    await h.wait(3 * 3600)


GONE_WAYS = {  # the start, the story, the watches, when the entity is back (minutes), the words
    "line": ("15 08:00", line_story, LINE, 150, "Home internet has been dropping"),
    "morning": ("15 07:00", morning_story, ("morning-check",), 165, "97 percent"),
    "app": ("15 14:00", app_story_gone, ("app-watch",), 150, stopped("Cain")),
}


def gone_phone(h, phone):
    h.hass.states.async_remove(PHONE) if phone == "missing" else h.set(PHONE, "unavailable")


@engine
@pytest.mark.parametrize("phone", ["missing", "unavailable"])
@pytest.mark.parametrize("watch", GONE_WAYS)
def test_a_push_the_phone_entity_did_not_take_is_never_noted_as_told(play, phone, watch):
    """The older action returns as if it went and nothing comes: so it is used once an hour at
    most, the thing stays untold, and it is told through the entity once that is back."""
    start, story, watches, back_after, words = GONE_WAYS[watch]

    async def gone(h):
        gone_phone(h, phone)
        back = asyncio.get_running_loop().call_later(back_after * 60, h.set, PHONE, "unknown")
        await story(h)
        back.cancel()

    house = play(start, gone, *watches)
    (_, message), = house.told
    assert words in message
    every = {"line": 5, "morning": 10, "app": 1}[watch]
    assert back_after <= minutes(house, start.split()[1])[0] <= back_after + every + 0.1
    assert [m for _, m in house.older] == [message] * 3
    times = [t for t, _ in house.older]
    assert all(timedelta(minutes=59) < b - a < timedelta(minutes=61) for a, b in zip(times, times[1:]))


@engine
@pytest.mark.parametrize("watch", GONE_WAYS)
def test_nothing_is_noted_as_told_while_no_way_to_the_phone_is_there(play, watch):
    """The older action missing as well: it is tried again and told once it can be."""
    start, story, watches, _, words = GONE_WAYS[watch]

    async def gone(h):
        gone_phone(h, "missing")
        h.hass.services.async_remove(*OLDER.split("."))
        back = asyncio.get_running_loop().call_later(45 * 60, h.set, PHONE, "unknown")
        await story(h)
        back.cancel()

    house = play(start, gone, *watches)
    (when, message), = house.told
    assert words in message and not house.older
    assert 45 <= minutes(house, start.split()[1])[0] <= 56
