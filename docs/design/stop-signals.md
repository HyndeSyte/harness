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
3. plan usage at 80 percent, best effort only (3.2 says why it can't be guaranteed).

This document covers detection and the delivery it needs. Alarms off Discord are pull request
114 (`docs/design/alarms-approvals-off-discord.md`); section 6 says how the two fit.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## The bounds, added up

Each bound runs from the stop to Home Assistant's 2xx for its push, with the checker's 5 minute
pass counted once. A post Home Assistant refuses is retried at the next 10 minute tick (2.1);
Home Assistant down is pull request 114's case.

| Stop | Sum | Bound |
|---|---|---|
| The limit on his screen or in his transcript | next pass | 5 |
| A typed line not answered | 20, then one pass | 25 |
| An idle session, nothing typed | next ask at most 10, its 10 minute deadline, one pass | 25 |
| A typed line across a session start | the grace never holds a line past 25 (2.4), one pass | 30 |
| The plan at its limit, whatever the figure says | the stuck path, rows above | 30 |
| A Build check that ends red | next pass | 5 |
| A Build that breaks its push rule (4.3) | from the push it owed: 5 more to 30 minutes, one pass | 10 |
| A failed laptop beat, a failed PC result | next pass | 5 |
| Plan usage at 80, the figure honest and fresh | next pass after the figure is written | 5 |

Stated limits, where 30 minutes is not claimed:

- **A Build that dies silently** right after a push is told 35 minutes after that push: its
  rule allows 25 minutes between pushes, and the raise waits for 30.
- **A Ship** is judged 45 minutes after its pass, so a failed install is told within 50
  minutes of the pass, however early it failed.
- **A stop inside a planned window** (2.4) is told when the window closes.
- **A hung laptop task** is told within one pass of the laptop's next request after its
  deadline; asleep, it is not news (4.5).
- **A hung PC run** is told one pass after its expiry plus 30 minutes (4.4).
- **Usage at 80** is best effort (3.2).
- **Receipt on the phone** is unprovable here (2.2).

## Round 2 review: where each point is closed

| Point | Closed in |
|---|---|
| 1. The idle-session bound adds up | 4.2 |
| 2. Builds report within 30 minutes | 4.3 |
| 3. No start grace for stops | 2.4 |
| 4. Usage, honestly | 3.2 |
| 5. Delivery confirmed per group | 2.2, 7.2 |
| 6. What clears, and why it is trustworthy | 2.5 |
| 7. Laptop sleep and the usage cap | 4.5, 2.3 |
| 8. Planned gateway restarts | 2.4, 6 |
| 9. Owed lines after an outage | 2.1 |

Round 1's points are closed in the same sections; its table is in the pull request's history.

## 1. Rules this design keeps

- His iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Every push goes through the existing "Cain App
  alarms" automation (`cain/DOCS.md`, "If Cain stops"), which calls only
  `notify.mobile_app_<his phone>`.
- No alarm for an install or a planned restart (2.4).
- No new paid service, account or key; no new taps, cards or approvals; no drills he runs.
- Reuse what exists before adding anything, and the simplest path before machinery.
- One signal per stop, cleared when it is over.
- Detection and delivery run as root inside Cain's App, outside his session, like
  `notice.sh`, `unstick.sh`, `watch.sh` and the probe. Nothing here asks Cain's session to
  notice anything: a stuck session is one of the things to catch.

## 2. How a signal travels

### 2.1 The route and the outbox

One root checker, run in the probe's 5 minute pass (`opt/probe/main.ts`), judges every rule in
sections 3 and 4. Each signal is one `opt/notice.sh tell <kind> [cause]`, and its end one
`opt/notice.sh clear <group>`.

- **The outbox.** `notice.sh` keeps each group's state in root's own folder
  (`/data/c1/notice.d`). A push Home Assistant has not accepted (no 2xx from the
  `notice_hook` webhook) is tried again by `notice.sh tick`, every 10 minutes, until it is.
- **Root's own code only.** `notice.sh`, `alert.sh`, the probe and the checker are image files
  under `/opt/cain`, owned by root; the outbox is not readable or writable by the session's
  user. No signal passes through a script the session can edit.
- **A crossing stays owed.** A usage raise not yet accepted is not cleared first, so a figure
  that drops back still sends the push.
- **Owed lines after an outage.** When the App starts with lines still owed, each one whose
  cause is already resolved (its clear holds now) is dropped with its clear before the outbox
  flushes. Then one summary line says how long the App was down and what was raised and
  resolved meanwhile.
- **A dead checker is told.** The checker pings the existing uptime service
  (`probe_heartbeat_url`) at the end of each pass. A checker that dies or hangs stops the
  pings, and the service emails him. So does a dead Pi.
- **The App or Pi down** is pull request 114's case; until it lands, the uptime emails.

The automation turns `state: on` into a time-sensitive push tagged `cain_app_<group>`, and
`state: clear` into an active push under the same tag, which replaces it on the phone. Each new
kind needs a group in `group_of`, a title and text in `alarm`, and a clear text.

### 2.2 Delivery confirmed per group

A 2xx says only that Home Assistant took the post: it answers every webhook alike.

- Each push carries a short random message id that root makes and keeps in the outbox.
- After its notify step, the automation appends that id to a per-group helper
  (`input_text.cain_alarm_<group>`, the last few ids, oldest dropped). Job groups share one
  helper per kind of job (cloud, PC, laptop).
- Root reads the helper back by the route `notice.sh` already uses for its daily probe, and
  marks the line confirmed when its id is there.
- **Unconfirmed also goes to chat.** A line not confirmed by the next tick also goes to his
  Discord chat through the link, once. The App keeps Home Assistant's API off, so the read goes
  through Cain's read-only connector: while his session is the thing stuck, lines stay
  unconfirmed and so reach chat as well.
- The automation's added step and the helpers are a one-time setup written in `cain/DOCS.md`,
  like the helper the daily probe already uses.
- The id proves the automation ran its notify step for that line. Receipt on the phone itself
  stays unprovable.

### 2.3 One push per stop

`notice.sh` sends an alarm that still stands again once a day. The usage kinds instead use the
no-repeat case `self-off` already has: sent once, and again only after a clear. So every 80
percent crossing after a clear is told. The once-a-day cap applies only to `usage-limit` from
the five hour window, which can cross several times a day.

### 2.4 Starts, installs and restarts

- **No start grace.** Every deadline that passed while the App was down is judged at once
  when it starts.
- **One grace: a session start.** For 10 minutes after Cain's session starts, `unanswered` is
  not raised. It never holds a line past 25 minutes from when it went in, so with one pass a
  line is told within 30.
- **One quiet window: planned work.** The install record (`probe/main.ts install`, root's)
  is the planned-work marker. A Ship's pass, which the link records, opens the window; it
  closes 10 minutes after that Ship's install record, or 45 minutes after the pass if none
  comes (then the Ship's own alarm, 4.3, raises). Inside it the stuck checks and the gateway
  check raise nothing. Each pass opens one window, once: it never renews. A stop still standing
  when it closes is judged at once, against its real onset.
- **A limit is never muted.** `usage-limit` on screen or in the transcript is raised at once,
  window or not.
- **Cain's session restart** neither raises nor clears anything by itself: the checker's state
  is root's, in `/data`.

### 2.5 What clears, and why it is trustworthy

A clear needs a fact root observed itself. What the fact says doesn't matter, only that it
happened: the session can write any text, but it can't make root record a post root didn't
make. An input the session's user can write may raise a signal; it never clears one.

| Group | Raised from (writer) | Cleared by (root's own fact) |
|---|---|---|
| `stuck`, `limit` | his screen, his transcripts (the session's user) | the link posted a reply of Cain's after the raise; for `limit`, also root's clock past the reset |
| `usage` | the plan file (the session's user) | root's clock past the reset recorded at the raise |
| `extra` | the plan file and his transcripts | root's clock past the week's reset |
| `jobs-<cloud run>` | the link's run records, GitHub (read by root) | a later push whose checks all pass, read by root |
| `jobs-ship` | the link's pass, the installed version (root) | the install record of the shipped version |
| `jobs-pc` | PC job files (the session's user, the PC worker) | a job's result arriving through root (the PC keeper's fetch) |
| `jobs-<laptop task>` | beats through the record keeper (root) | its next `finished` beat; the keeper refuses a beat from `cain` |

## 3. Usage early warning

### 3.1 What exists

- `opt/statusline.ts` runs as Cain on each refresh of his session and keeps
  `rate_limits.seven_day` (`used_percentage`, `resets_at`) in `/data/cain/plan-usage.json`.
- `opt/plan-usage.ts` reads it defensively and returns a fraction or "unknown".
- `opt/guard.ts` holds "other" work below the reserve floor and tells no one.

### 3.2 The signals

The checker reads the plan with the same `readPlanUsage` the guard uses.

| Kind | Group | Raised when | Cleared when |
|---|---|---|---|
| `usage-80` | `usage` | the week's figure is 80 or more | the reset recorded at the raise has passed |
| `usage-limit` | `limit` | the week's or the five hour figure is 100 (3.3), or the limit is on his screen or in his transcript (4.2) | 2.5 |
| `usage-unknown` | `usage` | his session is at work and the figure has not been refreshed for 30 minutes | a fresh figure is read |
| `extra-spend` | `extra` | see 3.4 | the week resets |

- "At work" means his screen shows a turn at work, or the link posted a reply of Cain's in the
  last 30 minutes. An idle session's old figure is not news.
- `usage-unknown` is raised once, and again only after its clear (2.3).
- The push says the figure, when it resets, and what the App does meanwhile.

**Honestly:** the figure is written by the session's user. A false low reading can hide the 80
percent warning; the file's checks catch a damaged figure, not a wrong one. The limit itself is
always caught by the stuck path (4.2), which doesn't read this file, within 30 minutes. A
crossing driven by other use of the plan (a laptop session) while Cain is idle is read only
once his session next refreshes. So the 80 percent case is best effort, not guaranteed. A
wrong figure never releases work: root's cap in `opt/other-cap.ts` still limits that.

### 3.3 The five hour window

The freeze the owner hit is most likely the short window. If the status line input carries a
`five_hour` window beside `seven_day`, `statusline.ts` keeps it in the same file, under the same
rules. The Build first confirms the field from a captured input; if it is absent, this row is
dropped and the limit is caught by the stuck path alone.

### 3.4 Extra spend

Nothing local can see extra spend's bill. The one sign the Pi can read: a figure at 100 and his
session still finishing turns after it. That raises `extra-spend` once per week. It is a sign,
not a measurement; the certain answer is open question 1.

## 4. Stopped work

### 4.1 The rule for every job

Each automated job leaves a start and a finish record, or a heartbeat. The checker reads them
against a table of expected times and raises `job-stopped` (one group per job, so one job's
push never replaces another's) when one is missed, hung or failed. A failed finish is raised
at the next pass. It clears by the facts in 2.5.

### 4.2 Cain's session

What exists: `opt/prompt-state.sh` reads his screen (`ready`, `draft`, `dialog`, `other`);
`opt/unstick.sh` gives a `dialog` Esc after 5 minutes; `opt/watch.sh` raises `stalled` when
lines can't go in; the probe asks an hourly liveness line with 20 minutes to answer and reads
`api-down` and `needs-signin` from the screen. What they miss for a limit freeze: "went in" is
not "answered", the Esc can hide a limit prompt, no pattern knows the limit's words, and the
hourly ask bounds an idle session at 80 minutes.

The additions, all in the checker's pass:

- **Unanswered input.** A line went in (`/data/checkin.delivered`) 20 minutes ago or more and
  no answer since: raise `unanswered` (group `stuck`). An answer is a complete assistant
  message; a partial line or a limit line in the transcript is not one.
- **The liveness ask every 10 minutes, with a 10 minute deadline.** The probe's fixed line is
  due every 10 minutes instead of hourly, and is due answered 10 minutes after it was due. Not
  answered by then raises `unanswered`. So from a freeze to the push is at most 20 minutes plus
  one pass. Cost: 144 asks a day instead of 24, about 120 more short turns from the plan.
- **Never typed over his own input.** While his screen shows his own input (`draft`), or
  anything but `ready`, the ask waits. The wait counts toward its deadline, so a screen that
  never comes back to `ready` raises on time.
- **The limit by its words, from both sources.** A usage-limit pattern in `screenOf`, and the
  same limit read from the transcript, where Claude Code writes it in place of an answer. So a
  prompt that was dismissed (by Esc or by hand) or flashed between samples is still seen.
  Either raises `usage-limit` at once. Both patterns come from a real capture, kept in a test.

### 4.3 Cloud Build and Ship runs started by Cain

Today the cloud job check runs through his session, so a stuck session checks nothing, and
"still running" has no bound. The start record already reaches root: the RemoteTrigger hook
sends every Build start to the link (`POST /guard-hold`) and every Ship run to `/ship-pass`.

- **One record per run.** The link gives each start its own run id, with branch, label and
  start time, in its own state. Two runs on one branch are two records. Cain's session can't
  write or delete them.
- **A run that never reached the hook is not a run.** It has no record and nothing watches it;
  Cain's own RemoteTrigger call is what failed then.
- **The push rule.** Every Build job's text requires a first push within 15 minutes of its start
  and a push at least every 25 minutes while it works. Cain's job template carries the line.
- **No push for 30 minutes** (from its start or its last push) raises `job-stopped`, unless its
  pull request's checks are all green on a head it pushed (finished).
- **A red check:** a check on a head the run pushed that has finished red (terminal, not
  queued or re-running) raises at the next pass. It clears when a later push's checks all pass.
- **Ship:** no installed version equal to the shipped one 45 minutes after its pass raises.
  For Cain, the install record; for Harness, the version in its health answer (the Build adds
  it if missing).

### 4.4 PC jobs

PC jobs run only while he is at the PC and starts a run himself; what can stop unseen is a run
he walked away from. A job claimed with no result by its expiry plus 30 minutes, or a result
whose code is a failure (not a hand-off such as `needs_login`), raises `job-stopped` (group
`jobs-pc`). The keeper, already root, calls `notice.sh tell`; its Discord notices stay.

### 4.5 Laptop scheduled tasks

Laptop sessions reach the Pi one way: a request file in the record's `inbox/`, read every
minute by the record keeper (`opt/record/main.ts`).

- **Registration.** Each laptop task adds a row to `state/expected-jobs.md` in the record: its
  name, its longest normal run and its grace. An unregistered task is not watched.
- **Beats.** A task's first step leaves `{"op": "beat", "task": "<name>", "state":
  "started"}`, and its last one `"finished"` or `"failed"`. Only `laptop:<session>` senders may
  beat. The keeper keeps beats in its own `/data`.
- **Failed** raises at the next pass.
- **Hung only once seen awake.** A task past its run plus grace is judged hung only after the
  keeper next receives any laptop request, so a laptop asleep or off mid-task is not news. A
  missed run never pushes.

### 4.6 Cain's own timed work

The check-ins, the probe and the alarm tick are the App's own loops. While the App is up, the
probe and the "boots", "unseen" and "all" groups catch one dying, and a dead checker stops the
uptime pings (2.1). While it is down, it is pull request 114's case.

## 5. Every way work can stop today

"Told" means it reaches the phone today.

| Way it stops | Told today | This design |
|---|---|---|
| Session frozen at a usage limit | late, 80 minutes or more, not as a limit | `usage-limit` (next pass), the stuck path (25) |
| A dialog on his screen | only on 3 Escs in an hour | `unanswered` after the Esc |
| Lines typed in, not answered | no | `unanswered` (25) |
| Lines that can't go in | `stalled`, 30 minutes | unchanged |
| Session idle and dead | hourly probe, up to 80 minutes | the 10 minute ask (25) |
| Turn at work for hours, sign-in, API errors, restart loops | yes | unchanged |
| The stop checker dead | no | uptime pings stop, email |
| Cain's App, Harness, Home Assistant down | email or Discord only | pull request 114 |
| The gateway down | `probe` | unchanged; quiet in a planned window (6) |
| Plan at 80 percent, at its limit, figure stale | no | `usage-80`, `usage-limit`, `usage-unknown` |
| Extra spend past the plan | no | `extra-spend` (a sign), or open question 1 |
| Cloud Build or Ship red, silent or hung | only through Cain | the link's run records, `job-stopped` |
| PC run hung or failed | Discord only | `job-stopped` |
| Laptop task hung or failed | no | `beat`, `job-stopped` |
| Laptop task missed (asleep or off) | no | not news |
| Pi down | email | unchanged |
| The alarm route itself broken | the daily probe's readback | per-line confirmation, chat fallback (2.2) |

## 6. Fit with pull request 114

Both use only `notify.mobile_app_<his phone>`, no persistent notifications, tags per signal,
and no paid service, account or key. 114 watches what Cain's App can't see of itself, this
design what only the App can see.

1. **The gateway down.** The probe's gateway check uses the same planned-work marker (2.4): a
   gateway restart inside a Ship's window raises nothing. Until 114 lands, a gateway failure
   pushes through this route; after, a probe failure whose only failed layer is the gateway goes
   to Discord only, and 114's push is the one he sees.
2. **The App or the Pi down.** These signals are down with them: 114's case.
3. **Tests.** Independent of each other.

## 7. Proof: one deliberate test per done case

### 7.1 In CI (`cain/tests`, the `bun` check)

Each test drives the real checker with a fake clock, fake files and a fake webhook, and
asserts one `on` post for the right group within the bound in the table above, a retry after a
failed post, nothing repeated, and one `clear` only on a root-observed fact.

1. **Stuck session.** A captured limit screen; the limit only in the transcript, after an Esc; a
   line with no answer; a partial assistant line; an idle session that misses its ask; an ask
   due while `draft` shows. Asserts `usage-limit` at the next pass, `unanswered` by 25 minutes,
   and that a transcript line alone clears nothing.
2. **Failed job.** A Build with a red check; one with no push for 30 minutes; a Ship with no
   install at 45; a laptop beat `failed`; a hung laptop task told only after a later request. A
   laptop task that never starts pushes nothing.
3. **Usage at 80.** A plan file at 79, 80, 81, 79, 81, then its reset, then 80 again. Asserts
   `usage-80` once before the reset and once after, delivered even when the figure dropped
   before the first post was accepted.
4. **Starts.** A deadline passed while down raises at once on start; a resolved owed line is
   dropped and the summary line sent; a second start in one window opens nothing new.

### 7.2 On the Pi, once

The version that adds these checks carries a one-time test, keyed to that version in root's
`/data`, run by the App once and never again. For each done case it fires the real failure
input through the real checker and the real route, each push titled "Test: nothing is wrong":

- **Stuck session:** a test line the App types into his session, marked as one he must not
  answer, so the checker sees a real unanswered line;
- **Failed job:** a test job in the expected-jobs table whose real `failed` beat is written
  through the record keeper;
- **Usage at 80:** a plan file at 80 percent in the real format, in root's test folder, read by
  the real `readPlanUsage` and checker.

For each it records the time from the failure onset (the input written) to the confirmed id
read back from the group's helper (2.2). Cain puts the three times in his next report. Each
test clears itself 5 minutes later. That the push reached the iPhone stays unprovable: it rests
on his word, as with the Keeper's phone test and pull request 114.

## 8. Order of work

1. **Stuck session** (4.2) and the delivery rules (2): the unanswered check, the 10 minute ask,
   the limit patterns, the message ids and their readback. A Cain patch. Largest gain.
2. **Usage** (3). A Cain patch.
3. **Cloud runs** (4.3): the run records, GitHub reads and the push rule in the job template. A
   Cain minor.
4. **PC jobs and laptop tasks** (4.4, 4.5). A Cain minor.
5. The one-time test (7.2) ships with whichever lands last, so it tests all three.

## 9. Open questions for the owner

Each is answerable with a tap. Where a default is given, nothing is needed to keep it.

1. Turn extra usage off in your Claude account settings, so a limit is simply a stop the App
   tells you about? Yes, I'll turn it off / No, keep it on and use the App's sign of it.
2. The liveness ask runs every 10 minutes by default, about 120 more short turns a day. Keep
   that (default) / Hourly, and accept up to 75 minutes for an idle stuck session.
3. Laptop tasks push only when failed or hung, by default. Keep that (default) / Also push a
   missed run.
4. Send the three one-time test pushes after the install that adds this, each titled "Test:
   nothing is wrong"? Yes / No, skip the phone test.
