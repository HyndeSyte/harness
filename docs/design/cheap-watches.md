# Cheap watches: network, disk and backups

Status: design only. Nothing here is built. Each watch in section 8 would be its own Build
later, on the owner's go.

The goal, in the owner's words: checks repair what they can on their own and report it
solved; only a problem he must act on reaches him, once, as one message to his iPhone.

Why now: today nothing tells him when the home network drops, the Pi's disk fills, or the
newest good backup is getting old. On one evening the house dropped two packets in three for
most of an hour and nothing said so.

This is the first half of the watch work: three watches.

1. Network loss, to the router and to the internet, seen from the Pi.
2. Disk space on the Pi.
3. Backup age.

Out of scope here:

- Claude usage warnings and job heartbeats. Those are the stop-signals design
  (`docs/design/stop-signals.md`, branch `claude/stop-signals-design`). This design reuses its
  delivery rules (its sections 2.2 and 2.3) and does not repeat them.
- Uptime targets, error budgets and fault drills. A later item.
- Any App code, version, workflow, setting or service. This change is the document only.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 1. Rules this design keeps

- His iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Pushes go through `notify.mobile_app_<his
  phone>` only, the way the "Cain App alarms" automation does today (`cain/DOCS.md`, "If Cain
  stops").
- No alarm for an install or a planned restart (section 2.3).
- No new paid service, account or key. Where one might help, it is an open question (section
  9) with what it gives and what it costs.
- No recurring drill he runs. Each watch proves itself once, run by the system (section 7).
- Reuse what exists: Cain's probe, `notice.sh`, Home Assistant's own sensors and actions.
- One message per event. No repeats while the same event is open. When it ends, one "back"
  line replaces the push under the same tag, so the phone shows one item per event.
- A problem the system repaired by itself is not pushed. It is reported solved in writing
  (section 2.4), where Cain can mention it, and nowhere near his lock screen.

## 2. How a watch speaks

### 2.1 The route that exists

`opt/notice.sh` is run as root, outside Cain's session. `notice.sh tell <kind> [cause]` raises
an alarm in a group; `notice.sh clear <group>` ends it. Each raised alarm goes:

- to Discord once, through `alert.sh`;
- to Home Assistant through `ha_send`, a POST of `{state, group, alarm, title, message}` to
  the local webhook named by the `notice_hook` option. The "Cain App alarms" automation turns
  `state: on` into a time-sensitive push tagged `cain_app_<group>`, and `state: clear` into a
  push under the same tag, which replaces it.

`notice.sh tick` runs every 10 minutes and retries anything not yet through. `notice.sh probe`
proves the webhook and automation once a day: the automation sets
`input_datetime.cain_alarms_checked`, and Cain reads it back through his read-only connector.

The probe (`opt/probe/main.ts loop`) is root's 5 minute pass. It calls `notice.sh` for its
own alarms (`probe`, `turn-long`, `restarts` and the rest).

### 2.2 What the new watch kinds change in that route

Three small changes, all inside `notice.sh`, for the new kinds only:

1. **No daily repeat.** `notice.sh` sends a standing alarm to Home Assistant again every day
   (`DAY`). The new kinds use the existing no-repeat case that `self-off` has today
   (`[ "$kind" != self-off ] || [ "$sent" = 0 ]`): sent once, and again only after a clear.
   The stop-signals design makes the same change for its usage kinds; whichever lands first
   turns the case into a named list, and the other adds to it.
2. **One message, not two.** `notice.sh` also sends every alarm to Discord. Discord reaches
   his iPhone too, so a watch alarm would arrive twice. The new kinds go to Home Assistant
   only. They fall back to Discord only when no `notice_hook` is set, or when Home Assistant
   has not taken the post for 30 minutes (the local webhook is down), so a watch is never
   silent.
3. **A step of his is allowed.** Every alarm text today names the cause and the App's own
   step, never a step of his; `cain/tests/stays-on.test.ts` holds that, with one exception
   (`self-off`, the Watchdog switch). A watch speaks only when the system cannot repair the
   problem, so its text must say what he does. The new kinds join `self-off` as named
   exceptions in that test, each with the exact step it may name, and every other kind stays
   held to the rule.

The automation in Home Assistant needs no change: a new group is a new tag.

### 2.3 Installs and restarts

- **Cain's App start** (an install of Cain, a restart, a Pi reboot): the network and disk
  watches raise nothing in the first 20 minutes after the container starts. This is the same
  grace as the stop-signals design (section 2.3 there), longer than pull request 114's 15
  minute install hold.
- **A Pi reboot or a router restart** shows as a short total loss. The network rule needs loss
  in most minutes of a 10 minute window (section 3.3), so an outage of a few minutes says
  nothing.
- **Another App's install** pulls a new image and briefly uses more disk. The disk watch acts
  only on a level held for 30 minutes (section 4.3), longer than an install.
- **Backups made for installs** (every Ship install runs with `backup: true`) are not
  automatic backups and do not count toward backup age either way. A backup started by the
  watch while an install's backup runs waits for it (section 5.3).

### 2.4 Solved, in writing

A repair that worked is written, not pushed:

- the Cain watches append one line to root's `/data/watch/solved.jsonl`: when, which watch,
  what was done, what it freed or fixed;
- the backup watch sets `input_text.watch_last_solved` in Home Assistant with the same kind of
  line, the pattern pull request 114 uses for `input_text.break_glass_last`.

Cain's morning check-in reads both (the file is relayed by the App, the helper through his
read-only connector) and may put one line in the morning message's "Moving" section ("Backups
had stopped; a new one ran and finished at 3:12"). It never becomes a "Needs you" ask.

## 3. Network loss

### 3.1 Where it runs, and why not Home Assistant

Home Assistant's Ping integration gives a reachable or unreachable state and round trip
times. Its documented sensors do not give a loss percentage over time, which is what tells a
sustained loss from a single dropped packet. So this watch runs in Cain's App, as root, next
to the probe.

- A new root loop, `opt/netwatch.ts`, started by the run script beside `watch.sh` and the
  probe loop. It only measures and writes.
- The probe's 5 minute pass reads what it wrote, judges it (3.3) and calls `notice.sh`.
- Cain's image has no `ping` today (`cain/Dockerfile` installs no `iputils-ping`). The Build
  adds that one Debian package. Bun cannot send ICMP itself, and a TCP or DNS check would
  measure the far service, not the line.
- Home Assistant Apps keep Docker's default `NET_RAW` capability, so `ping` works inside the
  container without any new privilege. The Build confirms it on the first start (section 7.2
  records the first sample).

### 3.2 What it measures

Two targets:

- **The router.** Cain's container sits on Home Assistant's internal network, so its own
  default route is the host, not the router. The router is found as the second hop: a ping to
  a public address with a time to live of 2 (`ping -c 1 -t 2 1.1.1.1`) is answered "time to
  live exceeded" by the router itself. The address is kept in `/data/watch/net/router`,
  learned again once a day and at each start, and used only if it is a private address. If it
  cannot be found, the router target is off and the internet target still runs. A Cain option,
  `watch_router` (an address, not a key), may pin it instead; empty means found by itself.
- **The internet.** Two public anycast resolvers, 1.1.1.1 and 9.9.9.9. They are pinged only;
  no service, account or key. A round counts as lost only when neither answers, so one
  provider's trouble is not counted as the house's.

The rhythm: one round every 2 seconds, each target, with a 1 second wait for each answer.
That is 30 rounds a minute per target, under 2 KB a minute of traffic in all.

What it records, per target per minute, in `/data/watch/net/<date>.jsonl`, root's, 0600:

```json
{"t": 1764702000, "target": "router", "sent": 30, "lost": 1, "rtt_avg_ms": 1.8, "rtt_max_ms": 9.4}
```

Kept 14 days, then deleted by the loop itself (about 3 MB in all). Each event (3.3) also gets
one line in `/data/watch/net/events.jsonl`: target, start, end, worst 10 minute loss, minutes
with loss, and whether a message went out. That file is what Cain reads if the owner asks
"was the internet bad last night?".

### 3.3 The threshold

Judged over a rolling 10 minute window, separately for each target:

- **Raise** when the window lost 10 percent or more of its rounds, and at least 6 of its 10
  minutes each lost at least one round.
- **Clear** when the last 30 minutes lost under 1 percent of their rounds.

What that does with real cases:

| Case | Loss in the window | Minutes with loss | Raised? |
|---|---|---|---|
| A single lost packet | 0.3 percent | 1 | No |
| A burst: 20 lost in one minute | 7 percent | 1 | No |
| Router or Pi restart, 3 minutes fully down | 30 percent | 3 | No |
| Two packets in three lost for an hour (the evening that started this) | 67 percent | 10 | Yes, within 10 minutes |
| Internet fully down 8 minutes or more | 80 percent or more | 8 or more | Yes |
| Steady 3 percent loss all evening | 3 percent | 10 | No: the line is poor, not down. Open question 4 |

- **Router first.** If the router target is raised, the internet target is not raised as well:
  everything past the router is lost too, and it is one problem. If the router clears and the
  internet target still meets the rule, the internet alarm replaces it.
- **No self-repair.** Nothing on the Pi can fix the router or the line. A plug that cuts the
  router's power is open question 1.

### 3.4 When it speaks

| Kind | Group | Raised when | Cleared when |
|---|---|---|---|
| `net-home` | `net` | the router target meets the rule | 30 minutes under 1 percent |
| `net-internet` | `net` | the internet target meets the rule and the router target does not | 30 minutes under 1 percent |

One group, so a router alarm and an internet alarm about the same evening replace each other
on the phone and never stack.

When the internet is the thing that is down, Home Assistant may not be able to reach Apple's
push service: the post to the local webhook succeeds, but the push from Home Assistant can be
lost. So the "back" line stands on its own: it says when the loss started, how long it lasted
and how bad it got. If the first push was lost, the "back" push still tells the whole story,
once.

## 4. Disk space on the Pi

### 4.1 Where it runs

In the probe's 5 minute pass, as root. On Home Assistant OS each App's `/data` is a folder on
the Pi's one data partition, the same partition that holds Home Assistant's database, every
App, the Docker images and the local backups. So `statfs("/data")` from Cain's container reads
the partition that fills. No new access is needed: Cain keeps `hassio_api: false`.

The Build checks once that this is the same figure Home Assistant shows (section 7.2): Cain
reads Home Assistant's System Monitor "Disk use" sensor through his read-only connector and
writes it to his folder, as he does for the alarm readback, and the App compares. If they
differ by more than 2 points, the watch says so in the Build's report and is not switched on.

### 4.2 What is measured

- Percent used and gigabytes free on the data partition, each pass.
- Kept as one line per hour in `/data/watch/disk.jsonl` (90 days, under 1 MB), so a slow fill
  can be read back later.

### 4.3 Self-repair first

When the partition is 85 percent used or more for 30 minutes, the App cleans what it owns and
knows to be safe, then measures again:

| What | Where | Safe because | Who cleans it |
|---|---|---|---|
| Cain's App logs past their size | the logs under `/data` that Cain writes and only appends to (the gate report, the review guard log, the probe's passes, the watch's own files), each cut to its newest 5 MB | they are diagnostics; the newest part is kept | this watch |
| Temporary files | `/tmp` inside Cain's container, and `/data/work/from-app` files over 7 days old | the App made them, each is used once | this watch |
| Old watch records | `/data/watch/net` past 14 days | the events file keeps the summary | the network loop, always |
| Home Assistant's history database | Home Assistant's recorder | it already purges itself every night to its own retention | Home Assistant, already; nothing added |
| Old Docker images | the Supervisor | it removes an App's old image after each update | the Supervisor, already; nothing added |
| System logs | Home Assistant OS's journal | the OS keeps it under a fixed size | the OS, already; nothing added |
| Local backups | Home Assistant's backups | never deleted by a watch: they are the way back | Home Assistant's own "keep the newest N" setting. Open question 2 |

Rules for the cleanup:

- Only paths on a fixed list in code, each checked as root's own, not a symlink, on the same
  partition. Nothing outside the list, nothing of Cain's own user's (his transcripts and his
  work folder stay), nothing of another App's.
- Each run writes one line to `/data/watch/solved.jsonl`: what was cut and how much it freed.
- At most once every 6 hours, so a disk that keeps filling does not turn into a loop of
  cleaning.

If the partition is under 85 percent after the cleanup, that is the end: solved, in writing
(2.4), no push.

### 4.4 When it speaks

| Kind | Group | Raised when | Cleared when |
|---|---|---|---|
| `disk-full` | `disk` | 90 percent used or more for 30 minutes, after the cleanup has run | under 85 percent for 30 minutes |
| `disk-critical` | `disk` | 97 percent used or more, at once (no 30 minute hold; the cleanup runs first anyway) | under 85 percent for 30 minutes |

`disk-critical` outranks `disk-full` in `notice.sh`'s `rank`, so a disk that goes from 90 to
97 percent sends the one more urgent push, under the same tag. That is a new, worse event, not
a repeat. A disk that stays at 92 percent for a week says nothing more after its first push.

## 5. Backup age

### 5.1 Where it runs, and why

Only Home Assistant sees the backups that matter: its automatic backups, with their off-Pi
copies. Cain has no Supervisor access, by design. The Keeper has the Supervisor's backup role,
but backups it starts through the Supervisor are local to the Pi and are not the automatic
backups Home Assistant copies off it. So this watch is a Home Assistant automation, documented
in `cain/DOCS.md` for the owner to paste once, beside the "Cain App alarms" automation, the same
way pull request 114 adds its "Harness watch". It runs in Home Assistant, not in any App.

It uses Home Assistant's own backup integration:

- `sensor.backup_last_successful_automatic_backup`: when the newest good automatic backup
  finished;
- `sensor.backup_next_scheduled_automatic_backup`: when the next one is due (unknown when the
  schedule is off);
- `sensor.backup_backup_manager_state`: idle, or a backup or restore in progress;
- the action `backup.create_automatic`: start a backup with the automatic backup settings,
  including its off-Pi locations.

These exist in current Home Assistant releases. The Build confirms each name on the owner's
installed version, through Cain's read-only connector, before it writes the YAML.

### 5.2 The signal and threshold

- **Age** of the newest good automatic backup, from the first sensor.
- **Expected interval**: daily, unless open question 3 says otherwise. Stale when the age is
  over the interval plus 12 hours (36 hours for daily). The 12 hours absorb a backup that runs
  late or a night the Pi was off.
- **Schedule off** (next scheduled is unknown for a day while the age grows): treated the same
  as stale, with its own words, since nothing will ever make a new backup by itself.
- Checked every hour, and once at Home Assistant's start.

### 5.3 Self-repair: start a backup

When stale:

1. If the backup manager is busy (an install's backup or a restore), wait for it, up to 2
   hours, checking every 5 minutes.
2. Call `backup.create_automatic` once.
3. Wait up to 2 hours for `sensor.backup_last_successful_automatic_backup` to move to a time
   after the start.
4. It moved: solved. Write `input_text.watch_last_solved` ("Backups had stopped; a new one ran
   and finished at 3:12"). No push.
5. It did not move, or the manager went back to idle without it: one push.

While an event is open (`input_boolean.watch_backup_open` on), the watch does not start
another backup on its own: the schedule's own next run is the retry, so a broken backup is not
retried every hour. The event clears when the first sensor moves again, from any cause.

### 5.4 When it speaks

Its push uses the same notify service and the same split as today's automation:
time-sensitive for the alarm, the "back" line under tag `watch_backup` replacing it.
`input_boolean.watch_backup_open` makes it once per event, across Home Assistant restarts: set
when the push goes, cleared with the "back" line.

## 6. The table

| Watch | Signal | Threshold | Self-repair | Message (title, then text) | How often it may speak |
|---|---|---|---|---|---|
| Home network | packets lost from the Pi to the router, every 2 seconds | 10 percent or more over 10 minutes, with loss in at least 6 of them | none on the Pi (open question 1) | "Home network losing packets". "The Pi lost 34 percent of its packets to your router over the last 10 minutes, since 8:12. Nothing on the Pi can fix this. Restarting the router usually does." Back: "Home network back. Packets reach the router again. It lasted 47 minutes, worst 68 percent lost." | once per event; back line once; a new event only after a 30 minute clear |
| Internet | packets lost from the Pi past the router, to two public resolvers, both missing | the same, with the router fine | none on the Pi | "Internet losing packets". "The Pi lost 41 percent of its packets past your router over the last 10 minutes, since 8:12. Your home network is fine. Restarting the modem may help; if not, it is your provider." Back: "Internet back. It lasted 47 minutes, worst 68 percent lost." | as above; the same tag as the home network, so they never stack |
| Disk | percent used on the Pi's data partition | 85 percent for 30 minutes starts the cleanup; 90 percent for 30 minutes after it speaks; 97 percent speaks at once | Cain's own logs and temporary files, by a fixed list (4.3) | "Pi disk nearly full". "The Pi's disk is 92 percent full, 2.1 GB free. The App cleared 0.4 GB of its own old logs; the rest is outside its reach. Old local backups are the usual cause: delete the ones you don't need in Home Assistant's backup page." At 97: "Pi disk almost out of space", the same, starting "Home Assistant will stop saving history soon." Back: "Pi disk back under 85 percent, 6.3 GB free." | once per event; once more only if it gets worse (90 to 97); never daily |
| Backup | age of the newest good automatic backup | over the expected interval plus 12 hours (36 hours for daily); or the schedule off | start one automatic backup, once per event | "Backups have stopped". "The newest good backup is 2 days old; one is expected daily. A new backup was started and did not finish. The backup page in Home Assistant shows why." Schedule off: "Automatic backups are switched off. The newest is 3 days old. Turn the schedule back on in Home Assistant's backup page." Back: "Backups working again. A backup finished at 3:12." | once per event; the repair is not repeated while it is open |

The numbers in the texts are filled from the reading. The words follow the house style: no em
dashes, plain, what happened and the one step that is his. Each text names a step of his only
because the system has already done all it can (2.2, point 3).

## 7. Proof

Two layers for each watch: CI shows the logic, and a one-time test on the Pi shows the real
route to his phone. The build session cannot reach the Pi, so the Pi part is shipped code or
YAML that runs once by itself and leaves evidence Cain reads.

### 7.1 In CI

**Network and disk** (`cain/tests`, the `bun` check). Each test drives the real code with a
fake clock, fixture files and a fake webhook server standing in for Home Assistant, as
`cain/tests/notice.test.ts` and `probe.test.ts` already do.

- Fixtures: captured `ping` output for all answered, one lost, a 67 percent loss, no route,
  and a "time to live exceeded" reply naming the router; `statfs` readings as numbers; a
  temporary folder tree with logs over and under 5 MB, old and new temporary files, a symlink
  out of the tree, and a file of Cain's own user.
- Network asserts: the cases of the table in 3.3, each raised or not as it says; a raise by
  minute 10 for the 67 percent hour; nothing in the 20 minute start grace; one `on` post, none
  after a simulated day (`NOTICE_DAY_S` short); one `clear` after 30 clean minutes, with the
  duration and worst loss in its text; a router alarm keeping the internet one back; no
  Discord send while the webhook takes posts, one when it has not for 30 minutes.
- Disk asserts: the cleanup runs at 85 percent held 30 minutes and not before; it touches only
  listed paths, follows no symlink, leaves Cain's own user's files alone; it runs at most once
  in 6 hours; `disk-full` after the cleanup at 90 percent, `disk-critical` at 97 percent at
  once and replacing `disk-full`; one clear under 85 percent.
- Texts: `stays-on.test.ts` lists the new kinds as named exceptions with the exact step each
  may name; every other alarm still names none. No text has an em dash.

**Backup** (the `pytest` check). The YAML lives in one file the docs include, so it can be
tested. A pytest test loads it with PyYAML (already in `.github/ci/requirements.txt`) and checks:
its only notify target is `notify.mobile_app_<his phone>`; it never calls
`persistent_notification`; the push is guarded by `input_boolean.watch_backup_open`; it calls
`backup.create_automatic` at most once per event; it waits on a busy manager; its tags and texts
match the table. Its templates are rendered with Jinja2 against fixture states (backup 20 hours
old, 40 hours old, sensor unknown, schedule off, manager busy), with a small stand-in for Home
Assistant's `now`, `states` and `as_datetime`. Jinja2 would be one more CI-only pinned line in
`.github/ci/requirements.txt`. What CI cannot show is that Home Assistant runs the YAML the same
way: the stand-in is the limit, and the one-time test below covers it.

### 7.2 On the Pi, once, run by the system

**Network and disk.** The Cain version that adds them carries a one-time self-test, keyed to
that version in root's `/data` (as `probe/main.ts install` keys its records), so it runs once
and never again. After the 20 minute start grace it:

1. records the first real network sample and the router address it found (proves `ping`
   runs and the router was found), and Cain's disk readback against Home Assistant's (4.1);
2. feeds the real judging code a test window of 67 percent loss, marked test, and raises
   `net-home` through the real `notice.sh tell`, titled "Test: nothing is wrong";
3. writes a 6 MB test log in a test folder on the fixed list and runs the real cleanup on it
   with a test reading of 91 percent, then raises `disk-full` the same way, its text naming
   what the cleanup freed;
4. clears each 5 minutes later, then runs `notice.sh probe`, so Cain's readback of
   `input_datetime.cain_alarms_checked` shows Home Assistant took the posts;
5. records the times of each raise and clear. Cain puts one line in his next report: the
   test pushes went out at these times.

If the stop-signals self-test ships in the same release, both run in one batch, so the owner
sees one short run of test pushes, not two.

**Backup.** The automation has a test branch that runs once, when
`input_boolean.watch_backup_tested` is off (at Home Assistant's start or when the automation
is saved). It runs the real self-repair: starts one real automatic backup (harmless: one more
backup) and waits for it. Then it sends one push, "Test: the backup watch reaches you. Nothing
is wrong. A backup was started to check the repair step and finished at 3:12" (or "did not
finish", which is then a real finding), and turns the helper on. Cain reads the helper and
the backup sensor through his connector and reports the time.

What the tests cannot show: that a push was seen on the iPhone. That rests on his word, the
same accepted limit as the Keeper's phone test, pull request 114's section 6 and the
stop-signals design's section 7.2. Nothing is repeated: the first real event is the next
proof. Open question 5 asks whether to send the test pushes at all.

## 8. Order of work

1. **Network** (3): `iputils-ping` in the image, `opt/netwatch.ts`, the judging in the
   probe pass, the `net` group, and the `notice.sh` changes of 2.2. A Cain minor. Largest gain:
   it is the case that happened.
2. **Disk** (4): the reading, the cleanup list, the `disk` group. A Cain patch on top of 1.
3. **Backup** (5): the YAML file, its pytest test, its section in `cain/DOCS.md`. A Cain
   patch (documentation only). The owner pastes it once.
4. The Pi self-test (7.2) ships with whichever of 1 and 2 lands last.

## 9. Open questions for the owner

Each is answerable with a tap.

1. Is the router (or the modem) on a smart plug Home Assistant controls? If yes, the network
   watch could power-cycle it once after 20 minutes of loss and report it solved if that
   worked. It costs nothing new, but a power cycle drops the whole house for 2 to 3 minutes,
   and Home Assistant itself depends on that network. Yes, power-cycle it once / No, just tell
   me / There's no such plug.
2. Set Home Assistant's backups to keep the newest few local copies (for example 3), so old
   backups never fill the Pi? It is a setting in Home Assistant's backup page, no new service.
   Without it, old local backups are the most likely way the disk fills, and the disk watch can
   only tell you. Yes, keep 3 / Keep what I have.
3. Are automatic backups meant to run daily? The backup watch counts "stale" from that (daily
   means stale after 36 hours). Daily / Weekly / Not set up yet. If not set up yet, the watch's
   first message would be "Automatic backups are switched off", and setting a schedule up
   needs a place off the Pi to keep them: Home Assistant's own options include a network
   folder at home, at no cost, or Home Assistant Cloud, which is a paid subscription and is not
   assumed here.
4. A steady small loss (2 to 5 percent all evening) is below the alarm line: it makes calls
   choppy but nothing stops. Hear about it, or only about real drops? Only real drops / Tell
   me about steady loss too (it would raise at 3 percent over an hour).
5. Send the one-time test pushes after the install that adds these, each titled "Test:
   nothing is wrong"? Yes / No, skip the phone test.
