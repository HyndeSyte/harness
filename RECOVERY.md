# If the Pi dies: bring Home Assistant and Cain back

One page, in order, from "the Pi is dead" to "everything checked". Steps 1, 2 and 4 to 6 work
from a phone. Step 3 needs any computer and a drive.

**No full restore has been run here yet.** Steps 3 to 6 follow Home Assistant's own instructions.
Anything marked *(expected)* is what should happen, not yet proven: the restore test (due Dec 18)
proves or corrects it.

**Is this your page?** If the Pi is fine and one App is broken, no: restart that App (Settings,
Apps, the App, Restart). If that doesn't fix it, restore that App alone (Settings, System,
Backups, the backup named for its last update).

**Two rules.**
- **Never two at once.** The backup holds Cain's and the calendar specialist's live keys. Two
  running copies would both answer Discord and both write to the calendars. The old drive and the
  restored system are never on the network at the same time.
- **Keep the old drive.** Unplugged and untouched, until the restored system passes step 7 and you
  have decided nothing newer needs recovering from it. Wiping or destroying it is your explicit
  decision, never a step on a list.

## What you need

| You need | Where it is |
| --- | --- |
| The backup encryption key | The backup emergency kit, the text file Home Assistant had you download, kept outside Home Assistant. If the key was ever changed, also the older kit: a backup made before a change opens only with the key from before it. |
| Your Home Assistant Link sign-in | Only this sign-in shows the cloud copy during a restore. |
| A Raspberry Pi 5, the Pi 5's official power supply, and a drive of 128 GB or more | Yours to get or borrow. Any device Home Assistant OS runs on works: a backup restores onto other hardware. |
| A computer with Raspberry Pi Imager | Only for step 3. |
| Your Home Assistant name and password | Unchanged: they come back with the backup. |

What comes back with the backup *(expected)*: the Apps' settings and data, including the calendar
specialist's and Cain's tokens. What is left out on purpose and has to be set up again (After
step 7): Cain's deploy key and Ship key, and Keeper's Healthchecks key and the passwords of the
backups it made. Cain's Claude sign-in may need redoing (step 6). `RELEASING.md` has each.

## The steps

### 1. Make sure it is the Pi (5 minutes, you)

Signs: the Home Assistant app can't connect at home or away, Cain is silent in Discord, and the
outside heartbeat alert has reached you.

Unplug the Pi's power, wait 10 seconds, plug it back in, wait 5 minutes.

- **Worked:** the Home Assistant app opens. Cain, the calendar specialist and Keeper start by
  themselves. Go to step 6.
- **Still dead:** go to step 2.

### 2. Board or drive? (10 minutes, you)

Try another power supply first: the Pi 5's official one.

- **The drive is fine and the board is dead:** put the same drive in another Pi 5 and power it.
  It should come up as it was, with nothing restored and nothing lost *(expected)*. Go to step 6.
- **The drive is dead, or you can't tell:** go to step 3 with a new drive. Keep the old drive
  unplugged (the rules above).

### 3. Put Home Assistant OS on the new drive (30 minutes or more, you, at a computer)

1. In Raspberry Pi Imager choose **OS**, then **Other specific-purpose OS**, **Home automation**,
   **Home Assistant**, and the Home Assistant OS for the Pi 5. Choose the new drive, **Next**,
   **Write**.
2. Put the drive in the Pi. Plug in a network cable to the home router (it needs internet), then
   power.
3. From a phone or computer on the same home network, open `http://homeassistant.local:8123`. If
   it doesn't open, find the Pi in the router's list of devices and open
   `http://<its address>:8123`.
4. A fresh install first shows **Preparing Home Assistant** while it downloads, 20 minutes or more.
   Wait.

**Worked:** the welcome screen shows. Do not select **Create my smart home**: go to step 4.

### 4. Restore the newest good backup (about 45 minutes, you, phone is fine)

**First, pick the copy.** There are two off-Pi copies: the cloud one (Home Assistant Link, the
newest only) and the OneDrive one (several nights). Compare their dates and use the newest one
that opens. Everything after its date is lost (What you lose, below). If it is older than you
expected, decide now that you accept that cutoff, and write down what happened since then that
needs putting back by hand. Then restore.

- **The cloud copy:** on the welcome screen, under **Or restore**, select **Home Assistant Link**
  and sign in. Pick the backup.
- **The OneDrive copy:** on a computer, download the newest `.tar` from the Home Assistant backups
  folder in OneDrive to a folder that does not sync. Check its size matches what OneDrive shows.
  On the welcome screen select **Upload backup**, then **Select backup file**. Upload the `.tar`
  as it is; never unpack it. Delete the download once the restore is done.

Then:

1. Select every part: settings, history, every App and every folder.
2. Enter the encryption key from the emergency kit.
3. Select **Restore backup**. Don't refresh the page and don't unplug: the screen can read
   "Not found" for a while. That is normal.

**Worked:** the sign-in page appears and takes your usual name and password.

**"The provided encryption key was incorrect":** the key and the file can't be told apart here.
1. Check you entered the whole key, from the kit of the old system, not anything the new install
   showed.
2. If the key was changed after that backup was made, use the kit from before the change.
3. Try the other off-Pi copy (cloud or OneDrive), or download the same one again. A damaged or
   half-downloaded file gives this same message.
4. If no copy opens with any kit you have, try the next older backup on OneDrive and accept its
   cutoff as above. Never create a new home instead: that leaves nothing restored.

### 5. Check Home Assistant (5 minutes, you)

Settings, Apps: **Cain**, **Harness** (the calendar specialist) and **Keeper** each show as
running *(expected)*. Start one that isn't. On Cain's page, Watchdog is on.

Do not update any App from this page, even if one is offered. Cain sorts updates out once he is
back.

### 6. Check Cain (10 minutes, you)

Message Cain in Discord: "Are you there? The Pi was rebuilt."

- **He answers:** go to step 7. Tell him which step you came from (1, 2 or 4).
- **No answer in 10 minutes, or "Cain is waiting at a sign-in" reaches your phone:** open the
  Cain panel in Home Assistant's sidebar and sign in to Claude when it asks (the link opens in
  your browser; paste the code back). A sign-in older than the backup can lapse.
- **Still silent:** Settings, Apps, Cain, Restart. Wait 5 minutes and message him again.

### 7. Check the rest (15 minutes, you and Cain)

An answer from Cain proves Cain only. After a restore (step 4), check:

1. **The backup's date:** Settings, System, Backups shows the backup you restored with the date you
   chose in step 4.
2. **Known records:** a few things you know were there before the cutoff are there (an automation,
   a recent calendar receipt in Harness, a recent note Cain should know).
3. **Harness:** its status page says healthy, and Cain can tell you today's calendar events. A
   read only: change nothing.
4. **Keeper:** after its setup is redone (After step 7, point 2), its phone test passes as
   `RELEASING.md` describes it.

**You are done** when all four pass. A check you can't finish yet stays on Cain's list, with who
owns it, until it does. After step 1 or 2 only point 3 is needed.

## After step 7

None of this blocks Cain from answering. A laptop session does the work; your steps are named.

**After any hardware swap (step 2's board swap or step 4):**

- **The address may have changed.** A new board gets a new address from the router. If something
  at home can't find Home Assistant, give the new Pi the old address in the router.

**Only after a restore (step 4):**

1. **Shipping is paused until two keys are enrolled again.** Backups leave out Cain's deploy key
   and Ship key on purpose, so the rebuilt Pi makes new ones and no Ship tap can land until they
   are known again *(expected)*. `RELEASING.md`: "If the deploy key is remade, or GitHub loses it"
   and "If the Ship key is remade". Yours: an OK at your PC, and the Keeper confirm in the next
   point.
2. **Keeper is not armed.** Its Healthchecks key and the passwords of the backups it made are
   left out of backups too. `RELEASING.md`, "The Keeper's setup": steps 1a and 2, then the phone
   test *(expected to be all it needs)*. Yours: a new read-only key from Healthchecks, the confirm at
   the Pi, and the phone test.
3. **Reconcile** what you wrote down in step 4 as happened after the cutoff.
4. **The old drive:** once all of step 7 passed, decide whether anything newer needs recovering
   from it. Until you decide, it stays unplugged and intact.

## What you lose

Everything after the date of the backup you restored. With a nightly backup that is normally
under a day, but it is whatever gap step 4 showed:

- Home Assistant's history for that time.
- The calendar specialist's receipts and Undo for changes made in that time. The events
  themselves are safe in the calendars. A card may arrive a second time: answer the newest.
- Cain's notes that had not reached the record yet. The record itself lives on GitHub, not on
  the Pi.
- Media: check the backup's settings for media. If it is left out, nothing in the media folder
  comes back.

## What was checked, and what was not

Read from the live system on Dec 12, 2026, read-only:

- A full backup is made every night at about 5 AM, encrypted, and the last one finished that
  morning. It lists Home Assistant's settings and history, the share and ssl folders, and all 11
  Apps, Cain, Harness and Keeper among them.
- Three places hold it: the Pi (seven nights), OneDrive (seven nights) and Home Assistant Link
  (the newest only, 5 GB at most).
- The OneDrive copy of that backup is there in the Home Assistant backups folder, about 3 GB, its
  size matching the Pi's to the byte, and its information file lists the same 11 Apps.
- Home Assistant pushes to the phone when a nightly backup fails, and a morning check runs one if
  the night's didn't land.

Not verified: whether media is in the backup, and whether any of the above has changed since
Dec 12. Check the backup's settings before relying on them.

Owed by the restore test (due Dec 18):

- Opening each off-Pi copy with the key.
- Steps 3 to 7 end to end, with the time each takes.
- Every *(expected)*: tokens coming back, a moved drive booting unchanged, the Apps running after a
  restore, and the key and Keeper enrolment steps on a rebuilt Pi.
- Whether Cain's Claude sign-in survives a restore.
