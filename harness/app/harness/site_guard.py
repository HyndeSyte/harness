"""When a device of his stops being able to change his calendar from his site. site_taps.py and site_words.py say who may
tap; this file says when that ends: his "Remove this device" under a line in Discord, or a pause once a device made LIMIT
changes WITHIN an hour, which only his "Go on" in Discord ends. An answer to an invitation counts as a change: each one can
send a mail. Both are read before a change starts. Right before each of its writes only a removal is read again (gone).
An ordinary press from his site counts like a signed tap (site_press.py keeps whose it was, and counts it when he presses).
A tap of his in Discord never comes from a device and is never held up here.

Always true:
- What can't be read counts as not allowed: a change whose approval was used up by a site tap is written only when the App
  can read which device's. Only an approval used up outside the range of his site's ids is his tap in Discord.
- A removal holds from the moment his tap is in (Guard.tapped), is never undone by anything else (site_words.Devices._move),
  and is finished after a stop ("closing"). One cut off before that is carried out again by the App (repeats), and holds
  from the start on. It holds too when older records are put back: Discord says it then (site_words.Devices, believed).
  He hears of each tap on these buttons once, however often it is taken.
- A change that began is never stopped by a pause. A removal between two of its writes puts the first back, and he is told.
- A pause never stops an Undo, and his tap in Discord always undoes. One asked for on a device he has removed since stops
  before its next write (undo_gone), and he hears what was put back and gets its Undo button again.
- A button whose tap can't be found is never taken for his tap in Discord.
- While a device's message in Discord still has to be read (ledger.unread), nothing that came from that device is written,
  and nothing of it refused. It waits where it is (waits, holds), and everything that isn't from such a device goes on.
- After a start that is so for each listed device until it was read once: the records may be older than his Remove, and only
  the message says so then (believe). One read since the start isn't read for it again.
- He is asked anew for a device only after the message that asked before was read, marked over, or is gone. One that can't
  be read, whatever Discord answers, changes nothing about the device.

In the ledger's meta, so a restart forgets nothing:
- site_change_by:<proposal> = {"device", "press", "label", "counts"}: the site tap that took a card, kept in the write
  that claims it. It holds only when that very tap used the card up: a card answered in Discord is nobody's device.
- site_pause:<device> = {"id", "n", "label", "told"}. No time ends it, so no clock does. An unreadable one is a pause.
- site_undo:<change, or other row's key> = the device its Undo was asked for on; none for his tap or words in Discord.
- site_from:<job> = the device a request was typed on, "" when Cain's link couldn't say.
- site_press_job:<job> = where a job came from, written with the job (ledger.ORIGIN). None kept: no one's, never his words.
  A job from before that was so gets one at the start, where its own rows say it is his (fill_origins)."""
from __future__ import annotations

import json
import logging
import re
import secrets
from collections.abc import Callable
from datetime import datetime, timedelta

from . import effects, handover, scrub, site_words
from .cain_relay import LinkError, device_id
from .discord_api import DiscordError, components
from .ledger import ORIGIN, TYPED, LedgerError, iso

log = logging.getLogger(__name__)

# A card his site can answer is one change on one day (site_change._one_day), a tap each. The longest list one message
# may hold is 12 (effects.MAX_CHANGES), so a season's whole list and eight more in one sitting stay under it.
LIMIT, WITHIN = 20, timedelta(hours=1)
AGAIN = timedelta(minutes=1)               # before a message Discord didn't take is tried again
SOON, LONG = timedelta(seconds=15), timedelta(hours=1)      # until a device's message is tried again; until he hears of it
REMIND = timedelta(days=1)                 # a paused device that tries again after this long: he is asked again
OFF, ON = "k:dev:off:", "k:dev:on:"
REMOVE_LABEL, GO_ON_LABEL = "Remove this device", "Go on"

# States of a change that say nothing of it is on his calendar. Any other counts for a pause, a new one too (written).
NOTHING_LANDED = frozenset(("refused", "failed", "not_landed", "stale", "changed", "gone", "exists", "fence_refused",
                            "whole_series", "rule_changed", "auth", "mismatch", "no_credentials", "no_key", "denied"))
UNDER_WAY = ("sending", "settling", "unverified")      # these count however old they are
# One whose time isn't there whole, its zone included, counts.
_N = "[0-9]"
RECENT = f"(value>? OR value NOT GLOB '2{_N * 3}-{_N * 2}-{_N * 2}T{_N * 2}:{_N * 2}:{_N * 2}*+{_N * 2}:{_N * 2} *')"

# Each follows "because", and a full stop follows it.
REMOVED = "it came from a device that may not change your calendar any more"
PAUSED = (f"it came from a device that is paused: it made {LIMIT} changes or answers within an hour. Tap Go on in my "
          "message about it, then say the change once more")
UNKNOWN = "I can't tell where this came from. Say it once more"
ENDS = (REMOVED, UNKNOWN)                  # these also end a change between two of its writes: what landed goes back
NOT_READ = "I can't read my message about the device it came from in Discord yet, so I can't tell whether you removed it"
# On a card that comes back, when what he tapped can't go on from that device any more.
BACK = "Not done yet: the device you tapped on was removed or paused. Tap Apply in Discord to do it."
# Said on his site, under his tap: what he tapped stays open there.
PAUSED_HERE = ("That tap wasn't taken: this device is paused, because it made {n} changes or answers within an hour. "
               "To go on, tap Go on in my message in Discord. What you tapped is still open, and Undo still works.")
ONLY_DISCORD = "That button is tapped in Discord only."


def _json(ledger, key: str) -> dict | None:
    """None when there is no such row; {} when it can't be read."""
    raw = ledger.get_meta(key)
    try:
        got = json.loads(raw) if raw is not None else None
    except ValueError:
        got = {}
    return got if got is None or isinstance(got, dict) else {}


def _name(device: str, label=None) -> str:
    return f"{label or 'That device'} (ID {site_words.code(device)})"


def _devices(ledger) -> site_words.Devices:
    return site_words.Devices(ledger, None, None, None)      # its rows only: nothing here asks Discord


def mark(ledger, proposal: str, tap, press: int, db) -> None:
    ledger.set_meta(f"site_change_by:{proposal}", json.dumps(
        {"device": tap.device, "press": press, "label": tap.label, "counts": True}), db)


NOBODY = {"device": "", "label": None}     # what can't be read: a device that counts for nothing


def _outside(press) -> bool:
    """Whether that is surely not a press from his site: a number outside the range his site's ids are in."""
    try:
        return not handover.SITE_ID_MIN <= int(press) < handover.SITE_ID_MAX
    except (TypeError, ValueError):
        return False


def _by(ledger, proposal: str, over=()) -> dict:
    """The site tap or press that took this change, or {}: his tap in Discord, or none. `over`: changes asked already."""
    by = _json(ledger, f"site_change_by:{proposal}")
    cards = {r[0] for r in ledger.db.execute("SELECT consumed_update_id FROM approvals WHERE proposal_id=? AND "
                                             "consumed_update_id IS NOT NULL", (proposal,)).fetchall()}
    here = {c for c in cards if not _outside(c)}
    if by and isinstance(by.get("press"), int) and by["press"] in here and device_id(by.get("device")):
        return by
    if cards:                    # his tap in Discord only when all are from outside
        return NOBODY if len(here) > 1 else _press(ledger, here.pop()) if here else {}
    if by is not None:
        return NOBODY
    # No card of its own: where its job came from says it. Nothing kept is no one's, never his words.
    row = ledger.db.execute("SELECT job_id FROM proposals WHERE id=?", (proposal,)).fetchone()
    if row is None:
        return NOBODY
    press = ledger.origin(row[0])
    if press is None:
        log.warning("a job's origin is not kept: it counts as no device's")
        return NOBODY
    if press == TYPED:                         # words typed on his site: that device's, whether or not a card came between
        return {"device": typed_on(ledger, row[0]), "label": None}
    if press.startswith("of:"):      # the App put an earlier change forward again (runner.recard)
        return NOBODY if press[3:] in over else _by(ledger, press[3:], (*over, proposal))
    return _press(ledger, press)


def _press(ledger, press) -> dict:
    """Whose ordinary press this was, or {}: not one from his site. It was counted at the press, so not again here."""
    if not press:
        return {}
    raw = ledger.get_meta(f"site_press:{press}")
    if raw is None:
        if _outside(press):
            return {}
        log.warning("a press from his site is not found: it counts as no device's")
        return NOBODY
    try:
        got = json.loads(raw.partition(" ")[2])
        return {"device": device_id(got["device"]), "label": got.get("label"), "counts": False, "pressed": True}
    except (ValueError, TypeError, KeyError, AttributeError):
        return NOBODY


def _pressed(ledger, kind: str, target: str):
    """The tap that last used a button of this kind and target (0: his words did); "missing" when none did, which _press
    takes for no device: never for his tap in Discord."""
    r = ledger.db.execute("SELECT consumed_update_id FROM choices WHERE kind=? AND target=? AND consumed_update_id IS NOT "
                          "NULL ORDER BY consumed_at DESC, rowid DESC LIMIT 1", (kind, target)).fetchone()
    if r is None:
        log.warning("no tap is found for a %s button", kind)
    return r[0] if r else "missing"


def button(ledger, kind: str, target: str) -> str:
    """Whose press used that button last, as a job keeps it (site_press_job)."""
    return str(_pressed(ledger, kind, target) or "")


def carry(ledger, job: str, kind: str, target: str, db) -> None:
    """This job writes on his tap on that button, with no card of its own: whose press it was goes along."""
    ledger.set_origin(job, button(ledger, kind, target), db)


def typed_on(ledger, job: str) -> str:
    """The device a request was typed on. Its own row goes first, also when that says it isn't known."""
    own = ledger.get_meta(f"site_from:{job}")
    return device_id(own if own is not None else ledger.get_meta(
        f"site_from:{ledger.get_meta(f'job_parent:{job}') or job}"))


def fill_origins(ledger) -> None:
    """At each start: a job from before origins were kept (an update, or older records put back) is his own words when its
    rows show it: a message of his whose handover was kept in full, not typed on his site, or one the App made from such a
    one, and no button used from his site since that message. Any other stays unknown, so nothing more is written for it
    without his tap, or until his message is read in Discord again (Controller._handover)."""
    kept = "EXISTS(SELECT 1 FROM meta WHERE key=? || j.id)"
    plain = (f"INSERT INTO meta(key, value) SELECT ? || j.id, '' FROM jobs j WHERE NOT {kept} AND NOT EXISTS(SELECT 1 FROM "
             "meta WHERE key='job_flags:' || j.id AND value LIKE '%\"site\"%') AND NOT EXISTS(SELECT 1 FROM choices WHERE "
             "consumed_at>=j.created_at AND consumed_update_id>=? AND consumed_update_id<?) AND ")
    site = (ORIGIN, ORIGIN, handover.SITE_ID_MIN, handover.SITE_ID_MAX)
    with ledger.tx() as db:
        db.execute(f"{plain} j.message_id>0 AND {kept}", (*site, "job_origin:"))
        db.execute(plain + "j.message_id<0 AND j.kind IN ('message', 'message_part', 'message_again') AND EXISTS(SELECT 1 FROM "
                   "meta p JOIN meta o ON o.key=? || p.value WHERE p.key='job_parent:' || j.id AND o.value='')", (*site, ORIGIN))


def from_site(ledger, kind: str, target: str) -> bool:
    """Whether the tap that last used that button came from his site."""
    return bool(_press(ledger, _pressed(ledger, kind, target)))


def why_button(ledger, kind: str, target: str) -> str:
    """`why` for what a button sets going that isn't a change of its own."""
    return _why(ledger, _press(ledger, _pressed(ledger, kind, target)))


def why(ledger, proposal: str) -> str:
    """Before it starts: why the device it came from can't change his calendar now, or ""."""
    return _why(ledger, _by(ledger, proposal))


def gone(ledger, proposal: str) -> str:
    """The same right before each write of one that began. A pause doesn't stop it there: it would be left half done."""
    return _why(ledger, _by(ledger, proposal), paused=False)


def _why(ledger, by: dict, paused: bool = True) -> str:
    if not by:
        return ""
    if not by.get("device"):
        return UNKNOWN
    if not _devices(ledger)._held(str(by.get("device")), changes=True):
        return REMOVED
    if by["device"] in _unread(ledger):        # what writes asks `waits` first; this is for one that didn't
        return NOT_READ
    return PAUSED if paused and ledger.get_meta(f"site_pause:{by['device']}") is not None else ""


def _unread(ledger) -> dict:
    return getattr(ledger, "unread", None) or {}


def holds(ledger, device) -> bool:
    """Whether what came from this device waits: its message still has to be read. From when is kept."""
    unread = _unread(ledger)
    if device not in unread:
        return False
    unread[device] = unread[device] or ledger.now()
    return True


def waits(ledger, change: str = "", undo: str = "", button: tuple = ()) -> bool:
    """The same for a change, an Undo asked for, or what a button (kind, target) set going: its row stays as it is."""
    if not _unread(ledger):
        return False
    return holds(ledger, _by(ledger, change).get("device") if change else ledger.get_meta(f"site_undo:{undo}") if undo else
                 _press(ledger, _pressed(ledger, *button)).get("device"))


def undoing(ledger, what: str, db, took: int) -> None:
    """His Undo of this is asked for now: kept with the device it was tapped on (Controller._press_inner says). `took`: how
    many rows that same write took up. With none, it was asked for before, and whose that was stays as it is."""
    if not took:
        return
    device = ledger.pressing
    if device is None:
        db.execute("DELETE FROM meta WHERE key=?", (f"site_undo:{what}",))
    else:
        ledger.set_meta(f"site_undo:{what}", device, db)


def undo_gone(ledger, what: str) -> str:
    """Right before each write of that Undo: REMOVED once its device is, or "". A pause never stops it."""
    device = ledger.get_meta(f"site_undo:{what}")
    return "" if device is None else _why(ledger, {"device": device}, paused=False)


def before(ledger, proposal: str) -> str:
    """The same, before a change starts: this is where a device that has reached LIMIT stops."""
    by = _by(ledger, proposal)
    return why(ledger, proposal) or (PAUSED if by and not by.get("pressed") and over(
        ledger, by["device"], by.get("label")) else "")


def written(ledger, device: str, but: str = "") -> int:
    """How many changes from this device were written within the hour, and answers sent, `but` the tap in hand. One whose
    time is ahead of the clock counts too, so a clock set back takes none away."""
    since = iso(ledger.now() - WITHIN)
    n = sum(1 for _ in _answers(ledger, device, but)) + sum(1 for _ in _presses(ledger, device))
    for r in ledger.db.execute(
            "SELECT c.* FROM calendar_changes c WHERE c.created_at>? OR c.updated_at>? OR c.state IN "
            f"{UNDER_WAY}", (since, since)).fetchall():
        landed = _landed(r)
        if r["state"] not in UNDER_WAY and (landed is None or max(landed, r["created_at"]) <= since):
            continue
        by = _by(ledger, r["proposal_id"])
        # One that can't be read may be this device's, but only for its hour.
        n += by.get("counts") is not False and (by.get("device") == device or _its(by, device) and max(
            r["created_at"], r["updated_at"]) > since)
    return n


def _landed(change) -> str | None:
    """When a change last wrote, as far as its row says; its last news when that can't be told. None: nothing landed."""
    try:
        back = [step["back"] for part in json.loads(change["settle_json"])["parts"] for step in part["steps"]
                if step.get("back")]
        last = max(back, default="") + ""
    except (ValueError, TypeError, KeyError, AttributeError):
        last = ""
    if last or change["state"] not in NOTHING_LANDED or change["undo_state"] != "none" or change["undo_json"] != "[]":
        return last or change["updated_at"]
    return None


def _its(kept: dict, device: str) -> bool:
    """Whether this tap or press is the device's, or may be: whose it is can't be read."""
    return bool(kept) and (device_id(kept.get("device")) or device) == device


def _kept(row) -> tuple[str, dict]:
    """A tap's or press's row: its time, and what it holds, {} when that can't be read."""
    at, _, kept = row["value"].partition(" ")
    try:
        kept = json.loads(kept)
    except ValueError:
        kept = None
    return at, kept if isinstance(kept, dict) else {}


def _answers(ledger, device: str, but: str = ""):
    """Its answers to invitations of the last hour that count: the tap's own row (site_taps.Taps), its time, and what it
    holds. Only one whose row says that it sent nothing, or was no answer, is left out (a change counts by itself)."""
    from .invites import NOT_WRITTEN
    for r in ledger.db.execute(f"SELECT key, value FROM meta WHERE key>=? AND key<? AND key!=? AND {RECENT}", (
            f"site_tap:{device}:", f"site_tap:{device};", f"site_tap:{device}:{but}",
            (ledger.now() - WITHIN).isoformat())).fetchall():
        at, kept = _kept(r)
        tap, word = kept.get("tap"), kept.get("word")
        kind = tap.get("kind") if isinstance(tap, dict) else None
        sent_none = isinstance(kind, str) and isinstance(word, str) and (
            word in ("refused", "nothing", "same", "declined") or word == "error" and kept.get("him") == NOT_WRITTEN.him
            or kind in ("change", "undo") and word in ("claimed", "sending", "done", "undone", "error"))
        if kept.get("counts") is not False and not sent_none:
            yield r["key"], at, kept


def _presses(ledger, device: str):
    """The same of its ordinary presses that could write. One that can't be read may be any device's."""
    for r in ledger.db.execute(f"SELECT key, value FROM meta WHERE key>='site_press:' AND key<'site_press;' AND {RECENT}", (
            (ledger.now() - WITHIN).isoformat(),)).fetchall():
        at, kept = _kept(r)
        if not kept or _its(kept, device) and kept.get("counts") is not False:
            yield r["key"], at, kept


def over(ledger, device: str, label: str | None, but: str = "") -> str:
    """At a device's next change or answer (`but`): pauses one that reached LIMIT. Why it is paused, for his site, or ""."""
    key = f"site_pause:{device}"
    pause = _json(ledger, key)
    if pause is None:
        n = written(ledger, device, but)
        if n < LIMIT:
            return ""
        pause = {"id": secrets.token_hex(8), "n": n, "label": label, "told": None}
        log.warning("a device on his site is paused: %d changes or answers within an hour", n)
    elif pause.get("id") and not _long_ago(ledger, pause.get("told")):
        return PAUSED_HERE.format(n=pause.get("n") or LIMIT)
    else:
        pause = {"n": LIMIT, "label": label, **pause, "id": pause.get("id") or secrets.token_hex(8), "told": None}
    ledger.pauses_told = False             # Guard.tick
    with ledger.tx() as db:
        ledger.set_meta(key, json.dumps(pause), db)
    return PAUSED_HERE.format(n=pause["n"])


def _long_ago(ledger, told) -> bool:
    try:
        return told is not None and abs(ledger.now() - datetime.fromisoformat(told)) > REMIND
    except (TypeError, ValueError):
        return True


class Guard:
    """The Discord side: the button under each line, the message about a pause, and what a tap on either does.
    `send(text, rows)` posts in his DM; `strip(message)` takes the buttons off a card; `devices()` can ask Discord."""

    def __init__(self, ledger, owner: Callable[[], int], send: Callable[..., object], strip: Callable[[int], object],
                 devices: Callable[[], site_words.Devices]):
        self.ledger, self.owner, self.send, self.strip, self.devices = ledger, owner, send, strip, devices
        self._next: datetime | None = None
        self._reread: datetime | None = None
        ledger.unread = None                                 # device -> since when something of it waits, if anything does
        ledger.removing = set()                              # (device, tap): a Remove that came in and isn't taken yet

    def tapped(self, p: dict | None) -> bool:
        """His tap comes in, on the door's own thread. The App may be busy with a change then, so a Remove holds from here,
        not from when its turn comes (press). Whether this put a hold there: the same tap come twice holds once."""
        device = self._removes(p)
        hold = (device, handover.Inbox.key(p or {}))
        if not device or hold in self.ledger.removing:
            return False
        self.ledger.removing.add(hold)
        return True

    def untapped(self, p: dict | None) -> None:
        """That tap was turned down, so it removes nothing. Another one for the same device holds on."""
        self.ledger.removing.discard((self._removes(p), handover.Inbox.key(p or {})))

    def _let(self, device: str) -> None:
        """It is off in the records now, so nothing needs to hold it."""
        for held in tuple(self.ledger.removing):
            if held[0] == device:
                self.ledger.removing.discard(held)

    @staticmethod
    def _removes(p: dict | None) -> str:
        off = re.fullmatch(OFF + "([0-9a-f]{16})", str((p or {}).get("custom_id", "")))
        return off[1] if off and p.get("app") != handover.SITE_APP else ""

    @staticmethod
    def button(device: str) -> list[dict]:
        return components([[(REMOVE_LABEL, OFF + device)]])

    def typed(self, job: str, message: str, link) -> None:
        """Which device a request was typed on, asked of the link once."""
        try:
            device = link.site_from(message)
        except (LinkError, AttributeError):                  # too old to know, or not there: closed with any device
            device = None
        self.ledger.set_meta(f"site_from:{job}", device_id(device))

    def _from(self, job: str) -> str:
        return typed_on(self.ledger, job)

    def believe(self) -> None:
        """Each turn, until each device listed at the start was read once in Discord: the records may be older than his Remove
        (a backup put back), and only its message says so then. One that can't be read stays as it is, whatever Discord
        answers: he is never asked anew over a message that may still count. After LONG he hears once what waits."""
        led, now = self.ledger, self.ledger.now()
        if led.unread is None:
            led.unread = {key.split(":", 1)[1]: None for (key,) in led.db.execute(
                "SELECT key FROM meta WHERE key>='site_device:' AND key<'site_device;' AND value LIKE '%\"listed\"%'").fetchall()}
        if not led.unread or self._reread and timedelta(0) < self._reread - now <= SOON:
            return
        self._reread, devices = now + SOON, self.devices()
        for device in tuple(led.unread):
            told = f"site_unread_told:{device}"
            try:
                devices.stands(device, None)
                led.unread.pop(device, None)
                if led.get_meta(told) is not None:
                    with led.tx() as db:
                        db.execute("DELETE FROM meta WHERE key=?", (told,))
                continue
            except Exception as e:                           # noqa: BLE001: whatever it is, it wasn't read
                since = led.unread[device] = led.unread.pop(device, None)          # the last one next time, so none keeps the others
                log.warning("a device's message can't be read yet (%s): what came from it waits",
                            scrub.scrub(getattr(e, "code", type(e).__name__)))
                away = getattr(e, "code", 0) in (0, 401, 429)                # Discord itself: the others can't be read either
            if since and now - since >= LONG and led.get_meta(told) is None:
                try:
                    name = _name(device, devices._row(device).get("label"))
                    self.send(f"For over an hour I haven't been able to read my message here about {name}. Until I can, what you "
                              "tapped, typed or undid on that device waits. Everything else works. It goes on by itself once I "
                              "can read it. To end that instead, tap Remove this device.", self.button(device))
                    led.set_meta(told, now.isoformat())
                except DiscordError as e:
                    log.warning("the line about a device that can't be read isn't out yet (%s)", scrub.scrub(e.code))
            if away:
                return

    def _mark_off(self) -> None:
        """Once per start: a device he removed before the mark beside its row was kept gets that mark now."""
        devices = _devices(self.ledger)
        with self.ledger.tx() as db:
            for (key,) in db.execute("SELECT key FROM meta WHERE key>='site_device:' AND key<'site_device;'").fetchall():
                device = key.split(":", 1)[1]
                if devices._row(device).get("state") == "off":
                    db.execute("INSERT OR IGNORE INTO meta(key, value) VALUES (?,?)",
                               (f"site_device_off:{device}", self.ledger.now().isoformat()))
        self._marked = True

    def tick(self) -> None:
        """Each turn: he hears of a pause until Discord took the message, and a removal cut off is finished. Looked for after
        a start, a pause (over) and a removal, so a turn with none costs no read."""
        if not getattr(self, "_marked", False):
            self._mark_off()
        if getattr(self.ledger, "pauses_told", False) or self._next and timedelta(0) < self._next - self.ledger.now() <= AGAIN:
            return
        devices, all_done = _devices(self.ledger), True
        for (key,) in self.ledger.db.execute("SELECT key FROM meta WHERE key>='site_device:' AND key<'site_device;' AND "
                                             "value LIKE '%\"closing\"%'").fetchall():
            all_done = self._finished(key.split(":", 1)[1]) and all_done
        for key, _ in self.ledger.db.execute(
                "SELECT key, value FROM meta WHERE key>='site_pause:' AND key<'site_pause;'").fetchall():
            pause, device = _json(self.ledger, key) or {}, key.split(":", 1)[1]
            if pause.get("told") is not None or not pause.get("id") or devices.is_off(device):
                continue                                     # one that can't be read is made good at its next tap (over)
            try:
                self.send(f"{_name(device, pause.get('label'))} changed your calendar or answered invitations "
                          f"{pause['n']} times from your site within an hour, so I paused it. It can't do either until you "
                          "say so. If that was you, tap Go on. If it wasn't, tap Remove this device. Undo works as before.",
                          components([[(GO_ON_LABEL, f"{ON}{device}:{pause['id']}"), (REMOVE_LABEL, OFF + device)]]))
            except DiscordError as e:
                self._next = self.ledger.now() + AGAIN
                log.warning("the message about a paused device isn't out yet (%s): tried again", scrub.scrub(e.code))
                return
            with self.ledger.tx() as db:
                self.ledger.set_meta(key, json.dumps({**pause, "told": self.ledger.now().isoformat()}), db)
        self.ledger.pauses_told = all_done

    def press(self, p: dict, again: bool = False) -> tuple[str, str] | None:
        """His tap on one of these buttons, also while everything is stopped. None: not one of them. `again`: it was cut
        off before. What a later tap of his did meanwhile, that tap has said, so this one adds nothing (_since)."""
        cid = str(p.get("custom_id", ""))
        off, on = re.fullmatch(OFF + "([0-9a-f]{16})", cid), re.fullmatch(ON + "([0-9a-f]{16}):([0-9a-f]{16})", cid)
        if not off and not on:
            return None
        if p.get("app") == handover.SITE_APP:
            return "refused", ONLY_DISCORD
        tap = handover.Inbox.key(p)
        self._remove(off[1], tap, again) if off else self._go_on(on[1], on[2], tap, again)
        return "ok", ""

    @staticmethod
    def repeats(row: dict, boundary: bool = False) -> bool:
        """Whether the App itself takes this tap again: one of these buttons, cut off (its row in the tap journal says
        so). Both are safe to do twice. `boundary`: the records were put back, maybe to before it was carried out."""
        cid, state = str(row["press"].get("custom_id", "")), row.get("state")
        return cid.startswith((OFF, ON)) and (state == "unknown" or state == "committed" and boundary
                                              or state == "not_started" and cid.startswith(OFF))

    def _said(self, tap: str) -> bool:
        return bool(tap) and self.ledger.get_meta(f"outbox_once:{tap}") is not None

    @staticmethod
    def _since(by, tap: str) -> bool:
        """Whether `by`, the tap that did it, is this tap or came in after it. Discord's ids rise with time, whatever this
        machine's clock did. No: also when that can't be said, so he hears twice rather than never."""
        ids = [str(t or "").split("|")[0] for t in (by, tap)]
        return all(i.isdecimal() for i in ids) and int(ids[0]) >= int(ids[1])

    def _remove(self, device: str, tap: str = "", again: bool = False) -> None:
        devices = _devices(self.ledger)
        row, paused = devices._row(device), _json(self.ledger, f"site_pause:{device}") or {}
        if self._said(tap) or again and devices.was_off(device) and self._since(row.get("by"), tap):
            # Done since it came in: tick does what is left, if anything. A device off before that is said, as on a first try.
            self.ledger.pauses_told = False
            self._let(device)
            return
        first = (row.get("closing") or {}).get("tap")
        if first and first != tap and not self._said(first):     # an earlier tap's words come first, under its own name
            self._finished(device)
            if not self._said(first):
                raise RuntimeError("an earlier removal isn't said yet")
            row = devices._row(device)
        closing, by = row.get("closing"), tap
        if not closing and devices.was_off(device) or closing and self._said(closing.get("tap", "")):
            by = row.get("by")                               # an earlier tap's work: only this one's word is left
        closing = closing or {"had": not devices.was_off(device), "label": row.get("label") or paused.get("label"),
                              "n": 0, "cards": [], "tap": tap, "open": [r["id"] for r in self._open()]}
        if self._said(closing.get("tap", "")):               # only cards are left of an earlier tap: this one is answered
            closing = {**closing, "had": False, "tap": tap}
        self.ledger.pauses_told = False                      # Guard.tick finishes it if this is cut off
        # First, and by itself: from here nothing of it is written. What is left to do is kept with it.
        devices.turn_off(device, closing=closing, by=by)
        self._let(device)
        self._finished(device)

    def _finished(self, device: str) -> bool:
        """What a removal still has to do, once, wherever it was cut off. One that fails is tried again in a minute."""
        try:
            self._finish(device)
            return True
        except Exception as e:                               # noqa: BLE001: the device is off either way
            self._next = self.ledger.now() + AGAIN
            log.warning("a removed device's cards aren't all closed yet (%s): tried again", type(e).__name__)
            return False

    def _finish(self, device: str) -> None:
        devices = _devices(self.ledger)
        if not devices._row(device).get("closing"):
            return
        with self.ledger.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (f"site_pause:{device}",))
        left = self._close(device)
        try:
            self.devices().mark(device, site_words.removed_text(device))     # it holds also when older records are put back
            unmarked = False
        except DiscordError as e:
            left, unmarked = left or e, True
        row, now = devices._row(device), self.ledger.now()
        closing = row.pop("closing")
        since = closing.setdefault("unmarked", now.isoformat()) if unmarked else ""
        long = bool(since) and not closing.get("told") and now - datetime.fromisoformat(since) >= LONG
        closing["told"] = long or closing.get("told", False)
        n, tap = closing["n"], closing.get("tap") or secrets.token_hex(8)
        for card in closing["cards"]:
            try:
                self.strip(card)
            except Exception as e:                           # noqa: BLE001: the card is dead either way
                log.warning("a closed card's buttons couldn't be taken off: %s", type(e).__name__)
        name = _name(device, closing["label"])
        cards = "" if not n else (" The change still waiting for your tap is closed too." if n == 1 else
                                  f" The {n} changes still waiting for your tap are closed too.")
        with self.ledger.tx() as db:
            # A card not closed yet, or a message not marked, is tried again (_finished). What he hears doesn't wait, and comes once.
            self.ledger.set_meta(f"site_device:{device}", json.dumps(
                {**row, "closing": {**closing, "n": 0, "cards": [], "tap": tap}} if left else row), db)
            if long:
                self._say(f"{name} is off, but for over an hour I haven't been able to write that over my message about it here. "
                          "I keep trying. Until it's there, putting back an older backup could let that device in again: if "
                          "you do that, tap Remove this device once more.", "", db)
            if n and self._said(tap):           # he was told before these could be closed; once, by this same write
                self._say(f"{name} is removed.{cards}", "", db)
            older = closing.get("older") and db.execute(     # its message said so, these records didn't (site_words._thumbed)
                "SELECT 1 FROM meta WHERE key>='site_device:' AND key<'site_device;' AND value LIKE '%\"listed\"%'").fetchone()
            self._say(f"{name} was already off: it can't change your calendar.{cards}" + (
                " My records are from before you removed it. If another device was paused since then, it may not be any more."
                if older else "") if not closing["had"] else
                      f"Removed. {name} can't change your calendar or answer invitations any more.{cards} Your other devices "
                      "work as before. It can't ask for your thumbs up again. It can still open your site: to end that too, ask "
                      "me here to forget it. After that you can add it again, as a new device.", tap, db)
        if left:
            raise left

    def _go_on(self, device: str, id: str, tap: str = "", again: bool = False) -> None:
        if self._said(tap):
            return
        pause = _json(self.ledger, f"site_pause:{device}")
        devices = _devices(self.ledger)
        off = devices.is_off(device)
        if pause is None or pause.get("id") != id or off:
            went, _, by = (self.ledger.get_meta(f"site_went_on:{device}") or "").partition(" ")
            if not again or not self._since(devices._row(device).get("by") if off else by if went == id else "", tap):
                self._say(f"{_name(device)} isn't on that pause any more, so nothing changed.", tap)
            return
        with self.ledger.tx() as db:
            self.ledger.set_meta(f"site_went_on:{device}", f"{id} {tap}", db)
            db.execute("DELETE FROM meta WHERE key=?", (f"site_pause:{device}",))
            # What it wrote so far is said for: the count starts over.
            # Every row, whatever its time: the clock may have been set back since. An answer's row that can't be read is
            # this device's by its key; a press's that can't be read may be another's, and goes on counting.
            for lo in ("site_change_by:", f"site_tap:{device}:", "site_press:"):
                for r in db.execute("SELECT key, value FROM meta WHERE key>=? AND key<?", (lo, lo[:-1] + ";")).fetchall():
                    at, kept = _kept(r) if lo != "site_change_by:" else ("", _json(self.ledger, r["key"]))
                    if lo.startswith("site_tap:") or kept and kept.get("device") == device:
                        said = json.dumps({**kept, "counts": False})
                        self.ledger.set_meta(r["key"], f"{at} {said}".lstrip(), db)
            self._say(f"{_name(device, pause.get('label'))} can change your calendar and answer invitations again. What it was "
                      "stopped at wasn't done. If its card is still open, its buttons work now. If not, say the change once more.",
                      tap, db)

    def _say(self, text: str, tap: str, db=None) -> None:
        self.ledger.enqueue(chat_id=self.owner(), kind="alert", text=text, db=db, once=tap or None)

    def _open(self) -> list:
        return self.ledger.db.execute("SELECT id, job_id FROM proposals WHERE effect_type=? AND state='proposed'",
                                      (effects.CALENDAR_CHANGE,)).fetchall()

    def _close(self, device: str) -> Exception | None:
        """Closes the open cards of changes typed on this device, and those whose device isn't known, and keeps which
        (_finish). Only those open when he removed it, however late this is done. A card that comes up later needs a tap of
        his own on another device or in Discord, like any other. Which weren't kept: all open now, so the device's own can't
        stay. Returns why one of them couldn't be closed yet, if any."""
        from .site_change import typed_on_site               # it reads this file too
        left, then = None, _devices(self.ledger)._row(device)["closing"].get("open")
        for p in self._open():
            try:
                if ((then is None or p["id"] in then) and typed_on_site(self.ledger, p["job_id"])
                        and self._from(p["job_id"]) in (device, "")):
                    self._close_one(device, p)
            except Exception as e:                           # noqa: BLE001: the others are closed all the same
                left = e
        return left

    def _close_one(self, device: str, p) -> None:
        now = iso(self.ledger.now())
        with self.ledger.tx() as db:
            cards = [r[0] for r in db.execute("SELECT message_id FROM approvals WHERE proposal_id=? AND consumed_at IS "
                                              "NULL AND message_id IS NOT NULL", (p["id"],)).fetchall()]
            db.execute("UPDATE approvals SET consumed_at=?, outcome='removed' WHERE consumed_at IS NULL AND proposal_id=?",
                       (now, p["id"]))
            db.execute("UPDATE proposals SET state='cancelled' WHERE id=?", (p["id"],))
            try:
                self.ledger.transition(p["job_id"], "cancelled", receipt=json.dumps({"reason": "device removed"}), db=db)
            except LedgerError as e:                         # its job has ended already, or is gone: the card closes still
                log.warning("a closed card's job stays as it is: %s", e)
            row = _devices(self.ledger)._row(device)
            row["closing"] = {**row["closing"], "n": row["closing"]["n"] + 1, "cards": [*row["closing"]["cards"], *cards]}
            self.ledger.set_meta(f"site_device:{device}", json.dumps(row), db)
