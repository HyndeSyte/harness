# If the Pi dies: bring Home Assistant and Cain back

One page, in order, from "the Pi is dead" to "Cain answers". Steps 1, 2 and 4 to 6 work from a
phone. Step 3 needs any computer and a drive.

Checked against the live setup on Dec 12, 2026 (what was checked is at the end). **No full
restore has been run here yet**: steps 3 to 6 follow Home Assistant's own instructions and are
marked unproven until the restore test has run.

**Is this your page?** If the Pi is fine and one App is broken, no: restart that App (Settings,
Apps, the App, Restart). If that doesn't fix it, restore that App alone (Settings, System,
Backups, the backup named for its last update).

**One rule: never two at once.** The backup holds Cain's and the calendar specialist's live keys.
Two running copies would both answer Discord and both write to the calendars. Once a rebuilt Pi
is up, the old drive never goes back on the network until it is wiped.

## What you need

| You need | Where it is |
| --- | --- |
| The backup encryption key | Your password manager. It is not kept beside the backups, and Home Assistant Link does not hold it. Without it no copy can be read. |
| Your Home Assistant Link sign-in | Your password manager. Only this sign-in shows the off-Pi copy during a restore. |
| A Raspberry Pi 5 and a drive of 128 GB or more | Yours to get or borrow. Any device Home Assistant OS runs on works: a backup restores onto other hardware. |
| A computer with Raspberry Pi Imager | Only for step 3. |
| Your Home Assistant name and password | Unchanged: they come back with the backup. |
| Every App's tokens and keys | Inside the backup. Nothing to type. |

## The steps

### 1. Make sure it is the Pi (5 minutes, you)

Signs: the Home Assistant app can't connect at home or away, Cain is silent in Discord, and the
outside heartbeat alert has reached you.

Unplug the Pi's power, wait 10 seconds, plug it back in, wait 5 minutes.

- **Worked:** the Home Assistant app opens. Cain, the calendar specialist and Keeper start by
  themselves. Go to step 6.
- **Still dead:** go to step 2.

### 2. Board or drive? (10 minutes, you)

Try another power supply first (the Pi 5 needs its own 27 watt one).

- **The drive is fine and the board is dead:** put the same drive in another Pi 5 and power it.
  It comes up as it was. Nothing is restored and nothing is lost. Go to step 6.
- **The drive is dead, or you can't tell:** go to step 3 with a new drive. Keep the old drive
  unplugged.

### 3. Put Home Assistant OS on the new drive (20 minutes, you, at a computer) (unproven)

1. In Raspberry Pi Imager choose **OS**, then **Other specific-purpose OS**, **Home automation**,
   **Home Assistant**, and the Home Assistant OS for the Pi 5. Choose the new drive, **Next**,
   **Write**.
2. Put the drive in the Pi. Plug in the network cable and then power.
3. After a few minutes open `http://homeassistant.local:8123` from a phone or computer on the
   home network.

**Worked:** the welcome screen shows. Do not create a new home: go to step 4.

### 4. Restore last night's backup (about 45 minutes, you, phone is fine) (unproven)

1. On the welcome screen choose **Home Assistant Link** and sign in. It shows the newest backup,
   named "Automatic backup" with last night's date (one is made every night at about 5 AM).
2. Select every part: settings, history, every App and both folders.
3. Paste the backup encryption key from your password manager.
4. Choose **Restore backup**. Don't refresh the page and don't unplug: the screen can read
   "Not found" for a while. That is normal.

**Worked:** the usual sign-in page appears and takes your usual name and password.

If Home Assistant Link shows no backup, or an old one: on a computer open OneDrive, then Apps,
Home Assistant and the backups folder. Download the newest `.tar` (about 3 GB; seven nights are
kept) to a folder that does not sync. On the welcome screen choose **Upload backup** and pick it.
Same key. Delete the download once the restore is done.

If the key is refused: stop. Check you copied the newest key entry whole. Do not create a new
home instead; that leaves you with nothing restored.

### 5. Check Home Assistant (5 minutes, you)

Settings, Apps: **Cain**, **Harness** (the calendar specialist) and **Keeper** each show as
running. Start one that isn't. On Cain's page, Watchdog is on.

Do not update any App from this page, even if one is offered. Cain sorts updates out once he is
back.

### 6. Check Cain (10 minutes, you)

Message Cain in Discord: "Are you there? The Pi was rebuilt."

- **Worked:** he answers. You are done. Tell him which step you came from (1, 2 or 4) so he
  works the list below.
- **No answer in 10 minutes, or "Cain is waiting at a sign-in" reaches your phone:** open the
  Cain panel in Home Assistant's sidebar and sign in to Claude when it asks (the link opens in
  your browser; paste the code back). A sign-in older than the backup can lapse.
- **Still silent:** Settings, Apps, Cain, Restart. Wait 5 minutes and message him again.

## After Cain answers

None of this blocks Cain from answering. A laptop session does the work; your steps are named.
It applies only after a restore (step 4). After step 1 or 2 nothing here is needed.

1. **Shipping is paused until two keys are enrolled again.** Backups leave out Cain's deploy key
   and Ship key on purpose, so the rebuilt Pi makes new ones and no Ship tap can land until they
   are known again. `RELEASING.md`: "If the deploy key is remade, or GitHub loses it" and "If the
   Ship key is remade". Yours: an OK at your PC, and the Keeper confirm in the next point.
2. **Keeper is not armed.** Its Healthchecks key and the passwords of the backups it made are
   left out of backups too. `RELEASING.md`, "The Keeper's setup": steps 1a and 2, then the phone
   test. Yours: a new read-only key from Healthchecks, and the confirm at the Pi.
3. **The address may have changed.** A new board gets a new address from the router. If
   something at home can't find Home Assistant, give the new Pi the old address in the router.
4. **Wipe or destroy the old drive** before it is ever plugged in again.

## What you lose

Whatever happened after the backup was made, at most about a day:

- Home Assistant's history for those hours.
- The calendar specialist's receipts and Undo for changes made in those hours. The events
  themselves are safe in the calendars. A card may arrive a second time: answer the newest.
- Cain's notes that had not reached the record yet. The record itself lives on GitHub, not on
  the Pi.
- The media folder is not in the nightly backup.

## What was checked, and what was not

Checked on Dec 12, 2026, read-only:

- A full backup is made every night, encrypted, and the last one finished that morning. It lists
  Home Assistant's settings and history, the share and ssl folders, and all 11 Apps, Cain, Harness
  and Keeper among them.
- Three places hold it: the Pi (seven nights), OneDrive (seven nights) and Home Assistant Link
  (the newest only, 5 GB at most).
- The OneDrive copy of that backup is there, its size matches the Pi's to the byte, and its
  information file lists the same 11 Apps.
- Home Assistant pushes to the phone when a nightly backup fails, and a morning check runs one if
  the night's didn't land.

Not checked, and owed by the restore test:

- Opening an off-Pi copy with the key.
- Steps 3 to 6 end to end, with the time each takes.
- Whether Cain's Claude sign-in survives a restore.
- The two "After Cain answers" key steps on a rebuilt Pi.
