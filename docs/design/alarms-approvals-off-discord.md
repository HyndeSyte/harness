# Alarms and approvals that do not depend on Discord

Status: design only. Nothing here is built. Each part below would be its own Build later,
on Dane's go.

## Round 1 review: where each point is closed

| Point | Closed in |
|---|---|
| 1. Evidence it was the owner, and no Ship from the phone yet | 3.2 (which cards), 3.3 (owner's user, the precondition, the route key and its rotation) |
| 2. Never blind | 3.2 |
| 3. One outcome, even across restarts and restores | 3.4 |
| 4. No stale pushes | 3.5 |
| 5. Break glass enforced and lasting | 4.1, 4.2 |
| 6. Monitoring holes closed | 2.1, 2.2 |
| 7. Proof covers the security parts | 6.2 |

This document is about three goals from the roadmap:

1. Alarms reach Dane's phone through the Home Assistant mobile app and by email, even when
   Discord is down and even when Cain is down.
2. A second way to answer a card, from his phone. A phone tap runs the very same code a
   Discord tap runs on the same card, so an answer is the same record whichever way it
   came.
3. Break glass with no laptop. From his phone he can stop or roll back when everything
   else is down. Every use is recorded and reviewed afterwards.

The rule throughout: reuse what exists. No new long-running service, no new paid service,
account or API key, and no drill that needs Dane on a schedule.

Paths are relative to the repository root. `link/` means `cain/rootfs/opt/cain/link/`.

## 1. What exists today

### 1.1 How a tap travels

All of Dane's approvals arrive as Discord button taps. They reach one process, Cain's link.

- The link (`link/main.ts`) holds its own Discord gateway connection, using the bot token
  in `/data/link/discord.env`. An `INTERACTION_CREATE` event goes to
  `link/core.ts` `onInteraction`.
- `onInteraction` handles only button ids that start with `k:` or `q:`. For each tap it:
  - checks the tapper with `who()`: a direct message, from the paired owner, in his DM
    channel;
  - checks that the link posted the card itself (it is in `state.messages`) and that the
    card's text and buttons are unchanged (`digest`);
  - checks the card has not been answered and is not dead (`deadReason`: answered,
    expired, item closed and so on).
- Taps then go one of three ways:
  - **Ship tap.** `onQuestion` calls `landShip` and then `settleLanding`. After that,
    `signFor` signs a Ship token with the Ship key (`link/shipkey.ts`, Ed25519, kept in
    `/data/link/ship.key`). The format is in `cain/rootfs/opt/cain/ship-token.ts`:
    `ship1.<payload>.<signature>`, where the payload is exactly
    `{v: 1, kind: "ship", repo, pr, head, exp}` and `exp` is 2 hours after the tap. It
    is checked in three places:
    - the RemoteTrigger hook, `cain/rootfs/opt/cain/hooks/remote-trigger.ts` `decide`,
      which refuses a tap signed before the last Stop;
    - the link's `/ship-pass` route, `link/ship-pass.ts` `shipPass`, which spends each
      token once in `/data/trust/ship-passes.json`;
    - the Keeper, `keeper/rootfs/opt/keeper/core.ts` `readShipToken`, which keeps its own
      spent list.
  - **Start tap on a job.** This is an ordinary ask card (`keeper.sh ask ... "Start"
    "Not now"`). `onQuestion` marks it answered and relays a line to Cain. Nothing is
    signed. The hook's Build branch checks Stop, the branch hold and the usage guard. It
    does not check any proof of the tap.
  - **Calendar Approve card.** `toSpecialist` forwards the tap to Harness's `/press`
    (port 8098) with the link's own card number. In Harness:
    - `controller._press` handles it, then `approvals._verify_and_consume`;
    - that binds the nonce, the card number, the owner, the expiry, the parameter hash
      and the policy version;
    - it consumes the approval before any remote call (README invariants 3 and 25).

    The record of what was approved is the `proposals` and `approvals` rows in Harness's
    ledger.
- **Stop.** `onInteraction` calls `setStop` for `k:stop`. That writes
  `/data/trust/stop.json` (`cain/rootfs/opt/cain/stop.ts` `writeStop`), runs
  `cancelLandings`, and forwards the tap to Harness, which writes `paused` in its ledger.
  Only a Discord tap writes Stop. No HTTP route sets it.

### 1.2 How alarms travel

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
  (`cain/rootfs/etc/nginx/nginx.conf`). It answers 200 only while the gateway is
  connected and acknowledged within 5 minutes.

### 1.3 Where Discord is a single point of failure

| What | Where | Why it fails without Discord |
|---|---|---|
| Every approval tap (Ship, Start, Approve, Decline, Stop, Turn back on, review grants, rotation and drill taps) | `link/core.ts` `onInteraction` and `who` | The only way in is a gateway `INTERACTION_CREATE`. If the gateway is down, no tap is received at all. |
| Ship token signing | `link/core.ts` `signFor`, called only from `settleLanding` after `onQuestion` | No tap means no token. Nothing lands or installs. |
| Calendar approvals | `link/core.ts` `toSpecialist` to Harness `/press` | Harness gets taps only from the link, and the link gets them only from Discord. Cards wait in Harness's outbox. |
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

Home Assistant itself becomes the watcher. It needs no new App: a few Home Assistant
entities and automations, documented in `cain/DOCS.md` for Dane to paste once, like the
existing "Cain App alarms" automation, and one small change to the link's `/ready`.

1. **What Home Assistant watches.** Three signals:
   - Cain's App is running. This is the Supervisor integration's "Running" binary sensor
     for the Cain App (disabled by default in Home Assistant; it gets switched on).
   - Harness's App is running, from the same kind of sensor.
   - Cain's Discord gateway is up. A `rest` binary sensor polls
     `http://0fcc2575-cain:8098/ready` once a minute. nginx already lets the internal
     network read it, and the Keeper already polls it for the same reason. This is the
     one signal that sees "Discord or the gateway is down" from outside Cain.

   `/ready` also reads bad when the link's last inbound chat event (any event Discord
   sends it, not a heartbeat acknowledgement) is more than 5 minutes older than its last
   post. So a gateway that sends but receives nothing is caught.

   A signal that reads `unavailable` or `unknown` counts as bad.
2. **When it evaluates.** The automation evaluates when a signal changes, when Home
   Assistant starts, and every 5 minutes. A signal's outage is timed from the first time
   it was seen bad, kept in a helper, so an outage already present when Home Assistant
   starts pages like any other.
3. **Phone push.** One automation, "Harness watch", sends
   `notify.mobile_app_<Dane's iPhone>` when a watched signal has been bad for the grace
   period (see 2.2). Each signal has its own tag, so its "back" message replaces the alarm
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
     above are good, or bad for less than the grace period. During an install of a
     watched App it keeps pinging for at most 30 minutes from the install's start, then
     stops while the signal is still bad.
   - When the pings stop, Healthchecks emails him after its own grace. The pings stop
     when a signal stays bad, when Home Assistant is down, or when the Pi is down.
   - This one check covers Discord down, Cain down, Harness down, Home Assistant down and
     the Pi down, all from outside the house.
   - It is a ping URL, not an API key: one more check in the same project, on the free
     plan.
5. **Cain's existing alarms stay.** `notice.sh` keeps its Discord and webhook routes. The
   new automation only adds what `notice.sh` cannot see: its own App being down, and the
   gateway being down while Cain looks fine.
6. **The Discord-only watch lines remain.** These are `link/watch.ts` and Harness's
   `watch.py`. They are useful when Discord is up. The Home Assistant watch is the path
   that does not need Discord. Neither one replaces the other, and their tags differ, so
   at worst he sees the same outage once on Discord and once as a push.

### 2.2 Noise: an install or restart must not page him

The existing code already settles how long is normal: `watch.py` and `link/watch.ts` both
say "a restart or an update takes well under" 5 minutes. A Cain install with
`backup: true` can stop the App for the length of the backup, so the design adds margin
for that.

- **Grace.** A signal must be bad continuously for 10 minutes before a push. A restart, a
  gateway reconnect or an ordinary update ends well inside that, and says nothing.
- **Installs.** While the App's update entity shows an install in progress, and for 15
  minutes after it changes state, the automation does not page for that App. If the App
  is still down after that, it pages: a failed install is a real outage.
- **Restart loops.** These are already caught by `notice.sh` ("restarts", "boots",
  "update" and so on) with their own thresholds. The new automation does not page for a
  loop, only for "down and staying down".
- **Email.** The Healthchecks grace is 15 minutes on a 5 minute period. So the email lands
  only after the phone push would have, and only for a long outage. It is the backstop,
  not the first word. An install that holds a signal bad for more than 30 minutes ends
  the pings (2.1), so it emails like any other long outage.
- **One push per outage**, one "still down" reminder, and one "back". Nothing repeats
  beyond that.
- **Time-sensitive only for "down".** "Back" goes as a passive push, the same split as the
  existing automation's `interruption-level`.

### 2.3 What it needs

- Dane, once:
  - switch on the "Running" sensors for the Cain and Harness Apps;
  - paste the automation and the `rest` sensor;
  - add one Healthchecks check with email as its channel;
  - put its ping URL in Home Assistant's `secrets.yaml`.
- A Cain patch: the inbound event age in `/ready` (`link/health-gate.ts`), with its test,
  and the DOCS that document the rest.

## 3. Goal 2: answer from the phone, the same code

### 3.1 The idea

Keep the link as the only thing that turns a tap into an answer. Add a second door into
the same function.

Today a tap is:

1. Discord delivers the button event;
2. `who` checks the owner;
3. the card checks run (`state.messages`, `digest`, `deadReason`);
4. the outcome is recorded on the card;
5. then comes what the tap does (the relay of a Start, or `toSpecialist`).

The phone path replaces only steps 1 and 2. Everything from step 3 on is the same code,
fed the same card id and button id. So:

- a calendar Approve from the phone reaches Harness's `/press` with the same card number
  and button data. `approvals._verify_and_consume` binds the link's card number, not a
  Discord message id, so Harness needs no change;
- a Start from the phone relays the same line to Cain.

The one record that differs says where the tap came from: `via: "discord"` or
`via: "phone"`, kept on the card's record in the link's state.

### 3.2 How the card reaches the phone

- The first version mirrors only calendar Approve/Decline cards and Start cards. It never
  mirrors a Ship card or a Stop release (Turn back on). Those, and the Keeper drill,
  rotation and review-grant cards, stay Discord-only.
- When the link posts a card it mirrors, it also posts it to Home Assistant through the
  webhook it already has. `notice.sh` holds the `notice_hook` id and the link runs as
  root, so it can read the option the same way. The post has a new `state: "card"` and
  carries the card's text, exactly as the link built it for Discord, and its buttons.
- A card is mirrored with buttons only when its whole text fits the push unchanged.
  Otherwise the push has no buttons and says a card waits in chat.
- A branch of the existing "Cain App alarms" automation turns the post into a
  `notify.mobile_app_<iPhone>` push, with one action per button. Each action has
  `authenticationRequired: true`, so iOS asks for Face ID or the passcode before the
  action runs.
- Which cards are mirrored when is an open question (section 8). The default proposed
  is: only while `/ready` has been down for 5 minutes, or the Discord post failed. That
  way a normal day sends nothing twice.

### 3.3 How the tap comes back, and how it is authenticated

1. Tapping an action on the push fires Home Assistant's `mobile_app_notification_action`
   event, which carries the action id.
2. An automation sends that action id and the event's context user id to the link with
   a `rest_command`: a POST to `http://0fcc2575-cain:8097/phone-tap`, a new route.
3. The link's answer comes back to the automation (`response_variable`). The automation
   replaces the push, under the same tag, with the answer, for example:
   - "Approved";
   - "Already answered on Discord";
   - "Expired".

What makes a phone tap Dane's and no one else's:

- **The owner's Home Assistant user.** The link accepts a phone tap only when the
  forwarded context user id is the owner's Home Assistant user id, which is set at
  arming.
- **A precondition: the owner is the only Home Assistant admin.** Anyone with admin
  rights could read a nonce in an automation trace or fire the event, so the phone door
  is open only while this holds. Cain checks it through his read-only Home Assistant
  connector at arming and once a week, and tells the link the result. A failed check, or
  one that can't be made, turns the phone door off until a check passes.
- **The action id is a one-time nonce.** The link mints 128 random bits per mirrored
  button, the same way Harness mints approval nonces (`approvals.mint`). Only the push
  that went to his iPhone carries it.
- **The route key.** The route accepts only Home Assistant's address on the internal
  network, checked the way Harness's family listener checks its peer (`family.py`
  `verify_request`), and a key header:
  - the link makes the key at arming and shows it once, in his Discord DM, to paste into
    Home Assistant's `secrets.yaml`. The link keeps only its hash. Nothing is trusted on
    first use;
  - rotation: the same arming step, run again, makes a new key and refuses the old one
    from then on; the phone door stays off until the new key is pasted and a test tap
    passes. Rotate whenever the key may have been seen, and after any change to Home
    Assistant's admin users;
  - it is not a paid service's key, and it opens nothing but this one route.
- **The phone proves it is him.** The push goes only to his iPhone's mobile_app service.
  iOS asks for Face ID before the action runs.

The checks the link makes on a phone tap, in order, all before anything acts:

1. The source address and the key hash match.
2. The forwarded user id is the owner's, and the last admin check passed.
3. The nonce is known, minted under the store's current generation (3.4), less than 15
   minutes old, and not minted in the future by more than the existing 5 minute skew
   rule (`SKEW_S`).
4. The card's current `digest` equals the one stored with the nonce, so a changed card
   kills its nonce.
5. The card is not dead (`deadReason`, unchanged) and is before its own expiry
   (`askExpiry`).
6. Stop is not on.

Then the outcome is decided as in 3.4, and the link runs the same code a Discord tap runs.

### 3.4 One outcome, even across restarts and restores

- **One compare-and-set decides the door.** A Discord tap and a phone tap both answer a
  card by one atomic compare-and-set on the card's answered state, from unanswered to
  answered with its door. Whichever wins acts; the other gets "already answered". A nonce
  is spent in that same write, before anything acts.
- **Nonces.** A nonce lives at most 15 minutes from its minting, and never past its
  card's expiry. A nonce is refused when the link's clock reads more than the 5 minute
  skew before its minting, since that means the clock moved back.
- **Restarts.** Nonces live in the link's card and nonce store with the card. A nonce
  without its card counts as dead.
- **Restores.** The store carries a generation, raised on every write. Each card post to
  Home Assistant carries it, and Home Assistant keeps the highest it has seen in a
  helper, outside Cain's backups. At each link start and on each phone tap the link
  compares: a store whose generation is below Home Assistant's was restored from an older
  backup, and the link voids every card and nonce in it, then raises its generation
  above Home Assistant's.
- **Replay of the result.** Nothing changes here. The calendar approval is still consumed
  once by `_verify_and_consume`.
- **Stop.** While Stop is on, a phone tap is refused (3.3, check 6).

### 3.5 No stale pushes

- When a mirrored card is answered in chat, expires, or Stop is pressed, the link
  replaces its push, under the same tag, with the outcome.
- When the readiness check flips to down and mirroring starts, every card already
  pending is mirrored then, not only new ones.

### 3.6 What it does not cover

- **If Cain's App is down, the link is down, and nothing can be answered from anywhere.**
  This is on purpose: the link is the one place a tap becomes an answer, and a second
  one would be the parallel system this design avoids. Break glass (section 4) is the
  answer when Cain's App is down.
- **Ship and Turn back on** stay Discord-only in the first version (3.2).

### 3.7 What it needs

- A Cain minor release for the link:
  - the `/phone-tap` route, with the owner's user, the admin check result and the route
    key;
  - nonce minting, mirroring, push replacement, the store generation and the `via`
    field;
  - the tests in 6.2.
- Dane, once: two automation branches, the generation helper, and the key pasted into
  `secrets.yaml` at arming.
- Harness and the Keeper: nothing.

## 4. Goal 3: break glass from the phone

### 4.1 What it is

A Home Assistant script that Dane runs from the Home Assistant app on his iPhone. It is a
dashboard button with a confirmation. It uses only Home Assistant's own Supervisor
services, so it works when Discord, the gateway, Cain's session and Cain's whole App are
down. It needs Home Assistant and the Pi to be up.

The script refuses any run without the owner's Home Assistant user in its context. That
includes runs from an automation and API calls that carry no user.

It can do these things:

| Action | How | Undo |
|---|---|---|
| **Stop everything** | The Supervisor's App stop service (`hassio.addon_stop`, or its renamed form on newer Home Assistant) for the Cain App, then the Harness App. Nothing can land, sign, install, post or write a calendar while both are stopped. It also turns on `input_boolean.break_glass_stopped`; while that is on, an automation on Home Assistant start stops both Apps again, so they do not come back at boot. | "Start again": turns the helper off, then the App start service for both, Harness first so its cards wait for Cain (RELEASING.md, the way back). |
| **Roll back one App** | Restore that App alone from the backup Home Assistant took just before its last install. Every Ship install is run with `backup: true` (RELEASING.md, Ship step 4b). The script lists the newest such backup for the App and asks him to confirm its name and date. It then stops the App and waits for its "Running" sensor to read stopped, re-checks the install state immediately before restoring, and restores. | Restore the backup taken just before the rollback. The script takes one first. |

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

The one-installer rule (RELEASING.md) still holds. Rollback refuses while the App's update
entity shows an install in progress, checked immediately before the restore. Today the
Keeper watches no App (`KEEPER_WATCHES` is empty since Cain 0.19.4), so no Keeper claim
can be live. If the Keeper watches an App again, the script must also refuse while a
claim is live. Home Assistant cannot read the Keeper's log, so that would need the Keeper
to expose its claim state as a Home Assistant entity. That is left for when it matters.

### 4.2 How every use is recorded and reviewed

Each run, the "Start again" runs too, does four things before it acts:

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

This needs a small Cain change: one read in the check-in and one record item. It adds no
service.

## 5. Failure cases

| Case | Alarms | Approvals | Break glass |
|---|---|---|---|
| Discord or the gateway down, everything else up | `/ready` bad for 10 minutes: push to iPhone. "ha-watch" keeps pinging until then, then stops, so an email follows after its grace. | Phone path for mirrored cards (section 3). Ship waits for Discord. | Works. |
| Cain's App down | The "Running" sensor or `/ready`: push. Cain's `heartbeat_url` and "ha-watch": email. | None. The link is the one door. | Works. This is its main case. |
| Harness down | The "Running" sensor: push. The link's existing Discord notice too. | Ship and Start work. Calendar cards wait in Harness's outbox, as today. | Works. |
| Home Assistant down, Pi up | No push: Home Assistant is the push source. "ha-watch" stops: email after 15 minutes plus the period. Discord alarms still work. | Discord only. | Not available. The laptop break glass in RELEASING.md, or the SSH App, is the fallback. |
| Pi down | Every ping stops: email from Healthchecks ("ha-watch", `heartbeat_url`, the Keeper's checks). No push is possible: nothing in the house is up to send it. | Nothing to approve. Nothing can land or install. | Nothing is running to stop. Power is the remedy. |
| Email delayed | The push came first while Home Assistant was up. Email is the backstop for the cases where no push can be sent. A long mail delay in those cases is an accepted limit. | No effect. | No effect. |
| Phone offline | Apple holds the newest push per tag and shows it when the phone is back. Email waits in the inbox. | A tap after its nonce's 15 minutes or the card's expiry gets "expired". Nothing is approved late. | Needs the phone online, by definition. |
| Clock wrong on the Pi | No effect on the push. | A clock moved back past the 5 minute skew refuses the nonce (3.4). | No effect. |

## 6. How each goal is proven, with no one watching

Each goal gets one deliberate test that runs by itself and leaves evidence Cain can read.
None needs Dane on a schedule.

### 6.1 Alarms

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
("Accepted limits", limit 2). The design accepts that and does not repeat the test.

### 6.2 Phone approval, and the security parts

The two-door test: a CI test in `cain/tests` drives one card through both doors, a
Discord interaction and a `/phone-tap` post with its nonce. It asserts that the calendar
`/press` body and the Start relay are identical, that the second door gets "answered",
that a reused nonce, an expired card, a changed card, a wrong key and a wrong source
address are each refused before anything acts, that a Ship card is never mirrored, and
that `via` is recorded.

Beside it, planned tests for the security parts:

- **A forged event:** a `/phone-tap` post with no context user id, as an event fired by
  an automation or an API call would carry, is refused before anything acts (CI, in
  `cain/tests`).
- **A wrong user:** a post whose user id is not the owner's, or one made after a failed
  admin check, is refused (CI).
- **A stale nonce after a restore:** a store reloaded at an older generation than Home
  Assistant's voids its cards and nonces, and a nonce from before it is refused (CI).
- **A clock moved back:** a nonce checked at a time more than the 5 minute skew before
  its minting is refused, and so is one over 15 minutes old (CI).
- **The install-window heartbeat:** the "ha-watch" ping decision is one template in the
  YAML in `cain/DOCS.md`. A CI test evaluates it with Jinja2 for an install 10 minutes
  in (pings), 31 minutes in (stops), and a signal that reads `unknown` (counts as bad).

On the Pi, once after install, an automation posts a test nonce the link minted for a
test card. The link answers "test ok" and records the time, so it proves the route, the
key and the address check without a real approval. The first real phone tap is recorded
with `via: "phone"` and needs no drill.

### 6.3 Break glass

The script has a test mode, which Dane runs once from his phone after it is installed
(an automation's run is refused, 4.1). It:

- checks its conditions;
- finds the newest pre-install backup for each App;
- writes the logbook line, `input_text.break_glass_last`, the counter and the
  Healthchecks `/log` ping, each marked "test";
- then stops without stopping or restoring anything.

Cain's next check-in must find it and file it as a test use. That proves the record and
review path end to end. A real stop or restore is not exercised on purpose: it would take
the system down. Restoring an App from Home Assistant's backups is already the documented
way back by hand.

## 7. Order of work

1. **Goal 1.** DOCS and Dane's paste, plus the small `/ready` change. It is the biggest
   gain for the least change.
2. **Goal 3.** A script and its DOCS, plus the small Cain read in the check-in for the
   review.
3. **Goal 2.** The link's `/phone-tap` route and mirroring, as a Cain minor release with
   its CI tests.

## 8. Open questions for Dane

Each one is answerable with one tap.

1. Use the Healthchecks.io account you already have for one more free check ("ha-watch")
   that emails you when Home Assistant stops pinging it? Yes / No. If No, there is no
   email path when Home Assistant or the Pi is down. Home Assistant would need an SMTP
   account to send email itself, and that is a new account.
2. Are you the only admin user in Home Assistant? Yes / No. If No, the admin check fails
   and the phone door stays off.
3. Mirror approval cards to your phone only while Discord is down (proposed), or every
   time? Only when down / Every time.
4. Let Cain turn on the one test switch, `input_boolean.harness_watch_test`, through his
   Home Assistant connector, so the alarm test runs with no one watching? Yes / No. If No,
   you flip it once yourself.
5. Should break glass's "Stop everything" stop Harness too, or Cain only? Both / Cain
   only.
6. Until you tap Reviewed on a break glass use, hold Ship cards for the App that was
   rolled back? Yes / No.
