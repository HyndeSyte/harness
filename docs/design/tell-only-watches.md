# Tell-only watches: network, disk and backup age

Status: design only, fourth version (third round). The first version was the held design in pull
request 134 (`docs/design/cheap-watches.md`, left as it is). Nothing here is built; each watch
would be its own Build later, on the owner's go.

Three watches on the small home computer that runs the Apps (the Pi): network loss, disk space,
backup age. Each one only tells the owner's iPhone. None of them repairs anything.

Paths are relative to the repository root. `opt/` means `cain/rootfs/opt/cain/`.

## 0. Review points and where they close

The second outside review of this design. Each adopted point has one change, here. The tables
of the earlier rounds are in this pull request's history; the machinery they added that this
round removes is gone from the text.

| Point | Closed in |
|---|---|
| 1. Network tells once, after it is back | 3 |
| 2. Delivery stated, not machined | 2.1 |
| 3. One clock rule | 2.2 |
| 4. Backup age is the backup's own age | 5 |
| 5. Disk, simply | 4 |
| 6. Planned work never hides the disk | 6 |
| 7. The heartbeat proves a finished sample | 2.3 |

## 1. Rules this design keeps

- **Tell only.** No watch deletes a file, starts a backup, cleans up as root, or restarts
  anything. No new root process writes outside its own state file.
- **The owner's iPhone only**, via `notify.mobile_app_<the owner's phone>` and the existing chat
  route (the owner's private Discord bot, which also reaches the iPhone). No persistent ones.
- **Reuse first**: Cain's probe (`opt/probe/main.ts loop`, root's 5 minute pass), `opt/notice.sh`
  and its state in `/data/c1/notice.d`, the "Cain App alarms" automation in `cain/DOCS.md`, and
  the probe's existing outside heartbeat (`probe_heartbeat_url`).
- No paid service, account or key; no new tap, card or approval; no drill the owner runs.
- **One message when an incident opens, one when it clears.** Never a daily repeat. The network
  watch sends only one message per outage (3).

## 2. How a watch tells

### 2.1 Delivery

Every message goes to the phone and to chat. The network and disk watches call `notice.sh tell`
and `clear`, as the probe does for its own alarms: `notice.sh` posts to the local webhook named
by `notice_hook`, which the "Cain App alarms" automation turns into a push, and sends the same
text to chat. Its one change for the watch kinds: no daily repeat (the once-only case `self-off`
uses today). Its existing tries until a send goes through are kept.

- **No push is confirmed.** Nothing reads back whether a push reached the phone. The furthest
  anything sees is that a post or a notify call returned; the push may still never show. Chat
  is the second copy, not a proof.
- **The webhook** stays local only (`local_only: true`) with its long random id. Someone on the
  house network who learned that id could post a false alert to the phone. That is all: the
  automation only sends a push, and the webhook reaches nothing else.

Groups: `net`, `disk`, `disk-mount` and `backup`, so one incident never hides another.

### 2.2 Time

Wall time for everything: counts, holds, windows and message text. State keeps wall times, so it
reads the same after an App restart or a reboot.

- The disk watch never waits for the clock to sync. A clock that jumps can stretch or shorten
  its 10 minute and 25 hour spans; that is accepted.
- The network message waits for the clock to sync only to write its times (3).

### 2.3 The heartbeat

The probe pings `probe_heartbeat_url` once after each completed disk sample of its pass (and,
as today, only when that pass's liveness checks passed). Nothing else pings it. When the pings
stop, the heartbeat service emails the owner: the probe, the App, Home Assistant's host or the
Pi stopped finishing samples. A stopped network sampler (3) does not stop the pings and is not
told: a limit.

## 3. Network

A sampler, `opt/netwatch.ts`, started beside the probe loop, writes only its own state file,
`/data/watch/net.json`. Once a minute it tries a TCP connect to `1.1.1.1:443`, then `9.9.9.9:443`,
by address, 2 seconds each. The minute is up when one connects, down when neither does. No ping,
no new package.

- **An outage** starts at the first down minute and ends at the first up minute that begins 10
  up minutes in a row.
- **One message, after it is back**: when the connection has been back for 10 minutes, the probe
  sends "Internet was down from 8:12 to 9:01." through 2.1, as one `net` message with no clear.
- **Outages under 10 minutes say nothing.**
- If the clock had not synced when the outage began (a boot with the line down, since the Pi
  has no clock of its own), the message says "down from the Pi's start to 9:01". The message
  waits until the clock is synced.
- A gap in samples (the App or the Pi not running) counts as neither up nor down; the times then
  are the edges of what the sampler saw.

Limits, stated:

- Nothing can reach the phone while the line is down: the push and chat both need it. The owner
  hears of an outage only once it is over.
- Only reach is watched. A state where only name lookups fail, or only secure web connections
  fail, while the connect passes, is not watched; nor is steady small loss.

## 4. Disk

The probe's pass reads `statfs("/data")` from Cain's container: the App's own `/data`, on the one
data partition that also holds Home Assistant, the images and the local backups. Usable space is
`f_bavail * f_frsize` (usable by non-root).

| | When |
|---|---|
| Opens | under 10 percent of the total or under 2 GB, on two samples 10 minutes apart; at once only under 500 MB |
| Clears | over 15 percent and over 3 GB on every sample for 25 hours |

- The 25 hour clear hold is longer than the daily backup interval, so a nightly dip during an
  open incident sends nothing.
- **The open state** is kept in memory as well as in `/data/c1/notice.d`. A failed write (a full
  disk) never repeats a message: the pass reads its memory first.
- Text: "Pi disk low: 1.8 GB usable (6 percent). Old local backups are the usual cause." Clear:
  "Pi disk has room again: 6.2 GB usable."

**Which disk.** The mount holding `/data` is recorded from `/proc/self/mountinfo` and `statfs`:
device (major:minor), filesystem type and total size. It is recorded again on each new App
version's first run. After a reboot, when the device number changed but the type and total size
match, the mount is accepted and recorded. Otherwise the sample is not judged and `disk-mount`
tells once: "The disk watch cannot confirm it reads the Pi's main disk." It clears when a sample
matches. The Build confirms the shared disk from the mount's root in `mountinfo` (under the
Supervisor's data tree, beside `backup`); if it is not, the disk watch is not shipped.

Limits, stated: the probe samples every 5 minutes, so a fill that starts and ends between samples
is never seen, and a fast write (a backup can pass 7 MB a second) can fill 2 GB before the next
sample. The watch cannot stop a fill. Home Assistant's backup retention keeps old local backups
from filling the disk; this design reads it through Cain's connector once a day, if the connector
shows it (to be confirmed on the device), names it in the message when it is off, and never
changes it.

## 5. Backup age

A Home Assistant automation in `cain/DOCS.md`, pasted once beside "Cain App alarms": only Home
Assistant sees its automatic backups.

- **Signal**: `sensor.backup_last_successful_automatic_backup`, the time of the newest good
  automatic backup. To be confirmed on the device.
- **Good** is what Home Assistant counts as a successful automatic backup. Whether that needs
  every configured location, off-device ones included, is to be confirmed on the device. Limit:
  if a backup kept only on the Pi counts as good, a failing off-device copy is not told, and a
  lost Pi takes its backups with it.
- **Stale**: the newest good backup is over 36 hours old (a daily schedule plus 12 hours),
  measured from that backup's own time. Text: "Newest good backup is from Nov 28 at 3:10 (2 days
  ago)." Clears when a newer good backup appears: "Backups are current again."
- **Unreadable sensor** (unknown, unavailable, missing, or a time in the future): `backup` opens
  36 hours after the last good backup time the automation saw, with "The backup watch can't read
  its sensor. The last good backup it saw was Nov 28 at 3:10." With no time ever seen, the 36
  hours run from the automation's first run.
- **State**: one helper, `input_text.watch_backup`, holding the last good backup time seen and
  whether `backup` is open, kept across restarts. Triggers: a 15 minute time pattern, Home
  Assistant's start, a sensor change. It notifies the phone, then writes the helper.
- **Chat**: once a day the App asks Cain to read the helper through his read-only connector, as
  it reads `input_datetime.cain_alarms_checked` today, and sends an opening or clear not yet in
  chat.
- Never quieted by planned work (6).

## 6. Planned work

Planned windows quiet only the network message. They never quiet the disk or backup watches.

Windows come only from explicit records: Cain's install record (`/data/probe/install.json`), the
Keeper's attempt record for an install it watches, and Home Assistant Core and OS updates read
through Cain's connector (entity names to be confirmed on the device). Each gives one window,
from its start to 30 minutes after its end (or its start, with no end), never over 60 minutes,
and at most 60 minutes in any 6 hours. Never from uptime or a restart alone; a record missing,
unparseable or dated in the future gives none.

An outage wholly inside a window sends nothing. One that runs past a window's end is told in full.

## 7. Proof

**In CI** (fixtures, no network, a fake wall clock):

- `bun` check, `cain/tests`: minute series for an outage of 9 minutes (nothing), 49 minutes (one
  message 10 minutes after it ends), a flap that comes back for under 10 minutes, a gap in
  samples, and an outage that began before sync; one outage inside a planned window and one past
  it; disk on one sample under the line (nothing), two samples 10 minutes apart, one under 500 MB,
  `f_bfree` over `f_bavail`, a nightly dip while open, a failed state write sending nothing twice,
  and a disk incident inside a planned window still opening; `mountinfo` fixtures for a match, a
  new version, a reboot with a new device and the same type and size, and a mismatch; one
  heartbeat ping per completed disk sample and none without one.
- `pytest` check: the automation YAMLs loaded with PyYAML: the only notify target is
  `notify.mobile_app_<the owner's phone>`, no `persistent_notification`, the webhook
  `local_only`, the 36 hour line. The backup templates rendered with Jinja2 against fixture
  states: a backup 20 and 40 hours old, the sensor unreadable 10 and 40 hours after the last good
  time, never a time, and a time in the future.

**On the device, once per watch, run by the system** (keyed to the version that adds it, as
`probe/main.ts install` keys its records), each message titled "Test: nothing is wrong": one test
`net` message, one test `disk` message with the mount record and mount root, and one backup push.
Cain reads the results into one line of his next report. This proves the route up to the post or
notify call returning, not that the phone showed it.

## 8. Open question

1. Is the daily backup schedule right? The 36 hour line and the 25 hour disk clear hold both
   assume daily. A weekly schedule would need both changed.
