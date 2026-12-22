# Watches kept in Home Assistant

Three watches that tell the owner's phone, and only when something needs doing: a home internet
line that drops packets, a filling disk, and a late backup. They are Home Assistant settings, not
part of any App, so they run with Cain stopped. These files are the text to paste or send.

| File | What it is |
|---|---|
| `line-is-bad.yaml` | a template helper of the binary sensor kind |
| `line-watch.yaml` | the automation that speaks when the helper has been on for 15 minutes |
| `morning-check.yaml` | the 7:30 automation: disk, missing readings, backup age |

The entity names here are made up, so put the house's own in. `sensor.line_check_a_packet_loss`
and `_b_` are the "packet loss" sensors of two Ping entries, for two public addresses run by two
companies. Ping leaves those sensors off until they are switched on.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.

Changing one: make the change here, run the tests, then save it in Home Assistant with the
automation switched off, and switch it on when it has been seen to work.
