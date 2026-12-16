# If the Pi dies: bring Home Assistant and Cain back

One page, in order, from "the Pi is dead" to "everything checked". Most of it works from a
phone. Step 3 needs a computer and a drive; restoring a OneDrive copy in step 4 needs a
computer too.

**What is proven, and what is not.** On Dec 13, 2026 the Dec 12 nightly backup was restored on a
practice machine: a PC, not a Pi, with no network. Home Assistant's settings and history, and the
Apps' stored data and settings, came back. Cain, Harness and Keeper did not start there, so a
working recovery has not been seen yet. Anything marked *(expected)* is what should happen on a new
Pi but has not been seen.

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
| The backup encryption key | The backup emergency kit, the text file Home Assistant had you download, kept outside Home Assistant, or your own saved copy of that key. If the key was ever changed, also the older kit: a backup made before a change opens only with the key from before it. |
| Your Home Assistant Link sign-in | Only this sign-in shows the cloud copy during a restore. |
| A Raspberry Pi 5 and a drive of 128 GB or more | Yours to get or borrow. Use a Pi 5: the backup holds Cain, Harness and Keeper as programs built for its processor, and on the practice PC they did not start. Whether they would start on other hardware has not been tried. The official Pi 5 power supply is the one to use if you have a choice. |
| Working internet at the new Pi | Home Assistant refuses to restore without it. |
| A computer with Raspberry Pi Imager | For step 3, and to download a OneDrive copy in step 4. |
| Your Home Assistant name and password | Unchanged: they come back with the backup. |

What comes back with the backup: Home Assistant's settings and history, and the Apps' settings and
data. What is left out on purpose and has to be set up again (step 7): Cain's deploy key and Ship
key, and Keeper's Healthchecks key and the passwords of the backups it made. Cain's Claude sign-in
may need redoing (step 6). `RELEASING.md` has each.

## The steps

### 1. Make sure it is the Pi (5 minutes, you)

Signs: the Home Assistant app can't connect at home or away, Cain is silent in Discord, and the
outside heartbeat alert has reached you.

Unplug the Pi's power, wait 10 seconds, plug it back in, wait 5 minutes.

- **Worked:** the Home Assistant app opens. Cain, the calendar specialist and Keeper start by
  themselves. Go to step 6.
- **Still dead:** go to step 2.

### 2. Board or drive? (10 minutes, you)

Try another power supply first, the official Pi 5 one if you can get it.

- **The drive is fine and the board is dead:** put the same drive in another Pi 5 and power it.
  It should come up as it was, with nothing restored and nothing lost *(expected)*. If the Home
  Assistant app can't find it after 10 minutes, do "Find the new Pi" below. Then go to step 6.
- **The drive is dead, or you can't tell:** go to step 3 with a new drive. Keep the old drive
  unplugged (the rules above).

**Find the new Pi.** A new board may get a different address from the router.

1. Check the network cable is in at both ends and its lights are on.
2. Open the router's list of devices, find the Pi, and open `http://<its address>:8123`.
3. Not in the list? Try another cable and router port, and restart the Pi. Still not there: put a
   screen on the Pi, which shows its address or what stopped it.
4. If things at home still look for the old address, give it to the new Pi: check in the router
   that nothing else is using it, then reserve it for the new Pi and restart the Pi.

### 3. Put Home Assistant OS on the new drive (30 minutes or more, you, at a computer)

1. In Raspberry Pi Imager choose **OS**, then **Other specific-purpose OS**, **Home automation**,
   **Home Assistant**, and the Home Assistant OS for the Pi 5. Choose the new drive, **Next**,
   **Write**.
2. Put the drive in the Pi. Plug in a network cable to the home router (it needs internet), then
   power.
3. From a phone or computer on the same home network, open `http://homeassistant.local`. If it
   doesn't open, do "Find the new Pi" in step 2.
4. A fresh install first shows **Preparing Home Assistant** while it downloads. It often takes 20
   minutes and can take longer: keep waiting while that screen is up.

**Worked:** the welcome screen shows. Do not select **Create my smart home**: go to step 4.

### 4. Restore the newest good backup (about an hour, you)

**First, list the copies, newest first.** Open the Home Assistant backups folder in OneDrive and
write down the date of every nightly backup there. The cloud copy (Home Assistant Link) is one more:
the latest it has, normally the same night as OneDrive's newest. Its date shows once you pick it on
the welcome screen, before anything is restored.

**Work down that list, newest first**, whichever place each copy is in. For the one you are about
to restore, write down three things: where it came from, its name, and its date and time. Anything
on the Pi that changed after that time is not in it (What you lose, below). Accept that cutoff
before you press Restore, and write down what happened since then that needs putting back by hand.
If you move on to an older copy, accept the new cutoff again first.

- **The cloud copy:** on the welcome screen, under **Or restore**, select **Home Assistant Link**
  and sign in. A phone is fine.
- **A OneDrive copy:** on a computer, download the `.tar` to a folder that does not sync. Check its
  size matches what OneDrive shows. On the welcome screen, under **Or restore**, select **Upload
  backup** and choose the file. Upload the `.tar` as it is; never unpack it. Delete the download
  once the restore is done.

Then, in one visit (after a reload the page asks for the file again):

1. Check the date on the screen is the one you wrote down.
2. Select every part it offers: settings, history, every App and every folder.
3. Enter the encryption key from the emergency kit.
4. Select **Restore backup**. Don't refresh the page and don't unplug: the screen can read "Not
   found" for a while. The practice restore took 17 minutes after the upload; Home Assistant says up
   to 45.

**Worked:** the sign-in page appears. Your usual name and password should work *(expected)*.

**The key is refused:** nothing has changed, and you can try again.
1. Check you entered the whole key, from the kit of the old system, not anything the new install
   showed.
2. If the key was changed after that backup was made, use the kit from before the change. An older
   backup only helps if you have the key it was made with.
3. Download the same copy again, or use the other place's copy of the same night. A damaged or
   half-downloaded file can give this same message.
4. Go to the next copy down your list, and accept its cutoff as above.

**"Restore failed":** the cause may be the setup, not the backup. Before going to an older night:
1. Fix the setup: check the Pi's internet, stay on the same page, and upload or pick the copy again.
2. Download the same copy again, or use the other place's copy of the same night.
3. Only when every copy of that night has failed, with the internet working, go to the next night
   down your list, accept its cutoff, and write down why the newer one failed.

If older nights fail the same way too, it is the setup, not the backups: stop going further back and
follow the next paragraph.

**Every copy tried with every kit you have, and none opens:** stop there. Keep the old drive and
every backup file exactly as they are. Write down which copies and which kits you tried. Recovery
stays open, and a laptop session takes it from there, starting with the old drive. Never select
**Create my smart home** to get past this: that leaves nothing restored.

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

### 7. Set the keys up again and check the rest (you, Cain and a laptop session)

An answer from Cain proves Cain only.

**After step 1 or 2** nothing was restored, so only checks 3 and 5 below are needed.

**After a restore (step 4), set up again first, in this order.** Cain should answer while this is
open *(expected)*, but nothing can be shipped and Keeper guards nothing until it is done. A laptop
session does the work; your part is named.

1. **Cain's deploy key.** Backups leave it out, so the rebuilt Pi makes a new one. `RELEASING.md`,
   "If the deploy key is remade, or GitHub loses it". Yours: an OK at your PC.
2. **Cain's Ship key**, also remade. `RELEASING.md`, "If the Ship key is remade". Yours: its
   confirm, with the next point.
3. **Keeper.** Its Healthchecks key is left out too. `RELEASING.md`, "The Keeper's setup": steps
   1a, 2 and 3, and any other step Keeper's log asks for *(expected to be all it needs)*. Yours: a
   new read-only key from Healthchecks, the confirm at the Pi, and the phone test.

**Then check:**

1. **The right backup:** compare the three things you wrote down in step 4 with what came back.
   The newest entries in Home Assistant's history stop at that date and time, and then start again
   after the restore. A backup being in the Backups list does not show it was the one restored.
2. **Known records:** something you know changed shortly before the cutoff is there (an automation,
   a recent calendar receipt in Harness, a recent note Cain should know).
3. **Harness:** its status page says healthy, and Cain can tell you today's calendar events. A
   read only: change nothing.
4. **Keeper:** its phone test, from the set-up above, reached your phone and is confirmed.
5. **Zigbee devices** answer. They stay silent until the Zigbee radio stick is plugged into the
   new Pi.

**You are done** when all of them pass. Until then recovery stays open: each unfinished check stays
on Cain's list, with who owns it.

**Last, after a restore:**

- **Reconcile** what you wrote down in step 4 as happened after the cutoff.
- **The old drive:** decide whether anything newer needs recovering from it. Until you decide, it
  stays unplugged and intact.

## What you lose

Whatever changed on the Pi after the backup you restored was made, unless the old drive can still be
read. With a nightly backup that is normally under a day, but it is whatever gap step 4 showed:

- Home Assistant's history for that time, and any settings changed in it.
- The calendar specialist's receipts and Undo for changes made in that time. The events themselves
  are in the calendars, not on the Pi. A card may arrive a second time: answer the newest.
- Cain's notes that had not reached the record yet. The record itself is on GitHub.

Whatever the backup did not hold is gone too, whatever its date. The nightly one holds settings,
history, the Apps and the share and ssl folders. It does not hold the media folder.

## What was checked, and what was not

**Read from the live system, read-only, on Dec 12 and 13, 2026.** Check again if this page is old.

- A full backup is made every night at about 5 AM, encrypted. The Dec 12 and 13 ones finished, each
  with settings and history, the share and ssl folders, and all 11 Apps.
- Three places hold it: the Pi (seven nights), OneDrive (seven nights) and Home Assistant Link (the
  latest only, 5 GB at most; the Dec 13 backup is 2.9 GB).
- The live Pi is a Raspberry Pi 5.

**Proven by the restore test on Dec 13, 2026** (Home Assistant OS 18.4, in a virtual PC cut off from
every network):

- The key in use opened the Dec 12 backup, and every part of it could be read. The file came from
  the Pi; OneDrive lists the same size, to the byte.
- 73 automations, 14 scripts, 13 areas and 4 people came back, the same counts as the live system,
  with history up to the minute of the backup, and the data and settings of every App.
- A wrong key was refused at once and changed nothing.
- The upload took 3 minutes and the restore 17, on a slow machine.
- Home Assistant's internet check had to be set aside for the test. A real restore needs the
  internet.

**Read from Home Assistant's own text** for the version in use (2026.12.2): the button and screen
names in steps 3 and 4.

**Not proven yet.** These need a second Pi 5:

- Cain, Harness and Keeper starting after a restore, and Cain's Claude sign-in surviving one.
- Signing in to the restored system with the usual password.
- Restoring from the OneDrive and Home Assistant Link copies themselves. Neither was opened.
- A moved drive starting unchanged in another Pi 5.
- The key and Keeper set-up in step 7 on a rebuilt Pi, and whether the router can give the new Pi
  the old address.
