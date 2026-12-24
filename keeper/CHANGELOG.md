# Changelog

## 0.4.0

- **A new Harness version that never ran is now put back by itself, once.** When Cain asks at the start of a Ship run, Keeper makes its own backup of Harness. If the new version then never ran, Keeper has Home Assistant restore that backup.
- **Never ran means both:** Home Assistant never showed it started (it is in error, or still starting, at every look), and it never answered Keeper once since the install. If Home Assistant ever showed it started, or it ever answered, Keeper only tells you and never puts it back: a version that ran may have sent messages or changed the calendar, and a restore would wipe that and have the old version do it again.
- **What a restore means:** the old version comes back with Harness's data and settings as they were at the backup, minutes before the install. Anything Harness wrote after that is lost. The message says so.
- **Two messages now.** The first says the new version isn't working, as before. Once that has gone out, Keeper decides and adds one line: that it asked for the restore, or that it didn't and why. Healthchecks doesn't alert a second time for a check that is already down, so that line shows in Healthchecks, not on your phone.
- It only tells you whenever it can't be sure: no backup was asked for, a second Ship run asked while the backup was being made, the backup was made over 5 minutes before the install or is over an hour old, another version was installed after it, a version has worked since, Harness had anything waiting to go out at the backup or a count of its outward work moved or couldn't be read after it, the version was stopped, anything changed at the last moment before the ask, the backup or its key is missing or not whole, Keeper or Home Assistant was restarted or away in between, something else is installing, updating, backing up or restarting, less than 1 GB is free, or its checks took over 5 minutes. The line gives the reason.
- Never twice: one restore per bad version, remembered for good. If the old version doesn't come back working, or not as the same build, Keeper adds one line and does nothing more; a later rebuild of that version is then judged on its own.
- Keeper keeps its two newest backups of Harness and deletes only older ones it made itself. Home Assistant's own backups are never touched.
- Nothing happens until Cain asks for the backup, which comes in a Cain update, and `harness_alert` must be set. Nothing for you to do.

## 0.3.0

- **Keeper now notices by itself when a new Harness version doesn't come up working**, and tells you once on your phone, without Cain or Discord. It says once more when Harness has worked again for 15 minutes.
- It waits 15 minutes before it says anything, so a slow start is quiet, and restarting Harness is not taken for an install.
- If Healthchecks can't be reached, the message waits and goes out once it can, even if Harness has come good meanwhile, and Keeper restarting doesn't lose it.
- If you change `harness_alert` while Harness is still in trouble, the new check is told; "working again" only goes to a check that was told about the trouble.
- It only watches: it never restarts, installs or restores anything.
- **Off until Harness has its own alert check in Keeper's settings** (`harness_alert`; the steps are in Keeper's documentation). Adding it leaves the phone test and Cain's own alert as they are.
- As after every Keeper update, any rollback drills recorded for Cain have to be run again. Once is enough, after the Keeper updates now being built are all in.
- Keeper's description no longer says it puts a bad install back by itself. It doesn't today.

## 0.2.0

- Keeper now reads what the calendar App (Harness, from 0.29.0) reports about itself: the version and build it runs, and a few counts, such as messages not sent yet and messages given up on.
- It only reads and writes to its own log, on lines starting `report:`. Only a version, a build id, a status word from a fixed list and counts are ever written there; a report holding anything else is logged as unreadable and none of it is shown. It checks no install of Harness, rolls nothing back, stops nothing and pages nothing. Rolling back from these readings comes in a later version.
- It reads only Harness's own report on the internal App network, at its own name and `/report`: the `report` option names the App (and optionally its port), never an address, and any other entry is dropped and never read.
- A report that answers too slowly is given up on after 5 seconds, and a slow lookup of the installed version never holds anything up. The installed version is asked again every 10 minutes, while it differs from what Harness reports, and (at most once a minute) after a lookup failed, and a difference never hides a status change or a rising count.
- Nothing for you to do. The new `report` option is filled in already; emptying it switches the reading off.

## 0.1.18

- Fixed: `backup-check` on your Pi stopped at a compressed system log inside Keeper's own software image (`eipp.log.xz`,
  which Debian ships), since Keeper can't open xz files and refuses what it can't read. The image is built from Keeper's
  public code before any key exists, and nothing Keeper writes ends up in it, so inside the image only, a file Keeper
  can't open is now searched as raw bytes and counted instead of failing the check. Keeper's data, its settings and the
  rest of the backup are checked exactly as before. Run `backup-check` again after updating (scan 4).

## 0.1.17

- Fixed: `backup-check` on your Pi's full-size backup. Keeper 0.1.16 read the whole 100 MB test backup and its unpacked App image into memory at once, and the system stopped Keeper's service for using too much memory. The check now reads the backup from a file a piece at a time, unpacks it once as it goes, and stays small: about 55 MB on a test backup of 118 MB that unpacks to 330 MB.
- It still checks exactly what it checked before, every byte of every layer, including a value split between two pieces.
- The scan now runs in its own process with its own memory limit. If it is stopped anyway, Keeper keeps running, counts the check failed, removes its test files, deletes the test backup and tells you the scan was killed (out of memory), with the backup's size.
- The check has hard limits: 4 GB unpacked in all and 6 layers of nesting. Past either, it fails and says which limit.
- `backup-check` now waits up to 10 minutes, says it is running, and tells you in plain words what happened: passed, why not, Keeper not running, or Keeper stopped while scanning (that restart counts the check failed and deletes the test backup). No more bare "the keeper's service didn't answer".
- Run `backup-check` again after installing: a pass from 0.1.16 or earlier no longer counts.
- Keeper's DOCS: the backup check runs at full device size under a memory limit before it goes on a runbook; the container on your Pi is `app_0fcc2575_keeper`; the SSH user is `hassio` with `sudo`; scp is closed, so scripts are piped over ssh.
- Review fixes: the check now knows the compressed App image has ended from the unpacker's own end signal. A valid backup whose stream ends exactly on an internal piece boundary can no longer fail by mistake.
- A key value split between a tar header (or its padding) and a file's contents is now found.
- The unpacker now waits until the check has read each piece it produces. A very compressible backup stays small: 2 GB of zeros scans in about 55 MB. The 4 GB limit is counted as each piece arrives, and memory is checked on every piece.
- The scan process can no longer leave the check hanging. Too much output, an early exit or a stuck pipe ends the check at once with a plain reason. The scan exits by itself if Keeper's service goes, and the system is asked to stop the scan, not Keeper, when memory runs out.
- A killed scan now says "killed (signal 9)", adding "likely out of memory" only when its memory was near its limit. A scan that ran out of time says so.
- The whole check has one 8-minute deadline, inside `backup-check`'s 10-minute wait, and says which step ran out of time.
- One check at a time: a second `backup-check` while one runs says "a backup check is already running".
- Every limit's message names the step, the limit, what was seen and what to do. Each check logs the test backup's size. `backup-check` reads the cause of a failed request from its error code, and names the code when it can't tell.
- Keeper's DOCS: device check 15 adds three runs (under a memory hog, with an all-zero image, with Keeper restarted mid-scan), each run's peak memory and duration recorded. The follow-ups (a cgroup memory limit, a download cap from free disk) are noted.
- Last review fixes: a test backup that your Home Assistant finishes after the check gave up on it is now found and deleted. If it doesn't show within a minute, `backup-check` names it, Keeper keeps looking for it for an hour, and every start deletes any backup named like a test backup. A second `backup-check` stays "already running" until that cleanup is done, and the answer still comes inside the 10-minute wait.
- A slow device can no longer fail the check by mistake while the unpacker waits for the check to catch up.
- "likely out of memory" now reads every memory sample the scan reported, its latest and its peak, so a long scan's kill is named right.
- A key value inside a tar's long-name, long-link or pax record is reported by the tar itself, and a value straddling a file's edge is reported even when a copy sits inside the file. Long-link records are now read instead of failing the check.
- Stopping the scan now stops everything it started. If Keeper can't ask the system to stop the scan first when memory runs out, it says so in its log and goes on.
- Keeper's DOCS: the scan's memory bound stated, the scan's own memory limit called a sampled check (the system is the hard limit until a cgroup limit lands), device check 15's runs named as what lets `drill_followups_open` go off, and two follow-ups noted: a cgroup limit in the tests' workflow and the tests run on ARM.

## 0.1.16

- Closed: the secret scanner's coverage. The backup check now searches every byte of Keeper's test backup for the kept key, the old key, their fingerprints and every sentinel, including the gzip header, tar header fields, padding and anything after an archive's end. It finds the end of the gzip stream itself and checks its CRC and length: a second gzip stream, a wrong trailer or anything but zeros after it fails the check. The test value it plants must be found once, inside a file, and nowhere else. Values shorter than 16 characters are no longer searched for, so a short fingerprint can't match by chance. Every failure names the layer, the byte and what matched. It also proves the drill flags' spent list stays out of the backup.
- Closed: a bare 401 taken as a revocation. The old key counts as revoked only on Healthchecks' "wrong api key" answer, on a 401 or a 403. A bare 401, even repeated, is not proof: Keeper says so in its log, pages you once for that tap, and you tap again later. Keeper reads at most 4 KB of the answer, for at most 3 seconds.
- Closed: the pending lock's bound. A step that never answers now lets go of Keeper's lock 3 minutes after it took it, at once, before anything else, and the next request goes ahead. A step that lost the lock can never write over the next one. If Keeper can't save the late record, it keeps it in memory and refuses that request until it can.
- While anything is late, Keeper holds every change it would make in Home Assistant (claims, cancels, restores, backups and their deletes) until it has checked that nothing of it is still running. Reading and status go on.
- Run `backup-check` again after installing: a pass from before 0.1.16 no longer counts, since the scan is wider. The accepted limits (version 7) and the backup exclusion are unchanged.
- Keeper's DOCS: the drill-plan follow-ups are closed and only the device checks remain before `drill_followups_open` goes off; the container name is found at run time (`addon_` or `app_0fcc2575_keeper`); the drill card is refused in quiet hours, not held; the drill mark is 0644; the limits text is version 7; a drill armed for the wrong version blocks Cain's installs until Clear the drill.
- RELEASING.md: a Drill releases section and notes on reaching the Pi.

## 0.1.15

- Keeper now ties each install to the Home Assistant job that made it. It watches, rolls back and counts a drill only for that install; a start of the same version with no such job is not covered, and you are paged.
- An install that was approved but never reached Home Assistant, or an approval Cain's link never used, now ends by itself as a hard stop: you are paged, the backup is kept, and nothing installed later counts under it.
- A cancel that Keeper couldn't confirm still stops the install from being covered, and Keeper ends it at its next check.
- Keeper never deletes a backup while its install is still running or might still start, and it checks the backup is still there right before the install.
- A backup that finished after Keeper stopped waiting for it is never used for a rollback, whatever it later shows.
- A drill's one-time number is now also kept in a folder left out of Keeper's backups, so restoring Keeper can't make it usable again.
- Keeper's backups now leave out that folder too, so run `backup-check` again before arming.
- The "Accepted limits" text is now version 7, so you accept it again with `accept-limits`.
- Keeper's DOCS list this round's device checks in order; keep `drill_followups_open` on until they are done.

## 0.1.14

- A drill now needs proof before it counts: Cain's link must tell Keeper it wrote the drill mark for that install, and the failure Keeper sees must be the one the drill was armed for. A rollback of an install merely labeled a drill no longer counts.
- Each drill tap can arm only one install, ever: Keeper remembers every drill tap's one-time number and refuses it a second time, even after Cain is restored from a backup.
- Keeper tells Cain, when asked at his start, whether an install is a drill it is still watching, so a reinstall or restart of a drill version outside the drill starts normally.
- New option `drill_followups_open`, on by default: Keeper stays not armed until you turn it off, once the drill plan's follow-up fixes have landed. Turning it off keeps the drills already recorded.
- The drill runbook now has you check, after the first drill, what the restored backup held and that no drill flag or mark is left on Cain.

## 0.1.13

- Keeper can now be drilled for real: a drill card from Cain's link, with one button, Arm the drill. Only your tap on it arms the next install of Cain as a drill, and that version then fails on purpose (it stops at start, or reports a failed check), so Keeper must roll it back and record the drill.
- With no tap nothing changes: every install is a normal one.
- Keeper's DOCS now carry the whole drill runbook: the order of installs, each release and tap, what Keeper must show for each case (stops at start, failed check, a restart of Keeper during the watch, and a healthy install), and your setup steps after the drills.
- A new read-only command in Keeper's container, `drill-state`, shows each install Keeper watched, its two drill records and why it isn't armed yet, for the reads before and after each drill.
- When a drill is recorded, Keeper's log now says what it stays bound to: Keeper's version, its options, the kept Healthchecks key and Cain's verdict probe.

## 0.1.12

- Keeper's own backups of Cain are now protected with a key only Keeper holds, so his options and data are no longer kept in clear on the device's disk. Home Assistant's backup page shows them as protected, and you can't open them by hand: Home Assistant's own pre-install backup, with your key, stays your way back by hand.
- If Keeper loses its data (a reinstall or a restore of Keeper), it can't roll back from the backups it kept, and an install it covered is reported to you once as not protected.
- Keeper's backups leave out the folder where it keeps those keys, and the backup check now proves it. Run `backup-check` again before arming.
- The "Accepted limits" text is now version 6, so you accept it again with `accept-limits`.

## 0.1.11

- A backup that finished after Keeper stopped waiting for it is now kept for safety only: Keeper never rolls back from it, and an install that has only that backup is reported to you once as not protected.
- If a backup delete or another change Keeper started gets no answer, Keeper waits at most 3 minutes, then lets other requests through and tells you once. Asking again reports what happened instead of trying again.
- When Keeper has no room for its backup, the install is refused and stays refused. There is no longer a way to install without Keeper's rollback: free some space, or choose another way yourself.
- An install Keeper can't match to its own Ship run, or that has no backup it can use, now pages you once instead of only showing in the log.
- The "Accepted limits" text is now version 5, so you accept it again with `accept-limits`.

## 0.1.10

- The backup check now fails unless it can prove what it read: every test file is read back before the test backup, a marker that must appear exactly once is placed outside the excluded files, the download must match the size Home Assistant reports, and any archive it can't fully open (cut short, encrypted, or a format it doesn't read) fails it. A check that was interrupted counts as failed, and its test backup is deleted at the next start. A pass only counts for the backup exclusion this version ships.
- The old Healthchecks key counts as revoked only when Healthchecks answers it with "unauthorized" (or its own wrong key answer), never a bare "forbidden". The kept old key is deleted as soon as that check passes, and is only kept at all inside the backup exclusion. When Keeper never kept the old key, the card and Keeper's state say it rests on your tap only.
- Kept backups now get 2 hours 30 minutes before any cleanup, and their limits apply only while a cleanup may run; a cleanup that is held up says so in the log.
- A backup that finished after Keeper stopped waiting for it is found by its name and kept under the cleanup's rules, and a request whose change is still going through when its time runs out answers "pending" and finishes rather than failing.
- For a first backup, Keeper now wants 2 GB free (or 1 GB plus the App's image size when it knows it).
- Keeper watches an install only as the Ship run's own attempt and backup.
- The "Accepted limits" text is now version 4, so you accept it again with `accept-limits`.

## 0.1.9

- Keeper covers only the first 15 minutes after an install, and now says so on its card and in its docs.
- Cancelling a Ship pass, or a claim running out unused, no longer deletes the backup taken for it, since Home Assistant may be starting an install at that moment. Keeper logs "ended; backup kept" with the backup's name.
- Kept backups are tidied up by Keeper itself, and only its own: never within 2 hours of a claim ending, never while an install runs, at most two kept, none older than about 3 days. Your own backups are never touched.
- Before each new backup Keeper checks there is room for it. If there isn't, the install is refused and you are paged.
- New command `backup-check`: Keeper makes a test backup of itself and checks no key file or key is in it. Entering the Healthchecks key with `hc-key` waits until it has passed.
- Keeper won't arm until you confirm the old Healthchecks key was replaced, by tapping the card Cain posts naming it. Where Keeper still has the old key, it first checks Healthchecks turns it down. Each Healthchecks check now needs its unique key in `hc_unique_keys`.
- The code for confirming the Ship key is only printed when you ask for it with `key-code`, and codes from earlier versions no longer work.
- The "Accepted limits" text is now version 3, so you accept it again with `accept-limits`.

## 0.1.8

- The "Accepted limits" text is now version 2, so you accept it again with `accept-limits`. It says plainly that a refused or failed Ship run can leave a live claim for up to 30 minutes, so never install Cain from Home Assistant's page while a Ship run is live or until Keeper's log shows no live claim, and that a broken phone channel in Healthchecks goes unseen until your next phone test or drill.
- Keeper logs when each claim starts and when it ends, with its deadline, and a second Ship run on the same tap is refused naming when the live claim runs out.
- While the old `hc_api_key` option is still in Keeper's options, Keeper won't arm and refuses `hc-key`. Remove it, then make a new read-only key in Healthchecks, since earlier backups may hold the old one.
- The kept Healthchecks key file is private from the moment it is written.
- A cancel from Cain's link is refused while Home Assistant shows an install of Cain, or any job on Cain Keeper doesn't recognize, or can't say; the claim and its backup are kept. An unused claim's backup waits one more check before it is deleted.
- Keeper can't hang on a slow Home Assistant answer while it handles a claim, a cancel or an armed check, and a claim that waited past its deadline is refused.
- New option `drill_days` (1 to 14, default 14): how long the phone test and the missed-heartbeat drill count, with a reminder in Keeper's log a day before each is due.
- The code for confirming the Ship key again is printed at start only when it is needed; otherwise ask for one with `key-code`. If Cain's link turns down Keeper's enrollment, Keeper says so in its log and prints a code.

## 0.1.7

- The Healthchecks key is no longer an option. You enter it once at the device with `hc-key` (the key typed in, never on the command line). Keeper checks it is the read-only key and sees your checks before it keeps it, keeps it where only Keeper reads it, and leaves it out of backups. Remove the old `hc_api_key` option: until you do, Keeper's log reminds you at every start.
- Two limits of Keeper's design are now written in its docs ("Accepted limits"): an install of the same version made from Home Assistant's own page during a Ship run counts as the Ship run's, and a page that stops reaching your phone after a drill can go unseen for up to 14 days. You accept them once with `accept-limits`; Keeper won't arm until you do.
- A cancelled Ship whose cancel got lost no longer leaves a backup behind: an unused claim's backup is deleted when it runs out, unless an install of Cain is still running.
- One drill at a time: while the phone test or the missed-heartbeat drill runs, Keeper isn't armed and turns installs away. A restart or an install during a drill cancels it, so run it again.
- The phone test is confirmed in one go, naming every check, and the missed-heartbeat drill now waits for Healthchecks to show the check down and then up again.
- If Keeper's state is restored from a backup, Cain's link notices and waits until you confirm the Ship key again with the fresh code Keeper prints at start.
- New option `hc_unique_keys`, only if Keeper matches the wrong Healthchecks check.

## 0.1.6

- Keeper now takes only a read-only Healthchecks key. A key that could change your checks is refused, Keeper won't arm with it, and you are paged once to swap it for the project's read-only key.
- If the read-only key hides which channels a check pages, you confirm each check yourself at the phone test: `phone-confirm` now names each check whose page reached your phone, and Keeper arms on that.
- A new drill before arming, the missed heartbeat: Keeper stops its heartbeat until Healthchecks pages you, and you confirm the page reached your phone within an hour. Arming needs it within the last 14 days, and it lapses with the phone test.
- Confirming the Ship key, the phone test and the drill now needs a one-time code that Keeper prints in its log, and these commands work only from inside Keeper itself.
- An install seen during its claim is watched its full 15 minutes even past the claim's deadline, and an install of a different version than the one claimed pages you as unprotected and is never rolled back.
- A backup Keeper made for an install that was called off, or never claimed, is deleted. If it can't be deleted, Keeper's log names it so you can delete it by hand.

## 0.1.5

- Keeper never sends a restore twice. If Home Assistant turns a rollback down, fails it or doesn't answer, Keeper pages you "unresolved", keeps checking without touching anything, and tells you once it knows.
- An install is covered only once Cain's link claims Keeper's acceptance as the Ship run starts. An acceptance not claimed within 30 minutes, or a claim with no install within 30 minutes, ends with a line in Keeper's log. An install Keeper sees outside a live claim pages you as unprotected and is never rolled back.
- Keeper accepts no install until you confirm its Ship key at the device with `key-confirm`, at first setup too, and again after its state is lost or restored. Cain's link also checks Keeper's key against the fingerprint kept in the repository.
- New option `hc_api_key`: a Healthchecks API key. Keeper reads each check's timing, status and notification channels with it, and can't be armed without it, while a check's timing is outside the limits in its docs, while a check has no channel or is paused, or once the settings change after your phone test.
- The phone test now lasts 14 days. A page that Healthchecks hasn't taken within 10 minutes closes the gate until a new phone test.
- Registering an install answers at once and Cain's link checks back while the backup is made, so nothing waits on one long request.

## 0.1.4

- A Ship install now starts only after Keeper has made and checked Cain's backup. Keeper answers the registration only once that backup is complete, and Cain's Ship run waits for that answer. If the backup fails or takes over 4 minutes, you are paged "unprotected" and nothing is installed. Each acceptance covers one install only.
- Keeper no longer sends a restore a second time on its own until a drill on the device has recorded what Home Assistant's restore job is called. Until then a turned-down restore is "unresolved", and you are paged.
- Keeper remembers the first Ship key it sees and tells you its fingerprint. A different key in its options is refused until you confirm it at the device with `key-confirm`.
- The dead-man check now only says "alive" while Keeper's checks are actually running. If they stall for 3 minutes, the dead-man check pages you.
- The phone test now pages the dead-man check too. It lasts 30 days, and lapses when you change a Healthchecks option or a page fails to reach Healthchecks. Each check must be its own Healthchecks check.
- If an install passes but chat was down for most of its 15 minutes, you are paged so you can roll it back by hand. Keeper doesn't roll it back.
- A Ship tap from before Keeper's state was created (a fresh install or a restore of Keeper) is refused.

## 0.1.3

- Keeper now checks your Ship tap itself. An install is registered with the signed token from your tap, and Keeper checks its signature with Cain's public Ship key (the new option `ship_public_key`). A made up or reused registration is refused, each tap counts once per App, and Cain starts only one Ship run per tap.
- Nothing writes Keeper's options during a Ship any more. Cain's link registers the install with Keeper directly, and Keeper takes the App-only backup itself.
- A rollback counts as done only when Home Assistant's restore job says it finished. If Cain is seen coming back at the old version without that, or the restore call got a server error or no answer, you hear "unresolved" and Keeper never restores again by itself. A restore is sent a second time only when Home Assistant turned it down before starting anything.
- A Discord outage can no longer cause or fail a rollback. Keeper decides on whether Cain is running and alive; whether chat is connected is only reported ("chat not connected (degraded)").
- With more than one App watched, each needs its own alert check. A new dead-man check (`hc_deadman`) pages you if Keeper itself dies. Arming now also needs a phone test: Keeper pages you once as a drill, and you confirm it reached your phone (good for 60 days).
- Keeper no longer keeps its own copy of its tokens and Healthchecks addresses: if they disappear from its options, it is simply not armed until you put them back.

## 0.1.2

- A rollback is sent a second time only when the first provably never ran: the Supervisor answered it with an error, or the restore job it named is seen ended with errors while the App isn't back. Anything unclear is "unresolved": Keeper never restores again by itself, keeps checking on every poll, and tells you once more when it knows how it ended.
- Keeper counts a rollback as done only from its restore job, or from seeing the App stop and come back at the old version, never from the version alone.
- No secret in Keeper's options any more: an install's registration carries only a fingerprint of your Ship tap, its pull request, its commit and when it runs out. Keeper refuses one that has run out or isn't in that shape, and never writes its own options.
- Keeper's tokens and Healthchecks addresses are kept in its own storage, so options that lost them keep working, and Keeper says so in its log.
- Each App can have its own alert check (`hc_failed`), and Keeper checks every 5 minutes, without paging you, that each alert check still answers. "Armed" now holds only while the heartbeat and every alert check answered in the last 10 minutes and no alert has been stuck for over 2 minutes; it comes back by itself after an outage.
- Cain's readiness counts as failing only after it has been ready once since he started, and after a rollback Keeper waits 5 more minutes once if Cain is running but Discord isn't connected yet. A long Discord outage can still fail an install check, and then you hear it.

## 0.1.1

- A rollback is never started twice. Keeper keeps the Supervisor's job for each restore and, if it loses track of one (no answer, or a restart), checks that job and Cain's version before doing anything more. If it still can't tell, it stops and tells you ("unresolved") instead of restoring again.
- Every rollback reaches your phone: an alert as soon as it starts, and the all clear only once the old version is running and healthy again.
- An install whose registration changed Keeper's own tokens or Healthchecks addresses is refused, and Keeper keeps the ones it had. Each registration counts once: it is spent, cleared from Keeper's options, and refused if it comes back.
- A password-protected backup is refused before the install, since Keeper can't restore it. Ship backups are made without a password.
- Keeper now asks Cain's readiness address (/ready), not his liveness one.
- "Armed" now also needs Keeper's heartbeat to have reached Healthchecks in the last 10 minutes. A rollback where Cain keeps restarting counts as failed ("gave up").

## 0.1.0

- A new App, Keeper. After every install of Cain it checks him for 15 minutes, and if the install is bad (he stops, keeps failing his health check, or his own check says so) it puts back the backup taken just before the install, by itself.
- Every install is registered with Keeper first, by the Ship job. A version change nobody registered is never rolled back, and you hear about it.
- Keeper tells you without Cain, through two Healthchecks.io checks you set up for your phone: when it rolled something back, when it couldn't, when an install couldn't be protected or never started, and when Keeper itself stops.
- A rollback loses only what that App wrote after the backup. Home Assistant, your other Apps and shared folders are left alone.
- "Ship it with that risk" can go ahead only once Keeper is armed for that App, after two drills have rolled back for real and the two checks are set. Until then it stays refused, as now.
- Options to set: the two Healthchecks ping URLs and a token for Cain (DOCS.md says how).
