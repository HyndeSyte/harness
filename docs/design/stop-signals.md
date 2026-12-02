# Stop signals: anything that stops reaches the owner's phone

Status: design only. Nothing here is built. Each part in section 8 would be its own Build
later, on the owner's go.

The goal, in the owner's words: anything that stops reaches his phone without Claude. Once a
usage limit was hit and the assistant sat frozen on the usage-limit prompt for hours, and he
learned of it only because he happened to open Claude.

Done when, in a deliberate test with nothing from him, each of these reaches his iPhone
within 30 minutes:

1. a stuck Cain session;
2. a failed cloud or scheduled job;
3. plan usage at 80 percent.

Where a rule below waits longer than 30 minutes (a Build's 1 hour to its first push, a 2 hour
hang), the 30 minutes runs from the moment the rule is met.

This document covers detection and the delivery it needs. Alarms off Discord are pull request
114 (`docs/design/alarms-approvals-off-discord.md`, branch
`claude/alarms-approvals-off-discord-design`); section 6 says how the two fit.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## Round 1 review: where each point is closed

| Point | Closed in |
|---|---|
| 1. Delivery that can't be lost in one call | 2.1, 6 |
| 2. Cloud jobs within 30 minutes | 4.3 |
| 3. A stuck idle session within 30 minutes | 4.2 |
| 4. Usage honestly bounded | 3.2, 3.3 |
| 5. Start grace bounded | 2.3 |
| 6. Only root can clear | 2.4 |
| 7. Laptop sleep is not news | 4.5, 3.2 |
| 8. End-to-end proof | 7 |
| 9. The gateway-down case stated for now | 6 |

## 1. Rules this design keeps

- His iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Every push goes through the existing "Cain App
  alarms" automation (`cain/DOCS.md`, "If Cain stops"), which calls only
  `notify.mobile_app_<his phone>`.
- No alarm for an install or a planned restart (2.3).
- No new paid service, account or key. Where one might help, it is an open question
  (section 9) with what it gives and what it costs.
- No recurring drills. The proof (section 7) runs once.
- Reuse what exists before adding anything, and the simplest path before machinery.
- One signal per stop, cleared when it is over. No repeats beyond that.
- Detection and delivery run as root inside Cain's App, outside his session, like
  `notice.sh`, `unstick.sh`, `watch.sh` and the probe. Nothing here asks Cain's session to
  notice anything: a stuck session is one of the things to catch.

## 2. How a signal travels

### 2.1 The route and its delivery

One root checker, run in the probe's 5 minute pass (`opt/probe/main.ts`), judges every rule in
sections 3 and 4. Each signal is one `opt/notice.sh tell <kind> [cause]`, and its end one
`opt/notice.sh clear <group>`.

- **The outbox.** `notice.sh` keeps each group's state in root's own folder
  (`/data/c1/notice.d`), including whether Home Assistant took its push. That folder is the
  outbox. A push Home Assistant has not accepted (no 2xx from the `notice_hook` webhook) is
  tried again by `notice.sh tick`, every 10 minutes, until it is accepted. One failed call
  loses nothing.
- **Root's own code only.** `notice.sh`, `alert.sh`, the probe and the checker are image files
  under `/opt/cain`, owned by root. The session's user can't edit them, and the outbox is not
  readable or writable by it. No signal passes through a script the session can edit.
- **A crossing stays owed.** A usage crossing not yet delivered stays owed: its clear waits
  until its raise was accepted, so a figure that drops back first still sends the push.
- **A dead checker is told.** The root checker pings the existing uptime service
  (`probe_heartbeat_url`, Healthchecks) each pass, once it has finished that pass.
  A checker that dies or hangs stops the pings, and the service emails him. So does a dead Pi.
- **The App or Pi down** is pull request 114's case. Until it lands, those are told only by
  the uptime service's emails (`heartbeat_url`, `probe_heartbeat_url`).

The "Cain App alarms" automation turns `state: on` into a time-sensitive push tagged
`cain_app_<group>`, and `state: clear` into an active push under the same tag, which replaces
it on the phone. It needs no change: a new group is a new tag. Each new kind needs a group in
`group_of`, a title and text in `alarm`, and a clear text, in the plain style of the others.

### 2.2 One push per stop

`notice.sh` sends an alarm that still stands again once a day (`DAY`). The usage kinds instead
use the no-repeat case `self-off` already has (`[ "$kind" != self-off ] || [ "$sent" = 0 ]`):
sent once, and again only after a clear. The stopped-work kinds keep the daily reminder,
since a job that stays stopped is still news a day later.

### 2.3 Starts, installs and restarts

- **Grace.** No new signal is raised in the 20 minutes after Cain's App starts. That is longer
  than an install and pull request 114's 15 minute hold.
- **Persisted, not renewed.** The grace's start time is kept in root's `/data`. A start within
  an hour of the last grace's start gets no new grace, so repeated starts can mute nothing for
  more than 20 minutes in an hour.
- **A limit is never muted.** `usage-limit` seen on screen or in the transcript is raised at
  once, grace or not.
- **Deadlines missed while down** are judged at once when the grace ends.
- **Cain's session restart** (not the App) neither raises nor clears anything by itself: the
  checker's state is root's, in `/data`. The stuck-session check starts its count afresh on a
  new session.

### 2.4 Who writes each input, and who can clear

Every input names its writer. An input the session's user can write may raise a signal, but
clears it only together with a sign root observed itself.

| Input | Writer | Raises | Clears with |
|---|---|---|---|
| His screen (tmux) | the session's user | `usage-limit`, `unanswered` | the link's record of a reply posted |
| His transcripts | the session's user | `usage-limit`, `unanswered`, `extra-spend` | the link's record of a reply posted |
| Plan file (`/data/cain/plan-usage.json`) | the session's user | `usage-80`, `usage-limit`, `usage-unknown` | root's clock past the reset recorded at the raise (at most 7 days, or 5 hours for the five hour window) |
| PC job files | the session's user and the PC worker | `job-stopped` (PC) | a job's result pushed through root (the PC keeper's fetch) |
| The link's run records | root (the link) | `job-stopped` (cloud) | root's own GitHub read |
| GitHub checks and pushes | GitHub, read by root | `job-stopped` (cloud) | itself |
| Laptop beats | laptop sessions, through the record keeper (root) | `job-stopped` (laptop) | itself; the record keeper refuses a beat from `cain` |
| The installed version | root (`probe/main.ts install`) | `job-stopped` (Ship) | itself |

## 3. Usage early warning

### 3.1 What exists

- `opt/statusline.ts` runs as Cain on each refresh of his session. From the session's JSON
  it keeps `rate_limits.seven_day` (`used_percentage`, `resets_at`) in
  `/data/cain/plan-usage.json`.
- `opt/plan-usage.ts` reads that file defensively (owner, size, no symlink, not in the
  future, not past its reset, not older than 2 hours) and returns a fraction or "unknown".
- `opt/guard.ts` uses the fraction to hold "other" work below the reserve floor
  (`usage_reserve_percent`, default 25). It tells no one: a hold is a line in
  `/data/review-guard.log`, and `review.sh guard` prints two lines for his daily usage row.
- The review seats' spend is capped per month in code and refused at the cap.

So today the plan figure is read and acted on, but nothing tells the owner at any level.

### 3.2 The signals

The checker reads the plan with the same `readPlanUsage` the guard uses.

The figure is advisory: the session's user writes the file. A wrong figure can only cause or
hide a usage push. It never releases work (root's cap in `opt/other-cap.ts` still limits that),
and it never hides a limit: the limit is always also caught by the stuck path (4.2), which
does not read this file.

| Kind | Group | Raised when | Cleared when |
|---|---|---|---|
| `usage-80` | `usage` | the week's figure is 80 percent or more | the reset recorded at the raise has passed |
| `usage-limit` | `limit` | the week's figure is 100, the five hour figure is 100 (3.3), or the limit is on his screen or in his transcript (4.2) | the reset recorded at the raise has passed and the link has recorded a reply posted since |
| `usage-unknown` | `usage` | his session is at work and the figure is more than 2 hours old | a fresh figure is read |
| `extra-spend` | `extra` | see 3.4 | the week resets |

- Each kind is raised once, and again only after its clear (2.2).
- "At work" means his screen shows a turn at work, or the link recorded a reply in the last 2
  hours. An idle session's old figure is not news and raises nothing.
- `usage-limit` from the five hour window pushes at most once a day.
- The push says the figure, when it resets (written as people say it), and what the App does
  meanwhile ("other work is held; calendar and answers go on").

### 3.3 The five hour window

The freeze the owner hit is most likely the short window. Claude Code hands the status line
`rate_limits` for a Pro or Max plan, and the code keeps only `seven_day`. If that input also
carries a `five_hour` window of the same shape, `statusline.ts` keeps it beside the week in the
same file, under the same rules. The Build must first confirm the field from a captured status
line input. If it is not there, this row is dropped and the limit is caught by the stuck path
alone (4.2).

### 3.4 Extra spend

Nothing in the repo reads extra spend. The plan's figures are percentages of the allowance;
past 100 percent, a plan with extra usage turned on keeps answering and bills it, and nothing
local can see the bill.

The one sign the Pi can read: the week or five hour figure at 100 and his session still
finishing turns after it. That raises `extra-spend` once per week. It is a sign, not a
measurement. The certain answer is to switch extra usage off in the account's settings, so a
limit is simply a stop (open question 1).

## 4. Stopped work

### 4.1 The rule for every job

Each automated job leaves a start record and a finish record, or a heartbeat. The checker
reads them against a table of expected times and raises one signal per job that is late:

- **Missed:** no start since its last expected start plus its grace.
- **Hung:** started, and no finish by start plus its longest normal run plus its grace.
- **Failed:** a finish that says it failed. Raised at the next pass.

A late or failed job raises `job-stopped` (group `jobs-<job>`, so one job's push never
replaces another's) and clears when the job next finishes well, by the signs in 2.4. Expected
times live beside each job's code, except the laptop tasks (4.5).

### 4.2 Cain's session

What exists:

- `opt/prompt-state.sh` reads his screen: `ready`, `draft`, `dialog` or `other`. A usage-limit
  message above an empty prompt reads `ready`.
- `opt/unstick.sh`, every 10 seconds: a `dialog` for 5 minutes gets Esc; still there 5 minutes
  later, a fresh session, at most once an hour. It tells the owner (`waiting`) only on three
  Escs in an hour.
- `opt/watch.sh` raises `stalled` when lines wait to go in and nothing went in for 30 minutes,
  and `signin` after 30 minutes at a sign-in.
- The probe (`opt/probe/core.ts`): every 5 minutes, his parts are up; every hour, a fixed line
  he must answer within 20 minutes, else `probe`. `screenOf` raises `api-down` and
  `needs-signin` from the screen. `turn-long` after 2 hours at work.

What they miss for a usage-limit freeze: "went in" is not "answered"; the Esc can hide a limit
dialog; no pattern knows the limit's words; and the hourly ask with 20 minutes to answer
bounds an idle session at 80 minutes, under a title that does not say limit.

The additions, all in the checker's pass:

- **Unanswered input.** A line went in (`/data/checkin.delivered`) 20 minutes ago or more, his
  screen is not at work, and no answer since: raise `unanswered` (group `stuck`). Any typed
  line counts. An answer is a complete assistant message, one whose turn ended. A partial
  assistant line does not count. A limit line in the transcript does not count.
- **Liveness every 20 minutes, by default.** The probe's fixed line goes in every 20 minutes
  instead of hourly. It goes in only while his screen is ready, and an idle session that has
  not answered it within 5 minutes raises `unanswered`. Cost: about 50 more short turns a day
  from the plan.
- **The limit by its words, from both sources.** A usage-limit pattern beside the sign-in and
  API ones in `screenOf`, and the same limit read from the transcript, where Claude Code writes
  it as an error line in place of an answer. A prompt that flashes between screen samples is
  still caught in the transcript. Either raises `usage-limit` at once. The Build takes both
  patterns from a real capture, and a test holds the capture.
- **Esc does not clear it.** The unanswered check does not look at the Esc.
- **Clears** need the link's record of a reply posted (2.4).

The bounds, from the moment his session stops answering:

- the limit on screen or in the transcript: the next 5 minute pass;
- a typed line not answered: 20 minutes plus one pass, so 25;
- an idle session, nothing typed: the next liveness line (at most 20 minutes), 5 minutes to
  answer, one pass, so 30.

### 4.3 Cloud Build and Ship runs started by Cain

What exists: Cain starts each run with RemoteTrigger. `checkin.sh` types "cloud job check"
into his session every 15 minutes while `/data/jobs` has files. That check runs through his
session, so a stuck session checks nothing, and "still running" has no bound.

The start record already reaches root: the RemoteTrigger hook sends every Build start to the
link (`POST /guard-hold`) and every Ship run to `/ship-pass`. The link runs as root and reads
GitHub. So:

- **One record per run.** The link gives each start it is told of its own run id, with its
  branch, label and start time, in its own state. A run is tracked by that id, never by branch
  or tag: two runs on one branch are two records. Cain's session cannot write or delete them.
- **Build, red:** a check on a head the run pushed that finished red raises `job-stopped` at
  the next pass. It clears when a later push's checks all pass.
- **Build, no push:** no push to its branch within 1 hour of its start raises it.
- **Build, hung:** no push for 2 hours, while its checks are not all green, raises it.
- **Build, finished:** a pull request from its branch, head pushed after its start, every
  check green.
- **Ship:** finished when the installed version is the shipped one, within 1 hour of its pass.
  For Cain, `probe/main.ts install` records each version at start. For Harness, the version in
  its health answer; the Build confirms it carries one and adds it if not.
- The 2 day delete in `checkin.sh` stays. Alarms no longer depend on it.

A run that stops at the usage limit is caught here too, whatever the cause.

### 4.4 PC jobs

What exists (`opt/pcjobs/`, `cain/docs/pc-jobs.md`): the PC keeper sends its notices to
Discord through the link, once each. None reaches the phone.

PC jobs run only while he is at the PC and starts a run himself, so what can stop unseen is a
run he started and walked away from:

- **Hung run:** a job claimed by the worker with no result by its expiry plus 30 minutes
  raises `job-stopped` (group `jobs-pc`).
- **Failed run:** a result whose code is a failure, not a hand-off, raises it at the next pass.
  Hand-offs (`needs_login`, `blocked_captcha`, `pending_email_confirmation`) wait on him at the
  PC and are not pushed.
- It clears only on a job's result pushed through root (2.4).
- The keeper's existing notices stay on Discord. The keeper, already root, calls
  `notice.sh tell` for these two cases.

### 4.5 Laptop scheduled tasks

Nothing on the Pi sees them today. Laptop sessions reach the Pi one way: a request file in the
record's `inbox/`, which the record keeper (`opt/record/main.ts`) reads every minute.

- **Registration.** Each laptop task adds one row to `state/expected-jobs.md` in the record:
  its name, its longest normal run and its grace. An unregistered task is not watched.
- **Beats.** A task's first step leaves an inbox request
  `{"op": "beat", "task": "<name>", "state": "started"}`, and its last step one with
  `"finished"` or `"failed"`. The record keeper keeps beats in its own `/data` file and commits
  nothing for them. Only `laptop:<session>` senders may beat.
- **Pushed only when failed or hung.** A laptop asleep or off is not news: a missed run never
  pushes. This answers what was open question 3, by default.

### 4.6 Cain's own timed work

The check-ins, the probe and the alarm tick are the App's own loops. While the App is up, the
probe's checks and the "boots", "unseen" and "all" groups catch one dying, and a dead checker
stops the uptime pings (2.1). While the App is down, it is pull request 114's case.

## 5. Every way work can stop today

"Told" means it reaches the phone today (Discord alone is noted as such).

| Way it stops | Told today? | How | Gap | This design |
|---|---|---|---|---|
| Cain's session frozen at a usage limit | Late and unclear | hourly probe answer, `probe`, 80 minutes or more | not told as a limit; too slow | `usage-limit` from screen and transcript (next pass), `unanswered` (25 minutes) |
| A dialog on his screen | Only on repeats | `unstick.sh` Esc, `waiting` after 3 in an hour | one Esc over a broken session is silent | `unanswered` after the Esc |
| Lines typed in but not answered | No | `watch.sh` counts "went in" as fine | "went in" is not "answered" | `unanswered` |
| Lines that cannot go in | Yes | `watch.sh` `stalled`, 30 minutes | none | unchanged |
| His session idle and dead, nothing typed in | Late | hourly probe, up to 80 minutes | over 30 minutes | liveness every 20 minutes, 5 to answer (30) |
| Turn at work for hours | Yes | `turn-long`, 2 hours | none | unchanged |
| Sign-in needed | Yes | `needs-signin`, `signin` | none | unchanged |
| Model API errors on screen | Yes | `api-down`, at once | none | unchanged |
| Session or App restart loops | Yes | `restarts`, `self`, `unseen`, `boots`, `asked`, `all`, `update` | none | unchanged |
| The stop checker dead or hung | No | nothing | not seen | uptime pings stop, email (2.1) |
| Cain's App down or crashed | Email only | `heartbeat_url`, `probe_heartbeat_url` | no push | pull request 114 |
| The gateway down | Yes | `probe` (gateway layer) | none | this route until 114 lands, then Discord only (6) |
| Harness down | Discord only | `link/watch.ts` | no push | pull request 114 |
| Plan at 80 percent | No | guard holds silently | not told | `usage-80` |
| Plan at its limit | No | guard holds silently | not told | `usage-limit`, and the stuck path |
| Plan figure stale while at work | No | read as unknown | not told | `usage-unknown`, once |
| Extra spend past the plan | No | nothing reads it | not seen | `extra-spend` (a sign), or open question 1 |
| Cloud Build run red, silent or hung | Only through Cain | cloud job check in his session | lost if he is stuck; no bound | link's run record, `job-stopped` |
| Cloud Ship run fails or hangs | Only through Cain | same | same | link's run record and the installed version |
| PC run hung or failed | Discord only | keeper notices | no push | `job-stopped` |
| Laptop task hung or failed | No | nothing sees them | not seen | registration, `beat`, `job-stopped` |
| Laptop task missed (asleep or off) | No | nothing | none: not news | not pushed |
| Home Assistant down | Email | uptime emails, pull request 114 | no push possible | pull request 114 |
| Pi down | Email | uptime emails | no push possible | unchanged |
| The alarm route itself broken | Yes | `notice.sh probe` readback, `phone` group to Discord | none | unchanged |

## 6. Fit with pull request 114

Consistent: both use only `notify.mobile_app_<his phone>`, no persistent notifications, tags
per signal; 114 watches what Cain's App cannot see of itself (the App, Harness, Home Assistant,
the Pi), and this design what only the App can see. Neither adds a paid service, account or
key.

Where they meet:

1. **The gateway down.** Until pull request 114 lands, the probe's gateway failure pushes
   through this route. After it lands, a probe failure whose only failed layer is the gateway
   goes to Discord only, and 114's push is the one he sees.
2. **The App or the Pi down.** These signals are down with them. That is 114's case; until it
   lands, the uptime service's emails (2.1).
3. **Tests.** 114's alarm test needs Cain to write one helper. This design's proof needs no
   write by Cain. They do not depend on each other.

## 7. Proof: one deliberate test per done case

### 7.1 In CI (`cain/tests`, the `bun` check)

Each test drives the real checker with a fake clock, fake files and a fake webhook standing in
for Home Assistant, and asserts one `on` post for the right group within 30 minutes of
simulated time, a retry after a failed post, nothing during the grace, nothing repeated, and
one `clear` only on a root-observed sign.

1. **Stuck session.** A captured limit screen; the same limit only in the transcript; a line
   taken with no answer; a partial assistant line; an idle session that misses its liveness
   line. Asserts `usage-limit` at the next pass, `unanswered` by 25 and 30 minutes, and that
   an Esc or a transcript line alone clears nothing.
2. **Failed job.** A Build with a red check; one with no push for 1 hour; a laptop beat
   `failed`; a PC job claimed with no result past its expiry. One `job-stopped` each, in
   separate groups. A laptop task that never starts pushes nothing.
3. **Usage at 80.** A plan file at 79, 80, 81, 79, 81, then its reset. Asserts `usage-80` once,
   delivered even when the figure dropped before the first post was accepted, and a clear only
   after the reset.

### 7.2 On the Pi, once

The version that adds these checks carries a one-time test, keyed to that version in root's
`/data`, run by the App after the grace and never again. For each done case it fires the real
failure input through the real checker and the real route, each push titled "Test: nothing is
wrong":

- **Stuck session:** a test line the App types into his session, marked as one he must not
  answer, so the real checker sees a real unanswered line;
- **Failed job:** a test job in the expected-jobs table whose real `failed` beat is written
  through the record keeper;
- **Usage at 80:** a plan file at 80 percent in the real file's format, in root's test folder,
  read by the real `readPlanUsage` and checker (the session's file is not touched).

The App records each test's onset-to-accepted time: from the input written to Home Assistant's
2xx for its push. Cain puts the three times in his next report. Each test clears itself 5
minutes later.

What it cannot show: that the push reached the iPhone. Phone receipt stays unprovable here; it
rests on his word, as with the Keeper's phone test and pull request 114. The test is not
repeated: the first real signal is the next proof.

These three pushes are the only ones this design sends outside a real stop (open question 4).

## 8. Order of work

1. **Stuck session** (4.2) and the delivery rules (2.1, 2.3, 2.4): the unanswered check, the
   20 minute liveness line, the limit patterns from a real capture. A Cain patch. Largest gain.
2. **Usage** (3): `usage-80`, `usage-limit`, `usage-unknown`, `extra-spend`, the five hour
   window if the status line carries it. A Cain patch.
3. **Cloud runs** (4.3): the link's run records and its GitHub reads. A Cain minor.
4. **PC jobs and laptop tasks** (4.4, 4.5): the keeper's two calls, the `beat` op and the
   expected-jobs table. A Cain minor.
5. The one-time test (7.2) ships with whichever lands last, so it tests all three.

## 9. Open questions for the owner

Each is answerable with a tap. Where a default is given, nothing is needed to keep it.

1. Turn extra usage off in your Claude account settings, so nothing past the plan can be spent
   and a limit is simply a stop the App tells you about? Yes, I'll turn it off / No, keep it on
   and use the App's sign of it.
2. The liveness ask runs every 20 minutes by default, about 50 more short turns a day. Keep
   every 20 minutes (default) / Hourly, and accept up to 80 minutes for an idle stuck session.
3. Laptop tasks push only when failed or hung, by default. Keep that (default) / Also push a
   missed run.
4. Send the three one-time test pushes after the install that adds this, each titled "Test:
   nothing is wrong"? Yes / No, skip the phone test.
