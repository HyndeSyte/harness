# Cheap watches: network, disk and backups

Status: design only, revised after its round 1 review. Nothing here is built. Each watch in
section 8 would be its own Build later, on the owner's go.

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
  delivery rules (its sections 2.2 and 2.3) where they agree with section 2 here, and does not
  repeat them.
- Uptime targets, error budgets and fault drills. A later second half.
- Any App code, version, workflow, setting or service. This change is the document only.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 0. Changes adopted in round 1

Seven design changes came out of the first review. Each is in the design itself, not only in
this list.

| # | Change | Where it is now |
|---|---|---|
| 1 | Delivery truth: a webhook that took a post has not delivered it. Incident state (open, sent, cleared) is kept per kind across restarts. Internet loss alerts count as delivered on recovery, when the back message carries the story. One channel per incident, chosen once, so no double send when the webhook returns after a Discord fallback. | 2.2, 2.3 points 1 and 2, 3.4 |
| 2 | One message per incident when he must act: a change of severity updates the same tagged push, it is not a new incident. A network back message goes out only when the first push was not confirmed delivered. | 2.2, 3.4, 4.4, 5.5, the table in 6 |
| 3 | Router target: no TTL-2 discovery. The router is the host network's default gateway from Home Assistant's own network info, or a pinned option, else that target is off. The router counts as down only while the internet target is also losing. One DNS and one HTTPS check join the internet target. | 3.2, 3.3 |
| 4 | Disk measurement: space usable by non-root (`f_bavail`) and inodes; the mount's identity is checked, not a percentage match, and a mismatch is reported, never a silent switch off. A fast-growth rule (full within 2 hours at the current rate) speaks without the 30 minute hold. | 4.1, 4.2, 4.4 |
| 5 | Safe cleanup: only closed, rotated logs and temporary files, each deleted whole, never a copy or a cut of a live file. The 14 day network history is kept. Backups and the recorder are named as the usual cause, and the message names that step. | 4.3, 4.4, the table in 6 |
| 6 | Backup repair: a schedule that is off is its own message. No multi-hour waits inside an automation: a state machine kept in a text helper, driven by triggers. No backup is started while the disk watch is open or free space is under the backup's expected size. Success only for a backup that started after the attempt. Off-site upload failures count as not good. Templates are tested against Home Assistant's real template engine, or the limit is stated. | 5.2 to 5.5, 7.1 |
| 7 | Proof and grace: a planned restart is recognised from the App's own install and planned-restart records, not only a 20 minute timer. The one-time test on the device, run by the system, records ping capability, the backup automation's first run and the disk mount's identity. | 2.4, 7.2 |

## 1. Rules this design keeps

These bind the design. They are not open questions.

- His iPhone only. Nothing goes to anyone else.
- No persistent Home Assistant notification. Pushes go through `notify.mobile_app_<his
  phone>` only, the way the "Cain App alarms" automation does today (`cain/DOCS.md`, "If Cain
  stops").
- No alarm for an install or a planned restart (section 2.4).
- No new paid service, account or key. Where one might help, it is an open question (section
  9) with what it gives and what it costs.
- No drill or test he runs. Every test is run by the system: CI, and once on the device
  (section 7).
- Reuse what exists before anything new: Cain's probe, `notice.sh`, Home Assistant's own
  sensors and actions.
- One message per incident. No repeats while the same incident is open, and a change of
  severity updates that one message rather than sending another (section 2.2).
- A problem the system repaired by itself is not pushed. It is reported solved in writing
  (section 2.5), where Cain can mention it, and nowhere near his lock screen.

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

### 2.2 Incidents, and what counts as delivered

A webhook that took a post has not delivered anything. Home Assistant may take the post and
then fail to reach Apple's push service, and even a push Apple took gives no receipt from the
phone. So the watch kinds keep an incident record and name each step for what it is.

**The record.** One incident per group at a time, kept in that group's `notice.d` file beside
the fields `notice.sh` keeps today, root's, 0600, so it survives an App restart or a Pi
reboot:

| Field | Meaning |
|---|---|
| `incident` | an id, `<group>-<epoch seconds of opening>`, kept for the incident's whole life |
| `state` | `open` (raised, nothing taken yet), `sent` (a channel took it), `cleared` (ended) |
| `channel` | `ha` or `discord`, chosen once (2.3 point 2); empty until chosen |
| `taken` | when the channel took the post (HTTP 2xx from the webhook, or from Discord) |
| `confirmed` | `yes`, `no` or `pending` (below) |
| `worst` | the highest rank and the worst reading the incident reached, for its last text |
| `opened`, `ended` | times |

**Confirmed delivered**, in this design, means the furthest step the system can see:

1. Home Assistant ran the notify action for this incident without an error. The "Cain App
   alarms" automation records that: after its `notify` step it sets
   `input_text.cain_alarm_sent` to `<incident> <epoch seconds>`. A notify step that fails
   stops the automation, so the helper is set only for a call that went through. Cain reads
   the helper through his read-only connector, as he reads `cain_alarms_checked` today, and
   writes it to his folder; `notice.sh tick` reads that file and sets `confirmed`.
2. For a network incident, also: the Pi's HTTPS check (3.2) passed in the same minute as that
   notify call. Otherwise Home Assistant's call may have gone nowhere.

Nothing past that can be seen: iOS gives no delivery receipt. That limit is stated in the
docs, not hidden.

**Internet loss is delivered on recovery.** While the internet is losing, Home Assistant
may not reach Apple, and Cain's session, which needs the internet to run at all, cannot read
the helper back. So a network incident is counted delivered only when its back message (3.4)
has gone out after the internet returned, or when its first push was confirmed under both
points above. The back message carries the whole story (when it started, how long, how bad),
so a lost first push loses nothing. The docs for the owner say this in one sentence.

**One message per incident.** The first push of an incident is the one that may sound
(time-sensitive). After that:

- A change of severity inside the incident (`disk-full` to `disk-fast` or `disk-critical`,
  `net-internet` to `net-home`) keeps the incident id and sends an update under the same tag,
  sent passive (`interruption-level: passive`: no sound, no banner, the item's text changes in
  place). It is not a new incident and is not counted as one.
- The end of an incident is a passive update under the same tag ("ended at 9:01"), so the
  phone does not keep a stale alarm, with one exception: a network incident whose first push
  was not confirmed ends with one summary push instead, at the normal level, which is then the
  incident's one message (3.4).
- A new incident in a group opens only after the last one cleared.

### 2.3 What the watch kinds change in `notice.sh`

Four small changes, all inside `notice.sh`, for the watch kinds only:

1. **No daily repeat, and incidents kept.** `notice.sh` sends a standing alarm to Home
   Assistant again every day (`DAY`). The watch kinds use the existing no-repeat case that
   `self-off` has today (`[ "$kind" != self-off ] || [ "$sent" = 0 ]`): sent once per
   incident. The stop-signals design makes the same change for its usage kinds; whichever lands
   first turns the case into a named list, and the other adds to it. The incident fields of 2.2
   are written with each step, so a restart in the middle of an incident neither sends it again
   nor forgets it.
2. **One channel per incident, chosen once.** Discord also reaches his iPhone, so an alarm
   sent both ways would arrive twice. A watch incident goes to Home Assistant when
   `notice_hook` is set and the webhook takes the post within 30 minutes of the incident
   opening; the channel is then `ha` for its whole life. If no hook is set, or the webhook has
   not taken it after 30 minutes, the channel becomes `discord` for its whole life, so a watch
   is never silent. A webhook that comes back later gets nothing about that incident: its
   updates and its end go to Discord too. Only the next incident chooses again.
3. **Updates are passive.** The watch kinds pass a level with each post (`on`, `update`,
   `end`, `summary`); the automation maps it to `interruption-level` (below). A rank change
   inside an incident posts `update`, not a fresh alarm.
4. **A step of his is allowed.** Every alarm text today names the cause and the App's own
   step, never a step of his; `cain/tests/stays-on.test.ts` holds that, with one exception
   (`self-off`, the Watchdog switch). A watch speaks only when the system cannot repair the
   problem, so its text must say what he does. The watch kinds join `self-off` as named
   exceptions in that test, each with the exact step it may name, and every other kind stays
   held to the rule.

The "Cain App alarms" automation needs three small additions, in the YAML the owner pasted
from `cain/DOCS.md` (the Build updates that section; he pastes it again once): set
`input_text.cain_alarm_sent` after the notify step (2.2), map the posted level to
`interruption-level` (`on`: time-sensitive, `summary`: active, `update` and `end`: passive),
and keep `input_boolean.watch_disk_open` on while the `disk` group is raised, for the backup
watch's guard (5.4). Existing groups post no level and behave as today.

### 2.4 Installs and restarts

The watches recognise a planned start from records the App already keeps, not only a timer.
The probe classes every start of Cain's container in `/data/probe` (`probe/core.ts`,
`bootKind`): `update` (a start within its window after a version change, from `install.json`),
`asked` (a stop the Supervisor asked for: an install, a restart from the App's page, a Home
Assistant restart), or `boot`; and the App's own restarts are kept in `self-restarts` with
their cause.

- **No sample is not loss.** While Cain's container is down nothing is measured, and a gap in
  the records is a gap, never counted as lost rounds or as a disk change. The network rule
  (3.3) judges only a full 10 minute window of samples taken since this start.
- **A planned start** (`update`, `asked`, or a self-restart on record): the network and disk
  watches raise nothing for 20 minutes after it, and an incident that was open before it is
  carried over from `notice.d`, not raised again.
- **An unplanned start** (`boot`: a power cut or a crash) gets the same 20 minutes, because
  there is no history yet to judge. It is not counted as an outage by these watches; the
  probe's own `boots` alarm covers repeated ones.
- **A router restart** shows as a short total loss. The network rule needs loss in most
  minutes of a 10 minute window (3.3), so an outage of a few minutes says nothing.
- **Another App's install** pulls a new image and briefly uses more disk. The level rules act
  only on a level held for 30 minutes, and the fast-growth rule needs its rate on three passes
  in a row (4.4), longer than an image pull.
- **Backups made for installs** (every Ship install runs with `backup: true`) are not
  automatic backups and do not count toward backup age either way. While one runs, the backup
  watch's state machine waits (5.3).
- **A Home Assistant restart**: the backup watch's sensors read unknown for a moment. Unknown
  is never stale; the state machine moves only on known values (5.3).

### 2.5 Solved, in writing

A repair that worked is written, not pushed:

- the Cain watches append one line to root's `/data/watch/solved.jsonl`: when, which watch,
  what was done, what it freed or fixed;
- the backup watch sets `input_text.watch_last_solved` in Home Assistant with the same kind of
  line, the pattern pull request 114 uses for `input_text.break_glass_last`.

Cain's morning check-in reads both (the file is relayed by the App, the helper through his
read-only connector) and may put one line in the morning message's "Moving" section ("Backups
had stopped; a new one ran and finished at 3:12"). It never becomes a "Needs you" ask. The
same check-in carries any watch that cannot see what it should (a disk mount mismatch, 4.1;
no ping, 7.2) as one line until it is fixed.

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
3. Otherwise the router target is off. The internet target still runs, its texts do not claim
   which side failed, and the check-in line (2.5) says the router target is off and why.

No hop discovery: Cain's container sits on Home Assistant's internal network, so a TTL trick
from inside it finds Docker's bridge or nothing reliable.

The router also needs a baseline before its loss means anything: it counts only if it
answered at least 95 percent of its rounds over the last clean hour. A router that never
answers pings (some block or rate-limit ICMP) is treated as off for judging, and recorded.

**The internet**, three kinds of check, none needing a service, account or key:

- ICMP: two public anycast resolvers, 1.1.1.1 and 9.9.9.9. A round counts as lost only when
  neither answers, so one provider's trouble is not counted as the house's.
- DNS: once a minute, one query for a fixed name sent straight to 1.1.1.1, and on failure to
  9.9.9.9. Failed only when both fail.
- HTTPS: once a minute, one HEAD request to `https://one.one.one.one/`, and on failure to
  `https://dns.quad9.net/`. Failed only when both fail. This is also the check that marks a
  push as confirmed for a network incident (2.2).

The rhythm: one ICMP round every 2 seconds per target, with a 1 second wait for each answer.
That is 30 rounds a minute per target, plus two small checks a minute, a few KB a minute in
all.

What it records, per target per minute, in `/data/watch/net/<date>.jsonl`, root's, 0600:

```json
{"t": 1764702000, "target": "internet", "sent": 30, "lost": 1, "rtt_avg_ms": 14.2, "rtt_max_ms": 41.0, "dns": true, "https": true}
```

Kept 14 days, then deleted by the loop itself (about 3 MB in all). This history is kept: the
disk cleanup (4.3) never touches it. Each incident (3.3) also gets one line in
`/data/watch/net/events.jsonl`: target, start, end, worst 10 minute loss, minutes with loss,
which checks failed, the channel, and whether the first push was confirmed. That file is what
Cain reads if the owner asks "was the internet bad last night?".

### 3.3 The threshold

Each target's loss is judged over a rolling 10 minute window of samples taken since the
current start (2.4).

A target is **losing** when its window lost 10 percent or more of its ICMP rounds, and at
least 6 of its 10 minutes each lost at least one round.

The internet is **bad** when either:

- it is losing by ICMP, and at least 3 of the window's minutes also failed DNS or HTTPS; or
- DNS or HTTPS failed in at least 6 of the window's 10 minutes, whatever ICMP did.

ICMP loss with every DNS and HTTPS check passing is a provider rate-limiting pings: recorded
in `events.jsonl` as ICMP only, not raised. A DNS or HTTPS outage while pings still pass is
raised. So ICMP rate limits neither raise nor hide an alarm.

The router is **down** only while the internet is also bad. A router losing pings while the
internet checks pass is the router rate-limiting ICMP or the Pi's own Wi-Fi power save, and
it is only recorded. A router that answers while the internet is bad means the problem is
past it.

| Router | Internet | Raised |
|---|---|---|
| fine or off | fine | nothing |
| losing | fine | nothing; recorded |
| fine | bad | `net-internet` |
| losing | bad | `net-home` |
| off (3.2) | bad | `net-internet`, its text not naming a side |

An incident **ends** when the internet's last 30 minutes lost under 1 percent of ICMP rounds
and every DNS and HTTPS check in them passed.

What that does with real cases:

| Case | Loss in the window | Minutes with loss | Raised? |
|---|---|---|---|
| A single lost packet | 0.3 percent | 1 | No |
| A burst: 20 lost in one minute | 7 percent | 1 | No |
| Router or Pi restart, 3 minutes fully down | 30 percent | 3 | No |
| Two packets in three lost for an hour (the evening that started this) | 67 percent | 10 | Yes, within 10 minutes |
| Internet fully down 8 minutes or more | 80 percent or more | 8 or more | Yes |
| Provider drops pings, web and DNS fine | any | any | No: ICMP only, recorded |
| Router stops answering pings, internet fine | router only | any | No: recorded |
| Steady 3 percent loss all evening | 3 percent | 10 | No: the line is poor, not down. Open question 4 |

- **One incident.** `net-home` and `net-internet` are two severities of one incident in the
  `net` group: a router judged down partway through updates the same push (2.2), and so does
  the reverse.
- **No self-repair.** Nothing on the Pi can fix the router or the line. A plug that cuts the
  router's power is open question 1.

### 3.4 When it speaks

| Kind | Group | Raised when | Ends when |
|---|---|---|---|
| `net-internet` | `net` | the internet is bad and the router is not down | 30 clean minutes |
| `net-home` | `net` | the router is down (the internet is bad too) | 30 clean minutes |

The first push goes when the incident opens, through its one channel (2.3 point 2). It may be
lost: Home Assistant runs on the same Pi and line.

- **First push confirmed** (2.2: Home Assistant ran the notify call, and the Pi's HTTPS check
  passed that minute): that push was the incident's one message. At the end it gets a passive
  update under the same tag ("Ended at 9:01. It lasted 47 minutes, worst 68 percent lost.").
- **First push not confirmed** (the usual case for a full loss): at the end one summary push
  goes out at the normal level, under the same tag, telling the whole story. It is sent only
  once the internet is back, so it is the push that arrives, and it is the incident's delivery
  (2.2).

Either way the phone holds one item per incident, and the incident is not counted delivered
until one of these two happened.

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
identity matches when the device is a block device, the type is the data partition's (ext4 on
Home Assistant OS), and the totals agree within 1 percent.

After that, every pass checks the identity against the recorded one. A mismatch, at the test
or later (another device, another size, a change after an OS update), is never a silent switch
off: the watch keeps measuring and keeps its alarms, every text it sends adds "measured from
the App's own folder, which may not be the main disk", and the check-in carries one line naming
what differs (2.5) until a new identity is recorded by the next version's one-time test.

### 4.2 What is measured

Each pass:

- **Space usable by non-root**: `f_bavail` times `f_frsize`, not `f_bfree`. Home Assistant
  and the Apps do not write as the filesystem's reserved user, so the reserve (often 5 percent)
  is not space they have. Percent used is `1 - f_bavail / f_blocks`.
- **Inodes**: `1 - f_favail / f_files`. A disk can run out of inodes with gigabytes free
  (many small files, a runaway cache), and writes fail the same way.
- The **rate**: the change in usable bytes between passes, kept for the last hour.

The worse of space and inodes is the level. Kept as one line per hour in
`/data/watch/disk.jsonl` (90 days, under 1 MB), so a slow fill can be read back later.

### 4.3 Self-repair first

When the level is 85 percent or more for 30 minutes, or the fast-growth rule (4.4) trips, the
App cleans only what it owns and knows to be safe, then measures again.

What it may delete, each file whole:

| What | Where | Safe because |
|---|---|---|
| Closed, rotated logs | rotated copies of the logs under `/data` that Cain writes (the gate report, the review guard log, the probe's passes, the watch's own logs): files whose names carry the rotation suffix (`.1`, `.2.gz` and so on), never the live file | the writer has already moved past them; the live log and its newest rotated copy stay |
| Temporary files | `/tmp` inside Cain's container, and `/data/work/from-app`, each file over 7 days old | the App made them; each is used once |

Rules for the cleanup:

- Delete whole files only. No copying a live file, no truncating, no cutting a log to its
  newest part: a file a process holds open is never touched. Before each delete the watch
  checks that no process has it open (every `/proc/<pid>/fd` link in the container), that its
  modification time is at least 10 minutes old, and that it is root's own, not a symlink, and on
  the same filesystem.
- Only paths on a fixed list in code. Nothing outside the list, nothing of Cain's own user's
  (his transcripts and his work folder stay), nothing of another App's.
- Not the network history: `/data/watch/net` keeps its 14 days, expired only by the network
  loop's own retention (3.2).
- A log Cain writes that has no rotation today gets rotation in the Build that adds this
  watch (rotate at 5 MB, keep two closed copies), so there is something closed to delete.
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

If the level is back under 85 percent after the cleanup, and the fast-growth rule no longer
trips, that is the end: solved, in writing (2.5), no push.

### 4.4 When it speaks

| Kind | Rank | Group | Raised when | Ends when |
|---|---|---|---|---|
| `disk-full` | 1 | `disk` | 90 percent or more for 30 minutes, after the cleanup has run | under 85 percent for 30 minutes, and no fast growth |
| `disk-fast` | 2 | `disk` | at the current rate, usable space (or inodes) reaches zero within 2 hours, on three passes in a row (15 minutes), after the cleanup has run; no 30 minute hold | as above |
| `disk-critical` | 3 | `disk` | 97 percent or more, at once (no 30 minute hold; the cleanup runs first anyway) | as above |

The fast-growth rule exists because a hold of 30 minutes is too long for a disk filling in
two hours: a backup to the local disk with too little room, or a log gone wild. Three passes in
a row keep an image pull (a minute or two) from tripping it.

They are severities of one incident, ranked in `notice.sh`'s `rank`. The first push sounds; a
later, worse severity updates the same tagged push in place (2.2), with its words ("filling
fast", "almost out of space"). A disk that stays at 92 percent for a week says nothing more
after its first push. The end is a passive update under the same tag.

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
- the action `backup.create_automatic`: start a backup with the automatic backup settings,
  including its off-Pi locations.

These exist in current Home Assistant releases. The Build confirms each name, and how a failed
off-site upload shows on them, on the owner's installed version through Cain's read-only
connector, before it writes the YAML. Anything it cannot confirm is named in its report.

### 5.2 The signals

- **Age** of the newest good automatic backup, from the first sensor.
- **Good** means completed with every location, off-Pi ones included. A backup that finished
  locally but failed to upload to an off-site location is not good: it is a failed attempt for
  this watch, even if Home Assistant shows a local copy. If the owner's version counts such a
  backup as successful on the first sensor, the watch reads the event entity's failure details
  instead, and the Build says which it uses.
- **Expected interval**: daily, unless open question 3 says otherwise. Stale when the age is
  over the interval plus 12 hours (36 hours for daily). The 12 hours absorb a backup that runs
  late or a night the Pi was off.
- **Schedule off**: the next scheduled sensor unknown for 24 hours in a row (timed from the
  state machine's own record, not the sensor's `last_changed`, which a restart resets). This is
  its own incident with its own message (5.5): a fresh backup does not fix a schedule that is
  off, so the repair never closes it. It ends only when the schedule is on again.
- **Unknown is never stale**: a sensor reading unknown or unavailable, as at Home Assistant's
  start, moves nothing.

### 5.3 The state machine

No step of the automation waits for hours. The watch's whole state is one text helper,
`input_text.watch_backup`, a short line such as
`phase=started;at=1764702000;run=1764702060;off=0;sent=0;offsent=0`, kept by Home Assistant
across restarts. Each run of the automation reads it and the sensors, decides one transition,
writes the helper, and stops, in seconds.

Triggers: every hour (at 7 minutes past), Home Assistant's start, and any change of the
manager state sensor, the event entity, the last successful sensor, the next scheduled sensor,
or `input_boolean.watch_disk_open`.

| Phase | Means | Moves to |
|---|---|---|
| `ok` | the newest good backup is fresh | `waiting` when stale |
| `waiting` | stale; held back by a busy manager or by the disk guard (5.4) | `started` when free to start; `failed` if still held after 6 hours |
| `started` | `backup.create_automatic` called at `at`; `run` is set when an in-progress event for a backup that began after `at` is seen | `ok` on success (below); `failed` on a failed event for that run, or 3 hours after `at` with no success |
| `failed` | the repair did not work; the incident is open and pushed once | `ok` when a good backup appears, from any cause; never starts another backup by itself: the schedule's own next run is the retry |

`off` in the helper holds when the schedule was first seen off (0 when on), and `sent` and
`offsent` whether each incident's push went, so both incidents (5.5) survive restarts in the
one line, with no second helper.

**Success** is only a completed event, with no failed location, for a backup whose start (its
in-progress event, `run`) came after the attempt (`at`), together with the last successful
sensor moving past `at`. A backup that started before the attempt and finished after it does
not count, nor does a sensor that moved for another reason.

### 5.4 The repair, and its guard

When the phase is `waiting`, the automation starts one backup only when all hold:

- the backup manager is idle (no install backup or restore running);
- the disk watch is not open (`input_boolean.watch_disk_open` off, kept by the "Cain App
  alarms" automation, 2.3);
- free space on the data disk (the System Monitor disk free sensor) is over the backup's
  expected size: `input_number.watch_backup_expected_mb` times 1.5. That helper is set by the
  one-time test (7.2) from the size of the backup it starts, and refreshed by Home Assistant's
  own backup size when the owner's version exposes one (the Build confirms which). If the helper
  is unset, no backup is started and the message says why.

A backup held back by the guard is not a silent stop: after 6 hours in `waiting` the incident
opens, and its text says what held it ("the disk is too full to start one").

At most one backup is started per incident.

### 5.5 When it speaks

| Kind | Tag | Raised when | Ends when |
|---|---|---|---|
| `backup-failed` | `watch_backup` | phase `failed` | a good backup appears |
| `backup-off` | `watch_backup_off` | the schedule off for 24 hours | the schedule is on again |

Pushes use the same notify service and the same levels as section 2.2: the first push
time-sensitive, the end a passive update under the same tag, once per incident across Home
Assistant restarts (the helper holds whether it was sent). When both are open, the `backup-off`
message carries the age too and `backup-failed` is not pushed on its own: the schedule being off
is the cause, and he gets one message.

## 6. The table

| Watch | Signal | Threshold | Self-repair | Message (title, then text) | How often it may speak |
|---|---|---|---|---|---|
| Home network | packets lost from the Pi to the router (its gateway from Home Assistant, or pinned), every 2 seconds | the router losing 10 percent or more over 10 minutes, with loss in at least 6 of them, while the internet is bad too | none on the Pi (open question 1) | "Home network losing packets". "The Pi lost 34 percent of its packets to your router over the last 10 minutes, since 8:12, and cannot reach the internet. Nothing on the Pi can fix this. Restarting the router usually does." End, if that push was not confirmed: "Home network was down. From 8:12 for 47 minutes the Pi lost up to 68 percent of its packets to your router. It is back now." | one message per incident; a summary at the end only if the first was not confirmed; a new incident only after 30 clean minutes |
| Internet | ICMP to two public resolvers, plus one DNS and one HTTPS check a minute | ICMP losing as above with DNS or HTTPS failing in 3 minutes, or DNS or HTTPS failing in 6 of 10 minutes; router fine | none on the Pi | "Internet losing packets". "Past your router the Pi lost 41 percent of its packets over the last 10 minutes, since 8:12, and web checks are failing. Your home network is fine. Restarting the modem may help; if not, it is your provider." End, if not confirmed: "The internet was down. From 8:12 for 47 minutes the Pi lost up to 68 percent of its packets past your router. It is back now." | as above; one incident with the home network, so they never stack |
| Disk | usable space (`f_bavail`) and inodes on the Pi's data partition, identity checked | 85 percent for 30 minutes starts the cleanup; 90 percent for 30 minutes after it speaks; full within 2 hours at the current rate speaks at once; 97 percent speaks at once | closed, rotated logs and old temporary files of Cain's own, deleted whole (4.3) | "Pi disk nearly full". "The Pi's disk is 92 percent full, 2.1 GB free. The App deleted 0.4 GB of its own old logs; the rest is outside its reach. Old local backups are the usual cause: delete the ones you don't need in Home Assistant's backup page. If there are only a few, Home Assistant's history is the next suspect." Fast: "Pi disk filling fast", "at this rate it is full by 10:40", then the same steps. Critical: "Pi disk almost out of space", starting "Home Assistant will stop saving history soon." | one message per incident; a worse severity updates it silently; never daily |
| Backup | age of the newest good automatic backup (off-site upload included); the schedule | over the expected interval plus 12 hours (36 hours for daily); the schedule off for 24 hours is its own incident | start one automatic backup per incident, only with the manager idle, the disk watch closed and room for it | "Backups have stopped". "The newest good backup is 2 days old; one is expected daily. A new backup was started at 3:00 and did not finish. The backup page in Home Assistant shows why." Held by the guard: "...A new backup was not started: the disk is too full." Schedule off: "Automatic backups are switched off. The newest is 3 days old. Turn the schedule back on in Home Assistant's backup page." | one message per incident; the repair is not repeated while it is open |

The numbers in the texts are filled from the reading. The words follow the house style: no em
dashes, plain, what happened and the one step that is his. Each text names a step of his only
because the system has already done all it can (2.3, point 4). Ends that are passive updates
say only "Ended at 9:01" with the duration, and are not listed as messages.

## 7. Proof

Two layers for each watch: CI shows the logic, and a one-time test on the device shows the
real route to his phone. The build session cannot reach the Pi, so the device part is shipped
code or YAML that runs once by itself and leaves evidence Cain reads. He runs nothing.

### 7.1 In CI

**Network and disk** (`cain/tests`, the `bun` check). Each test drives the real code with a
fake clock, fixture files and a fake webhook server standing in for Home Assistant, as
`cain/tests/notice.test.ts` and `probe.test.ts` already do.

- Fixtures: captured `ping` output for all answered, one lost, a 67 percent loss, no route,
  and "Operation not permitted" (no `NET_RAW`); DNS and HTTPS results as pass or fail per
  minute; `statfs` readings as numbers, including `f_bfree` above `f_bavail` and inodes near
  full; `mountinfo` text for a matching and a mismatching mount; a temporary folder tree with
  live logs, closed rotated copies, a file held open by a test process, old and new temporary
  files, a symlink out of the tree, and a file of Cain's own user; probe records for each start
  kind (`update`, `asked`, a self-restart, `boot`).
- Network asserts: the cases of the tables in 3.3, each raised or not as it says; a raise by
  minute 10 for the 67 percent hour; ICMP-only loss and router-only loss recorded, not raised;
  a DNS outage with pings passing raised; nothing in the 20 minutes after each start kind, and
  a gap never counted as loss; one `on` post, none after a simulated day (`NOTICE_DAY_S`
  short); a severity change posting `update` under the same incident id; an incident open
  across a simulated restart neither sent again nor lost; the end posting `end` when the first
  push was confirmed and `summary` when not, with the duration and worst loss in its text; no
  Discord send while the webhook takes posts; one Discord send after 30 minutes without, and
  then no Home Assistant post for that incident when the webhook returns.
- Disk asserts: levels from `f_bavail`, not `f_bfree`, and from inodes; the cleanup at 85
  percent held 30 minutes and not before; it deletes only closed rotated logs and old temporary
  files, whole; it leaves the live log, the open file, the symlink's target, Cain's own user's
  files and the network history alone; at most once in 6 hours; `disk-full` after the cleanup
  at 90 percent; `disk-fast` on three passes of a 2 hour projection and not on one; a rise to
  `disk-critical` as an `update`; a mount mismatch still measuring, still alarming, with the
  added words and a check-in line.
- Texts: `stays-on.test.ts` lists the watch kinds as named exceptions with the exact step each
  may name; every other alarm still names none. No text has an em dash.

**Backup** (the `pytest` check). The YAML lives in one file the docs include, so it can be
tested.

- Structure, with PyYAML (already in `.github/ci/requirements.txt`): its only notify target is
  `notify.mobile_app_<his phone>`; it never calls `persistent_notification`; it has no `delay`
  or `wait_for_trigger` longer than a minute; it calls `backup.create_automatic` only from
  `waiting` and only behind the three guards of 5.4; its tags and texts match the table.
- Behaviour, against Home Assistant's real template and automation engine: a pinned
  `homeassistant` and `pytest-homeassistant-custom-component` in a CI-only requirements file,
  the automation loaded into a test instance, states set through its state machine with a
  frozen clock, and the backup action and notify service replaced by recorders. Cases: backup
  20 hours old, 40 hours old, sensor unknown at start, schedule off for 23 and 25 hours,
  manager busy, disk watch open, too little free space, a backup that started before the
  attempt, an upload failure, a restart in each phase. Each asserts the helper's next phase,
  whether a backup was started, and whether a push went.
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

1. **Ping capability**: whether `ping` ran to the router and to each resolver, or its exact
   error. Without it the network watch reports itself not running (2.5).
2. **The router source**: pinned, from Home Assistant's network info, or off, with the address.
3. **The first DNS and HTTPS results.**
4. **The disk mount identity** (4.1): device, type, root, total, `f_fsid`, and Home Assistant's
   total beside it, with match or mismatch.

Then it proves the route:

5. It feeds the real judging code a test window of 67 percent loss, marked test, and raises
   `net-internet` through the real `notice.sh tell`, titled "Test: nothing is wrong".
6. It writes a closed, rotated test log in a test folder on the fixed list and runs the real
   cleanup on it with a test reading of 91 percent, then raises `disk-full` the same way, its
   text naming what the cleanup deleted.
7. It ends each 5 minutes later, then runs `notice.sh probe`, so Cain's readback of
   `input_datetime.cain_alarms_checked` and `input_text.cain_alarm_sent` shows Home Assistant
   took the posts and ran the notify calls.
8. It records the times of each step. Cain puts one line in his next report: the test pushes
   went out at these times, what was recorded, and any capability missing.

If the stop-signals self-test ships in the same release, both run in one batch, so the owner
sees one short run of test pushes, not two.

**Backup.** The automation's first run is recorded by its own state machine: when
`input_text.watch_backup` is empty it is the first run, and it writes its first phase with the
time. A test branch then runs once, while `input_boolean.watch_backup_tested` is off: it moves
the state machine through the real repair (one real automatic backup, harmless: one more
backup), behind the same guards, across as many trigger runs as it takes, with no long wait.
When the backup's completed event arrives it records the backup's size in
`input_number.watch_backup_expected_mb` (5.4), sends one push, "Test: the backup watch reaches
you. Nothing is wrong. A backup was started to check the repair step and finished at 3:12" (or
"did not finish", which is then a real finding), and turns the helper on. Cain reads the
helpers and the backup sensors through his connector and reports the first run's time and the
test's result.

What the tests cannot show: that a push was seen on the iPhone. That rests on his word, the
same accepted limit as the Keeper's phone test, pull request 114's section 6 and the
stop-signals design's section 7.2. Nothing is repeated: the first real event is the next
proof. Open question 5 asks whether to send the test pushes at all.

## 8. Order of work

1. **Network** (3): `iputils-ping` in the image, `opt/netwatch.ts`, the judging in the
   probe pass, the `net` group, the incident record and the `notice.sh` changes of 2.3, and
   the "Cain App alarms" additions of 2.3. A Cain minor. Largest gain: it is the case that
   happened.
2. **Disk** (4): the reading, the identity check, log rotation where missing, the cleanup
   list, the `disk` group. A Cain patch on top of 1.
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
