"""The home alerts (home-assistant/alerts/): Apps, disk, backups, told to the owner's phone.

The first two tests run anywhere. The rest run the very files in Home Assistant's own engine, on
a made-up clock that jumps from timer to timer, with a fake phone. The required checks skip
those; .github/workflows/home-alerts.yml runs them when these files change. By hand:

    pip install homeassistant freezegun        # Python 3.14, in a throwaway folder
    python -m pytest tests/test_home_alerts.py

Last run on 2026.12.2. On Windows that install does not finish: add --no-deps, and then the
packages the imports ask for.
"""

import asyncio
import re
import selectors
import shutil
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import yaml

DIR = Path(__file__).resolve().parents[1] / "home-assistant" / "alerts"


class Blueprint(yaml.SafeLoader):
    pass


Blueprint.add_constructor("!input", lambda loader, node: f"!input {node.value}")


def load(name):
    return yaml.load((DIR / f"{name}.yaml").read_text("utf-8"), Blueprint)


INPUTS = [x["use_blueprint"]["input"] for x in load("alerts")]
HELPERS = load("helpers")
PHONE = "notify.owner_phone"
APPS = CAIN, HARNESS, KEEPER = [f"binary_sensor.app_{i}_running" for i in ("one", "two", "three")]
DISK, GOOD = "sensor.disk_use_percent", "sensor.last_good_backup"


def slug(name):
    return name.lower().replace(" ", "_")


def walk(x):
    if isinstance(x, dict):
        yield x
        x = list(x.values())
    for v in x if isinstance(x, list) else []:
        yield from walk(v)


def test_it_only_tells_only_his_phone_and_nothing_can_hold_it():
    alert = load("alert")
    steps = [s for s in walk(alert["actions"]) if "action" in s]
    assert [(s["action"], s.get("target", {}).get("entity_id")) for s in steps] == [
        ("system_log.write", None),
        ("notify.send_message", "!input phone"), ("input_boolean.turn_on", "!input told"),
        ("notify.send_message", "!input phone"), ("input_boolean.turn_off", "!input told")]
    assert not [s for s in walk(alert) if "continue_on_error" in s or "delay" in s]
    assert "conditions" not in alert and (alert["mode"], alert["max_exceeded"]) == ("single", "warning")
    assert not re.search("ping|packet|persistent", (DIR / "alert.yaml").read_text("utf-8"), re.I)


def test_each_alert_has_its_own_helper_and_toggle():
    assert [x["trouble"] for x in INPUTS] == [f"binary_sensor.{slug(h['name'])}" for h in HELPERS["template"]]
    assert [x["told"] for x in INPUTS] == [f"input_boolean.{slug(t['name'])}" for t in HELPERS["input_boolean"]]
    assert len({x["told"] for x in INPUTS}) == len({x["trouble"] for x in INPUTS}) == 5
    assert [timedelta(minutes=x["waited"]) for x in INPUTS] == [
        timedelta(**h["additional_options"]["delay_on"]) for h in HELPERS["template"]]
    assert all(set(t) == {"name"} for t in HELPERS["input_boolean"])  # a first value would undo the restore
    assert {x["phone"] for x in INPUTS} == {PHONE}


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

ZONE, UTC = ZoneInfo("America/New_York"), ZoneInfo("UTC")


class Jump(selectors.SelectSelector):
    """A selector that moves the clock on instead of waiting."""

    clock = None

    def select(self, timeout=None):
        ready = super().select(0 if self.clock else timeout)
        if self.clock and not ready:  # a hair past it, and never standing still, as in life
            self.clock.tick(timedelta(seconds=(timeout or 0) + 0.0001))
        return ready


class House:
    """A Home Assistant with the alerts in it and a fake phone. A story is a list of steps: a
    number is minutes to let pass, anything else a method here and its arguments."""

    def __init__(self, selector, rename):
        self.selector, self.hass, self.rename = selector, None, rename
        self.told, self.tries, self.line = [], 0, "ok"
        self.unhung = asyncio.Event()

    async def play(self, *steps):
        for step in steps:
            if isinstance(step, tuple):
                done = getattr(self, step[0])(*step[1:])
                if asyncio.iscoroutine(done):
                    await done
            else:
                await asyncio.sleep(step * 60)

    def set(self, entity_id, state):
        self.hass.states.async_set(entity_id, str(state))

    def gone(self, entity_id):
        self.hass.states.async_remove(entity_id)

    def backup(self, hours_ago=0):
        when = dt_util.utcnow() - timedelta(hours=hours_ago)
        self.set(GOOD, when.isoformat("T", "seconds"))

    def push(self, line):
        """What becomes of a push from now on: "ok", "fails" (Home Assistant reports it failed),
        "late" (it arrives, but Home Assistant reports it failed), "dropped" (lost further on,
        with no error) or "hangs" (the send waits until the next change of line)."""
        self.line = line
        if line != "hangs":
            self.unhung.set()
            self.unhung = asyncio.Event()

    def save(self):
        return self.calmly(restore_state.RestoreStateData.async_save_persistent_states(self.hass))

    async def calmly(self, work):
        """Real threads write files, so the clock must not jump meanwhile."""
        jumping, self.selector.clock = self.selector.clock, None
        await work
        self.selector.clock = jumping

    async def restart(self, minutes, clean=True):
        """Home Assistant starts again, and for so long has no reading of anything. Without
        "clean" the power was cut: only what an earlier save wrote is left."""
        states = {s.entity_id: s.state for s in self.hass.states.async_all()}
        if clean:
            await self.save()
        disk = Path(self.hass.config.config_dir) / ".storage" / "core.restore_state"
        kept = disk.read_bytes()
        old, self.hass = self.hass, None
        await self.calmly(old.async_block_till_done())  # hours pass here while a slow disk still writes
        await self.calmly(old.async_stop(force=True))
        disk.write_bytes(kept)
        fresh = [*APPS, DISK, GOOD, PHONE]
        await self.calmly(make(self, old.config.config_dir, dict.fromkeys(fresh, "unavailable")))
        await self.play(minutes)
        for e in fresh:
            self.set(e, states[e])


async def make(house, tmp, states):
    hass = core.HomeAssistant(str(tmp))
    hass.config.config_dir = str(tmp)
    hass.config.time_zone = str(ZONE)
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
        if house.hass is not hass:  # one that was switched off keeps its timers here, but no hands
            return
        assert call.data["entity_id"] in (PHONE, [PHONE])
        house.tries += 1
        if house.line == "hangs":
            await house.unhung.wait()
        phone = hass.states.get(PHONE)
        if not phone or phone.state == "unavailable":
            return  # Home Assistant drops it with no error
        if house.line == "dropped":
            return  # the phone's service loses it and says nothing
        if house.line != "fails":
            house.told.append((dt_util.utcnow(), call.data["message"].strip()))
        if house.line != "ok":
            raise HomeAssistantError("push service: no")

    hass.services.async_register("notify", "send_message", send)
    assert await async_setup_component(hass, "system_log", {})
    hass.set_state(core.CoreState.running)
    for entity_id, state in states.items():
        house.set(entity_id, state)
    toggles = {slug(t["name"]): {} for t in HELPERS["input_boolean"]}
    assert await async_setup_component(hass, "input_boolean", {"input_boolean": toggles})
    names = {h["name"]: house.rename.get(h["name"], h["name"]) for h in HELPERS["template"]}
    sensors = [{"name": names[h["name"]], "state": h["state"], **h["additional_options"]} for h in HELPERS["template"]]
    assert await async_setup_component(hass, "template", {"template": [{"binary_sensor": sensors}]})
    folder = Path(tmp) / "blueprints" / "automation" / "HyndeSyte"
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(DIR / "alert.yaml", folder)
    alerts = [x | {"id": str(i)} for i, x in enumerate(load("alerts"))]
    for old, new in names.items():
        for x in alerts:
            if x["use_blueprint"]["input"]["trouble"] == f"binary_sensor.{slug(old)}":
                x["use_blueprint"]["input"]["trouble"] = f"binary_sensor.{slug(new)}"
    assert await async_setup_component(hass, "automation", {"automation": alerts})
    assert [s.state for s in hass.states.async_all("automation")] == ["on"] * 5, "a file was refused"
    await hass.async_block_till_done()


@pytest.fixture
def play(tmp_path, caplog):
    """play(start, *steps): runs a story in a new, quiet house whose clock starts there. After an
    hour of quiet, its first step comes at `start`. Returns the messages as (minutes, text).
    `rename` gives helpers other names, as a house may."""

    def run(start, *steps, log_ok=False, rename=None):
        at = datetime.strptime(start, "%Y-%m-%d %H:%M").replace(tzinfo=ZONE).astimezone(UTC)
        selector = Jump()
        loop = asyncio.SelectorEventLoop(selector)

        async def main(clock):
            house = House(selector, rename or {})
            good = (at - timedelta(hours=5)).isoformat()
            await make(house, tempfile.mkdtemp(dir=tmp_path),
                       dict.fromkeys(APPS, "on") | {DISK: "21.7", PHONE: "unknown", GOOD: good})
            selector.clock = clock
            await house.play(60)
            assert house.tries == 0  # a first start says nothing
            await house.play(*steps)
            seen = house.told[:]  # its shutting down is not part of the story
            selector.clock = None
            await house.hass.async_stop(force=True)
            return seen

        with freezegun.freeze_time((at - timedelta(hours=1)).replace(tzinfo=None)) as clock:
            try:
                seen = loop.run_until_complete(main(clock))
            finally:
                loop.close()
        wrong = [r.getMessage() for r in caplog.records if r.levelname in ("WARNING", "ERROR")
                 and re.match(r"homeassistant\.(comp|help)", r.name) and "push service:" not in r.getMessage()]
        assert log_ok or not wrong
        return [((t - at).total_seconds() / 60, m) for t, m in seen]

    return run


OVER = {i["title"]: i["over_message"] for i in INPUTS}
CAIN_OVER = OVER["Cain"]


def start(title, since):
    text = next(i["message"] for i in INPUTS if i["title"] == title)
    return text.replace("{{ since }}", since)


def texts(told):
    return [m for _, m in told]


DAY = "2026-12-16 14:00"  # a Wednesday
CAIN_AT_2 = start("Cain", "Wednesday, 2:00 PM")


@engine
def test_one_push_when_it_starts_and_one_when_it_is_over(play):
    told = play(DAY, ("set", CAIN, "off"), 180, ("set", CAIN, "on"), 180)
    assert texts(told) == [CAIN_AT_2, CAIN_OVER]
    assert 30 <= told[0][0] <= 36 and 190 <= told[1][0] <= 196


@engine
@pytest.mark.parametrize("steps", [
    [("set", CAIN, "off"), ("set", HARNESS, "off"), ("set", KEEPER, "off"), 29,  # backup or update
     *[("set", a, "on") for a in APPS]],
    [("set", CAIN, "unavailable"), 29, ("set", CAIN, "on")],
    [("set", DISK, "84.9")],
    [("set", DISK, "97"), 9, ("set", DISK, "84")],
    [("backup", 25.9), 95, ("backup",)],  # late for 89 minutes, then repaired
], ids=["apps", "no reading", "disk", "disk spike", "backup"])
def test_what_is_fine_or_short_is_not_told(play, steps):
    assert play(DAY, *steps, 300) == []


@engine
@pytest.mark.parametrize("title, entity, bad, since", [
    *[(t, a, s, "Wednesday, 2:00 PM") for t, a in zip(OVER, APPS) for s in ("off", "unavailable", "unknown", None)],
    *[(list(OVER)[3], DISK, s, "Wednesday, 2:00 PM") for s in ("85.0", "unavailable", "unknown", "", "nan", "full", None)],
    *[("Backups", GOOD, s, "Wednesday, 2:00 PM")
      for s in ("unavailable", "unknown", "", "soon", "17", "2027-01-05T05:00:00+00:00", "2026-13-45T99:00:00", None)],
])
def test_trouble_and_no_reading_are_told_never_taken_for_fine(play, title, entity, bad, since):
    fine = {DISK: ("set", DISK, "20")}.get(entity, ("backup",) if entity == GOOD else ("set", entity, "on"))
    told = play(DAY, ("gone", entity) if bad is None else ("set", entity, bad), 120, fine, 120)
    assert texts(told) == [start(title, since), OVER[title]]


@engine
def test_a_backup_is_told_90_minutes_after_its_26_hours(play):
    told = play(DAY, ("backup", 23.99), 225, ("backup",), 60)
    assert texts(told) == [start("Backups", "Wednesday, 4:01 PM"), OVER["Backups"]]
    assert 210 <= told[0][0] <= 216


@engine
def test_a_send_home_assistant_reports_as_failed_is_tried_again_until_it_goes(play):
    told = play(DAY, ("push", "fails"), ("set", CAIN, "off"), 13 * 60, ("backup",), 13 * 60, ("push", "ok"), 60,
                ("push", "fails"), ("set", CAIN, "on"), 300, ("push", "ok"), 60)
    assert texts(told) == [CAIN_AT_2, CAIN_OVER]
    assert 0 <= told[0][0] - 26 * 60 <= 5 and 0 <= told[1][0] - 32 * 60 <= 5


@engine
def test_a_push_that_dropped_further_on_with_no_error_is_not_seen_or_sent_again(play):
    """Only a failure Home Assistant reports is tried again. One lost after that counts as sent."""
    told = play(DAY, ("push", "dropped"), ("set", CAIN, "off"), 45, ("push", "ok"), 120, ("set", CAIN, "on"), 60)
    assert texts(told) == [CAIN_OVER]


@engine
def test_a_send_that_hangs_holds_the_next_looks_off_and_each_is_a_warning(play, caplog):
    told = play(DAY, ("push", "hangs"), ("set", CAIN, "off"), 60, ("push", "ok"), 60, log_ok=True)
    assert texts(told) == [CAIN_AT_2] and 60 <= told[0][0] <= 61
    held = [r for r in caplog.records if r.levelname == "WARNING" and "Already running" in r.getMessage()]
    assert 4 <= len(held) <= 6 and {r.name for r in held} == {"homeassistant.components.automation.alert_cain"}


@engine
def test_a_push_that_came_but_was_called_failed_comes_again(play):
    """The one repeat there is, and it ends with the fault."""
    told = play(DAY, ("push", "late"), ("set", CAIN, "off"), 42, ("push", "ok"), 120)
    assert set(texts(told)) == {CAIN_AT_2} and 2 <= len(told) <= 4


@engine
def test_what_is_over_before_the_line_is_back_is_not_told_and_what_is_not_is(play):
    told = play(DAY, ("push", "fails"), ("set", CAIN, "off"), ("set", KEEPER, "off"), 90,
                ("set", CAIN, "on"), 60, ("push", "ok"), 60)
    assert texts(told) == [start("Keeper", "Wednesday, 2:00 PM")]


@engine
@pytest.mark.parametrize("phone", ["unavailable", None])
def test_a_phone_that_is_away_for_a_day_is_told_when_it_is_back_and_logged_once_an_hour(play, caplog, phone):
    away = ("gone", PHONE) if phone is None else ("set", PHONE, phone)
    told = play(DAY, away, ("set", CAIN, "off"), 12 * 60, ("backup",), 12 * 60, ("set", PHONE, "unknown"), 60)
    assert texts(told) == [CAIN_AT_2] and told[0][0] >= 24 * 60
    lines = [r for r in caplog.records if r.name == "home_alerts"]
    assert {r.levelname for r in lines} == {"ERROR"}
    cain = [r.getMessage() for r in lines if r.getMessage().startswith("Alert: Cain:")]
    assert len(cain) == 24 and len(lines) == 5 * 24  # each alert, once an hour, for its 24 hours
    assert cain[0] == f"Alert: Cain: the phone's entity {PHONE} is missing or unavailable, so nothing is sent"


@engine
def test_two_troubles_are_two_messages(play):
    told = play(DAY, ("set", CAIN, "off"), ("set", DISK, "91"), 60, ("set", CAIN, "on"), 60)
    assert texts(told) == [start("Home Assistant's disk", "Wednesday, 2:00 PM"), CAIN_AT_2, CAIN_OVER]


@engine
@pytest.mark.parametrize("title, entity, good, bad, up", [
    ("Cain", CAIN, "on", "off", 8), (list(OVER)[3], DISK, "81", "86", 55)])
def test_what_comes_and_goes_is_one_message_and_one_end(play, title, entity, good, bad, up):
    """The end comes after 10 good minutes in a row; for the disk, after an hour."""
    flap = [("set", entity, good), up, ("set", entity, bad), 7] * 6
    told = play(DAY, ("set", entity, bad), 40, *flap, ("set", entity, good), 90)
    assert texts(told) == [start(title, "Wednesday, 2:00 PM"), OVER[title]]
    assert told[1][0] >= 40 + 6 * (up + 7) + up


@engine
@pytest.mark.parametrize("rename", [{}, {"Disk needs a look": "Disk wants room"}], ids=["as named", "renamed"])
def test_a_disk_that_hovers_at_85_is_one_message_until_it_is_below_82(play, rename):
    hover = [("set", DISK, "84"), 90, ("set", DISK, "82"), 90, ("restart", 3), 90, ("set", DISK, "86"), 90]
    told = play(DAY, ("set", DISK, "85"), 60, *hover, ("set", DISK, "84"), 90, ("set", DISK, "81.9"), 90,
                rename=rename)
    disk = list(OVER)[3]
    assert texts(told) == [start(disk, "Wednesday, 2:00 PM"), OVER[disk]]


@engine
def test_a_restart_in_the_middle_loses_and_repeats_nothing(play):
    told = play(DAY, ("push", "fails"), ("set", CAIN, "off"), 60, ("restart", 3), 20, ("push", "ok"), 20,
                ("restart", 3), 60, ("set", CAIN, "on"), 5, ("restart", 3), 60, ("restart", 3), 60)
    # The helper began again at the restart, at 3:00 PM, so all it can say is "at least" since 2:30.
    assert texts(told) == [start("Cain", "Wednesday, 2:30 PM"), CAIN_OVER]


@engine
def test_a_restart_that_takes_long_to_read_anything_is_not_an_alarm(play):
    assert play(DAY, ("restart", 9), 120, ("restart", 3), 300) == []


@engine
def test_a_power_cut_right_after_a_push_repeats_it_once(play):
    told = play(DAY, ("set", CAIN, "off"), 29, ("save",), 8, ("restart", 3, False), 120,
                ("set", CAIN, "on"), 60)
    assert [m.split(",")[0] for m in texts(told)] == ["Cain has stopped"] * 2 + [CAIN_OVER]


@engine
@pytest.mark.parametrize("day", ["2026-11-01 00:30", "2027-03-14 01:15"])
def test_the_clock_change_moves_nothing(play, day):
    """Only elapsed time counts: 29 minutes is no trouble, 26 hours is, in clock time or not."""
    told = play(day, ("backup", 2), ("set", CAIN, "off"), 29, ("set", CAIN, "on"), 24 * 60 - 29, 89, 10, ("backup",), 60)
    assert [m.split(",")[0] for m in texts(told)] == ["Backups are behind", OVER["Backups"]]
    assert 1530 <= told[0][0] <= 1536


@engine
def test_a_missing_helper_or_toggle_stops_only_its_own_alert(play):
    told = play(DAY, ("gone", "input_boolean.told_about_disk"), ("gone", "binary_sensor.keeper_needs_a_look"),
                ("set", CAIN, "off"), 60, log_ok=True)
    assert texts(told) == [CAIN_AT_2]
