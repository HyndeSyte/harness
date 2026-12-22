# Watches kept in Home Assistant

Watches that tell the owner's phone, and only when something needs doing: a home internet line
that drops packets, a filling disk, a cloud drive that is gone or full, a late backup, and an App
that has stopped. They are Home Assistant settings, not part of any App, so they run with Cain
stopped. These files are the text to paste or send.

| File | What it is |
|---|---|
| `line-is-bad.yaml` | a template helper of the binary sensor kind: its keys are the helper form's fields, Delay off and Availability under "Additional options" |
| `line-watch.yaml` | the automation that speaks when the helper has been on for 15 minutes |
| `morning-check.yaml` | the 7:30 automation: disk, missing readings, watches that can't work, cloud drive, backup age |
| `app-watch.yaml` | the automation that speaks when Cain, Harness or Keeper has stopped, and when it is back |

They change one thing in the house: the morning check starts a backup when last night's is
missing, as the check it replaces did. It never does with the disk 85 percent full or more, with
no disk reading or no reading of the last good backup, and never twice in a day. A backup that
fails is told "behind" here and by the backup-failed alert too, so that one may come twice.

The entity names here are made up, so put the house's own in: a name left as it is here silences
its warning. Put them in a `names.json` beside the live copies; the tests then refuse a copy that
still holds a made-up name. `sensor.line_check_a_packet_loss` and `_b_` are the "packet loss"
sensors of two Ping entries, for two public addresses run by two companies. Ping leaves those
sensors off until they are switched on.

Each push goes to the phone's notify entity (`notify.owner_phone`), which gives an error when the
push does not go, and only a push it took counts as told. A notify entity that is missing or
unavailable takes the push without an error and sends nothing, so before each push the watch
looks at it. When it is missing or unavailable the push goes by the older notify action of the
Companion app (`notify.mobile_app_owner_phone`, put the house's own in `names.json` too) as a best
effort, at most once an hour for the same thing, since that action returns as if it went even
when it did not. Nothing is noted as told then: the watch tries the entity again on its next run
and tells it there once the entity is back. Nothing is ever shown in Home Assistant itself, where
every user of the house would see it.

Make these helpers first, by these names. A watch keeps what it has told in them, so that a
restart neither repeats it nor loses it.

| Helper | Name | For |
|---|---|---|
| timer, with Restore ticked | Line told (`timer.line_told`) | `line-watch.yaml` |
| text, left empty | Morning check (`input_text.morning_check`) | `morning-check.yaml` |
| text, left empty | App watch told (`input_text.app_watch_told`) | `app-watch.yaml` |

If one is deleted later: the line watch goes silent, and the morning check says so that day and
every day after (also when the timer is paused, or Line is bad is missing or has had no reading
for an hour; a shorter gap is told as "no reading since" its time); the morning check still
looks once a day, says that its helper is gone, and leaves the backups alone. Without its helper
the App watch tells a stop only in a one-minute window, 20 minutes after it stopped, so a push
that fails in that minute is lost, and it never says "running again". A Running sensor that is
missing can't be reported at all while that helper is gone too, because the time it went missing
can't be kept. The morning check names that missing helper every day.

`app-watch.yaml` also needs each App's "Running" sensor. Home Assistant makes it switched off:
open Settings, Devices & services, Home Assistant Supervisor, the App, its Running entity, the
gear, and enable it. One left off is told as an App that can't be checked, 20 minutes after the
watch is switched on; for Cain's the message says to enable it.

It can't speak when Home Assistant or the whole Pi is down (the outside check does), and it
trusts "running": an App that runs but does nothing is for that App's own checks. One that keeps
dying and starting is told only once it stays stopped.

Tests: `tests/test_ha_watches.py`. Its first lines say how to run them. CI runs only the text
checks, because it does not install Home Assistant.

Changing one: make the change here, run the tests, then save it in Home Assistant with the
automation switched off, and switch it on when it has been seen to work.
