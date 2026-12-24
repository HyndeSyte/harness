# Home alerts

Home Assistant tells the owner's phone when Cain, Harness or Keeper has stopped, when its disk is
filling up, or when backups are behind: one push when it starts, one when it is over. They only
tell. Nothing here starts, stops or repairs anything, and nothing is shown in Home Assistant
itself. They are Home Assistant settings, not part of an App, so they work with Cain stopped.

## What each one means

| Push | When | What to do |
|---|---|---|
| Cain, Harness or Keeper "has stopped, or can't be read" | not running for 30 minutes in one piece | open Settings, Apps, the App; if it is not running, tap Start; if it is, ask Cain to fix the reading |
| "Home Assistant's disk is 85 percent full or more, or can't be read" | for 10 minutes | ask Cain to clear it or fix the reading this week |
| "Backups are behind, or can't be read" | the last good automatic backup is over 26 hours old, for 90 minutes | Settings, System, Backups, Backup now, Automatic backup; if today's is already there, ask Cain to fix the reading |
| "It is over: ..." | an App has run for 10 minutes, the disk has been below 82 percent for an hour, or a backup is good | nothing |

"Since at least" is the time it began. After a restart of Home Assistant it can be later than that,
never earlier.

## How it works

| File | What it is |
|---|---|
| `helpers.yaml` | five template helpers, each on unless its thing is known to be fine, and five toggles that remember what was told |
| `alert.yaml` | the blueprint, with all the logic |
| `alerts.yaml` | the five automations made from it |

Every 5 minutes each automation compares its helper with its toggle. Helper on, toggle off: it
sends the start. Helper off, toggle on: it sends the end. The toggle changes only after a send
that Home Assistant did not report as failed, so a send it reports as failed is tried again at
every look until it goes, or until it is no longer true. Each failed try is an error in Home
Assistant's log. A push that is dropped further on without an error (by the phone's push service,
or on the way to the phone) counts as sent: it is not seen, and not sent again.

If the phone's entity is missing or unavailable, nothing is sent and the toggle stays as it is.
Each automation then writes one error line to Home Assistant's log, at its look on the hour, so at
most once an hour, starting "Alert: <name>: the phone's entity".

A send that hangs holds that automation's next looks off until it ends. Each held look is a warning
in Home Assistant's log, "Already running", under the automation's name.

What to know:

- No reading is trouble, not "fine": a sensor that is off, gone or renamed is told.
- What came and went while nothing could be sent is not told.
- If a push arrives but Home Assistant is told that it failed, it comes again every 5 minutes for
  as long as that lasts. If the trouble ends meanwhile, no end is sent.
- An App that keeps starting and stopping, never down for 30 minutes in one piece, is not told.
- A restart of Home Assistant starts the waiting times again. A power cut within 15 minutes of a
  push can repeat it once.
- After a new phone or a reinstalled phone app, pick the phone's entity again in all five
  automations and repeat step 7 below. Until then nothing is sent; only Home Assistant's log says
  so, once an hour.
- If the phone's own entity, a helper or a toggle is deleted or renamed, nobody is told; Home
  Assistant's log says so. A renamed disk helper keeps its 82 and 85, since it reads itself.
- With the internet or Home Assistant itself down nothing can be sent. That is for a check from
  outside.
- A phone that uses Home Assistant's local push channel may have a failure that is not reported.
  That push is not sent again.

## Switching it on

A separate step, with the owner's yes. It needs Home Assistant 2026.10 or newer.

1. In Settings, Devices & services, Home Assistant Supervisor, enable the "Running" sensor of the
   three Apps. Wait until all three read on.
2. Import `alert.yaml` as a blueprint, from its address in this repository. It must be listed as
   `HyndeSyte/alert.yaml`.
3. Make the five template helpers in `helpers.yaml`, with the house's own names for the five
   sensors: the three "Running", System Monitor's disk usage in percent, and Backup's "Last
   successful automatic backup".
4. Make the five toggles, with no first value. Leave them off.
5. Make the five automations in `alerts.yaml`, with the phone's own notify entity. That name
   matters most: a wrong one sends nothing, and only the log says so. Each automation's "Minutes
   that helper waits" must equal its own helper's Delay on (30, 30, 30, 10 and 90), or "since at
   least" tells the wrong time.
6. Read every helper, toggle and automation back, and in each automation check that its minutes
   waited equal its helper's Delay on. The helpers go from unknown to off within 10 minutes, the
   disk's within an hour.
7. Prove each alert: with its helper off, turn its toggle on by hand. Within 5 minutes the phone
   gets "It is over" and the toggle is off again.
8. Prove a start: stop Harness on purpose. The push comes after 30 to 35 minutes. Start it: the
   end comes 10 to 15 minutes later.

## Taking it out

To quiet one alert, turn its automation off. To take it all out, delete in this order: the five
automations, the blueprint, the five toggles, the five template helpers. Then disable the three
"Running" sensors, which were off before. No App is touched.

Tests: `tests/test_home_alerts.py`; its first lines say how to run them.
