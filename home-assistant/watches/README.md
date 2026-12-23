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
| `helpers.yaml` | three template helpers: "Line is bad", "Line is good" and "A watch is blind" |

How one works: every 5 minutes it looks whether its trouble holds, or, once told, whether it is
over. The push goes only through the phone's notify entity. While that is missing or unavailable
the notice waits, and tells it once when it can, if the trouble still holds. Trouble that came and
went meanwhile is not told at all.

Each message is sent once. Only if Home Assistant reports that push as failed, or stops in the
middle of it, is it sent a second time at the next look, and never a third. So a push that arrived
but was answered too late can come twice, and one is lost only if both tries fail or are cut off.
The end is said even if the start may not have arrived. An end is sent a second time only while
it still holds: if the trouble is back by then, no end is sent and the trouble is told afresh. A
pending end waits as long as there is no reading, or, for the line, until it has had its two good
hours. "A watch is blind" is what tells a reading that has gone. A phone that uses Home Assistant's local push channel may have a failure
that is not reported at all: that message is not sent again.

The entity names here are made up, so put the house's own in: a name left as it is here silences
its notice. Put them in a `names.json` beside the live copies; the tests then refuse a copy that
still holds a made-up name or whose `names.json` leaves one out, both Ping sensors included. Run
on a copy elsewhere (`WATCHES_DIR`), they fail if it has no `names.json`.
`sensor.line_check_a_packet_loss` and `_b_` are the "packet loss"
sensors of two Ping entries, for two public addresses run by two companies. Those sensors and
each App's "Running" sensor (Home Assistant Supervisor, the App) are switched off until enabled.

Each notice needs a dropdown helper of its own: `told_line`, `told_cain`, `told_harness`,
`told_keeper`, `told_disk`, `told_backup` and `told_blind`. Each has the options clear, telling,
told and ending, in that order, and no first value, so that Home Assistant restores it. "Telling"
and "ending" mean one push was tried and not known to have gone. Changing one by hand can send one
message.

What to know:

- A notice whose helper or sensor is gone or has no reading says nothing. After an hour "A watch
  is blind" is told instead. Only the loss of `told_blind`, of that helper or of the phone's
  entity itself is told by nobody.
- A Home Assistant restart starts the waiting times again, two hours at most. It repeats a message
  only if it came in the middle of that push.
- A bad line is over after two good hours in one piece, so one that comes and goes stays one message.
- A full internet outage is neither bad nor good here: the outside check tells it, and it does
  not count as the end of a bad line. The outside check also tells when Home Assistant is down.
- "Line is bad" stays on for 6 minutes after the loss stops being partial, but the line notice is
  not told while either address reads 100% loss. So a full outage, when no push can go, spends
  none of its tries, and a bad line that comes back after it is told then.
- The cloud drive is not watched by these notices.
- "Running" is trusted: an App that runs but does nothing is for that App's own checks.
- The disk, the backups and "blind" are told between 9:30 AM and 8 PM.
- A backup time with no offset is read as local time, as Home Assistant does from 2021.6.0 on (the
  blueprint itself needs 2024.10.0). A value that does not read as a time is no reading.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.
