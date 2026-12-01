# Alarms and approvals that do not depend on Discord

Status: design only. Nothing here is built. Each part below would be its own Build later,
on Dane's go.

This document is about three goals from the roadmap:

1. Alarms reach Dane's phone through the Home Assistant mobile app and by email, even when
   Discord is down and even when Cain is down.
2. A second way to approve, from his phone. It signs the very same approval statement that
   a Discord tap signs today, so an approval is the same record whichever way it came.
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

Home Assistant itself becomes the watcher. It needs no new App and no new code in any App:
only a few Home Assistant entities and automations, documented in `cain/DOCS.md` for Dane
to paste once, like the existing "Cain App alarms" automation.

1. **What Home Assistant watches.** Each of these is already reachable without new code:
   - Cain's App is running. This is the Supervisor integration's "Running" binary sensor
     for the Cain App (disabled by default in Home Assistant; it gets switched on).
   - Harness's App is running, from the same kind of sensor.
   - Cain's Discord gateway is up. A `rest` binary sensor polls
     `http://0fcc2575-cain:8098/ready` once a minute. nginx already lets the internal
     network read it, and the Keeper already polls it for the same reason. This is the
     one signal that sees "Discord or the gateway is down" from outside Cain.
2. **Phone push.** One automation, "Harness watch", sends
   `notify.mobile_app_<Dane's iPhone>` when a watched signal has been bad for the grace
   period (see 2.2). Each signal has its own tag, so its "back" message replaces the alarm
   on the phone. It sends:
   - one message when the outage starts;
   - one "still down" message after 1 hour;
   - one "back" message when it ends.

   It never calls `persistent_notification`, and it notifies only the one mobile_app
   service named for his iPhone. That service name is the only target in the YAML.
3. **Email.** Home Assistant has no email of its own without an SMTP account. So email
   comes from Healthchecks.io, which this setup already uses:
   - Home Assistant pings one new Healthchecks check, "ha-watch", every 5 minutes, with a
     `rest_command` and a time-pattern automation. It pings only while all three signals
     above are good, or bad for less than the grace period.
   - When the pings stop, Healthchecks emails him after its own grace. The pings stop
     when a signal stays bad, when Home Assistant is down, or when the Pi is down.
   - This one check covers Discord down, Cain down, Harness down, Home Assistant down and
     the Pi down, all from outside the house.
   - It is a ping URL, not an API key: one more check in the same project, on the free
     plan.
4. **Cain's existing alarms stay.** `notice.sh` keeps its Discord and webhook routes. The
   new automation only adds what `notice.sh` cannot see: its own App being down, and the
   gateway being down while Cain looks fine.
5. **The Discord-only watch lines remain.** These are `link/watch.ts` and Harness's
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
  not the first word.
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
- No code change in any App. The DOCS change that documents it is a Cain patch, or a
  Harness patch if he prefers it filed there.

## 3. Goal 2: approve from the phone, the same statement

### 3.1 The idea

Keep the link as the only thing that turns a tap into an approval. Add a second door into
the same function.

Today a tap is:

1. Discord delivers the button event;
2. `who` checks the owner;
3. the card checks run (`state.messages`, `digest`, `deadReason`);
4. the outcome is recorded on the card;
5. then comes what the tap does (`signFor`, the relay of a Start, or `toSpecialist`).

The phone path replaces only steps 1 and 2. Everything from step 3 on is the same code,
fed the same card id and button id. So:

- a Ship approved from the phone is the same `ship1` token, signed by the same key over
  the same `{v, kind, repo, pr, head, exp}`. The hook, `/ship-pass` and the Keeper need
  no change;
- a calendar Approve from the phone reaches Harness's `/press` with the same card number
  and button data. `approvals._verify_and_consume` binds the link's card number, not a
  Discord message id, so Harness needs no change either;
- a Start from the phone relays the same line to Cain.

The one record that differs says where the tap came from: `via: "discord"` or
`via: "phone"`, kept on the card's record in the link's state. It is not in the token,
because the token must stay byte for byte the same statement.

### 3.2 How the card reaches the phone

- When the link posts a card that needs his answer (Ship, Start/Not now, calendar
  Approve/Decline), it also posts it to Home Assistant through the webhook it already
  has. `notice.sh` holds the `notice_hook` id and the link runs as root, so it can read
  the option the same way. The post has a new `state: "card"` and carries:
  - the card's text, exactly as the link built it for Discord;
  - its buttons;
  - one action id per button.
- A branch of the existing "Cain App alarms" automation turns it into an actionable
  `notify.mobile_app_<iPhone>` push. Each action has `authenticationRequired: true`, so
  iOS asks for Face ID or the passcode before the action runs.
- Which cards are mirrored is an open question (section 8). The default proposed is: only
  while `/ready` has been down for 5 minutes, or the Discord post failed. That way a
  normal day sends nothing twice.
- A card whose text does not fit a push, or that has more buttons than a push can carry,
  is not mirrored. Instead the push says "a card is waiting, open Discord when it is
  back". Nothing is cut down or reworded: he approves only text the link built.
- Cards that stay Discord-only:
  - Keeper drill, rotation and review-grant taps, which already need the device or a
    laptop;
  - Turn back on, which is break glass's job when Discord is down (section 4).

### 3.3 How the tap comes back, and how it is authenticated

1. Tapping an action on the push fires Home Assistant's `mobile_app_notification_action`
   event, which carries the action id.
2. An automation sends that action id to the link with a `rest_command`: a POST to
   `http://0fcc2575-cain:8097/phone-tap`, a new route.
3. The link's answer comes back to the automation (`response_variable`). The automation
   replaces the push, under the same tag, with the answer, for example:
   - "Shipped, installing next";
   - "Already answered on Discord";
   - "Expired".

What makes a phone tap Dane's and no one else's:

- **The action id is a one-time nonce.** The link mints 128 random bits per mirrored
  card, the same way Harness mints approval nonces (`approvals.mint`). It keeps them
  beside the card: nonce, card id, button id, the card's `digest` at the time, and the
  card's expiry. Only the push that went to his iPhone carries the nonce.
- **Only Home Assistant may call the route.** The route accepts only Home Assistant's
  address on the internal network, checked the way Harness's family listener checks its
  peer (`family.py` `verify_request`). It also needs a key header:
  - the key is a random value Dane generates once and puts in Home Assistant's
    `secrets.yaml`;
  - the link pins it on first use within an arming window, and keeps only its hash. This
    is exactly how Harness pins the Family push key (README invariant 21);
  - it is not a paid service's key, and it opens nothing but this one route.
- **The phone proves it is him.** The push goes only to his iPhone's mobile_app service.
  iOS asks for Face ID before the action runs.
- **What this trusts.** It trusts Home Assistant, his login on his iPhone and his Home
  Assistant admin accounts. This is the same kind of trust Discord's login carries today.
  Anyone with admin rights in Home Assistant could read a nonce in an automation trace,
  so this path is only as strong as "Dane is the only admin". That is open question 2.

The checks the link makes on a phone tap, in order, all before anything acts:

1. The source address and the key hash match.
2. The nonce is known, unused, and its card is still unanswered. Steps 2 to 4 are the
   same as `deadReason`, unchanged.
3. The card's current `digest` equals the one stored with the nonce, so a changed card
   kills its nonce.
4. Now is before the card's expiry. This is the same `askExpiry` the Discord card has.
   There is no longer and no separate clock.
5. Stop is not on, for anything but Stop itself.

Then the link marks the nonce spent and records the card's outcome in the same write that
a Discord tap's outcome uses. From there it runs the same code a Discord tap runs.

How replay, expiry and one use are handled:

- **One use.** One card, one outcome, whichever door is used first. A Discord tap after a
  phone tap gets "answered", and the other way round. A nonce is spent before any landing,
  signing or forwarding. A second post of the same nonce gets "already used".
- **Replay of the signed result.** Nothing changes here. The Ship token is still spent
  once by `/ship-pass` and by the Keeper. The calendar approval is still consumed once by
  `_verify_and_consume`.
- **Expiry.** It is the card's own expiry. A late tap from a phone that was offline gets
  "expired" in the replaced push.
- **A restart of the link.** Nonces live in the link's state file with the card. A nonce
  without its card counts as dead.
- **Stop.** A tap signed before the last Stop is refused by the hook (`signedAt` against
  `stop.at`) whichever door it came through.

### 3.4 What it does not cover

- **If Cain's App is down, the link is down, and nothing can be approved from anywhere.**
  This is on purpose: only the link holds the Ship key, and a second signer would be the
  parallel system this design avoids. Break glass (section 4) is the answer when Cain's
  App is down.
- **A Ship approved from the phone while Cain's session is down** lands in `main` and is
  signed. The install still waits for Cain to start the Ship job, as it does today when
  Home Assistant's connector lapses.

### 3.5 What it needs

- A Cain minor release for the link:
  - the `/phone-tap` route;
  - nonce minting, mirroring and the `via` field;
  - tests.
- Dane, once: two automation branches, the key in `secrets.yaml`, and its pin in the
  arming window.
- Harness and the Keeper: nothing.

## 4. Goal 3: break glass from the phone

### 4.1 What it is

A Home Assistant script that Dane runs from the Home Assistant app on his iPhone. It is a
dashboard button with a confirmation. It uses only Home Assistant's own Supervisor
services, so it works when Discord, the gateway, Cain's session and Cain's whole App are
down. It needs Home Assistant and the Pi to be up.

It can do these things:

| Action | How | Undo |
|---|---|---|
| **Stop everything** | The Supervisor's App stop service (`hassio.addon_stop`, or its renamed form on newer Home Assistant) for the Cain App, then the Harness App. Nothing can land, sign, install, post or write a calendar while both are stopped. | "Start again": the App start service for both, Harness first so its cards wait for Cain (RELEASING.md, the way back). |
| **Roll back one App** | Restore that App alone from the backup Home Assistant took just before its last install. Every Ship install is run with `backup: true` (RELEASING.md, Ship step 4b). The script lists the newest such backup for the App and asks him to confirm its name and date. | Restore the backup taken just before the rollback. The script takes one first. |

It cannot, by design:

- install, land, ship or approve anything. It has no Ship key, no deploy key and no
  access to `main`. A fix still needs a Ship tap, or the laptop break glass in
  RELEASING.md;
- change any App's options, keys or tokens;
- undo calendar writes. Harness's own Undo stays the way to do that;
- restore the Keeper's own encrypted backups. Those need the Keeper. It only uses Home
  Assistant's pre-install backups, which RELEASING.md already names as the way back by
  hand;
- run for anyone but Dane. The script checks that `context.user_id` is his Home Assistant
  user and refuses otherwise.

A rollback loses what the App wrote after that backup, as RELEASING.md and the Keeper's
DOCS already say. The confirmation step says so in one line.

The one-installer rule (RELEASING.md) still holds. Rollback refuses while the App's update
entity shows an install in progress. Today the Keeper watches no App (`KEEPER_WATCHES` is
empty since Cain 0.19.4), so no Keeper claim can be live. If the Keeper watches an App
again, the script must also refuse while a claim is live. Home Assistant cannot read the
Keeper's log, so that would need the Keeper to expose its claim state as a Home Assistant
entity. That is left for when it matters.

### 4.2 How every use is recorded and reviewed

Each run, the "Start again" runs too, does three things before it acts:

1. **Writes a record in Home Assistant.** A `logbook.log` entry names the action, the App,
   the backup, and the user and device. It also sets `input_text.break_glass_last` to the
   same line, so a later read does not depend on the logbook's retention.
2. **Pings Healthchecks.** A `/log` ping goes to the "ha-watch" check with the same line.
   That puts a copy outside the Pi, in Healthchecks' event log, which the Keeper's
   read-only key can read later.
3. **Pushes to his iPhone** saying what was done. This is his receipt and proof that the
   path works.

The review:

- When Cain is next up, his morning check-in reads `input_text.break_glass_last` through
  his read-only Home Assistant connector.
- For each use he has not reviewed, he files a record item and puts a card in front of
  Dane: what was done, when, what it lost, and "Reviewed".
- Until that card is answered, Cain shows no Ship card for the App that was rolled back.
  Ship needs a known starting point.

This needs a small Cain change: one read in the check-in and one record item. It adds no
service.

## 5. Failure cases

| Case | Alarms | Approvals | Break glass |
|---|---|---|---|
| Discord or the gateway down, everything else up | `/ready` bad for 10 minutes: push to iPhone. "ha-watch" keeps pinging until then, then stops, so an email follows after its grace. | Phone path, if mirroring is on (section 3). | Works. |
| Cain's App down | The "Running" sensor or `/ready`: push. Cain's `heartbeat_url` and "ha-watch": email. | None. The link is the signer. | Works. This is its main case. |
| Harness down | The "Running" sensor: push. The link's existing Discord notice too. | Ship and Start work. Calendar cards wait in Harness's outbox, as today. | Works. |
| Home Assistant down, Pi up | No push: Home Assistant is the push source. "ha-watch" stops: email after 15 minutes plus the period. Discord alarms still work. | Discord only. | Not available. The laptop break glass in RELEASING.md, or the SSH App, is the fallback. |
| Pi down | Every ping stops: email from Healthchecks ("ha-watch", `heartbeat_url`, the Keeper's checks). No push is possible: nothing in the house is up to send it. | Nothing to approve. Nothing can land or install. | Nothing is running to stop. Power is the remedy. |
| Email delayed | The push came first while Home Assistant was up. Email is the backstop for the cases where no push can be sent. A long mail delay in those cases is an accepted limit. | No effect. | No effect. |
| Phone offline | Apple holds the newest push per tag and shows it when the phone is back. Email waits in the inbox. | A tap made after the card's expiry gets "expired". Nothing is approved late. | Needs the phone online, by definition. |
| Clock wrong on the Pi | No effect on the push. | Expiry is the link's own clock, as today. Its existing 5 minute skew rule stays. | No effect. |

## 6. How each goal is proven, with no one watching

Each goal gets one deliberate test that runs by itself and leaves evidence Cain can read.
None needs Dane on a schedule.

1. **Alarms.** A one-time test switch, `input_boolean.harness_watch_test`, makes the
   automation treat `/ready` as down. A Build's report says to turn it on once after
   install, or Cain turns it on through the connector if Dane lets it write that one
   helper. Then:
   - after the 10 minute grace, the automation sends its push and sets
     `input_datetime.harness_watch_fired`;
   - it holds the "ha-watch" pings for 25 minutes, so Healthchecks flips the check down
     and emails;
   - then it turns the switch off by itself, and "back" follows.

   Cain reads the helper through the connector, and reads the check's flips with the
   read-only Healthchecks key the Keeper already holds. Both show the path fired end to
   end. That the push and email were seen on the phone is Dane's word, as with the Keeper
   today ("Accepted limits", limit 2). The design accepts that and does not repeat the
   test.
2. **Phone approval.** A CI test in `cain/tests` drives one card through both doors: a
   Discord interaction and a `/phone-tap` post with its nonce. It asserts that the Ship
   token bytes are identical for the same clock, and that the calendar `/press` body is
   identical. It also asserts that the second door gets "answered", that a reused nonce,
   an expired card, a changed card, a wrong key and a wrong source address are each
   refused before anything acts, and that `via` is recorded. On the Pi, once after
   install, an automation posts a test nonce the link minted for a test card. The link
   answers "test ok" and records the time, so it proves the route, the key and the
   address check without a real approval. The first real phone tap is recorded with
   `via: "phone"` and needs no drill.
3. **Break glass.** The script has a test mode, run once by an automation after it is
   installed. It:
   - checks its conditions;
   - finds the newest pre-install backup for each App;
   - writes the logbook line, `input_text.break_glass_last` and the Healthchecks `/log`
     ping, each marked "test";
   - then stops without stopping or restoring anything.

   Cain's next check-in must find it and file it as a test use. That proves the record
   and review path end to end. A real stop or restore is not exercised on purpose: it
   would take the system down. Restoring an App from Home Assistant's backups is already
   the documented way back by hand.

## 7. Order of work

1. **Goal 1.** DOCS and Dane's paste only. No App code. It is the biggest gain for the
   least change.
2. **Goal 3.** A script and its DOCS, plus the small Cain read in the check-in for the
   review.
3. **Goal 2.** The link's `/phone-tap` route and mirroring, as a Cain minor release with
   its CI test.

## 8. Open questions for Dane

Each one is answerable with one tap.

1. Use the Healthchecks.io account you already have for one more free check ("ha-watch")
   that emails you when Home Assistant stops pinging it? Yes / No. If No, there is no
   email path when Home Assistant or the Pi is down. Home Assistant would need an SMTP
   account to send email itself, and that is a new account.
2. Are you the only admin user in Home Assistant? Yes / No. If No, the phone approval
   path is weaker than Discord's, and the design should wait.
3. Mirror approval cards to your phone only while Discord is down (proposed), or every
   time? Only when down / Every time.
4. Let Cain turn on the one test switch, `input_boolean.harness_watch_test`, through his
   Home Assistant connector, so the alarm test runs with no one watching? Yes / No. If No,
   you flip it once yourself.
5. Should break glass's "Stop everything" stop Harness too, or Cain only? Both / Cain
   only.
6. Until you tap Reviewed on a break glass use, hold Ship cards for the App that was
   rolled back? Yes / No.
