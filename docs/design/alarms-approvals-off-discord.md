# Alarms and break glass that do not depend on Discord

Status: design only. Nothing here is built. Each part below would be its own Build later,
on Dane's go.

**Goal 2 (answering cards from the phone) has left this document.** Approvals stay in chat
exactly as they work today. Approving from the phone is its own later design, with a passkey
on the owner's device: with Home Assistant as the door, the link's only evidence of the owner
is what a Home Assistant automation posts, which anyone who can edit it or call Home
Assistant as an admin could forge. That needs a signer the link can verify on its own.

## Round 2 review: where each point is closed

| Point | Closed in |
|---|---|
| 1. Break glass halts what it says | 3.2 (the hold, who reads it, tokens void while it is on), 3.1 (the rollback's order) |
| 2. A stop that survives a reboot | 3.3 |
| 3. Who can run it, stated | 3.4 |
| 4. Readiness that doesn't page on a quiet night | 2.1, point 1 |
| 5. No page on ordinary restarts or long installs | 2.2 |
| 6. Tests that hit the boundaries | 5.1, 5.2 |

This document is about two goals from the roadmap:

1. **Goal 1.** Alarms reach Dane's phone through the Home Assistant mobile app and by email,
   even when Discord is down and even when Cain is down.
2. **Goal 3.** Break glass with no laptop. From his phone he can stop or roll back when
   everything else is down. Every use is recorded and reviewed afterwards.

The rule throughout: reuse what exists. No new long-running service, no new paid service,
account or API key, no persistent Home Assistant notifications, pushes only to the owner's
iPhone, and no drill that needs Dane on a schedule.

Paths are relative to the repository root. `link/` means `cain/rootfs/opt/cain/link/`.

## 1. What exists today

### 1.1 How alarms travel

- **Cain's own alarms** go out from `cain/rootfs/opt/cain/notice.sh`, run as root outside
  his session. They take two routes:
  - Discord, through `alert.sh`, a DM sent with the bot token;
  - Home Assistant, through `ha_send`, which posts to a local webhook (the `notice_hook`
    option). An automation documented in `cain/DOCS.md` ("If Cain stops") passes the
    alarm to `notify.mobile_app_<phone>`.

  `notice.sh probe` checks the Home Assistant route once a day: a `state: test` post
  sets `input_datetime.cain_alarms_checked`, and Cain reads it back.
- **The link watches Harness** (`link/watch.ts` `PeerWatch`, 5 minute grace) and tells
  Dane through `core.ts` `notice`, which posts to Discord.
- **Harness watches the link and Discord** (`harness/app/harness/watch.py` `PeerWatch`,
  `GRACE_S` = 300, driven by `controller._watch_cain`). It tells Dane in his DM with the
  bot token (README invariant 13).
- **Outside heartbeats** go to Healthchecks.io, which emails or pushes by itself:
  - Cain's `heartbeat_url`, pinged every 5 minutes by `security/main.ts`;
  - Cain's `probe_heartbeat_url`, pinged after each liveness pass;
  - the Keeper's `hc_done`, `hc_deadman` and `hc_failed` checks (`keeper/DOCS.md`).
- **The Discord gateway's health** is the `/ready` mark (`link/health-gate.ts`). nginx
  serves it on port 8098 to the internal network `172.30.32.0/23`
  (`cain/rootfs/etc/nginx/nginx.conf`). The link writes the mark every 30 seconds only
  while the gateway is connected and Discord acknowledged a heartbeat within 5 minutes
  (`gatewayHealthy`). Heartbeat acknowledgements flow whether or not anyone writes in chat.

### 1.2 What stops and installs today

- **Stop** is a Discord tap only: `link/core.ts` `setStop` writes `/data/trust/stop.json`,
  runs `cancelLandings`, and forwards the tap to Harness, which writes `paused`. No HTTP
  route sets it.
- **Landing** is the link's push of a pull request's head to `main` after a Ship tap
  (`link/merge.ts`). It retries for up to 2 hours.
- **Installing** is the Ship job, a cloud session that reads and acts on Home Assistant
  through the connector (RELEASING.md, Ship steps 2 to 5). Its Ship token is good for 2
  hours and is checked by the RemoteTrigger hook and spent once by the link's `/ship-pass`.
- **Rolling back by hand** is a restore from the backup Home Assistant takes before each
  Ship install (`backup: true`, RELEASING.md, Ship step 4b).

### 1.3 Where Discord is a single point of failure

| What | Where | Why it fails without Discord |
|---|---|---|
| Stop | `link/core.ts` `setStop`, Harness `commands._stop` | The only writer is a Discord tap. With Discord down, Dane cannot stop anything except by stopping Apps at the Pi or in Home Assistant by hand. |
| Harness down alarm | `link/watch.ts` and `core.ts` `notice` | Sent to Discord only. |
| Cain or Discord down alarm | `harness/app/harness/watch.py`, `controller._watch_cain` | Sent to Discord only, through the bot token. If Discord is the thing that is down, the alarm is lost or late. |
| Cain's own alarms | `notice.sh` `discord_send` and `ha_send` | Already has a Home Assistant route. But `notice.sh` runs inside Cain's App, so if the App itself is stopped or crashed, no alarm leaves it. Only `heartbeat_url` (email) notices. |
| Break glass | RELEASING.md, "Break glass" | Needs a laptop session at his PC, plus SSH or `gh`. |

What is already independent, and stays as it is:

- the Healthchecks heartbeats, which email from outside the Pi;
- the Keeper's pages, which go through Healthchecks and never through Cain or Discord;
- `notice.sh`'s Home Assistant webhook route, while Cain's App is running.

## 2. Goal 1: alarms that reach him without Discord or Cain

### 2.1 Design

Home Assistant itself becomes the watcher. It needs no new App and no App code: a few Home
Assistant entities and automations, documented in `cain/DOCS.md` for Dane to paste once,
like the existing "Cain App alarms" automation.

1. **What Home Assistant watches.** Three signals:
   - Cain's App is running. This is the Supervisor integration's "Running" binary sensor
     for the Cain App (disabled by default in Home Assistant; it gets switched on).
   - Harness's App is running, from the same kind of sensor.
   - Cain's Discord gateway is up. A `rest` binary sensor polls
     `http://0fcc2575-cain:8098/ready` once a minute. nginx already lets the internal
     network read it, and the Keeper already polls it for the same reason. This is the
     one signal that sees "Discord or the gateway is down" from outside Cain.

   Readiness is `/ready` as it is today: the gateway is connected and Discord acknowledged
   one of its heartbeats within 5 minutes. It does not look at chat events, so a night with
   no messages reads good. No change to `/ready` is needed.
2. **When it evaluates.** The automation evaluates when a signal changes, when Home
   Assistant starts, and every 5 minutes. A signal's outage is timed from the first time
   it was seen bad, kept in a helper, so an outage already present when Home Assistant
   starts pages like any other. When a signal counts as bad is in 2.2.
3. **Phone push.** One automation, "Harness watch", sends
   `notify.mobile_app_<Dane's iPhone>` when a watched signal has been bad for the grace
   period (2.2). Each signal has its own tag, so its "back" message replaces the alarm
   on the phone. It sends:
   - one message when the outage starts;
   - one "still down" message after 1 hour;
   - one "back" message when it ends.

   It never calls `persistent_notification`, and it notifies only the one mobile_app
   service named for his iPhone. That service name is the only target in the YAML.
4. **Email.** Home Assistant has no email of its own without an SMTP account. So email
   comes from Healthchecks.io, which this setup already uses:
   - Home Assistant pings one new Healthchecks check, "ha-watch", every 5 minutes, with a
     `rest_command` and a time-pattern automation. It pings only while all three signals
     are good, bad for less than the grace period, or inside an install window (2.2).
   - When the pings stop, Healthchecks emails him after its own grace. The pings stop
     when a signal stays bad, when Home Assistant is down, or when the Pi is down.
   - This one check covers Discord down, Cain down, Harness down, Home Assistant down and
     the Pi down, all from outside the house.
   - It is a ping URL, not an API key: one more check in the same project, on the free
     plan.
5. **What exists stays.** `notice.sh`'s routes, `link/watch.ts` and Harness's `watch.py`
   keep working. The new automation only adds what they cannot see without Discord or
   Cain. At worst he sees one outage once on Discord and once as a push.

### 2.2 Noise: a restart or an install must not page him

The existing code already settles how long is normal: `watch.py` and `link/watch.ts` both
say "a restart or an update takes well under" 5 minutes.

- **Unknown and unavailable.** A signal that reads `unknown` or `unavailable` counts as bad
  only once 10 minutes have passed since Home Assistant started (a helper set by the start
  automation). Before that it counts as neither good nor bad, so sensors coming up after a
  restart say nothing. A signal that reads plainly off counts as bad at once.
- **Grace.** A signal must be bad continuously for 10 minutes before a push. A restart, a
  gateway reconnect or an ordinary update ends well inside that, and says nothing.
- **Install record.** When an App's update entity first shows an install in progress, the
  automation opens an install record for that App: the target version and the time it
  started, in a helper. A later in-progress for the same target version, after the entity
  toggled off and on, does not open a new record or restart its clock. Only a different
  target version opens a new one.
- **Install window.** While a record is open, and for 15 minutes after its install ends,
  the automation does not push for that App and "ha-watch" keeps pinging. The window
  closes for good 60 minutes after the record's start, whatever the entity shows. If the
  App is still down then, it pushes and the pings stop: a failed or stuck install is a
  real outage.
- **Restart loops** stay with `notice.sh`'s own thresholds. The new automation pages only
  for "down and staying down".
- **Email.** The Healthchecks grace is 15 minutes on a 5 minute period. So the email lands
  only after the phone push would have, and only for a long outage. It is the backstop,
  not the first word.
- **One push per outage**, one "still down" reminder, and one "back". Nothing repeats
  beyond that.
- **Time-sensitive only for "down".** "Back" goes as a passive push, the same split as the
  existing automation's `interruption-level`.

### 2.3 What it needs

- Dane, once:
  - switch on the "Running" sensors for the Cain and Harness Apps;
  - paste the automation, its helpers and the `rest` sensor;
  - add one Healthchecks check with email as its channel;
  - put its ping URL in Home Assistant's `secrets.yaml`.
- A Cain patch with no App code change: the DOCS that hold the YAML, and the CI tests in
  5.1.

## 3. Goal 3: break glass from the phone

### 3.1 What it is

A Home Assistant script that Dane runs from the Home Assistant app on his iPhone. It is a
dashboard button with a confirmation. It uses only Home Assistant's own helpers and
Supervisor services, so it works when Discord, the gateway, Cain's session and Cain's
whole App are down. It needs Home Assistant and the Pi to be up.

Every action starts by turning on one helper, `input_boolean.break_glass_hold`, before it
does anything else (3.2).

| Action | How | Undo |
|---|---|---|
| **Stop everything** | Turns the hold on. Then the Supervisor's App stop service (`hassio.addon_stop`, or its renamed form on newer Home Assistant) for the Cain App, then the Harness App. Nothing can land, sign, install, post or write a calendar while both are stopped, and the hold keeps them stopped across a reboot (3.3). | "Start again": turns the hold off, then the App start service for both, Harness first so its cards wait for Cain (RELEASING.md, the way back). |
| **Roll back one App** | In this order, each step only after the one before it finished: (1) turn the hold on; (2) wait 2 minutes (3.2 says why); (3) check the App's update entity: if an install is in progress, refuse, leave the hold on and say so; (4) list the newest pre-install backup for the App and ask him to confirm its name and date; (5) take a backup of the App as it is; (6) stop the App and wait for its "Running" sensor to read stopped; (7) restore. When the App runs again at the restored version, the script turns the hold off. If any step fails, the hold stays on and the receipt says so. | Restore the backup taken in step 5. |

Every Ship install is run with `backup: true` (RELEASING.md, Ship step 4b), so step 4
always has a backup to offer.

It cannot, by design:

- install, land, ship or approve anything. It has no Ship key, no deploy key and no
  access to `main`. A fix still needs a Ship tap, or the laptop break glass in
  RELEASING.md;
- change any App's options, keys or tokens;
- undo calendar writes. Harness's own Undo stays the way to do that;
- restore the Keeper's own encrypted backups. Those need the Keeper. It only uses Home
  Assistant's pre-install backups, which RELEASING.md already names as the way back by
  hand.

A rollback loses what the App wrote after that backup, as RELEASING.md and the Keeper's
DOCS already say. The confirmation step says so in one line.

Today the Keeper watches no App (`KEEPER_WATCHES` is empty since Cain 0.19.4), so no Keeper
claim or Keeper rollback can be live. If the Keeper watches an App again, it must read the
hold too before it acts, and the rollback must refuse while a claim is live. That needs the
Keeper to see the hold and to expose its claim state, and is left for when it matters.

### 3.2 The hold: what it halts

The hold is the one thing that makes "stopped" mean stopped. Two readers check it before
they act, and both treat a hold they can't read as on:

- **The Ship job**, before any install. RELEASING.md's Ship step 2 already reads Home
  Assistant through the connector before installing. It gains one more read, the hold,
  made again immediately before each App's update starts. If the hold is on or can't be
  read, it installs nothing and ends with `Break glass hold: on`. Its report always
  carries the line it read. Between that last read and starting the update it may take at
  most 1 minute; past that it reads again.
- **The link**, before any landing and before it passes a Ship pass. The link has no Home
  Assistant API (Cain's `homeassistant_api` stays off), so Home Assistant tells it: an
  automation posts the hold's state to a new link route, `POST /hold`, on every change of
  the hold and once a minute. The route accepts only Home Assistant's own address on the
  internal network, checked the way Harness's family listener checks its peer
  (`family.py` `verify_request`). The link lands, and answers `/ship-pass`, only while the
  last word it has is "off" and is under 3 minutes old. "On", no word since the link
  started, or a stale word: no landing and no Ship pass. A landing already waiting keeps
  its existing 2 hour retry and lands if the hold comes off in time.

So a Ship token already issued is void while the hold is on: the link won't land for it or
pass it, and the Ship job won't install for it. It is not spent: if the hold comes off
within its 2 hours, it works as before. A Stop still ends it for good, as today.

Why the rollback waits 2 minutes after turning the hold on: a Ship job that read the hold
as off just before it came on still has up to 1 minute to start its update. After 2
minutes, any such update has started and shows in progress, so step 3 sees it and
refuses; and no new install can start, because every reader now sees the hold on. There
is no gap between the check and the restore for any install this system starts. An install
started by hand from Home Assistant's own page is not gated (3.4).

Failing closed has a cost: while Home Assistant is down, nothing lands. The install needs
Home Assistant anyway, so nothing ships either way.

### 3.3 A stop that survives a reboot

Home Assistant can't change an App's boot option. The Cain and Harness Apps stay on
`boot: auto`, and after a reboot of the Pi or Home Assistant the Supervisor starts them
again, hold or not. So:

- an automation, "Break glass hold at start", runs when Home Assistant starts and, while
  the hold is on, stops the Cain App and then the Harness App again;
- the Apps start with `startup: application`, which can come just after Home Assistant's
  start, so the same automation also stops either App when its "Running" sensor turns on
  within 15 minutes of Home Assistant's start while the hold is on.

Each App may run for a short time at boot before it is stopped again. In that time the link
lands nothing and passes no Ship pass, because it has had no "off" from Home Assistant
since it started (3.2). This is stated in `cain/DOCS.md` beside the script.

A held stop is an outage, so the watch (section 2) pushes "Cain down" and "Harness down"
after its grace, and "ha-watch" emails, as for any outage.

### 3.4 Who can run it

- The script refuses any run without the owner's Home Assistant user in its context. That
  includes runs from an automation and API calls that carry no user. "Start again" is
  refused the same way.
- **This is not a lock against an admin.** Anyone with Home Assistant admin rights can edit
  the script and the automations, turn the hold off, or call the Supervisor's App services
  directly. Anyone with Supervisor access (the SSH App's `ha` command, or an App with a
  Supervisor role) can stop, start or restore Apps directly. Those runs bypass the script:
  no record, no hold, no receipt. The watch still pushes if an App stays down.
- **"The owner is the only admin" is a precondition**, and so is "only the owner can reach
  the SSH App". The owner confirms both once, when setting break glass up, as a line in
  the setup steps in `cain/DOCS.md`. Nothing checks it afterwards: a read-only connector
  can't verify who is an admin, so the design does not claim to.

### 3.5 How every use is recorded and reviewed

Each run, the "Start again" runs too, does four things before it acts on any App:

1. **Writes a record in Home Assistant.** A `logbook.log` entry names the action, the App,
   the backup, and the user and device. It also sets `input_text.break_glass_last` to the
   same line, so a later read does not depend on the logbook's retention.
2. **Counts the use.** It increments `counter.break_glass_uses` beside that text.
3. **Pings Healthchecks.** A `/log` ping goes to the "ha-watch" check with the same line
   and the count. That puts a copy outside the Pi, in Healthchecks' event log, which the
   Keeper's read-only key can read later.
4. **Pushes to his iPhone** saying what was done. This is his receipt and proof that the
   path works.

The review:

- When Cain is next up, his morning check-in reads `counter.break_glass_uses` and
  `input_text.break_glass_last` through his read-only Home Assistant connector.
- He keeps the last count he reviewed. Every count above it is a use to review, so no use
  is lost when a later one overwrites the text: an earlier use's line is read from the
  logbook or the Healthchecks event log.
- For each use he has not reviewed, he files a record item and puts a card in front of
  Dane: what was done, when, what it lost, and "Reviewed".
- Until that card is answered, Cain shows no Ship card for the App that was rolled back.
  Ship needs a known starting point.

### 3.6 What it needs

- Dane, once: the script, the hold helper, the two automations (the hold post to the link
  and the hold at start), the counter and text helpers, a dashboard button, and the
  confirmation in 3.4.
- A Cain minor release: the link's `POST /hold` route and the hold check before landing
  and `/ship-pass`; the one read in the check-in and its record item; the DOCS with the
  YAML; the RELEASING.md Ship step that reads the hold; the tests in 5.2.
- Harness and the Keeper: nothing.

## 4. Failure cases

| Case | Alarms | Break glass |
|---|---|---|
| Discord or the gateway down, everything else up | `/ready` bad for 10 minutes: push to iPhone. "ha-watch" keeps pinging until then, then stops, so an email follows after its grace. Approvals wait for Discord, as today. | Works. |
| Cain's App down | The "Running" sensor or `/ready`: push. Cain's `heartbeat_url` and "ha-watch": email. | Works. This is its main case. |
| Harness down | The "Running" sensor: push. The link's existing Discord notice too. | Works. |
| Home Assistant down, Pi up | No push: Home Assistant is the push source. "ha-watch" stops: email after 15 minutes plus the period. Discord alarms still work. Nothing lands: the link hears no "off" (3.2). | Not available. The laptop break glass in RELEASING.md, or the SSH App, is the fallback. |
| Pi down | Every ping stops: email from Healthchecks ("ha-watch", `heartbeat_url`, the Keeper's checks). No push is possible: nothing in the house is up to send it. | Nothing is running to stop. Power is the remedy. |
| Email delayed | The push came first while Home Assistant was up. Email is the backstop for the cases where no push can be sent. A long mail delay in those cases is an accepted limit. | No effect. |
| Phone offline | Apple holds the newest push per tag and shows it when the phone is back. Email waits in the inbox. | Needs the phone online, by definition. |

## 5. How each goal is proven, with no one watching

Each goal gets one deliberate test that runs by itself and leaves evidence Cain can read,
and CI tests for its boundaries. None needs Dane on a schedule, and none repeats.

The YAML lives in `cain/DOCS.md`. The CI tests read it from there, so the tested YAML is
the YAML he pastes: Jinja2 evaluates each template, and the structure of each automation
is checked as data.

### 5.1 Alarms

A one-time test switch, `input_boolean.harness_watch_test`, makes the automation treat
`/ready` as down. A Build's report says to turn it on once after install, or Cain turns
it on through the connector if Dane lets it write that one helper. Then:

- after the 10 minute grace, the automation sends its push and sets
  `input_datetime.harness_watch_fired`;
- it holds the "ha-watch" pings for 25 minutes, so Healthchecks flips the check down and
  emails;
- then it turns the switch off by itself, and "back" follows.

Cain reads the helper through the connector, and reads the check's flips with the
read-only Healthchecks key the Keeper already holds. Both show the path fired end to end.
That the push and email were seen on the phone is Dane's word, as with the Keeper today
("Accepted limits", limit 2).

CI tests at the boundaries:

- **An idle night.** In `cain/tests`, `gatewayHealthy` over 8 hours of simulated time,
  with a heartbeat acknowledgement every 41 seconds and no other inbound event, stays
  healthy the whole time; one missed acknowledgement window of over 5 minutes turns it
  bad.
- **Unknown after a start.** The watch template with a signal reading `unknown` counts it
  as not bad 5 minutes after Home Assistant's start, and as bad 11 minutes after.
- **The install window.** The "ha-watch" ping template for an install record 10 and 59
  minutes old (pings), 61 minutes old (stops), and one whose entity toggled off and on at
  30 minutes for the same target version (still stops at 61).

### 5.2 Break glass

The script has a test mode, which Dane runs once from his phone after it is installed
(an automation's run is refused, 3.4). It:

- checks its conditions, and that the hold helper and both hold automations exist and are
  on;
- finds the newest pre-install backup for each App;
- writes the logbook line, `input_text.break_glass_last`, the counter and the
  Healthchecks `/log` ping, each marked "test";
- then stops without setting the hold, stopping or restoring anything.

Cain's next check-in must find it and file it as a test use. That proves the record and
review path end to end. A real stop, reboot or restore is not exercised on purpose: it
would take the system down. Restoring an App from Home Assistant's backups is already the
documented way back by hand.

CI tests at the boundaries:

- **The hold read before landing and Ship.** In `cain/tests`: the link refuses a landing
  and a `/ship-pass` with the hold on, with an "off" older than 3 minutes, and with no
  word since start, and accepts both with a fresh "off"; `POST /hold` from any address
  but Home Assistant's changes nothing. The Ship job's own read is a RELEASING.md step, not
  code: its report line, `Break glass hold: off`, read just before the update, is checked
  on the first Ship after the Build.
- **The start automation re-stops held Apps.** The "Break glass hold at start" automation,
  read from the DOCS: its triggers are Home Assistant's start and each App's "Running"
  sensor turning on; its condition reads the hold and the 15 minutes since start; its
  actions stop the Cain App, then the Harness App. Evaluated with the hold on (stops),
  off (nothing), and 20 minutes after start (nothing).
- **A direct Supervisor stop bypasses the script.** Documented, not prevented. The watch
  template with Cain's "Running" sensor off and the hold off counts it bad and pushes after
  the grace; nothing in the break glass record changes. `cain/DOCS.md` states the bypass
  in the words of 3.4, and a test checks that sentence is there.

## 6. Order of work

1. **Goal 1.** DOCS and Dane's paste, with the CI tests in 5.1. No App code. It is the
   biggest gain for the least change.
2. **Goal 3.** The script, the hold and its automations, the link's `/hold` route and
   check, the Ship step, the check-in read, as a Cain minor release with the CI tests in
   5.2.

## 7. Open questions for Dane

Each one is answerable with one tap.

1. Use the Healthchecks.io account you already have for one more free check ("ha-watch")
   that emails you when Home Assistant stops pinging it? Yes / No. If No, there is no
   email path when Home Assistant or the Pi is down. Home Assistant would need an SMTP
   account to send email itself, and that is a new account.
2. Let Cain turn on the one test switch, `input_boolean.harness_watch_test`, through his
   Home Assistant connector, so the alarm test runs with no one watching? Yes / No. If No,
   you flip it once yourself.
3. Should break glass's "Stop everything" stop Harness too, or Cain only? Both / Cain
   only.
4. Until you tap Reviewed on a break glass use, hold Ship cards for the App that was
   rolled back? Yes / No.
