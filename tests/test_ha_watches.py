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
A, B = n("sensor.line_check_a_packet_loss"), n("sensor.line_check_b_packet_loss")
DISK, GOOD = n("sensor.disk_use_percent"), n("sensor.last_good_backup")
MANAGER, EVENT = n("sensor.backup_manager_state"), n("event.backup")
CAIN, HARNESS, KEEPER = (n(f"binary_sensor.app_{i}_running") for i in ("one", "two", "three"))
UPDATE = {a: n(f"update.app_{i}_update") for a, i in ((CAIN, "one"), (HARNESS, "two"), (KEEPER, "three"))}
MEMORY = "input_text.app_watch_told"


def walk(x):
    if isinstance(x, dict):
        yield x
        x = list(x.values())
    if isinstance(x, list):
        for v in x:
            yield from walk(v)


OTHER_ACTIONS = {
    "morning-check": ("", "backup.create_automatic"),
    "app-watch": ("", "input_text.set_value", "homeassistant.save_persistent_states"),
}


def test_only_the_owners_phone_is_told():
    for name in FILES[1:]:
        for step in walk(load(name)):
            action = step.get("action", "")
            if action == "notify.send_message":
                assert step["target"] == {"entity_id": PHONE}
            elif action.startswith("notify."):
                assert action == NAMES.get("notify.old_action"), "another phone, or a new way out"
            else:
                assert action in OTHER_ACTIONS.get(name, ("",))
        assert "persistent_notification" not in json.dumps(load(name))


@pytest.mark.parametrize("name", ["line-watch", "app-watch"])
def test_the_push_comes_first_and_may_fail_loudly(name):
    """Its error is what makes the next try happen, so it must not be swallowed."""
    push = load(name)["actions"][0]
    assert push["action"] == "notify.send_message" and "continue_on_error" not in push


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
        self.told, self.tries, self.backups = [], [], []
        self.push_down, self.push_takes = False, 0
        self.on_backup = None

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
        self.set(app, state)
        if updating is not None:
            self.set(UPDATE[app], "on", {"in_progress": updating})

    async def power_cut(self, minutes, *watches):
        """Home Assistant dies with no goodbye and starts again on what it had on disk."""
        jumping, self.selector.clock = self.selector.clock, None
        await self.hass.async_block_till_done()  # files written long before, by this clock
        await self.hass.async_stop(force=True)
        self.hass = (await make(self.selector, self.hass.config.config_dir, self)).hass
        for app in UPDATE:  # nothing is known of the Apps until the Supervisor has answered
            self.app(app, "unavailable")
        self.selector.clock = jumping
        await self.wait(minutes * 60)
        await self.add(*watches)

    async def add(self, *names):
        """All automations of a house go in with one call: Home Assistant sets each part up once."""
        jumping, self.selector.clock = self.selector.clock, None  # setting up uses real threads
        automations = []
        for name in names:
            cfg = load(name)
            if name == "line-is-bad":
                sensor = {k: v for k, v in cfg.items() if k in ("name", "state")}
                sensor["delay_off"] = cfg["additional_options"]["delay_off"]
                assert await async_setup_component(self.hass, "template", {"template": [{"binary_sensor": [sensor]}]})
                continue
            if sys.platform == "win32":  # Windows spells "no leading zero" another way
                cfg = json.loads(re.sub(r"%-(?=[A-Za-z])", "%#", json.dumps(cfg)))
            automations.append(cfg | {"id": name})
            if name == "app-watch":
                memory = {"input_text": {MEMORY.split(".")[1]: {"name": "App watch told"}}}
                assert await async_setup_component(self.hass, "input_text", memory)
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
    house = copy.copy(house) if house else House(hass, selector)  # the lists stay the same ones
    house.hass = hass

    async def send(call):
        house.tries.append(house.now())
        if house.push_down:
            await house.wait(10)
            raise HomeAssistantError("push service did not answer")
        await house.wait(house.push_takes)
        assert call.data["entity_id"] in (PHONE, [PHONE])
        house.told.append((house.now(), call.data["message"].strip()))

    async def old_way(call):
        house.told.append((house.now(), call.data["message"].strip()))

    async def create(call):
        house.backups.append(house.now())
        if house.on_backup:
            await house.on_backup(house)

    async def save(call):
        jumping, selector.clock = selector.clock, None  # writing a file uses a real thread
        await restore_state.RestoreStateData.async_save_persistent_states(hass)
        selector.clock = jumping

    hass.services.async_register("homeassistant", "save_persistent_states", save)
    hass.services.async_register("notify", "send_message", send)
    if n("notify.old_action") != "notify.old_action":
        hass.services.async_register("notify", n("notify.old_action").split(".")[1], old_way)
    hass.services.async_register("backup", "create_automatic", create)
    hass.set_state(core.CoreState.running)
    # A quiet house: every reading in, a good backup overnight.
    house.loss(0.0, 0.0)
    house.set(DISK, 21.7)
    house.set(MANAGER, "idle")
    house.backup_event("completed")
    house.good(house.now().replace(hour=5, minute=20))
    for app in UPDATE:
        house.app(app, "on", updating=False)
    for extra, state in NAMES.get("extra_states", {}).items():
        house.set(extra, state)
    return house


@pytest.fixture
def play(tmp_path, caplog):
    """play(start, story): runs the story in a new house whose clock starts there."""

    def run(start, story, *watches):
        at = datetime.strptime("2026-12-" + start, "%Y-%m-%d %H:%M").replace(tzinfo=ZONE)
        selector = Jump()
        loop = asyncio.SelectorEventLoop(selector)

        async def main(clock):
            house = await make(selector, tempfile.mkdtemp(dir=tmp_path))
            await house.add(*watches)
            selector.clock = clock
            await story(house)
            seen = copy.copy(house)  # what happens while it shuts down is not part of the story
            seen.told, seen.tries, seen.backups = house.told[:], house.tries[:], house.backups[:]
            selector.clock = None  # its last writes use real threads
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


# December 14 and 21, 2026 are Mondays. The check runs at 7:30.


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
@pytest.mark.parametrize("dead", [(DISK,), (A,), (B,), (DISK, A, B)])
@pytest.mark.parametrize("state", ["unknown", "unavailable"])
def test_a_missing_reading_is_told_once_on_mondays(play, dead, state):
    async def story(h):
        for e in dead:
            h.set(e, state)
        await h.until("14 23:00")
        h.good(h.now())
        await h.until("15 12:00")

    house = play("14 07:00", story, "morning-check")
    assert told(house) == ["The disk or line watch has no reading. Ask Cain to repair it."]


@engine
def test_restarted_just_before_the_check(play):
    """Readings and backup manager not up yet at 7:30 on a Monday: they are waited for."""

    async def story(h):
        for e in (DISK, A, B):
            h.set(e, "unknown")
        h.set(MANAGER, "blocked")
        await h.until("14 07:33")
        h.loss(0.0, 0.0)
        h.set(DISK, 96.0)
        h.set(MANAGER, "idle")
        await h.until("14 12:00")

    house = play("14 07:29", story, "morning-check")
    assert len(house.told) == 1 and "96 percent" in told(house)[0] and not house.backups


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
    assert not house.tries and not house.backups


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
LOST = ("Backups are behind. Home Assistant can't say when the last good one was. "
        "Open Settings, System, Backups and tap Back up now.")


@engine
@pytest.mark.parametrize("what, after, message, at", [
    ("lands", 23, None, None),       # the skipped night, 25 hours 24 minutes old at 7:30
    ("lands", 80, None, None),       # a slow upload is not a fault
    ("fails", 0, None, None),        # the backup-failed alert tells these two
    ("fails", 90, None, None),
    ("refused", 0, BEHIND, "8:30"),
    ("unreadable", 5, LOST, "8:30"),
    ("lands", 60 * 47, BEHIND, "9:30"),  # hung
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
        await h.until("15 20:00")

    house = play("15 07:00", story, "morning-check")
    assert told(house) == ([message] if message else []) and not house.backups


@engine
@pytest.mark.parametrize("state", ["unknown", "unavailable"])
def test_no_backup_time_at_all_counts_as_old(play, state):
    async def story(h):
        h.set(GOOD, state)
        h.on_backup = backup("lands", 20)
        await h.until("15 20:00")

    house = play("15 07:00", story, "morning-check")
    assert len(house.backups) == 1 and not house.told


# The App watch.


def stopped(name, verb="has"):
    return f"{name} {verb} stopped. In Home Assistant, open Settings, Apps, {name} and tap Start."


def back(name, verb="is"):
    return f"{name} {verb} running again."


def unsure(names, verb="is"):
    return (f"Home Assistant can't tell if {names} {verb} running. Ask Cain to look. "
            "If he doesn't answer, restart Home Assistant.")


def app_story(*steps):
    """Steps: minutes to let pass, or the arguments of House.app."""

    async def story(h):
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
    assert 15 <= first <= 16.1 and 307 <= second <= 308.1


@engine
@pytest.mark.parametrize("steps", [
    ((CAIN, "off"), 9.5, (CAIN, "on"), 60),                           # a backup stops it for 3 minutes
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
    assert told(house) == [stopped("Cain")] and 10 <= minutes(house, "14:00")[0] <= 11.1


@engine
def test_one_app_updating_does_not_hide_another_that_died(play):
    steps = ((CAIN, "off", True), (HARNESS, "off"), 25, (CAIN, "on", False), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Harness")] and 10 <= minutes(house, "14:00")[0] <= 11.1


@engine
def test_two_at_once_are_one_message(play):
    steps = ((CAIN, "off"), (HARNESS, "off"), 60, (CAIN, "on"), (HARNESS, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Cain and Harness", "have"), back("Cain and Harness", "are")]


@engine
def test_one_back_as_another_stops_is_one_message(play):
    steps = ((CAIN, "off"), 30, (HARNESS, "off"), 8, (CAIN, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [stopped("Cain"), f"{stopped('Harness')} {back('Cain')}"]


@engine
@pytest.mark.parametrize("state", ["unavailable", "unknown"])
def test_no_reading_has_its_own_words_and_a_real_stop_is_still_told(play, state):
    """The Supervisor is gone for an hour; when it answers, Cain turns out to be stopped."""
    steps = ((CAIN, state), (HARNESS, state), (KEEPER, state), 60,
             (CAIN, "off"), (HARNESS, "on"), (KEEPER, "on"), 60, (CAIN, "on"), 60)
    house = play("15 14:00", app_story(*steps), "app-watch")
    assert told(house) == [unsure("Cain and Harness and Keeper", "are"),
                           back("Harness and Keeper", "are"), stopped("Cain"), back("Cain")]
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
def test_starting_and_dying_again_is_not_back(play):
    loop = ((CAIN, "on"), 1.5, (CAIN, "off"), 5) * 10
    house = play("15 14:00", app_story((CAIN, "off"), 20, *loop, (CAIN, "on"), 60), "app-watch")
    assert told(house) == [stopped("Cain"), back("Cain")]
    assert 87 <= minutes(house, "14:00")[1] <= 88.1  # after the last start, not the first


@engine
@pytest.mark.parametrize("after", ["on", "off"])
def test_a_power_cut_right_after_the_message(play, after):
    """What he was told is on disk: "back" still comes, and "stopped" does not come again."""

    async def story(h):
        h.app(CAIN, "off")
        await h.wait(12 * 60)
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
def test_without_its_helper_it_speaks_once_an_hour(play):
    async def story(h):
        await h.hass.data["input_text"].component.async_remove_entity(MEMORY)
        h.app(CAIN, "off")
        await h.wait(179 * 60)

    house = play("15 14:00", story, "app-watch")
    assert told(house) == [stopped("Cain")] * 2
