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
over. The push goes only through the phone's notify entity. If that is missing or unavailable, or
the push fails, nothing is remembered as told, and it goes out once when it can, if the trouble
still holds. Trouble that came and went meanwhile is not told at all.

The entity names here are made up, so put the house's own in: a name left as it is here silences
its notice. Put them in a `names.json` beside the live copies; the tests then refuse a copy that
still holds a made-up name. `sensor.line_check_a_packet_loss` and `_b_` are the "packet loss"
sensors of two Ping entries, for two public addresses run by two companies. Those sensors and
each App's "Running" sensor (Home Assistant Supervisor, the App) are switched off until enabled.

Each notice needs an on/off helper of its own, without a first value, so that Home Assistant
restores it: `told_line`, `told_cain`, `told_harness`, `told_keeper`, `told_disk`, `told_backup`
and `told_blind`.

What to know:

- A notice whose helper or sensor is gone or has no reading says nothing. After an hour "A watch
  is blind" is told instead. Only the loss of `told_blind`, of that helper or of the phone's
  entity itself is told by nobody.
- A Home Assistant restart starts the 15, 20, 30 and 60 minutes again. It never repeats a message.
- A full internet outage is neither bad nor good here: the outside check tells it, and it does
  not count as the end of a bad line. The outside check also tells when Home Assistant is down.
- "Running" is trusted: an App that runs but does nothing is for that App's own checks.
- The disk, the backups and "blind" are told between 9:30 AM and 8 PM.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.
