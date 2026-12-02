# Tell-only watches: network, disk and backup age

Status: design only, second version of the held design in pull request 134
(`docs/design/cheap-watches.md`, left as it is). Nothing here is built; each watch would be its
own Build later, on the owner's go.

Three watches on the small home computer that runs the Apps (the Pi): network loss, disk space,
backup age. Each one only tells the owner's iPhone. None of them repairs anything.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 0. The held design's findings, and the answers here

| Finding in the held design | Answer in this design |
|---|---|
| Automatic cleanup could race a writer or follow a swapped entry | No longer applies: nothing deletes any file (1). |
| The backup repair's headroom estimate could be outrun by a real backup | No longer applies: nothing starts a backup (1). The backup watch only reads age (5). |
| A long outage was silent, and one failed send could lose the only alert | The alert is queued in root's state and posted only when the path is up, retried, and kept across restarts (2.3, 6). The clear message restates the whole incident, so it is a second chance (6). |
| A disk floor could be crossed between samples; the mount could be the wrong one | The mount is checked by identity every sample, and a mismatch is its own message (4.1). What a 5 minute sample cannot see is stated, not hidden (4.3). |
| A DNS-only or HTTPS-only outage could be masked by a check that passed | No voting. Each layer has its own rule and its own message (3.2). A passing check never cancels another. |
| A crash loop could be read as planned work | Planned work comes only from explicit install and update records, never from uptime or a restart (7). A grace window is fixed by its record and never renews. |
| Each backup run reopened the disk incident | The disk incident clears only after 25 hours above the clear line, longer than the daily backup interval, so a nightly backup dip keeps one incident open instead of opening a new one (4.2). |

## 1. Rules this design keeps

- **Tell only.** No watch deletes a file, starts a backup, cleans up as root, or restarts
  anything. No new root process writes outside its own state file.
- **The owner's iPhone only**, via `notify.mobile_app_<the owner's phone>`. No persistent ones.
- **Reuse first**: Cain's probe (`opt/probe/main.ts loop`, root's 5 minute pass), `opt/notice.sh`
  and its state in `/data/c1/notice.d`, and the "Cain App alarms" automation in `cain/DOCS.md`.
- No alarm during recorded installs or planned updates (7). No paid service, account or key; no
  new tap, card or approval; no drill the owner runs.
- **One message when an incident opens, one when it clears.** Never a daily repeat.

## 2. How a watch tells

### 2.1 The route

The probe's pass judges the network and disk watches and calls `notice.sh tell` and `clear`, as
for its own alarms. `notice.sh` posts to the local webhook named by `notice_hook`; the "Cain App
alarms" automation turns it into a push. Each kind has its own group (`net`, `net-dns`,
`net-https`, `disk`, `disk-mount`), so one incident never hides another. With no `notice_hook`,
they use `notice.sh`'s Discord route, which also reaches the iPhone; one channel per message.

### 2.2 What changes in `notice.sh`, for the watch kinds only

1. No daily repeat: the existing once-only case that `self-off` uses today.
2. A posting gate (2.3) and a bounded retry (6), in place of the unbounded 10 minute retry.
3. Each post carries a message id, `<group>-<epoch of opening>-<open|clear>`.

The "Cain App alarms" automation gains one step: after its notify step, it sets
`input_text.cain_alarm_sent` to the message id. A notify call that fails stops the sequence
before that step, so the helper moves only when the notify call returned. Cain reads the helper
through his read-only connector, as he reads `input_datetime.cain_alarms_checked` today, and the
App writes what he read into root's state. To be confirmed on the device: that a failed
`mobile_app` notify stops the sequence.

### 2.3 The posting gate

The webhook is on the same Pi as the App, so it takes a post even while the internet is down;
the push then fails inside Home Assistant. So a watch message is posted only in a minute when
all three network checks of 3.1 passed. Otherwise it waits in the queue (6). This is what makes
a long outage end in a message instead of silence.

## 3. Network

### 3.1 The checks

A sampler, `opt/netwatch.ts`, started beside the probe loop, writes only its own state file,
`/data/watch/net.json` (one entry a minute, 60 kept). No ping, no new package: Bun and `curl`.

Every 10 seconds it runs one of these, in turn, so each layer is tried twice a minute:

| Layer | One try | A minute passes when |
|---|---|---|
| Link | TCP connect to `1.1.1.1:443`, then `9.9.9.9:443`, by address, 2 second timeout each | at least one of its tries connected |
| DNS | the system resolver looks up two fixed names, no cache in the path, 3 second timeout | at least one name resolved |
| HTTPS | a verified HTTPS HEAD to `one.one.one.one` pinned to `1.1.1.1`, then `dns.quad9.net` pinned to `9.9.9.9` (`curl --resolve`), 5 second timeout | at least one answered with any HTTP status |

HTTPS is pinned so a DNS failure cannot fail it. The Build confirms the DNS try bypasses caches.

A minute with no sample (the App was down) is a gap: neither failed nor passed, and it resets
every consecutive count below.

### 3.2 The rules

| Incident | Opens when | Clears when |
|---|---|---|
| `net` (no connection) | Link failed for 10 consecutive minutes | Link passed for 10 consecutive minutes |
| `net-dns` (degraded) | Link passed and DNS failed, both for 10 consecutive minutes | DNS passed for 10 consecutive minutes |
| `net-https` (degraded) | Link passed and HTTPS failed, both for 10 consecutive minutes | HTTPS passed for 10 consecutive minutes |

- No voting. A passing layer never cancels a failing one. `net-dns` and `net-https` may be open
  at once; while `net` is open they do not open, since their failures are part of it.
- A router or modem restart of a few minutes opens nothing: 10 minutes is the fixed duration.
- Limit, stated: this watches reach, not quality. Steady small loss that lets most connects
  through is not seen.

### 3.3 The messages

- `net` opens: posted at once if the gate is open (an outage that comes and goes), otherwise
  queued. Text: "Internet down since 8:12. The Pi cannot reach the internet."
- `net` clears: "Internet was down from 8:12 to 9:01 (49 minutes). It is back."
- An opening message still unsent when `net` clears is dropped: the clear says everything.
- `net-dns`: "Internet partly down since 8:12: names do not resolve." Clear: "Name lookups work
  again (from 8:12 to 9:01)." `net-https`: the same, with "secure web connections fail".

## 4. Disk

### 4.1 Which disk, by identity

The probe's pass reads `statfs("/data")` from Cain's container. On Home Assistant OS each App's
`/data` should sit on the one data partition that also holds Home Assistant, the images and the
local backups. "Should" is checked, every sample:

- From `/proc/self/mountinfo`: the device (major:minor) of the mount holding `/data` is a block
  device, of the data partition's type (ext4 on Home Assistant OS).
- From `statfs`: the total size, `f_blocks * f_frsize`, agrees within 1 percent with Home
  Assistant's own total for its data disk, from the System Monitor disk sensors (used plus
  free). Cain reads that sensor through his read-only connector once a day and the App writes it
  to root's state. The exact sensor name is to be confirmed on the device.

The first identity that passes both is recorded. A later sample whose device, type or total
differs opens `disk-mount`: "The disk watch cannot confirm it reads the Pi's main disk." It
clears when the identity matches again; only a new App version's first run records a new one.

### 4.2 The rule

Usable space means space usable by non-root: `f_bavail * f_frsize`, not `f_bfree`.

| | Line |
|---|---|
| Opens | usable space under 10 percent of the total, or under 2 GB, on one sample |
| Clears | usable space over 15 percent and over 3 GB on every sample for 25 hours |

- The gap between 10 and 15 percent stops a disk near the line from opening and closing.
- The 25 hour hold is longer than the daily backup interval. A backup that dips the disk below
  the line while the incident is open changes nothing: no new message, the hold restarts. So a
  nightly backup cannot reopen the same incident each night.
- A gap in samples over 15 minutes restarts the clear hold.
- Text: "Pi disk low: 1.8 GB usable (6 percent). Old local backups are the usual cause." Clear:
  "Pi disk has room again: 6.2 GB usable."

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
- Opens when that time is more than 36 hours ago (a daily schedule plus 12 hours). Text:
  "Newest good backup is 2 days old." Nothing more.
- Clears when a newer good backup appears: "Backups are current again."
- Unknown or unavailable (as at Home Assistant's start) is never stale and changes nothing.
- State: one helper, `input_text.watch_backup` (`open=<epoch>;tries=<n>;sent=<0|1>`), kept
  across restarts. Triggers: a 15 minute time pattern, Home Assistant's start, a sensor change.
  The notify step comes before `sent=1`, so a failed call leaves `sent=0` for the next try (6).

## 6. Sending, retries and the queue

- **The queue** is the watch's state in `/data/c1/notice.d` (network and disk) or
  `input_text.watch_backup` (backup). Both survive an App restart, a Home Assistant restart and
  a reboot.
- **A try** is one post through the gate (2.3). It succeeds when the helper of 2.2 shows its id
  within 10 minutes, or, for the backup watch, when the notify step returned.
- **Bounded**: at most 5 tries per message, spaced at least 10 minutes, 30 minutes, 1 hour and
  3 hours apart. A minute when the gate is shut is not a try, so a long outage spends no tries.
  The backup watch has no gate; its 5 tries span about 5 hours.
- **Logged**: each try and its result go to the App's log (Home Assistant's system log for the
  backup watch). After the fifth, the message is logged "not confirmed" and not retried.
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
with no end), never over 60 minutes. In a window no incident opens; at its end, a rule still met
opens then. A window never clears an open incident.

- Never from uptime, never from a restart alone: a crash loop leaves no record, so no window.
  A restart inside a window does not extend it; only a new record with a new time gives one.
- A record that is missing, unparseable or dated in the future counts as no record: nothing is
  treated as planned.

## 8. Proof

**In CI** (fixtures, no network, a fake clock):

- `bun` check, `cain/tests`: minute series for each row of 3.2, including DNS failing with Link
  passing, HTTPS failing with DNS passing, all three failing, a 4 minute outage, and a gap; the
  gate holding a message while closed and posting when it opens; the merged clear; `statfs` and
  `mountinfo` fixtures for a match, a different device and a different total; `f_bfree` over
  `f_bavail`; the 2 GB line on a small disk; a nightly dip during an open incident sending
  nothing; retry spacing, the 5 try bound, a gate-shut hour spending no tries, and the queue
  carried across a simulated restart; each planned-work record giving one window, a restart
  inside it not extending it, a crash loop with no record getting none, and an unreadable record
  giving none.
- `pytest` check: the backup automation YAML loaded with PyYAML: its only notify target is
  `notify.mobile_app_<the owner's phone>`, no `persistent_notification`, no long `delay` or
  `wait`, the 36 hour line, `sent=1` after the notify step, unknown never stale. Its templates
  rendered with Jinja2 against fixture states for 20 hours, 40 hours and unknown.

**On the device, once per watch, run by the system** (keyed to the version that adds it, as
`probe/main.ts install` keys its records). Each test message is titled "Test: nothing is wrong".

- Network: the sampler runs one round against `192.0.2.1` (an address that cannot answer) and
  records that the Link rule counts it failed; the probe then sends one test `net` clear through
  the real gate, queue and readback.
- Disk: the probe records the mount identity and Home Assistant's total beside it, verified or
  not, then sends one test `disk` message through the same path.
- Backup: on its first run the automation sends one test push through its real notify step and
  records the result in its helper.

Cain reads the results into one line of his next report. This proves the route up to the notify
call returning, not that the phone showed it.

## 9. Open questions

1. Is the daily backup schedule right? The 36 hour line and the 25 hour disk clear hold both
   assume daily. A weekly schedule would need both changed.
2. If `input_text.cain_alarm_sent` cannot be read back (no connector access to it), every
   message spends all 5 tries, each replacing the last. Acceptable, or fewer tries?
3. Can a failed `mobile_app` notify be relied on to stop the automation's sequence? If not, the
   backup watch's tries are unconfirmed in the same way as question 2.
