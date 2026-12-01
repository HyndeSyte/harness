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

This document covers detection only. Delivery is the existing alarm route, and once it
lands, the route designed in pull request 114 (`docs/design/alarms-approvals-off-discord.md`,
branch `claude/alarms-approvals-off-discord-design`). Section 6 says how the two fit and
where they would conflict.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 1. Rules this design keeps

- His iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Every push goes through the existing "Cain App
  alarms" automation (`cain/DOCS.md`, "If Cain stops"), which calls only
  `notify.mobile_app_<his phone>`.
- No alarm for an install or a restart. Every new signal waits out a grace longer than an
  install (section 2.3).
- No new paid service, account or key. Where one might help, it is an open question
  (section 9) with what it gives and what it costs.
- Reuse what exists before adding anything, and the simplest path before machinery.
- One signal per crossing or per stop, cleared when it is over. No repeats beyond that.
- Detection runs as root inside Cain's App, outside his session, like `notice.sh`,
  `unstick.sh`, `watch.sh` and the probe. Nothing here asks Cain's session to notice
  anything: a stuck session is one of the things to catch.

## 2. How a signal travels

### 2.1 The route

Every signal is one call of `opt/notice.sh tell <kind> [cause]`, and its end is one
`opt/notice.sh clear <group>`. That is the existing path:

- `notice.sh` sends to Discord through `alert.sh`, and to Home Assistant through `ha_send`,
  which posts `{state, group, alarm, title, message}` to the `notice_hook` webhook;
- the "Cain App alarms" automation turns `state: on` into a time-sensitive push tagged
  `cain_app_<group>`, and `state: clear` into an active push under the same tag, which
  replaces it on the phone.

The automation needs no change: a new group is just a new tag. Each new kind needs a group in
`group_of`, a title and text in `alarm`, and a clear text, in the same plain style as the
others (what happened, and the step the App takes itself).

### 2.2 One push per crossing

`notice.sh` sends an alarm that still stands again once a day (`DAY`). That suits an outage,
but a usage warning that stands all week would push daily. The new usage kinds use the
existing no-repeat case that `self-off` already has (`[ "$kind" != self-off ] || [ "$sent" = 0 ]`
in `notice.sh`): sent once, and again only after a clear. The stopped-work kinds keep the
daily reminder, since a job that stays stopped is still news a day later.

### 2.3 Installs and restarts

- Cain's App start: no new signal is raised in the first 20 minutes after the App's
  container starts (pull request 114 holds its own pages for 15 minutes after an install, so
  this is longer than both an install and its hold). A deadline that passed while the App was
  down is judged at the end of that grace, not before it.
- Cain's session restart (not the App): the usage and stopped-work checks are root's and keep
  their state in `/data`, so a session restart neither raises nor clears anything by itself.
  The stuck-session check (section 4.2) starts its count afresh on a new session.
- A job's own expected time already includes its normal start: nothing about an install
  changes it.

## 3. Usage early warning

### 3.1 What exists

- `opt/statusline.ts` runs as Cain on each refresh of his session. From the session's JSON
  it keeps `rate_limits.seven_day` (`used_percentage`, `resets_at`) in
  `/data/cain/plan-usage.json`.
- `opt/plan-usage.ts` reads that file defensively (owner, size, no symlink, not in the
  future, not past its reset, not older than 2 hours) and returns a fraction or "unknown".
- `opt/guard.ts` uses the fraction to hold "other" work below the reserve floor
  (`usage_reserve_percent`, default 25, in `cain/config.yaml`). It never tells anyone: a
  hold is a line in `/data/review-guard.log`, which Cain reads, and `review.sh guard` prints
  two lines for his daily usage row. The only push near it is the `holds` group, raised when
  the hold route itself hits its cap.
- The review seats' spend is in the runner's spend file against monthly caps
  (`gemini_monthly_usd`, `perplexity_monthly_usd`, `anthropic_monthly_usd`,
  `codex_monthly_runs`). A seat at its cap is refused in code.

So today the plan figure is read and acted on, but nothing tells the owner at any level.

### 3.2 The signals

A new root check, run with the probe's 5 minute pass (`opt/probe/main.ts`), reads the plan
with the same `readPlanUsage` the guard uses. Nothing is read twice in two ways.

| Kind | Group | Raised when | Cleared when |
|---|---|---|---|
| `usage-80` | `usage` | the week's figure is 80 percent or more | the figure is under 75 percent, or a reading of a new week arrives under 80 |
| `usage-limit` | `limit` | the week's figure is 100, or the five hour figure is 100 (3.3), or his screen shows the usage-limit message (4.2) | a reading under 100 after the window's reset, and his session has answered a turn since |
| `extra-spend` | `extra` | see 3.4 | the week resets |

- Each crossing raises once (2.2). A figure that moves 79, 81, 79, 81 raises once, because the
  clear needs 75.
- The push says the figure, when it resets (from `resets_at`, written as people say it), and
  what the App does meanwhile ("other work is held; calendar and answers go on").
- "Unknown" raises nothing by itself: the reading goes unknown whenever his session is idle
  for 2 hours, and that is not news. A stuck session is caught by section 4 instead.

### 3.3 The five hour window

The freeze the owner hit is most likely the short window, not the week. The status line's
input is the place to read it: Claude Code hands it `rate_limits` for a Pro or Max plan, and
the code here keeps only `seven_day`. If that input also carries a `five_hour` window of the
same shape, `statusline.ts` keeps it beside the week in the same file, read by the same
checks. The comment in `opt/plan-usage.ts` names only `seven_day`, so the Build must first
confirm the `five_hour` field from a captured status line input. If it is not there, the
limit is caught by its screen and its unanswered turns (section 4), and this row is dropped.

The figure stays advisory, as `plan-usage.ts` says: Cain's own user writes the file. A wrong
figure can only cause or hide a usage push. It can never release work, since root's cap
(`opt/other-cap.ts`) still limits that. Hiding a limit does not hide a stuck session: section
4 does not use this file.

### 3.4 Extra spend

There is no reading of extra spend anywhere in the repo. The plan's figures are percentages
of the allowance; once usage is past 100 percent, a plan with extra usage turned on keeps
answering and bills it, and nothing local can see the bill.

What can be seen from what exists:

- the week or five hour figure at 100, and his session still finishing turns after it (a
  new assistant line in his transcripts after the reading at 100). That is the one sign the
  Pi can read that work is running past the allowance. It raises `extra-spend` once per week.

That is a sign, not a measurement. The simplest certain answer is not to detect it at all:
if extra usage is switched off in the account's settings, there is none to spend, and the
limit is a stop caught by section 4. That is open question 1. The review seats are not
"extra": their spend is capped per month in code and refused at the cap, as today.

## 4. Stopped work

### 4.1 The rule for every job

Each automated job leaves a start record and a finish record, or a heartbeat. One root check,
run with the probe's 5 minute pass, reads them all against a table of expected times and
raises one signal per job that is late. It is one small function over records that mostly
exist already.

For each job:

- **Missed:** no start since its last expected start plus its grace.
- **Hung:** started, and no finish by start plus its longest normal run plus its grace.
- **Failed:** a finish that says it failed. Raised at once.

A late or failed job raises `job-stopped` (group `jobs-<job>`, so one job's push never
replaces another's) and clears when the job next finishes well. Expected times live beside
each job's code, not in a settings file, except the laptop tasks (4.5), which the Pi cannot
see the code of.

### 4.2 Cain's session

What already exists, exactly:

- `opt/prompt-state.sh` reads his screen and says `ready`, `draft`, `dialog` or `other`. A
  `dialog` is a screen showing key hints ("Esc to cancel", "Enter to confirm" and the like)
  with no input box. It does not say why a screen is waiting. A usage-limit message printed
  above an empty prompt reads `ready`.
- `opt/unstick.sh`, every 10 seconds: a `dialog` for 5 minutes gets Esc once; still there 5
  minutes later, his session starts fresh, at most once an hour. It tells the owner
  (`waiting`) only when three Escs fall in one hour, or when a fresh start would come sooner
  than the hour. A single Esc is silent to him by design (Cain is told). A draft or unknown
  screen for 15 minutes is saved and cleared, or his session starts fresh.
- `opt/typing.sh` is shared code, not a check: it reads the screen and the transcripts, and
  `checked()` stops anything being typed into a session that has not passed its own-user
  check. It is why typed lines wait instead of being lost.
- `opt/watch.sh` raises `stalled` when something waits to go in and nothing has gone in for 30
  minutes (screen neither working nor a question), or 2 hours in all; and `signin` after 30
  minutes at a sign-in.
- The probe (`opt/probe/core.ts`): every 5 minutes, his parts are up (plugin, tmux, gateway,
  input went in); every hour, a fixed line he must answer within 20 minutes, else `probe` at
  once. `screenOf` raises `api-down` at once for an API error on screen (its pattern includes
  `rate_limit_error`) and `needs-signin` for a sign-in screen. `turn-long` after 2 hours at
  work.

What they miss for a usage-limit freeze:

1. **"Went in" is not "answered".** `watch.sh` counts a line as fine once it went into his
   box. A session at its limit takes the line and answers nothing. No alarm.
2. **The Esc hides it.** A limit shown as a dialog gets Esc at 5 minutes, the screen reads
   `ready`, and nothing is told unless it comes back three times in an hour.
3. **No words for it.** `screenOf` knows sign-in and API error words. A usage-limit message
   is not an API error and, unless it happens to say `rate_limit_error`, matches neither.
4. **The hourly answer is the only catch.** A missed answer raises `probe` at once, but the
   ask is hourly with 20 minutes to answer, and a turn at work stretches it by up to an hour.
   So the bound today is 80 minutes at best and over 2 hours at worst, with a push titled
   "Cain's liveness checks failed", which does not say limit.

The additions, in the probe's existing 5 minute pass, all root's:

- **Unanswered input.** If a line went in (`/data/checkin.delivered`) 20 minutes ago or more,
  his screen is not at work, and no assistant line has been written to his transcripts since
  it went in, raise `unanswered` (group `stuck`). Clear on the next assistant line. This reads
  only files the App already reads (`typing.sh` names the transcripts folder). Any typed line
  counts: a relayed message, a check-in, a cloud job check, the hourly probe.
- **The limit by its words.** Add a usage-limit pattern to `screenOf` beside the sign-in and API
  ones, a new screen `limit`, raised at once as `usage-limit` (3.2). Claude Code also writes
  the limit into the transcript as an error line in place of an answer. The Build must take
  both patterns from a real capture, not from memory, and a test must hold the capture. A
  limit line in the transcript does not count as an answer for the unanswered check.
- **Esc does not clear it.** `unstick.sh` keeps doing what it does. The unanswered check does
  not look at the Esc, so a closed dialog over a session that still does not answer is still
  caught.

The time bound this gives, from the moment his session stops answering:

- a limit seen on screen or in the transcript: the next 5 minute pass;
- any line typed in and not answered: 20 minutes plus one pass, so under 30;
- a session with nothing typed into it: the next hourly ask plus 20 minutes, so up to 80.

The last case is the one that misses 30 minutes, and only while nothing at all is asked of
him. Open question 2 offers asking every 20 minutes instead, which closes it at the cost of
more short turns from the plan.

### 4.3 Cloud Build and Ship runs started by Cain

What exists: Cain starts each run with RemoteTrigger and writes `/data/jobs/<session>`.
`checkin.sh` types "cloud job check" into his session every 15 minutes while that folder has
files, and Cain reads `list_runs` and `get_run_log`. A file over 2 days old is deleted.

Gaps:

- the whole check runs through Cain's session: if he is stuck, no run is checked, and a run
  that fails is never told;
- "still running: say nothing" has no bound, so a run that hangs is never told;
- the 2 day delete drops a run with no word to anyone.

The start record already reaches root. The RemoteTrigger hook sends every Build start to the
link (`POST /guard-hold`, all labels since Cain 0.20.0 round 2), and every Ship run to
`/ship-pass`. The link runs as root and already reads GitHub for the Ship card. So:

- **Start record:** the link keeps, for each run it was told of, its branch, label and time,
  in its own state. Cain's session cannot write or delete it.
- **Finish record, Build:** a pull request from that branch whose head was pushed after the
  start, with its required checks finished. The link reads it with the GitHub access it
  already has.
- **Expected time, Build:** 4 hours to a pull request, then 1 hour for its checks to finish.
  A run that opened no pull request in 4 hours raises `job-stopped` for that branch. Checks
  that finished red and stay red with no new push for 2 hours raise it too (the run gave up).
- **Finish record, Ship:** the installed version. For Cain it is `probe/main.ts install`,
  which already records each version at the App's start. For Harness it is the version its
  health answer carries, if it carries one; the Build confirms that, and adds it if not.
  Expected: 1 hour from the pass the link gave.
- The 2 day delete in `checkin.sh` stays. It no longer matters for alarms, because the link's
  own record decides.

A run that fails because of the usage limit is caught here as hung or missed, whatever the
cause.

### 4.4 PC jobs

What exists (`opt/pcjobs/`, `cain/docs/pc-jobs.md`): the worker's heartbeat lands in the
queue repository at least hourly and counts as fresh for 3 hours. The keeper raises
`worker_not_starting` within 12 hours of a job waiting on a silent worker,
`queue_unreachable` after about half an hour of failed fetches, and the rest of its codes.
These go to Discord through the link, once each. None reaches the phone, and 12 hours is
past the goal.

PC jobs run only while he is at the PC and starts a run himself, so a missed PC job is
rarely news to him. What can stop unseen is a run he started and walked away from. So:

- **Hung run:** a job claimed by the worker with no result by its expiry plus 30 minutes
  raises `job-stopped` (group `jobs-pc`).
- **Failed run:** a result whose code is a failure, not a hand-off, raises it at once.
  Hand-offs (`needs_login`, `blocked_captcha`, `pending_email_confirmation`) already wait on
  him at the PC and are not pushed.
- The keeper's existing notices stay on Discord as they are. The only change is that the
  keeper calls `notice.sh tell` for the two cases above. It already runs as root.

### 4.5 Laptop scheduled tasks

What exists: nothing in this repository lists them, and nothing on the Pi sees them. They
run on the laptop, which the Pi cannot reach. Laptop sessions already reach the Pi one way:
a request file in the record's `inbox/` folder on GitHub, which the record keeper
(`opt/record/main.ts`) reads every minute.

The design:

- **Registration.** Each laptop task, when it is set up, adds one row to
  `state/expected-jobs.md` in the record: its name, how often it runs, its longest normal
  run, and its grace. The record keeper already takes such a change from a laptop session.
  An unregistered task is not watched; the table is the list.
- **Heartbeat.** Each task's last step leaves one inbox request with a new op, `beat`:
  `{"op": "beat", "task": "<name>", "state": "finished" | "failed"}`, and its first step one
  with `"state": "started"`. The record keeper keeps beats in its own `/data` file and
  commits nothing to the record for them, so the record does not fill with beats. Only
  `laptop:<session>` senders may beat.
- **Check:** the same rule as 4.1, from the table and the beats.
- A laptop that is off or asleep misses its runs. That raises `job-stopped` like any missed
  run, once, and the push says the laptop may be off. If the owner would rather not hear of
  missed laptop runs at all, only failed and hung ones, that is open question 3.

### 4.6 Cain's own timed work

The check-ins, the probe and the alarm tick are Cain's App's own loops. If the App is up and
one of them stops, the probe's existing checks and the "boots", "unseen" and "all" groups
already catch the loop dying. If the App is down, the outside heartbeats and pull request 114's
watch catch it. No new record is needed for these.

## 5. Every way work can stop today

"Told" means it reaches the phone today (Discord alone is noted as such).

| Way it stops | Told today? | How | Gap | This design |
|---|---|---|---|---|
| Cain's session frozen at a usage limit, answering nothing | Late and unclear | hourly probe answer, `probe`, 80 minutes to over 2 hours, title says liveness | not told as a limit; too slow | `usage-limit` by screen and transcript (next pass), `unanswered` (under 30 min) |
| A dialog on his screen | Only on repeats | `unstick.sh` Esc, `waiting` after 3 in an hour | one Esc over a broken session is silent | `unanswered` after the Esc |
| Lines typed in but not answered (any cause) | No | `watch.sh` counts "went in" as fine | "went in" is not "answered" | `unanswered` |
| Lines that cannot go in | Yes | `watch.sh` `stalled`, 30 minutes | none | unchanged |
| His session idle and dead, nothing typed in | Late | hourly probe, up to 80 minutes | over 30 minutes | open question 2 |
| Turn at work for hours | Yes | `turn-long`, 2 hours | none for this goal | unchanged |
| Sign-in needed | Yes | `needs-signin`, `signin` | none | unchanged |
| Model API errors on screen | Yes | `api-down`, at once | none | unchanged |
| Session restart loops, App restart loops | Yes | `restarts`, `self`, `unseen`, `boots`, `asked`, `all`, `update` | none | unchanged |
| Cain's App down or crashed | Email only | `heartbeat_url`, `probe_heartbeat_url` (Healthchecks) | no push | pull request 114, "Running" sensor |
| Discord or the gateway down | Partly | `probe` (gateway layer), Discord itself can't carry it | push only through the probe | pull request 114, `/ready` sensor (see 6) |
| Harness down | Discord only | `link/watch.ts` | no push | pull request 114 |
| Plan at 80 percent | No | guard holds "other" work silently | not told | `usage-80` |
| Plan at its limit | No | guard holds silently | not told | `usage-limit` |
| Extra spend past the plan | No | nothing reads it | not seen | `extra-spend` (a sign), or open question 1 |
| Review seat at its monthly cap | No | refused in code | not told | out of scope: spend is capped, nothing stops that matters to him |
| Usage guard hold route at its cap | Yes | `holds` | none | unchanged |
| Cloud Build run fails or hangs | Only through Cain | cloud job check in his session | lost if he is stuck; no bound on "still running" | link's start record and GitHub finish, `job-stopped` |
| Cloud Ship run fails or hangs | Only through Cain | same | same | link's pass record and the installed version |
| Landing waits on GitHub | Yes, on the card | link retries 2 hours | Discord only | out of scope: shipping waits on his tap anyway |
| PC worker not starting | Discord only | keeper `worker_not_starting`, 12 hours | no push, slow | unchanged: only while he is at the PC |
| PC run hung or failed | Discord only | result codes, keeper notices | no push | `job-stopped` for hung and failed |
| Laptop scheduled task missed, hung or failed | No | nothing sees them | not seen at all | registration, `beat`, `job-stopped` |
| Home Assistant down | Email | Healthchecks via pull request 114's "ha-watch" | no push possible | pull request 114 (email backstop) |
| Pi down | Email | Healthchecks | no push possible | unchanged |
| The alarm route itself broken | Yes | `notice.sh probe` readback, `phone` group to Discord | none | unchanged |

## 6. Fit with pull request 114

Consistent:

- Both use only `notify.mobile_app_<his phone>` through Home Assistant, no persistent
  notifications, tags per signal, "on" time-sensitive and "back" active.
- Pull request 114 watches what Cain's App cannot see of itself: the App down, Harness down,
  the gateway down, Home Assistant or the Pi down. This design watches what only Cain's App can
  see: his screen, his transcripts, the plan file, the link's job records. Neither watches the
  other's ground, so neither duplicates the other, with the one exception below.
- Both hold pages through installs. This design's 20 minute grace is longer than 114's 15.
- Neither adds a paid service, account or key.

Points where they would conflict, and what this design does:

1. **The gateway down, twice.** Today the probe's `probe` alarm fires when the gateway layer
   fails, and 114's watch fires on `/ready`. Once 114 lands, one gateway outage would push
   twice under different tags. Proposed: once 114's watch is in, a probe failure whose only
   failed layer is the gateway is sent to Discord only (no `ha_send`), and 114's push is the
   one he sees. If 114 never lands, nothing changes.
2. **Who flips the test.** 114's alarm test (its section 6) has Cain turn on
   `input_boolean.harness_watch_test` through his connector, which needs write access to that
   one helper (its open question 4). This design's tests (section 7) need no write by Cain:
   the App raises its own test signals as root. They do not depend on each other.
3. **If Cain's App is down, these signals are down too.** That is 114's case, and its
   "Running" sensor is the answer. Until 114 lands, an App that is down is told only by email
   through Healthchecks.

## 7. Proof: one deliberate test per done case

The build runs these, with no one watching and nothing recurring. Two layers each: CI shows
the logic, and a one-time self-test on the Pi shows the real route. The builder cannot reach
the Pi, so the Pi part is code the Build ships, run once by the App itself after the install
grace, and read back by Cain.

### 7.1 In CI (`cain/tests`, the `bun` check)

Each test drives the real check with a fake clock, fake files and a fake webhook server
standing in for Home Assistant, and asserts exactly one `on` post for the right group within
30 minutes of simulated time, nothing during the 20 minute install grace, nothing repeated,
and one `clear` when the condition ends.

1. **Stuck session.** A captured screen at the usage limit, and separately a session that
   took a line and wrote no answer. Asserts `usage-limit` at the next pass and `unanswered`
   by minute 25, and that an Esc of the dialog does not clear `unanswered`.
2. **Failed job.** A Build start in the link's record with no pull request by 4 hours; a
   laptop task that beat `started` and never `finished`; a beat `failed`; a PC job claimed
   with no result past its expiry. Asserts one `job-stopped` each, in separate groups.
3. **Usage at 80.** A plan file at 79, 80, 81, 79, 81, 74, 80. Asserts `usage-80` once, a
   clear at 74, and a second `usage-80` only after that.

### 7.2 On the Pi, once

The version that adds these checks carries a one-time self-test, keyed to that version in
root's `/data` (as `probe/main.ts install` keys its records), so it runs once and never again.
After the install grace it raises three test signals through the real `notice.sh tell`, each
titled "Test: nothing is wrong", in their real groups:

- `unanswered`, from a test line the App types into his session and marks as one he must
  not answer (as the hourly probe line is marked), so the real check fires on a real
  transcript;
- `job-stopped`, from a test job in the same table with a 1 minute expected time that never
  starts;
- `usage-80`, from a test reading passed to the same check in place of the plan file (the
  real file is Cain's and is not touched).

Each clears itself 5 minutes later. The App then runs `notice.sh probe`, and Cain reads
`input_datetime.cain_alarms_checked` back as he does today, which shows Home Assistant took
the posts. The App records the times of each test raise and clear, and Cain puts one line in
his next report: the three test pushes went out at these times.

What the test cannot show: that the push was seen on the iPhone. That rests on his word, the
same accepted limit as the Keeper's phone test and pull request 114's section 6. It is not
repeated: the first real signal is the next proof.

The test's three pushes are the only pushes this design ever sends outside a real stop. Open
question 4 asks whether to send them.

## 8. Order of work

1. **Stuck session** (4.2): the unanswered check, the limit screen and transcript patterns
   from a real capture, the `limit` and `stuck` groups. A Cain patch. Largest gain.
2. **Usage** (3): `usage-80`, `usage-limit`, `extra-spend`, the no-repeat case, and the five
   hour window if the status line carries it. A Cain patch.
3. **Cloud runs** (4.3): the link's start record and its GitHub finish check. A Cain minor.
4. **PC jobs and laptop tasks** (4.4, 4.5): the keeper's two calls, the `beat` op and the
   expected-jobs table. A Cain minor.
5. The self-test (7.2) ships with whichever of these lands last, so it tests all three.

## 9. Open questions for the owner

Each is answerable with a tap.

1. Turn extra usage off in your Claude account settings, so nothing past the plan can be
   spent and a limit is simply a stop the App tells you about? Yes, I'll turn it off / No,
   keep it on and use the App's sign of it.
2. Ask Cain's session for its liveness answer every 20 minutes instead of every hour? It
   closes the last gap to 30 minutes for a session nothing is being asked of, and costs about
   50 more short turns a day from the plan. Every 20 minutes / Keep hourly.
3. Push for a laptop task that simply didn't run (laptop off or asleep), or only for one that
   started and failed or hung? Every miss / Only failed or hung.
4. Send the three one-time test pushes after the install that adds this, each titled "Test:
   nothing is wrong"? Yes / No, skip the phone test.
