# Watches kept in Home Assistant

Watches that tell the owner's phone, and only when something needs doing: a home internet line
that drops packets, a filling disk, a late backup, and an App that has stopped. They are Home
Assistant settings, not part of any App, so they run with Cain stopped. These files are the text
to paste or send.

| File | What it is |
|---|---|
| `line-is-bad.yaml` | a template helper of the binary sensor kind |
| `line-watch.yaml` | the automation that speaks when the helper has been on for 15 minutes |
| `morning-check.yaml` | the 7:30 automation: disk, missing readings, backup age |
| `app-watch.yaml` | the automation that speaks when Cain, Harness or Keeper has stopped, and when it is back |

The entity names here are made up, so put the house's own in. `sensor.line_check_a_packet_loss`
and `_b_` are the "packet loss" sensors of two Ping entries, for two public addresses run by two
companies. Ping leaves those sensors off until they are switched on.

`app-watch.yaml` needs two things first:

- Each App's "Running" sensor. Home Assistant makes it switched off: open Settings, Devices &
  services, Home Assistant Supervisor, the App, its Running entity, the gear, and enable it.
  One left off is told as an App that can't be checked, 20 minutes after the watch is switched on.
- A text helper named "App watch told", which becomes `input_text.app_watch_told`. It holds what
  he has been told. Leave it empty.

It can't speak when Home Assistant or the whole Pi is down (the outside check does), and it
trusts "running": an App that runs but does nothing is for that App's own checks. One that keeps
dying and starting is told only once it stays stopped.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.

Changing one: make the change here, run the tests, then save it in Home Assistant with the
automation switched off, and switch it on when it has been seen to work.
