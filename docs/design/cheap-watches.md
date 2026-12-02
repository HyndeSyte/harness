# Cheap watches: network, disk and backups

Status: design only, revised after its round 2 review, before round 3. Nothing here is built.
Each watch in section 8 would be its own Build later, on the owner's go.

The goal, in the owner's words: checks repair what they can on their own and report it
solved; only a problem the owner must act on reaches them, once, as one message to their
iPhone.

Why now: today nothing tells the owner when the home network drops, the Pi's disk fills, or
the newest good backup is getting old. On one evening the house dropped two packets in three
for most of an hour and nothing said so.

This is the first half of the watch work: three watches.

1. Network loss, to the router and to the internet, seen from the Pi.
2. Disk space on the Pi.
3. Backup age.

Out of scope here:

- Claude usage warnings and job heartbeats. Those are the stop-signals design
  (`docs/design/stop-signals.md`, branch `claude/stop-signals-design`). This design reuses its
  delivery rules (its sections 2.2 and 2.3) where they agree with section 2 here, and does not
  repeat them.
- Uptime targets, error budgets and fault drills. A later second half.
- Any App code, version, workflow, setting or service. This change is the document only.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 0. Changes adopted in round 2

Round 1's seven changes are in the design as it stands; where round 2 changed one of them (its
"confirmed delivered" rule, its passive severity updates, its temporary file cleanup), round 2
wins and the old rule is gone. Round 2 found nine points, all adopted. Each is closed in the
design itself, not only in this list.

| # | Point | What changed | Where it is closed |
|---|---|---|---|
| 1 | Delivery stated honestly | No rule depends on "confirmed delivered": no phone push has a delivery receipt. Sent means the notify call returned. Network loss: one message on recovery, always, carrying the story. Disk and backup: one push when the incident opens; a severity rise is a new push with sound. On start, every open incident is measured again and a clear that happened while down is sent. | 1, 2.2, 2.3, 3.4, 4.4, 5.5 |
| 2 | Backup state machine with deadlines | A 15 minute time-pattern trigger advances any phase past its deadline. A repair counts only on the backup it named itself. A missed or dead job reaches its deadline and speaks. | 5.3 |
| 3 | A blocked repair still speaks, with headroom | The incident speaks at once while its repair is blocked, saying why. A repair starts only when usable space is over twice the last backup's size plus a 2 GB reserve. No earlier backup: no automatic repair, and a message. | 5.4, 5.5 |
| 4 | No repair loop | At most one automatic repair a day. A persistent off-site upload failure is its own message and never starts another full backup. | 5.2, 5.4, 5.5 |
| 5 | Cleanup narrowed | Only rotated filename patterns in named folders, older than a day, removed with `unlinkat` on a directory handle with no symlink following. Nothing else is ever deleted. | 4.3 |
| 6 | Network decision defined | The internet is down only when at least two of three methods fail (ping, DNS, HTTPS, each to two hosts). Router off is a status line, never silent. Steady small loss: today's behaviour, held by a fixture; open question 4 stays. | 3.2, 3.3, 7.1 |
| 7 | Disk thresholds that cannot be outrun | An absolute floor (1 GB usable, or 50,000 free inodes) speaks at once. Fast growth needs two samples in a row, with hysteresis between open and clear. A mount mismatch is its own incident, and the watch keeps the last verified mount. | 4.1, 4.4 |
| 8 | Planned work bounded and complete | Home Assistant Core, Supervisor and OS updates and restarts count as planned, from Home Assistant's own update and uptime signals as well as the Apps' records. Any grace ends within 30 minutes, and a record left open never mutes alarms past that. | 2.4 |
| 9 | Proof extended | The one system-run device test also shows the DNS and HTTPS checks changing a decision and the backup automation resuming after a reload. Phone receipt cannot be proven, and the document says so. | 7.2 |

## 1. Rules this design keeps

These bind the design. They are not open questions.

- The owner's iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Pushes go through `notify.mobile_app_<the owner's
  phone>` only, the way the "Cain App alarms" automation does today (`cain/DOCS.md`, "If Cain
  stops").
- No alarm for an install or a planned restart (section 2.4).
- No new paid service, account or key. Where one might help, it is an open question (section
  9) with what it gives and what it costs.
- No new taps, cards or approvals. No drill or test the owner runs. Every test is run by the
  system: CI, and once on the device (section 7).
- Reuse what exists before anything new: Cain's probe, `notice.sh`, Home Assistant's own
  sensors and actions.
- Few messages, and none repeated (section 2.2): a network incident sends one message, on
  recovery; a disk or backup incident sends one push when it opens, one more only for each rise
  in severity, and a quiet end.
- No rule depends on a push being delivered. No phone push has a delivery receipt.
- A problem the system repaired by itself is not pushed. It is reported solved in writing
  (section 2.5), where Cain can mention it, and nowhere near the owner's lock screen.

## 2. How a watch speaks

### 2.1 The route that exists

`opt/notice.sh` is run as root, outside Cain's session. `notice.sh tell <kind> [cause]` raises
an alarm in a group; `notice.sh clear <group>` ends it. Its state is root's, one file per group
in `/data/c1/notice.d`, so it already survives a restart. Each raised alarm goes:

- to Discord once, through `alert.sh`;
- to Home Assistant through `ha_send`, a POST of `{state, group, alarm, title, message}` to
  the local webhook named by the `notice_hook` option. The "Cain App alarms" automation turns
  `state: on` into a time-sensitive push tagged `cain_app_<group>`, and `state: clear` into a
  push under the same tag, which replaces it.

Within a group, `rank` decides which alarm stands: the same rank or a greater replaces the
one shown. `notice.sh tick` runs every 10 minutes and retries anything not yet through.
`notice.sh probe` proves the webhook and automation once a day: the automation sets
`input_datetime.cain_alarms_checked`, and Cain reads it back through his read-only connector.

The probe (`opt/probe/main.ts loop`) is root's 5 minute pass. It calls `notice.sh` for its
own alarms (`probe`, `turn-long`, `restarts` and the rest).

### 2.2 Incidents, and what each step means

No phone push has a delivery receipt. Home Assistant may take a post and fail to reach Apple,
and a push Apple took gives no receipt from the phone. So no rule here waits on, or changes
because of, delivery. Each step is named for what it is:

- **Posted**: a channel took the post (HTTP 2xx from the webhook, or from Discord).
- **Sent**: the notify call returned. For Discord, its API answered 2xx. For Home Assistant,
  the "Cain App alarms" automation sets `input_text.cain_alarm_sent` to `<incident> <epoch
  seconds>` after its notify step, which a failed call never reaches; Cain reads it through his
  read-only connector, as he reads `cain_alarms_checked` today. Sent is recorded and reported,
  never waited on.

**The record.** One incident per group at a time, kept in that group's `notice.d` file beside
the fields `notice.sh` keeps today, root's, 0600, so it survives an App restart or a Pi
reboot:

| Field | Meaning |
|---|---|
| `incident` | an id, `<group>-<epoch seconds of opening>`, kept for the incident's whole life |
| `state` | `open` or `cleared` |
| `channel` | `ha` or `discord`, chosen once (2.3 point 2); empty until chosen |
| `pushed` | the highest rank posted so far, and when |
| `sent` | when the last notify call returned, if known |
| `worst` | the worst reading the incident reached, and when, for its texts |
| `opened`, `ended`, `last_sample` | times |

**What goes out**:

- **Network** (3.4): nothing while the line is down, since nothing can go out then. One
  message on recovery, always, at the normal level, carrying the story: when it started, how
  long, how bad, which side.
- **Disk and backup** (4.4, 5.5): one push when the incident opens, time-sensitive. A rise in
  severity is a new push with sound, under its own tag, not a replacement of the first. A fall
  in severity sends nothing. The end is one passive push (no sound) under the tag of the
  incident's last push.
- A new incident in a group opens only after the last one cleared.

**On start.** Before anything else, every open incident in the record is measured again with
its own end rule, on samples taken since the start. If it has cleared, its end is sent, saying
it ended while the App was down, between `last_sample` and the start; for the network that end
is the recovery message. If it has not, it stays open and nothing is sent again. A rise found
on start is sent as a rise. The backup watch does the same on Home Assistant's start (5.3).

### 2.3 What the watch kinds change in `notice.sh`

Four small changes, all inside `notice.sh`, for the watch kinds only:

1. **No daily repeat, and incidents kept.** `notice.sh` sends a standing alarm to Home
   Assistant again every day (`DAY`). The watch kinds use the existing no-repeat case that
   `self-off` has today (`[ "$kind" != self-off ] || [ "$sent" = 0 ]`): sent once per
   incident and severity. The stop-signals design makes the same change for its usage kinds;
   whichever lands first turns the case into a named list, and the other adds to it. The record
   of 2.2 is written with each step, so a restart in the middle of an incident neither sends it
   again nor forgets it.
2. **One channel per incident, chosen once.** Discord also reaches the owner's iPhone, so an
   alarm sent both ways would arrive twice. A watch incident's first post goes to Home
   Assistant when `notice_hook` is set and the webhook takes it within 30 minutes; the channel
   is then `ha` for the incident's whole life. If no hook is set, or the webhook has not taken
   it after 30 minutes, the channel becomes `discord` for its whole life, so a watch is never
   silent. A webhook that comes back later gets nothing about that incident. Only the next
   incident chooses again. For a network incident the 30 minutes start at recovery, when its
   only message is posted.
3. **Levels.** The watch kinds pass a level with each post: `on` (an incident opens),
   `rise` (a worse severity), `back` (network recovery), `end`. The automation maps them:
   `on` and `rise` time-sensitive, `back` active, `end` passive. A `rise` carries its own tag,
   `cain_app_<group>_<kind>`, so it is a new push, not a replaced one.
4. **A step of the owner's is allowed.** Every alarm text today names the cause and the App's
   own step, never a step of the owner's; `cain/tests/stays-on.test.ts` holds that, with one
   exception (`self-off`, the Watchdog switch). A watch speaks only when the system cannot
   repair the problem, so its text must say what the owner does. The watch kinds join
   `self-off` as named exceptions in that test, each with the exact step it may name, and every
   other kind stays held to the rule.

The "Cain App alarms" automation needs three small additions, in the YAML the owner pasted
from `cain/DOCS.md` (the Build updates that section; the owner pastes it again once): set
`input_text.cain_alarm_sent` after the notify step (2.2), map the posted level and tag (point
3), and keep `input_boolean.watch_disk_open` on while the `disk` group is raised, for the
backup watch's guard (5.4). Existing groups post no level and behave as today.

### 2.4 Installs, updates and restarts

The watches recognise planned work from records that already exist, not only a timer.

What counts as planned:

- **The Apps' records.** The probe classes every start of Cain's container in `/data/probe`
  (`probe/core.ts`, `bootKind`): `update` (a start within its window after a version change,
  from `install.json`), `asked` (a stop the Supervisor asked for: an install, a restart from the
  App's page, a Home Assistant restart), or `boot`; the App's own restarts are kept in
  `self-restarts` with their cause.
- **Home Assistant's own signals.** Home Assistant Core, Supervisor and OS updates and
  restarts, read from Home Assistant's update entities (installed version changed, or an
  install in progress) and its uptime signals (Home Assistant's start time, the host's last
  boot). Cain reads them through his read-only connector at each start and every 5 minutes
  while they change, and writes them to his folder, as he does the router address (3.2). A
  start of Cain's container, or a gap in samples, within 30 minutes of one of these is planned.
  The Build confirms each entity's name on the owner's installed version.

How it is bounded:

- **No sample is not loss.** While Cain's container is down nothing is measured, and a gap in
  the records is a gap, never counted as lost rounds or as a disk change. The network rule
  (3.3) judges only a full 10 minute window of samples taken since this start.
- **A planned start**: the network and disk watches raise nothing new for 20 minutes after
  it. An incident that was open before it is carried over from `notice.d` and measured again
  (2.2), not raised again.
- **An unplanned start** (`boot`: a power cut or a crash) gets the same 20 minutes, because
  there is no history yet to judge. It is not counted as an outage by these watches; the
  probe's own `boots` alarm covers repeated ones.
- **Every grace ends within 30 minutes** of the planned work it is for, whatever the records
  say. An install, update or restart record left open (a version change never completed, an
  update entity stuck in progress) never mutes an alarm past those 30 minutes. The absolute
  disk floor (4.4) is never muted at all.
- **A router restart** shows as a short total loss. The network rule needs loss in most
  minutes of a 10 minute window (3.3), so an outage of a few minutes says nothing.
- **Another App's install** pulls a new image and briefly uses more disk. The level rules act
  only on a level held for 30 minutes, and the fast-growth rule needs two passes in a row
  (4.4), longer than an image pull.
- **Backups made for installs** (every Ship install runs with `backup: true`) are not
  automatic backups and do not count toward backup age either way. While one runs, the backup
  watch's repair waits, at most 30 minutes (5.3).
- **A Home Assistant restart**: the backup watch's sensors read unknown for a moment. Unknown
  is never stale; the state machine moves only on known values or a deadline (5.3).

### 2.5 Solved, in writing

A repair that worked is written, not pushed:

- the Cain watches append one line to root's `/data/watch/solved.jsonl`: when, which watch,
  what was done, what it freed or fixed;
- the backup watch sets `input_text.watch_last_solved` in Home Assistant with the same kind of
  line, the pattern pull request 114 uses for `input_text.break_glass_last`.

Cain's morning check-in reads both (the file is relayed by the App, the helper through his
read-only connector) and may put one line in the morning message's "Moving" section ("Backups
had stopped; a new one ran and finished at 3:12"). It never becomes a "Needs you" ask.

The same check-in carries a **status line** for any watch that cannot see what it should,
every morning until it is fixed: the router target off and why (3.2), no ping (7.2), a disk
mount mismatch (4.1). A watch is never silently partial.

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
  adds that one Debian package. Bun cannot send ICMP itself.
- Home Assistant Apps keep Docker's default `NET_RAW` capability, so `ping` should work inside
  the container without any new privilege. That is recorded, not assumed: the one-time test
  (7.2) records whether `ping` runs and, if not, its exact error, and a watch without ping says
  so (2.5) instead of going quiet.

### 3.2 What it measures

**The router**, from one source, in this order:

1. `watch_router`, a Cain option: an address, not a key. Pinned by hand, it wins.
2. Otherwise the host network's default gateway as Home Assistant itself reports it: the
   network info Home Assistant keeps for the host's primary interface (its IPv4 gateway). Cain
   has no Supervisor access and does not get it; he reads that value through his read-only
   connector, at each start and once a day, and writes it to `/data/watch/net/router`. The
   Build confirms on the owner's installed version that the connector shows it. Used only if it
   is a private address.
3. Otherwise no gateway is known and the router target is off. That is never silent: the
   check-in carries a status line saying the router cannot be checked and why (2.5), the
   internet target still runs, and its texts say the router could not be checked instead of
   naming a side.

No hop discovery: Cain's container sits on Home Assistant's internal network, so a TTL trick
from inside it finds Docker's bridge or nothing reliable.

The router also needs a baseline before its loss means anything: it counts only if it
answered at least 95 percent of its rounds over the last clean hour. A router that never
answers pings (some block or rate-limit ICMP) is treated as off for judging, with the same
status line.

**The internet**, three methods, each to two hosts, none needing a service, account or key:

- **Ping**: 1.1.1.1 and 9.9.9.9. A round is lost only when neither answers.
- **DNS**: once a minute, one query for a fixed name sent straight to 1.1.1.1, and on failure
  to 9.9.9.9. A minute fails only when both fail.
- **HTTPS**: once a minute, one HEAD request to `https://one.one.one.one/`, and on failure to
  `https://dns.quad9.net/`. A minute fails only when both fail.

The rhythm: one ping round every 2 seconds per target, with a 1 second wait for each answer.
That is 30 rounds a minute per target, plus two small checks a minute, a few KB a minute in
all.

What it records, per target per minute, in `/data/watch/net/<date>.jsonl`, root's, 0600:

```json
{"t": 1764702000, "target": "internet", "sent": 30, "lost": 1, "rtt_avg_ms": 14.2, "rtt_max_ms": 41.0, "dns": true, "https": true}
```

Kept 14 days, then deleted by the loop itself (about 3 MB in all). The disk cleanup (4.3)
never touches it. Each incident (3.3) also gets one line in `/data/watch/net/events.jsonl`:
target, start, end, worst 10 minute loss, minutes with loss, which methods failed, the
channel, and when the message was sent. That file is what Cain reads if the owner asks "was the
internet bad last night?".

### 3.3 The decision

Each method is judged over a rolling 10 minute window of samples taken since the current start
(2.4):

| Method | Fails in the window when |
|---|---|
| Ping | 10 percent or more of its rounds were lost, and at least 6 of its 10 minutes each lost a round |
| DNS | at least 5 of the 10 minutes failed |
| HTTPS | at least 5 of the 10 minutes failed |

The internet is **down** only when at least two of the three methods fail. One method alone
never decides: pings a provider rate-limits, one resolver's trouble, or one web host's outage
is recorded in `events.jsonl` with the method that failed, and not raised.

The router is **losing** when its pings fail by the ping rule above. It counts as down only
while the internet is also down: a router losing pings while the internet is fine is the router
rate-limiting ICMP or the Pi's own Wi-Fi power save, and is only recorded.

| Router | Internet | Raised |
|---|---|---|
| fine | fine | nothing |
| losing | fine | nothing; recorded |
| fine | down | `net-internet` |
| losing | down | `net-home` |
| off (3.2) | down | `net-internet`, its text saying the router could not be checked |
| off (3.2) | fine | nothing; the status line (2.5) |

An incident **ends** when the internet's last 30 minutes lost under 1 percent of ping rounds
and every DNS and HTTPS check in them passed.

What that does with real cases:

| Case | Ping | DNS and HTTPS | Raised? |
|---|---|---|---|
| A single lost packet | 0.3 percent, 1 minute | pass | No |
| A burst: 20 lost in one minute | 7 percent, 1 minute | pass | No |
| Router or Pi restart, 3 minutes fully down | 30 percent, 3 minutes | 3 minutes failed | No: no method fails |
| Two packets in three lost for an hour (the evening that started this) | 67 percent, 10 minutes | most minutes fail | Yes, within 10 minutes |
| Internet fully down 8 minutes or more | 80 percent or more | 8 minutes or more failed | Yes |
| Provider drops pings, web and DNS fine | any | pass | No: one method, recorded |
| A resolver outage, pings and web fine | pass | DNS fails | No: one method, recorded |
| Router stops answering pings, internet fine | router only | pass | No: recorded |
| Steady 3 percent loss all evening | 3 percent, 10 minutes | pass | No: today's behaviour, held by a fixture (7.1). Open question 4 |

- **One incident.** `net-home` and `net-internet` are two severities of one incident in the
  `net` group; the worst one seen is the one its message names.
- **No self-repair.** Nothing on the Pi can fix the router or the line. A plug that cuts the
  router's power is open question 1.

### 3.4 When it speaks

| Kind | Group | Opens when | Ends when |
|---|---|---|---|
| `net-internet` | `net` | the internet is down and the router is not | 30 clean minutes |
| `net-home` | `net` | the router is down (the internet is down too) | 30 clean minutes |

While the line is down nothing can go out, and Home Assistant runs on the same Pi and line.
So an opening only writes the record; no push is tried. When the incident ends, one message
goes out at the normal level (`back`, 2.3), through its one channel, always, carrying the
story: when it started, how long it lasted, the worst loss, and which side failed. That is the
incident's one message. An incident that ended while the App was down is sent on start (2.2).

## 4. Disk space on the Pi

### 4.1 Where it runs, and which disk it reads

In the probe's 5 minute pass, as root. On Home Assistant OS each App's `/data` is a folder on
the Pi's one data partition, the same partition that holds Home Assistant's database, every
App, the Docker images and the local backups. So `statfs("/data")` from Cain's container should
read the partition that fills. No new access is needed: Cain keeps `hassio_api: false`.

"Should" is checked by identity, not by comparing percentages. The mount's identity is:

- the device (major:minor) and filesystem type of the mount that holds `/data`, from
  `/proc/self/mountinfo`, and its root inside that filesystem (an App data folder);
- the filesystem's total size from `statfs` (`f_blocks` times `f_frsize`) and its id
  (`f_fsid`).

The one-time test (7.2) records that identity and compares it with Home Assistant's own view of
its data disk: Cain reads the total size Home Assistant reports for its data disk through his
read-only connector (the System Monitor disk sensors' used plus free, or the host's disk total,
whichever the owner's version shows; the Build confirms which) and writes it to his folder. The
identity is verified when the device is a block device, the type is the data partition's (ext4
on Home Assistant OS), and the totals agree within 1 percent.

After that, every pass checks the identity against the last verified one. A mismatch, at the
test or later (another device, another size, a change after an OS update), is its own incident,
`disk-mount`:

- The watch keeps the last verified identity. A new one is never adopted by itself, only when
  the next version's one-time test verifies it.
- The disk watch keeps measuring `/data` and keeps its alarms; every text it sends adds
  "measured from the App's own folder, which may not be the main disk".
- `disk-mount` has no step for the owner, so it is not pushed: it is the check-in's status
  line (2.5), every morning, naming what differs, until the identity matches again.

### 4.2 What is measured

Each pass:

- **Space usable by non-root**: `f_bavail` times `f_frsize`, not `f_bfree`. Home Assistant
  and the Apps do not write as the filesystem's reserved user, so the reserve (often 5 percent)
  is not space they have. Percent used is `1 - f_bavail / f_blocks`.
- **Inodes**: free is `f_favail`, used is `1 - f_favail / f_files`. A disk can run out of
  inodes with gigabytes free (many small files, a runaway cache), and writes fail the same way.
- The **rate**: the change in usable bytes between passes, kept for the last hour.

The worse of space and inodes is the level. Kept as one line per hour in
`/data/watch/disk.jsonl` (90 days, under 1 MB), so a slow fill can be read back later.

### 4.3 Self-repair first

When the level is 85 percent or more for 30 minutes, or any rule of 4.4 trips, the App runs
its cleanup once, then measures again.

The cleanup deletes only:

- files whose names match a rotated pattern of a named log: `<log>.<digit>`,
  `<log>.<digit>.gz` or `<log>.gz`, where `<log>` is one of Cain's own logs on a fixed list in
  code (today `session.log` and `review-guard.log`, plus the watch's own logs);
- in a named folder on that list (`/data` for those two logs, `/data/watch` for the watch's);
- last modified more than a day ago.

Anything else is never deleted: no live log, no temporary file, nothing of Cain's own user's
(his transcripts and his work folder stay), nothing of another App's, not the network history
(`/data/watch/net`, expired only by its own loop, 3.2), and no local backup.

How a file is removed: the named folder is opened as a handle with `O_DIRECTORY | O_NOFOLLOW`;
each name is checked with `fstatat(..., AT_SYMLINK_NOFOLLOW)` on that handle to be a regular
file, root's, on the same filesystem; then it is removed with `unlinkat` on the same handle.
No path is resolved twice and no symlink is followed, so a swapped folder or a link cannot
point the delete elsewhere. Bun's `fs` has no `unlinkat`, so this goes through `bun:ffi` to
libc. Whole files only: nothing is copied, truncated or cut.

Also:

- A log Cain writes that has no rotation today gets rotation in the Build that adds this
  watch (rotate at 5 MB, keep two closed copies), so there is something to delete.
- Each run writes one line to `/data/watch/solved.jsonl`: what was deleted and how much it
  freed.
- At most once every 6 hours, so a disk that keeps filling does not turn into a loop of
  cleaning.

What it never touches, and who keeps it in check:

| What | Kept in check by |
|---|---|
| Local backups | Home Assistant's own "keep the newest N" setting (open question 2). Never deleted by a watch: they are the way back |
| Home Assistant's history database | the recorder, which purges itself nightly to its own `purge_keep_days` |
| Old Docker images | the Supervisor, which removes an App's old image after each update |
| System logs | Home Assistant OS's journal, kept under a fixed size |

The usual cause of a full disk on a Pi like this is one of the first two: old local backups,
or the recorder's database grown by a long history or a noisy sensor. Cain's own files are
small. So the cleanup rarely solves a real fill, and the watch's message names those two steps,
backups first (4.4).

If no rule of 4.4 holds after the cleanup, that is the end: solved, in writing (2.5), no push.

### 4.4 When it speaks

| Kind | Rank | Group | Opens when (after the cleanup has run) | Counts as gone when |
|---|---|---|---|---|
| `disk-full` | 1 | `disk` | 90 percent or more for 30 minutes | under 85 percent for 30 minutes |
| `disk-fast` | 2 | `disk` | at the current rate, usable space or inodes reach zero within 2 hours, on two passes in a row | the projection is over 6 hours, or the disk is not filling, on two passes in a row |
| `disk-critical` | 3 | `disk` | 97 percent or more, or under the absolute floor: usable space under 1 GB or free inodes under 50,000; at once, no hold under 95 percent, over 2 GB usable and over 100,000 free inodes, for 30 minutes |

The incident ends when every kind has counted as gone. The gaps between open and gone are the
hysteresis: a disk hovering on a line does not open and close an incident each pass.

- **Cannot be outrun.** The floor speaks on the pass that sees it, whatever the percentage,
  so a small disk or a sudden fill is not hidden by a percentage rule or a hold. Fast growth
  needs only two passes (5 to 10 minutes), which still keeps a one-pass image pull from
  tripping it.
- **What goes out** (2.2): one push when the incident opens. A rise to a higher rank is a new
  push with sound, with its own words ("filling fast", "almost out of space"). A fall sends
  nothing. A disk that stays at 92 percent for a week says nothing more after its first push.
  The end is one passive push.

The text names the step for the usual cause (4.3): delete old local backups in Home
Assistant's backup page first; if backups are few, the history database is the next suspect
(shorten what the recorder keeps). The Build adds that one sentence to the docs too.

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
- `event.backup_automatic_backup`: an event for each automatic backup, in progress, completed
  or failed, with its stage and failure reason;
- an action that starts a full backup to the automatic backup's locations under a name the
  automation gives it (5.4).

The Build confirms each of these on the owner's installed version through Cain's read-only
connector before it writes the YAML: the names, how a failed off-site upload shows, where the
last backup's size can be read, and which action takes a name (`backup.create_automatic` takes
none today). Anything it cannot confirm is named in its report.

### 5.2 The signals

- **Age** of the newest good automatic backup, from the first sensor.
- **Good** means completed with every location, off-Pi ones included.
- **Expected interval**: daily, unless open question 3 says otherwise. Stale when the age is
  over the interval plus 12 hours (36 hours for daily). The 12 hours absorb a backup that runs
  late or a night the Pi was off.
- **Off-site failing**: backups complete on the Pi but their off-site upload fails, and the
  newest good one is stale. This is persistent, not one bad night, and it is its own incident
  (5.5). A new full backup would fail the same way, so it never starts one (5.4).
- **Schedule off**: the next scheduled sensor unknown for 24 hours in a row (timed from the
  state machine's own record, not the sensor's `last_changed`, which a restart resets). Its own
  incident (5.5): a fresh backup does not fix a schedule that is off, so the repair never closes
  it. It ends only when the schedule is on again.
- **Unknown is never stale**: a sensor reading unknown or unavailable, as at Home Assistant's
  start, moves nothing. Deadlines still run.

### 5.3 The state machine

No step of the automation waits for hours. The watch's whole state is one text helper,
`input_text.watch_backup`, a short line such as
`phase=started;at=1764702000;due=1764712800;name=watch-repair-1764702000;repair=1764702000;off=0;sent=on`,
kept by Home Assistant across restarts. Each run reads it and the sensors, decides one
transition, writes the helper, and stops, in seconds.

Triggers: a time pattern every 15 minutes, Home Assistant's start, an automation reload, and
any change of the backup sensors, the event entity or `input_boolean.watch_disk_open`. The time
pattern is what makes deadlines real: a phase past its `due` time advances on the next quarter
hour even if no event ever comes.

| Phase | Means | Deadline (`due`) | Moves to |
|---|---|---|---|
| `ok` | the newest good backup is fresh | the age reaching stale (5.2) | `held` or `blocked` (5.4), or `started` |
| `held` | stale; the manager is busy (an install backup or a restore) | 30 minutes | `started` when free; `blocked` at the deadline, saying so |
| `blocked` | stale; a repair may not start (5.4); the incident is open and has spoken, with why | none: re-checked each run | `ok` when a good backup appears; `started` if the block lifts and a repair is allowed |
| `started` | a repair was started at `at`, named `name` | 3 hours after `at` | `ok` on its success; `failed` on a failed event for it, or at the deadline |
| `failed` | the repair did not work; the incident is open and has spoken | none | `ok` when a good backup appears, from any cause; never starts another backup by itself: the schedule's own next run is the retry |

**A missed or dead job speaks.** A scheduled backup that never runs leaves `ok` at its
deadline. A repair that dies with no event at all leaves `started` at its deadline and becomes
`failed`. Neither needs an event to be noticed.

**Success counts only on the backup the repair named.** The repair gives its backup a name
carrying a marker, `watch-repair-<at>`. Success is a completed backup with that name, with
every location, and the last successful sensor moving past `at`. Any other backup, even one
that started later, does not count as the repair's success; it still moves the watch to `ok`
if it is good, because then the backups are fine.

On Home Assistant's start or an automation reload, the run reads the helper and carries on from
its phase; a deadline that passed while it was down is acted on at once, and an end that
happened while it was down is sent (2.2).

### 5.4 The repair, and its guard

From `ok` past its deadline, the automation starts one repair only when all hold:

1. The backups are stale because none completed, not because off-site uploads fail (5.2).
2. No automatic repair in the last 24 hours (`repair` in the helper): at most one a day.
3. The backup manager is idle; if not, `held` (5.3).
4. The disk watch is not open (`input_boolean.watch_disk_open` off, kept by the "Cain App
   alarms" automation, 2.3).
5. **Headroom**: usable space on the data disk (the System Monitor disk free sensor) is over
   twice the last backup's size plus a fixed reserve of 2 GB. The last backup's size is read
   from Home Assistant's own backup list (the Build confirms where on the owner's version).
6. An earlier backup exists, so there is a size to judge by. No earlier backup, or a size that
   cannot be read: no automatic repair.

If 1 fails, no repair starts and the off-site incident speaks instead (5.5). If any of 2, 4, 5
or 6 fails, the phase is `blocked`: the incident opens and speaks at once, saying why ("the disk
is too full to start one", "no earlier backup to size it by", "one was already tried today").
A blocked repair is never a silent stop.

At most one repair per incident, and at most one a day overall.

### 5.5 When it speaks

| Kind | Tag | Opens when | Ends when |
|---|---|---|---|
| `backup-failed` | `watch_backup` | phase `failed` | a good backup appears |
| `backup-blocked` | `watch_backup` | phase `blocked`, or `held` past its deadline | a good backup appears |
| `backup-offsite` | `watch_backup_offsite` | off-site failing (5.2) | a good backup appears |
| `backup-off` | `watch_backup_off` | the schedule off for 24 hours | the schedule is on again |

`backup-failed` and `backup-blocked` are two forms of one incident: one push when it opens; a
move from `blocked` to a failed repair is a rise, a new push with sound under its own tag
(2.2). Pushes use the same notify service and levels as section 2.3, once per incident and
severity across Home Assistant restarts (the helper's `sent` holds what went), and the end is
one passive push. When the schedule is off, `backup-off` carries the age too and the age
incidents are not pushed on their own: the schedule being off is the cause, and the owner gets
one message.

## 6. The table

| Watch | Signal | Threshold | Self-repair | Message (title, then text) | How often it may speak |
|---|---|---|---|---|---|
| Home network | pings from the Pi to the router (its gateway from Home Assistant, or pinned), every 2 seconds | the router losing 10 percent or more over 10 minutes, with loss in at least 6 of them, while the internet is down too | none on the Pi (open question 1) | On recovery: "Home network was down". "From 8:12 for 47 minutes the Pi lost up to 68 percent of its packets to your router and could not reach the internet. It is back now. If it happens again, restarting the router usually helps." | one message per incident, on recovery, always |
| Internet | ping, DNS and HTTPS, each to two hosts | at least two of the three methods failing over 10 minutes (3.3); router fine | none on the Pi | On recovery: "Internet was down". "From 8:12 for 47 minutes the Pi could not reach the internet: up to 68 percent of packets lost past your router, and web checks failing. Your home network was fine. It is back now. If it happens again, restart the modem, then call your provider." | as above; one incident with the home network, so they never stack |
| Disk | usable space (`f_bavail`) and inodes on the Pi's data partition, identity checked | 85 percent for 30 minutes starts the cleanup; 90 percent for 30 minutes after it speaks; full within 2 hours on two passes speaks; 97 percent, under 1 GB or under 50,000 free inodes speaks at once | rotated copies of Cain's own named logs, over a day old (4.3) | "Pi disk nearly full". "The Pi's disk is 92 percent full, 2.1 GB free. The App deleted 0.4 GB of its own old logs; the rest is outside its reach. Old local backups are the usual cause: delete the ones you don't need in Home Assistant's backup page. If there are only a few, Home Assistant's history is the next suspect." Fast: "Pi disk filling fast", "at this rate it is full by 10:40", then the same steps. Critical: "Pi disk almost out of space", starting "Home Assistant will stop saving history soon." | one push when it opens, one per rise in severity, a quiet end; never daily |
| Backup | age of the newest good automatic backup (off-site upload included); the schedule | over the expected interval plus 12 hours (36 hours for daily); off-site failing; the schedule off for 24 hours | one named backup, at most one a day, only with the manager idle, the disk watch closed and headroom for it (5.4) | Failed: "Backups have stopped". "The newest good backup is 2 days old; one is expected daily. A new backup was started at 3:00 and did not finish. The backup page in Home Assistant shows why." Blocked: "...A new backup was not started: the disk is too full." (or the other reason of 5.4). Off-site: "Backups are not reaching their off-site copy". "Backups finish on the Pi but the upload fails. The newest backup kept off the Pi is 2 days old. The backup page in Home Assistant shows the error." Schedule off: "Automatic backups are switched off. The newest is 3 days old. Turn the schedule back on in Home Assistant's backup page." | one push when it opens, one for a rise to a failed repair, a quiet end; the repair is not repeated while it is open |

The numbers in the texts are filled from the reading. The words follow the house style: no em
dashes, plain, what happened and the one step that is the owner's. Each text names a step of
the owner's only because the system has already done all it can (2.3, point 4). Ends that are
passive pushes say only "Ended at 9:01" with the duration, and are not listed as messages.

## 7. Proof

Two layers for each watch: CI shows the logic, and a one-time test on the device shows the
real route. The build session cannot reach the Pi, so the device part is shipped code or YAML
that runs once by itself and leaves evidence Cain reads. The owner runs nothing.

### 7.1 In CI

**Network and disk** (`cain/tests`, the `bun` check). Each test drives the real code with a
fake clock, fixture files and a fake webhook server standing in for Home Assistant, as
`cain/tests/notice.test.ts` and `probe.test.ts` already do.

- Fixtures: captured `ping` output for all answered, one lost, a 67 percent loss, a steady 3
  percent loss, no route, and "Operation not permitted" (no `NET_RAW`); DNS and HTTPS results
  as pass or fail per minute; `statfs` readings as numbers, including `f_bfree` above
  `f_bavail`, inodes near full and a small disk under 1 GB free at a low percentage;
  `mountinfo` text for a matching and a mismatching mount; a temporary folder tree with live
  logs, rotated copies older and newer than a day, a file that matches no pattern, a symlink
  named like a rotated log, a named folder swapped for a symlink, and a file of Cain's own
  user; probe records for each start kind (`update`, `asked`, a self-restart, `boot`); Home
  Assistant update and uptime readings for a Core, a Supervisor and an OS update, and one left
  in progress.
- Network asserts: each row of the tables in 3.3; each method alone failing recorded, not
  raised, and any two raising; the 67 percent hour raised by minute 10; the steady 3 percent
  evening not raised (today's behaviour, open question 4); router off giving the status line
  and a text that names no side; nothing posted while the incident is open; one `back` post at
  recovery with start, duration, worst loss and side; an incident open across a simulated
  restart that cleared while down sent on start, once; none after a simulated day
  (`NOTICE_DAY_S` short); no Discord send while the webhook takes posts; one Discord send after
  30 minutes without, and then no Home Assistant post for that incident when the webhook
  returns.
- Planned work asserts: nothing raised in the 20 minutes after each start kind and each Home
  Assistant update; a gap never counted as loss; the update left in progress muting nothing
  past 30 minutes.
- Disk asserts: levels from `f_bavail`, not `f_bfree`, and from inodes; the floor raising at
  once at a low percentage; the cleanup at 85 percent held 30 minutes and not before; it
  deletes only rotated copies over a day old in named folders, and leaves the live log, the
  newer copy, the unmatched file, the symlink, the swapped folder's target and Cain's own
  user's files alone; at most once in 6 hours; `disk-full` after the cleanup at 90 percent;
  `disk-fast` on two passes and not on one, and not gone until two passes over 6 hours; a rise
  to `disk-critical` posted as a `rise` with its own tag; a fall posting nothing; a mount
  mismatch opening `disk-mount`, keeping the verified identity, still alarming with the added
  words, and giving the check-in line.
- Texts: `stays-on.test.ts` lists the watch kinds as named exceptions with the exact step each
  may name; every other alarm still names none. No text has an em dash.

**Backup** (the `pytest` check). The YAML lives in one file the docs include, so it can be
tested.

- Structure, with PyYAML (already in `.github/ci/requirements.txt`): its only notify target is
  `notify.mobile_app_<the owner's phone>`; it never calls `persistent_notification`; it has no
  `delay` or `wait_for_trigger` longer than a minute; it has the 15 minute time pattern and the
  reload trigger; it starts a backup only from `ok` past its deadline and only behind the
  guards of 5.4; its tags and texts match the table.
- Behaviour, against Home Assistant's real template and automation engine: a pinned
  `homeassistant` and `pytest-homeassistant-custom-component` in a CI-only requirements file,
  the automation loaded into a test instance, states set through its state machine with a
  frozen clock, and the backup action and notify service replaced by recorders. Cases: backup
  20 hours old, 40 hours old, sensor unknown at start; schedule off for 23 and 25 hours; each
  phase reaching its deadline with no event at all; manager busy past 30 minutes; disk watch
  open; too little headroom; no earlier backup; a second repair inside 24 hours; an off-site
  failure; the named backup succeeding; another backup that started later and was not named;
  a restart and a reload in each phase. Each asserts the helper's next phase, whether a backup
  was started, and whether a push went.
- The limit, if that is too heavy: the Home Assistant package is large and its pinned version
  may not match the owner's. If the Build finds it cannot run in CI within the job's time, it
  falls back to rendering the templates with Jinja2 and a small stand-in for `now`, `states`
  and `as_datetime`, and says plainly in the pull request and in `cain/DOCS.md` that the
  templates were not run by Home Assistant's own engine in CI. The one-time test (7.2) is then
  the first run on the real engine, and it records that run.

### 7.2 On the device, once, run by the system

**Network and disk.** The Cain version that adds them carries a one-time self-test, keyed to
that version in root's `/data` (as `probe/main.ts install` keys its records), so it runs once
and never again. After the 20 minute start grace it records, in
`/data/watch/selftest.json`:

1. **Ping capability**: whether `ping` ran to the router and to each host, or its exact error.
   Without it the network watch reports itself not running (2.5).
2. **The router source**: pinned, from Home Assistant's network info, or off, with the address.
3. **The first real DNS and HTTPS results.**
4. **The disk mount identity** (4.1): device, type, root, total, `f_fsid`, and Home Assistant's
   total beside it, verified or not.

Then it proves the decision and the route:

5. **DNS and HTTPS change a decision.** It feeds the real judging code a test window where only
   ping fails, and records "not down". It then runs the real DNS and HTTPS check code against
   addresses that cannot answer (the documentation range, 192.0.2.1), adds those real failures
   to the same window, and records that the decision changed to "down". Nothing is raised by
   this step.
6. It raises `net-internet` from that test window through the real `notice.sh tell`, titled
   "Test: nothing is wrong", and sends its `back` message 5 minutes later.
7. It writes a rotated test log over a day old in a test folder on the fixed list and runs the
   real cleanup on it with a test reading of 91 percent, then raises `disk-full` the same way,
   its text naming what the cleanup deleted, and ends it 5 minutes later.
8. It runs `notice.sh probe`, so Cain's readback of `input_datetime.cain_alarms_checked` and
   `input_text.cain_alarm_sent` shows Home Assistant took the posts and the notify calls
   returned.
9. It records the times of each step. Cain puts one line in his next report: the test pushes
   were sent at these times, what was recorded, and any capability missing.

If the stop-signals self-test ships in the same release, both run in one batch, so the owner
sees one short run of test pushes, not two.

**Backup.** The automation's first run is recorded by its own state machine: when
`input_text.watch_backup` is empty it is the first run, and it writes its first phase with the
time. A test branch then runs once, while `input_boolean.watch_backup_tested` is off: it moves
the state machine through the real repair (one real named backup, harmless: one more backup),
behind the same guards and headroom, across as many trigger runs as it takes, with no long
wait. With no earlier backup it does not start one and records why. When the named backup's
completed event arrives it sends one push, "Test: the backup watch reaches you. Nothing is
wrong. A backup was started to check the repair step and finished at 3:12" (or "did not
finish", which is then a real finding), and turns the helper on.

**The backup automation resumes after a reload.** The owner's one paste of the YAML ends with
Home Assistant reloading its automations; later Home Assistant restarts do the same. On each
reload or start the automation writes `resumed=<time>;phase=<phase>` into the helper, and its
next 15 minute run shows the phase carried on. Cain reads the helpers and the backup sensors
through his connector and reports the first run's time, the test's result, and the first
resume after a reload. The Build confirms the automation sees its own reload on the owner's
version.

**What cannot be proven: that a push reached the phone.** No phone push has a delivery
receipt, so no test here can show one arrived or was seen. The furthest the system sees is that
the notify call returned (2.2). That rests on the owner's word, the same accepted limit as the
Keeper's phone test, pull request 114's section 6 and the stop-signals design's section 7.2.
Nothing is repeated: the first real event is the next proof. Open question 5 asks whether to
send the test pushes at all.

## 8. Order of work

1. **Network** (3): `iputils-ping` in the image, `opt/netwatch.ts`, the decision in the probe
   pass, the `net` group, the incident record and the `notice.sh` changes of 2.3, the planned
   work reading of 2.4, and the "Cain App alarms" additions of 2.3. A Cain minor. Largest
   gain: it is the case that happened.
2. **Disk** (4): the reading, the identity check, log rotation where missing, the cleanup, the
   `disk` group. A Cain patch on top of 1.
3. **Backup** (5): the YAML file, its pytest tests, its section in `cain/DOCS.md`. A Cain
   patch (documentation only). The owner pastes it once.
4. The device self-test (7.2) ships with whichever of 1 and 2 lands last.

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
