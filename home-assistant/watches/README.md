# Notices kept in Home Assistant

They tell the owner's phone when something needs him, once when it starts and once when it is
over: a home internet line that drops packets, an App that has stopped, a disk filling up, a late
backup. They only tell. Nothing here starts, restarts, delays or repairs anything, and nothing is
shown in Home Assistant itself. They are Home Assistant settings, not part of any App, so they run
with Cain stopped.

| File | What it is |
|---|---|
| `notice.yaml` | the blueprint: all the logic there is |
| `notices.yaml` | the seven notices made from it: what each looks at and says |
| `helpers.yaml` | six template helpers: what is bad, good, down, late, has room, and "A watch is blind" |

How one works: every 5 minutes it looks whether its trouble holds, or, once told, whether it is
over. The push goes only through the phone's notify entity. While that is missing or unavailable,
or in a full internet outage, the notice waits, and tells it once when it can, if the trouble
still holds. Trouble that came and went meanwhile is not told at all.

Each message is sent once. Only if Home Assistant reports that push as failed, or stops in the
middle of it, is it sent a second time at the next look, and never a third. So a push that arrived
but was answered too late can come twice, and one is lost only if both tries fail or are cut off.
The end is said even if the start may not have arrived. An end is sent a second time only while
it still holds: if the trouble is back by then, no end is sent and the trouble is told afresh. A
pending end waits as long as there is no reading ("A watch is blind" tells that), and for the line
until it has had its two good hours, however long that takes: nothing more is said meanwhile. A
phone that uses Home Assistant's local push channel may have a failure that is not reported at
all: that message is not sent again.

The entity names here are made up, so put the house's own in: a name left as it is here silences
its notice. Put them in a `names.json` beside the live copies; the tests then refuse a copy that
still holds a made-up name or whose `names.json` leaves one out, both Ping sensors included. Run
on a copy elsewhere (`WATCHES_DIR`), they fail if it has no `names.json`.
`sensor.line_check_a_packet_loss` and `binary_sensor.line_check_a_answers` are the "packet loss"
and the connectivity sensor of one Ping entry, `_b_` those of another: two public addresses run by
two companies. Give the addresses as numbers: a name can't be looked up in an outage, and then the
loss has no reading. The loss sensors and each App's "Running" sensor (Home Assistant Supervisor,
the App) are switched off until enabled.

Each notice needs a dropdown helper of its own: `told_line`, `told_cain`, `told_harness`,
`told_keeper`, `told_disk`, `told_backup` and `told_blind`. Each has the options clear, telling,
told and ending, in that order, and no first value, so that Home Assistant restores it. "Telling"
and "ending" mean one push was tried and not known to have gone. Changing one by hand can send one
message.

What to know:

- A notice whose helper or sensor is gone or has no reading says nothing. After an hour in one
  piece "A watch is blind" is told instead: once, so a second reading that goes while the first is
  still gone is not told, and neither is one that comes back at least once an hour. Only the loss
  of `told_blind`, of that helper or of the phone's entity itself is told by nobody.
- No reading is also a backup time that is no date with a time of day, or one still to come, and
  a disk or loss reading that is no number. A backup time with no offset is read as local time, as
  Home Assistant does from 2021.6.0 on (the blueprint itself needs 2024.10.0).
- A Home Assistant restart starts the waiting times again, two hours at most, or a day for the
  Ping addresses below. It repeats a message only if it came in the middle of that push.
- The waiting times go by the clock. If it is put forward, a message or an end can come early by
  as much; if it is put back, late by as much. So a Pi that starts with an old clock after a power
  cut, and is then set right, can say that an App has stopped when it was only starting.
- A bad line is 15 minutes in which both addresses lose 2 of 5 packets or more and no better spell
  lasts 6 minutes. So it can still be told up to 6 minutes after the line got better. It is over
  after two good hours in one piece, so one that comes and goes stays one message.
- A bad line is not told while no packet comes back from either address: both read 100% loss or
  have no reading. One address that is gone does not hold it.
- A full internet outage, in which neither address answers, is neither bad nor good here: the
  outside check tells it, and that Home Assistant is down. It holds every notice, so none spends
  its tries on a push that cannot go. If neither answers for a whole day, it may be that only the
  Pings are broken, so notices are tried again; in an outage that long they can be lost. Until
  then Pings broken to both addresses hold every notice and nothing says so, and a restart starts
  that day again.
- An App is told after 30 minutes stopped in one piece. One that keeps starting and stopping
  sooner than that is not told. "Running" is trusted: an App that runs but does nothing is for
  that App's own checks.
- A full disk is told on one reading above 85 percent. It has room again after an hour below 80.
- The cloud drive is not watched by these notices.
- The disk, the backups and "blind" are told between 9:30 AM and 8 PM.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.
