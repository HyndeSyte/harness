# Tell-only watches: network, disk and backup age

Status: design only, third version (second round). The first version was the held design in pull
request 134 (`docs/design/cheap-watches.md`, left as it is). Nothing here is built; each watch
would be its own Build later, on the owner's go.

Three watches on the small home computer that runs the Apps (the Pi): network loss, disk space,
backup age. Each one only tells the owner's iPhone. None of them repairs anything.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 0. Review points and where they close

The first outside review of this design. Each adopted point has one change, here:

| Point | Closed in |
|---|---|
| 1. The posting gate fits the push path | 2.3 |
| 2. The backup watch can't go silent | 5 |
| 3. Disk opens on what is real, identity by device and type | 4.1, 4.2 |
| 4. A full disk still speaks | 2.1, 6 |
| 5. Confirmation is honest and per group | 2.2, 6 |
| 6. The watcher is watched | 2.4 |
| 7. Planned windows can't chain | 7 |
| 8. Steadier network counting | 3.1, 3.2 |
| 9. Time from a steady clock | 2.5 |
| 10. Stated plainly: resolver path, webhook id, write rate | 2.1, 3.1 |

The held design's findings, and their answers (unchanged from the second version):

| Finding in the held design | Answer in this design |
|---|---|
| Automatic cleanup could race a writer or follow a swapped entry | No longer applies: nothing deletes any file (1). |
| The backup repair's headroom estimate could be outrun by a real backup | No longer applies: nothing starts a backup (1). The backup watch only reads age (5). |
| A long outage was silent, and one failed send could lose the only alert | The alert is queued and posted only when the push path is up, retried, and kept across restarts (2.3, 6). The clear message restates the whole incident (6). |
| A disk floor could be crossed between samples; the mount could be the wrong one | The mount is checked by identity every sample, and a mismatch is its own message (4.1). What a 5 minute sample cannot see is stated (4.3). |
| A DNS-only or HTTPS-only outage could be masked by a check that passed | No voting. Each layer has its own rule and its own message (3.2). |
| A crash loop could be read as planned work | Planned work comes only from explicit records, never from uptime or a restart (7). |
| Each backup run reopened the disk incident | The disk incident clears only after 25 hours above the clear line (4.2). |

## 1. Rules this design keeps

- **Tell only.** No watch deletes a file, starts a backup, cleans up as root, or restarts
  anything. No new root process writes outside its own state file.
- **The owner's iPhone only**, via `notify.mobile_app_<the owner's phone>` and the existing chat
  route (the owner's private Discord bot, which also reaches the iPhone). No persistent ones.
- **Reuse first**: Cain's probe (`opt/probe/main.ts loop`, root's 5 minute pass), `opt/notice.sh`
  and its state in `/data/c1/notice.d`, the "Cain App alarms" automation in `cain/DOCS.md`, and
  the probe's existing outside heartbeat (`probe_heartbeat_url`).
- No paid service, account or key; no new tap, card or approval; no drill the owner runs.
- **One message when an incident opens, one when it clears.** Never a daily repeat.

## 2. How a watch tells

### 2.1 The route

The probe's pass judges the network and disk watches and calls `notice.sh tell` and `clear`, as
for its own alarms. `notice.sh` posts to the local webhook named by `notice_hook`; the "Cain App
alarms" automation turns it into a push. The webhook id is long and random, and the webhook is
local only (`local_only: true`), so nothing outside the house network can post to it.

Each kind has its own group (`net`, `net-dns`, `net-https`, `net-sampler`, `disk`,
`disk-mount`), so one incident never hides another.

Also sent through the chat route, at once:

- every `disk` message (a full disk may stop the queue or the helper from being written; the
  chat send does not depend on either);
- every opening, until the device check of 2.2 confirms the push route (then only through the
  webhook);
- every "not confirmed" message (6).

With no `notice_hook`, everything goes through the chat route only.

### 2.2 What changes in `notice.sh`, for the watch kinds only

1. No daily repeat: the existing once-only case that `self-off` uses today.
2. A posting gate (2.3) and a bounded retry (6), in place of the unbounded 10 minute retry.
3. Each post carries a message id, `<group>-<epoch of opening>-<open|clear>`.
4. A send never waits on a write. The message is sent first; a failed write of the queue or of
   its state is logged and never blocks or cancels a send.

The "Cain App alarms" automation gains one step: after its notify step, it sets
`input_text.watch_sent_<group>` (one helper per group, so posts never overwrite each other) to
the message id. Cain reads the helpers through his read-only connector, as he reads
`input_datetime.cain_alarms_checked` today, and the App writes what he read into root's state.

That the helper moves only after a notify call that returned depends on a failed `mobile_app`
notify stopping the automation. The Build confirms this on the device before relying on it: a
run by the system, not the owner, sends one notify made to fail and reads whether the helper
moved. Until it is confirmed, every opening also goes through the chat route (2.1).

### 2.3 The posting gate

The webhook is on the same Pi as the App, so it takes a post even while the internet is down;
the push then fails inside Home Assistant. So a watch message is posted only in a minute when
Link and HTTPS of 3.1 both passed: what the push path needs. DNS is not part of the gate, so a
`net-dns` incident, and disk messages during it, post at once. Otherwise the message waits in
the queue (6).

A queued opening is replaced by its clear as soon as the clear hold starts (the first minute
that counts towards clearing). It is never posted late on its own; the clear message tells the
whole incident.

### 2.4 The watcher is watched

The probe already pings `probe_heartbeat_url` only after a pass where every liveness check
passed; the service emails the owner when the pings stop. Two conditions join that pass:

- the sampler's state file (3.1) was written within the last 3 minutes;
- Home Assistant answers on its local port (an HTTP request to `http://homeassistant:8123/`
  with no key; any HTTP answer counts).

So a dead sampler, App, Home Assistant or Pi stops the pings and is told by email. A sampler
silent for 15 minutes also opens `net-sampler`: "The network watch stopped sampling at 8:12."
It clears when samples resume. No new account, URL or key.

### 2.5 Time

- Every duration (counts, holds, retry spacing, windows, staleness) uses the monotonic clock
  (`CLOCK_MONOTONIC`, which does not jump when the wall clock is set). State records it with the
  boot id (`/proc/sys/kernel/random/boot_id`); after a reboot the old monotonic times are a gap.
- Wall time is only for message text, and for the records of 7 that carry wall times.
- After a boot nothing opens or clears until the clock is synced (the kernel's clock no longer
  flagged unsynchronised, read with `adjtimex`; the Build confirms the call works in the App's
  container). Samples are still taken meanwhile.

## 3. Network

### 3.1 The checks

A sampler, `opt/netwatch.ts`, started beside the probe loop, writes only its own state file,
`/data/watch/net.json`, once a minute (one entry a minute, 60 kept). No ping, no new package:
Bun and `curl`.

Every 10 seconds it runs one of these, in turn, so each layer is tried twice a minute:

| Layer | One try | A minute passes when |
|---|---|---|
| Link | TCP connect to `1.1.1.1:443`, then `9.9.9.9:443`, by address, 2 second timeout each | at least one of its tries connected |
| DNS | the App's own resolver looks up two fixed names, 3 second timeout | at least one name resolved |
| HTTPS | a verified HTTPS HEAD to `one.one.one.one` pinned to `1.1.1.1`, then `dns.quad9.net` pinned to `9.9.9.9` (`curl --resolve`), 5 second timeout | at least one answered with any HTTP status |

HTTPS is pinned so a DNS failure cannot fail it.

The DNS check measures the App's own resolver path: Home Assistant's DNS service, which every
App and Home Assistant itself use. That is the path that matters here. Its cache is part of that
path, so a name it still has cached passes; the watch says when lookups fail for the Pi, not
whether the internet's DNS is up.

A minute with no try of a layer is a gap for that layer only; the other layers still count.

### 3.2 The rules

Counting is over the last 15 minutes on the monotonic clock. A gap is neither failed nor passed.

| Incident | Opens when, in the last 15 minutes | Clears when, in the last 15 minutes |
|---|---|---|
| `net` (no connection) | Link failed in 10 minutes | Link passed in 10 minutes |
| `net-dns` (degraded) | Link passed and DNS failed, in the same 10 minutes | DNS passed in 10 minutes |
| `net-https` (degraded) | Link passed and HTTPS failed, in the same 10 minutes | HTTPS passed in 10 minutes |

- Not consecutive: a flapping link that fails 10 minutes of 15 opens.
- No voting. A passing layer never cancels a failing one. `net-dns` and `net-https` may be open
  at once; while `net` is open they do not open, since their failures are part of it.
- **Quiet hour**: after a clear, the same group sends nothing for 60 minutes. If it reopened in
  that hour, one summary at its end: "Internet dropped again 2 times after 9:01, 23 minutes in
  all. It is back." (or "... It is down now, since 9:48.", and the clear follows as usual).
- Limit, stated: this watches reach, not quality. Steady small loss that lets most connects
  through is not seen.

### 3.3 The messages

- `net` opens: "Internet down since 8:12. The Pi cannot reach the internet." Posted when the
  gate is open, which during a real outage it is not (2.3), so it is usually replaced by the
  clear.
- `net` clears: "Internet was down from 8:12 to 9:01 (49 minutes). It is back."
- `net-dns`: "Internet partly down since 8:12: names do not resolve." Clear: "Name lookups work
  again (from 8:12 to 9:01)." `net-https`: the same, with "secure web connections fail".

## 4. Disk

### 4.1 Which disk, by identity

The probe's pass reads `statfs("/data")` from Cain's container. The watched disk is the App's
own `/data`. On Home Assistant OS it sits on the one data partition that also holds Home
Assistant, the images and the local backups; the backup destination is assumed to share it.

- **Identity** is the device (major:minor) and filesystem type of the mount holding `/data`,
  from `/proc/self/mountinfo`, recorded at the first run. No size comparison with any sensor.
- A later sample whose device or type differs opens `disk-mount`, once: "The disk watch cannot
  confirm it reads the Pi's main disk." It clears when the recorded identity returns. Only a new
  App version's first run records a new identity.
- **How the Build confirms the shared disk**: the mount's root in `mountinfo` (the path inside
  its filesystem) lies under the Supervisor's data tree, the tree that also holds the local
  `backup` folder, on that device. The on-device run (8) records it. If it does not, the disk
  watch is not shipped and the Build says so. No backup folder is mapped into the App.

### 4.2 The rule

Usable space means space usable by non-root: `f_bavail * f_frsize`, not `f_bfree`. The line is
10 percent of the total or 2 GB, whichever is larger.

| | When |
|---|---|
| Opens | usable space under 1 GB, on one sample; or under the line on two samples at least 10 minutes apart, with every sample between them under it too |
| Clears | usable space over 15 percent and over 3 GB on every sample for 25 hours |

- The gap between 10 and 15 percent stops a disk near the line from opening and closing.
- The 25 hour hold is longer than the daily backup interval. A backup that dips the disk below
  the line while the incident is open changes nothing: no new message, the hold restarts.
- A gap in samples over 15 minutes restarts the clear hold.
- Text: "Pi disk low: 1.8 GB usable (6 percent). Old local backups are the usual cause." Clear:
  "Pi disk has room again: 6.2 GB usable." Both go through the webhook and the chat route (2.1).

### 4.3 What a sampled check cannot see

The probe samples every 5 minutes. Between two samples it sees nothing:

- A fill that starts and ends between samples, such as a large temporary file, is never seen.
- At 2 GB usable, a write over about 7 MB a second (a backup can) fills the disk before the next
  sample, so the first message may come after writes already failed.
- The watch tells; it cannot stop the fill. Home Assistant's own backup retention ("keep the
  newest N" in its backup page) is what keeps old local backups from filling the disk. This
  design reads that setting through Cain's connector once a day, if the connector shows it (to
  be confirmed on the device), and names it in the message when it is off. It never changes it.

## 5. Backup age

A Home Assistant automation in `cain/DOCS.md`, pasted once beside "Cain App alarms": only Home
Assistant sees its automatic backups.

- Signal: `sensor.backup_last_successful_automatic_backup`, the finish time of the newest good
  automatic backup. To be confirmed on the device.
- Opens `backup` when that time is more than 36 hours ago (a daily schedule plus 12 hours).
  Text: "Newest good backup is 2 days old." Clears when a newer good backup appears: "Backups are
  current again."
- **Never silent**: the sensor unknown, unavailable or missing for more than 36 hours opens
  `backup-sensor`: "The backup watch can't read its sensor." So does a server that has never had
  a good automatic backup (the sensor exists with no time). It clears when the sensor gives a
  time; `backup` is then judged as usual.
- Wall time by nature (both times are Home Assistant's). It judges nothing in the first 30
  minutes after Home Assistant's start, and a sensor time in the future counts as unreadable.
- Never suppressed by a planned window (7).
- State: one helper, `input_text.watch_backup` (`open=<epoch>;sensor=<epoch of first unreadable,
  or 0>;tries=<n>;sent=<0|1>`), kept across restarts. Triggers: a 15 minute time pattern, Home
  Assistant's start, a sensor change. The notify step comes before `sent=1`, so a failed call
  leaves `sent=0` for the next try (6).

## 6. Sending, retries and the queue

- **The queue** is the watch's state in `/data/c1/notice.d` (network and disk) or
  `input_text.watch_backup` (backup). Both survive an App restart, a Home Assistant restart and
  a reboot. A failed queue write never blocks a send (2.2).
- **A try** is one post through the gate (2.3). It succeeds when the group's helper of 2.2 shows
  its id within 10 minutes, or, for the backup watch, when the notify step returned.
- **Bounded**: at most 5 tries per message, spaced at least 10 minutes, 30 minutes, 1 hour and
  3 hours apart. A minute when the gate is shut is not a try, so a long outage spends no tries.
  The backup watch has no gate; its 5 tries span about 5 hours.
- **Not confirmed**: after the fifth try the message goes through the chat route, marked "not
  confirmed on the phone", and is logged; never only logged. For the backup watch, which has no
  chat route, its fifth failure is told by the App's probe: Cain reads `input_text.watch_backup`
  daily and a `sent=0` with five tries goes to chat.
- **No delivery receipt.** No phone push has one. The furthest anything sees is that the notify
  call returned; the push may still never show on the phone.
- **Duplicates**: a lost readback (Cain's session down) may post a message again, under the same
  tag, so the newer replaces the older on the phone.
- **One message per incident and one when it clears.** The clear message always restates when
  the incident began, so an opening that was never confirmed is still told.

## 7. Planned work

Planned work is known only from these explicit records:

- Cain's own install record, `/data/probe/install.json` (a version change, with its time).
- The Keeper's attempt record for an install it watches (claim and recorded end), as the link
  already reads it. The Build confirms how the probe gets it.
- Home Assistant Core and OS updates: an update entity's install in progress or its installed
  version changing, read through Cain's connector and written to root's state. Entity names to
  be confirmed on the device.

Each record gives one window: from its start to 30 minutes after its recorded end (or its start,
with no end), never over 60 minutes. In a window no network or disk incident opens.

- **No chaining**: windows suppress at most 60 minutes in any 6 hours, however many records
  come. Past that budget, records give no window.
- A fault whose rule was met inside a window and is still met at its end opens then.
- A window never clears an open incident.
- Backup age and the backup sensor (5) are never suppressed.
- Never from uptime, never from a restart alone: a crash loop leaves no record, so no window.
- A record that is missing, unparseable or dated in the future counts as no record.

## 8. Proof

**In CI** (fixtures, no network, a fake monotonic clock and a fake wall clock):

- `bun` check, `cain/tests`: minute series for each row of 3.2: 10 failing minutes out of 15
  scattered, 9 out of 15, DNS failing with Link passing, HTTPS failing with DNS passing, all
  three failing, a 4 minute outage, a gap in one layer only; the quiet hour with and without a
  reopening; the gate passing with DNS failing and holding with HTTPS failing; a queued opening
  replaced by its clear; the sampler's 15 minute silence and the heartbeat conditions of 2.4;
  `mountinfo` fixtures for a match, a different device, a different type and the identity
  returning; `f_bfree` over `f_bavail`; the 1 GB line on one sample, the line on one sample
  only, and on two samples 10 minutes apart; a nightly dip during an open incident sending
  nothing; a failed queue write still sending, and the disk message reaching the chat route;
  retry spacing, the 5 try bound, the "not confirmed" chat message, and a gate-shut hour
  spending no tries; the queue carried across a simulated restart and a simulated reboot (new
  boot id); the wall clock jumping with no effect on durations; nothing judged before sync;
  each planned-work record giving one window, the 60 minutes in 6 hours budget with many
  records, a fault met inside a window opening at its end, a crash loop with no record getting
  none, and an unreadable record giving none.
- `pytest` check: the two automation YAMLs loaded with PyYAML: the only notify target is
  `notify.mobile_app_<the owner's phone>`, no `persistent_notification`, no long `delay` or
  `wait`, the webhook `local_only`, one `input_text.watch_sent_<group>` set per group after the
  notify step, the 36 hour line, `sent=1` after the notify step. The backup templates rendered
  with Jinja2 against fixture states: 20 hours, 40 hours, unknown for 10 and for 40 hours,
  missing, never backed up, and a time in the future.

**On the device, once per watch, run by the system** (keyed to the version that adds it, as
`probe/main.ts install` keys its records). Each test message is titled "Test: nothing is wrong".

- Push route: one notify made to fail, and whether its helper moved (2.2).
- Network: the sampler runs one round against `192.0.2.1` (an address that cannot answer) and
  records that the Link rule counts it failed; the probe then sends one test `net` clear through
  the real gate, queue and readback.
- Disk: the probe records the mount identity and the mount root of 4.1, then sends one test
  `disk` message through the webhook and the chat route.
- Time: the probe records that `adjtimex` reads in the container.
- Backup: on its first run the automation sends one test push through its real notify step and
  records the result in its helper.

Cain reads the results into one line of his next report. This proves the route up to the notify
call returning, not that the phone showed it.

## 9. Open question

1. Is the daily backup schedule right? The 36 hour line and the 25 hour disk clear hold both
   assume daily. A weekly schedule would need both changed.
