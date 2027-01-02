#!/bin/bash
# The App's alarms to Dane, sent by root and never through his session, so they reach him when
# his session, the broker or Discord is what failed (C1 second review, must-fix 2):
#   - Discord: his bot, through alert.sh (root's copy of the token). Once per alarm, tried again
#     at each tick until it goes through.
#   - Home Assistant: a local webhook whose id is the App's notice_hook option, a random id only
#     root here and Home Assistant's admins know (never one Cain could work out). One automation
#     there turns each post into a push to his phone only, tagged by group so the next replaces
#     it (no persistent notification: every Home Assistant user in the house sees those); that is
#     all the webhook can reach (DOCS.md, "If Cain stops"). The App keeps homeassistant_api off on
#     purpose: the Supervisor's own route to a notification needs it, and it would hand every
#     root process here, and the old way's root session, the run of all of Home Assistant. Sent
#     again daily while the alarm lasts, and at once when the hook is set or changed. A probe
#     daily, and at once when the hook is set or changed (no notification: the automation only
#     notes the time in a helper, input_datetime.cain_alarms_checked), is read back without Dane
#     (Cain's fourth service review, must-fix 6): the App can't read Home Assistant itself (no API
#     access, above), so it asks Cain to read the helper through his read-only connector and write
#     what it says into his folder ($READ), and checks that against the probe's time. Shown to
#     move, the channel counts as proven ($PROVEN, which the move to his own user waits for: the
#     run script); read and not moved, Dane hears from his bot (the "phone" group) and Cain files
#     it for the laptop session. Until notice_hook is set, alarms go to Discord only, and reach
#     Home Assistant once it is.
# Alarms are kept per group, so one never erases another: "stop" (why he isn't running now:
# stopped, paused, or restarting), "session" (his session keeps ending), "switch" (his move to his
# own user failed; he runs the old way), "screen" (a question keeps coming back on his screen,
# where no one answers it: unstick.sh), "deliver" (what the App types into his session doesn't go
# in, or his screen waits at a sign-in: watch.sh) and "phone" (its alarms to his phone failed their
# test), and since 0.14.0 "probe" (the App's liveness checks of him failed, or his screen waits at a
# sign-in or on the model's API: probe/main.ts), "restarts" (repeated early exits of his session:
# more than 3 in 30 minutes, each within 5 minutes of its start, counted from /data), "self" (repeated
# late error exits of his session: more than 4 in 60 minutes), "unseen" (restarts of his session whose
# end root never saw: more than 3 in 30 minutes, 6 in 60, or 8 in 24 hours, a cadence, not a confirmed
# exit), "boots" (repeated starts of his App's container: more than 3 counted in 30 minutes), "asked"
# (repeated asked restarts of the App: more than 6 in 60 minutes or more than 12 in 24 hours, each stop
# requested), "all" (every start together, whatever its kind: more than 8 in 60 minutes or more than 12 in
# 24 hours, with the counts by kind), "update" (the early-exit, unseen, container, asked-restart or
# combined-start loop within a day of a version change: what changed;
# nothing rolls back by itself; outside that day no alarm names an update), "turn"
# (a turn of his at work for 2 hours without a break) and "tamper" (the probe's folders aren't the App's
# alone; it goes to his bot again once a day while it stands), and since 0.15.0 "watchdog" (the App
# can't restart itself: the Supervisor's Watchdog switch is off; once, naming the switch) and
# "selfrestart" (the App couldn't restart itself, or keeps restarting itself). "channel" and
# "server-gone" join "session", and "self-restart" (the App restarting itself now) joins "stop". Since
# 0.15.0's second round, "panel" (kind "nginx": the App's web server, which serves its page and the
# Supervisor's health check, didn't start; cleared once it does).
# Since 0.16.0's second round, "review" (kind "review-files": a file of the review-round cap or the usage
# guard has the wrong owner or mode at a start, so the review runner and the link keep both off; capfiles.ts).
# Since its third round, "decisions" (kind "review-decisions": the link's file of his answers at the review cap
# didn't parse and was moved aside; cleared once the copy is gone) and "holds" (kind "review-holds": the usage
# guard's hold route hit its cap; cleared after an hour without another).
# Since 0.21.0, "stuck" (the session stop signal, probe/core.ts stopJudge: kind "usage-limit", his session
# stopped on a Claude usage limit, or "frozen", it didn't answer the liveness check by its deadline while
# nothing excused it; since 0.25.2 a frozen session is first started fresh quietly, and "frozen-unhealed"
# (that didn't bring him back), "frozen-again" (he froze again within the hour after one did),
# "frozen-tried" (he froze again within the hour after a fresh start that isn't known to have brought him
# back) and "frozen-nostart" (the App couldn't start him fresh) tell the rest). Told once a stop, his bot and Home Assistant at the raise, never repeated daily;
# cleared only when he answers a liveness check asked after the raise.
# Since 0.25.3, "heals" (kind "heals-unsaid": the day's count of quiet heals didn't reach his bot after 3
# tries, or a send's outcome was lost, so it is told once this way, every count still owed in one alarm; for
# information, never cleared, Home Assistant once a raise). Each raise carries its own fingerprint (tell's
# third argument, kept as its ref), so a new raise is delivered afresh even when its words match the last
# one's (round 2, C). Round 3: tell exits 0 only once his bot or Home Assistant took that raise (now or on an
# earlier try), and 5 when it is kept but reached neither yet (the tick tries again; so does the caller, with
# the same ref). A raise told again with its ref after it was delivered exits 0 and sends nothing. A record not
# yet delivered is never replaced: a new raise's counts are folded into it, and its ref kept beside the first,
# so either raise told again answers for the one record.
# Since 0.25.3 (round 3), "freshlock" (kind "fresh-lock": the probe can't load flock for its fresh lock, so
# frozen sessions are told as before instead of started fresh quietly; raised once by the probe, for
# information, never cleared, his bot and Home Assistant once).
# Since 0.21.0, the site feed (feed/main.ts), one group per kind so no feed alarm replaces another (round 1):
# "surfaceoff", "surfacedrop", "surfaceempty" and "surfacerot" (kinds "surface-off", "surface-dropped",
# "surface-empty", "surface-rotation"; cleared together at its next good upload, "clear surface"),
# "surfacestale" ("surface-stale", cleared once its copy of the record is GitHub's), "surfacesetup"
# ("surface-setup", a prerequisite blocked past its grace; cleared once it isn't), "surfaceready"
# ("surface-ready", for information) and "surfacedry" ("surface-dryrun": the dry run, counts only, a newer one
# replacing the last). Round 2: "surfacewd" ("surface-stopped"), this script's own watch of the feed's status,
# apart from the feed's failures so it never replaces one; cleared here once the status is written again.
# Cain 0.24.0: "surfacelock" ("surface-lock", the feed's lock can't be taken; cleared with the failures at the
# next good upload). Each clear name is its group's name (feed/core.ts GROUPS), "clear surface" the failures'.
# Since 0.28.0 (review round 2), "siteanswers" (kind "site-answers": the link couldn't fetch the answers he sends from
# his site for 10 minutes, link/site.ts; cleared once a poll works, "clear siteanswers").
# Since 0.35.20, "sitecalendar" (kind "site-calendar": his calendar on his site isn't updating, link/calendar.ts;
# cleared by the next upload the site takes, "clear sitecalendar"). While it stands it is said once in each place, whatever
# its later causes; only a removed device that is still let in is said again over another cause, and at night.
# "sitehouse" (kind "site-house", link/house.ts) is the same for his home's readings.
# "remindersoff" (kind "reminders-stuck": one he counts on is at risk; its cause says where to look; link/reminders.ts):
# once in each place for the same troubles, at night too; cleared by "clear remindersoff". What no place took has no end. Its
# ref is the key of those troubles and, after a comma, where he had an earlier one: a Home Assistant, b his bot.
# "clear remindersset" with on, off or dry at its end ends only one that isn't of that switch: it says he changed it.
# "remindermissed" (kind "reminder-missed": no device of his confirmed a reminder; link/shown.ts) keeps no state: once to
# both, and its caller says when again. The tick knows nothing of it.
# Within a group a newer
# alarm replaces the last.
# Each says what happened and the way back, in plain words: it reaches him as it is. When one
# clears, "Cain is back" replaces its push and both say so; until a hook takes it, the clearing
# is kept and tried again. The state is root's, in /data/c1/notice.d. Nothing
# here runs without the lock: a writer that can't have it within 30 seconds exits 75, and the
# alarm is raised again by its caller or the next tick.
#   notice.sh tell <alarm> [cause] [ref]
#                                    raise it; raised already, only its repeats and retries run (ref: a
#                                    raise's own ref, heals-unsaid only, which then exits 0 only once
#                                    delivered and 5 while kept but not yet through)
#   notice.sh clear running          Cain runs again: the stop and session groups clear
#   notice.sh clear switched         Cain runs as his own user: those and the switch group clear
#   notice.sh clear screen           his prompt is back (unstick.sh): the screen group clears
#   notice.sh clear delivered        what the App types goes in again (watch.sh): the deliver group
#   notice.sh clear phone            the probe was read back moved: the phone group clears
#   notice.sh clear probe            the App's probe of him passed again: the probe group
#   notice.sh clear login            his Claude sign-in works again: the login group; exits 5, 6 or 7 (below)
#                                    while its end isn't kept over yet, so its caller keeps its told mark
#   notice.sh login-move             (0.35.7) a sign-in alarm 0.35.3 kept in the probe group moves to the login
#                                    group whole, in one rename; nothing to move exits 0 too
#   notice.sh clear restarts         his session's early exits are back under the limit: the restarts group
#   notice.sh clear self             his session's late error exits are back under the limit: the self group
#   notice.sh clear boots            the App's container starts are back under the limit: the boots group
#   notice.sh clear asked            the App's asked restarts are back under the limit: the asked group
#   notice.sh clear all              every start together is back under the limit: the all group
#   notice.sh clear update           neither loop stands any more: the update group
#   notice.sh clear unseen           his session's unseen restarts are back under the limit: the unseen group
#   notice.sh clear turn             his long turn ended: the turn group
#   notice.sh clear tampered         the probe's folders are right again: the tamper group
#   notice.sh clear review           the review cap's and guard's files are right again: the review group
#   notice.sh clear decisions        his decisions file's moved-aside copy is gone: the decisions group
#   notice.sh clear holds            the guard's hold route stayed under its caps an hour: the holds group
#   notice.sh clear stuck            he answered a liveness check asked after the stop signal: the stuck group
#   notice.sh clear surface          the site feed uploaded again: its failure groups (off, drop, empty, rot, lock)
#   notice.sh clear surfacestale     the feed's copy of the record is GitHub's again
#   notice.sh clear surfacesetup     the feed's blocked prerequisite is met
#   notice.sh clear surfacewd        the feed writes its status again (tick does this itself)
#   notice.sh tells <alarm> <cause> [<alarm> <cause> ...]
#                                    (0.27.2) the restart alarms of one moment (the probe's one start or pass):
#                                    each raised as tell does, its group, state and Home Assistant push its own,
#                                    and his bot sends their texts as one message, plainly joined (in more than
#                                    one only past Discord's length). Restart alarms only. Prints "took
#                                    <alarm>" for each it raised; a joined message that failed goes alarm by
#                                    alarm at once.
#   notice.sh tick                   the repeats, retries, the probe and its readback (every 10 minutes)
#   notice.sh probe                  the probe, now
#   notice.sh proven                 0 when a probe was read back moved within two days (no lock)
#   notice.sh hooked                 0 when notice_hook is set, well formed (no lock)
#   notice.sh say <line> [quiet]     one line to his bot, as it is (no lock, no state): the keeper App's
#                                    lines, and the probe's count of quiet heals (0.25.2); exits 0 only
#                                    once his bot took it, 1 otherwise (its caller keeps it and tries again).
#                                    It pushes to his phone unless "quiet" is given (0.27.2): the count of
#                                    quiet heals passes it; the keeper's lines (Cain put back, or given up on) push
#   notice.sh text <alarm> [cause]   an alarm's title and text, one line each (tests, docs)
#   notice.sh dm <alarm> [cause]     what his bot says for it, then quiet or push (0.27.2; tests, docs)
# Exits 0 when done, 1 when something stays to be kept or sent (said on stderr), 2 on a wrong
# use, 75 when it couldn't have the lock, and three codes that each mean "not done yet: keep your mark and try again":
#   5  a heals-unsaid raise kept but through to neither his bot nor Home Assistant yet; or the sign-in alarm's end
#      not taken by his bot, with no notification of it shown (or kept in the probe group, 0.35.3's)
#   6  the sign-in alarm (login group) couldn't be saved as over (0.35.7)
#   7  the sign-in alarm's end (login group) not taken by his bot, with Home Assistant's notification shown: it now
#      says, in plain words, that his sign-in works again (0.35.8)
# Every caller of clear takes only 0 (or 0 and 1) as done, so 5, 6 and 7 alike keep its mark: probe/main.ts
# (login and the rest, <= 1), feed/main.ts (=== 0), watch.sh and unstick.sh (-le 1); the run script, the terminal's
# run and capfiles.ts ignore the code (|| true), for groups that never give 5, 6 or 7.
set -uo pipefail
umask 077
HOLD=""; HELD_G=(); HELD_M=(); HELD_Q=(); HELD_OK=(); HELD_RC=0   # tells: each alarm's text held for this moment, its group, its mode (quiet or push), and what went through
OPT="${NOTICE_OPT:-/opt/cain}"
D="${NOTICE_DATA:-/data}"
DIR="${NOTICE_DIR:-$D/c1/notice.d}"
PROBED="${NOTICE_PROBED:-$D/c1/notice-probed}"   # "<when> <hook's hash>": the last probe Home Assistant took
PROVEN="${NOTICE_PROVEN:-$D/c1/notice-proven}"
ALERTED="${NOTICE_ALERTED:-$D/alerted-login}"   # (0.27.2) he was told of the sign-in: the run script clears it, watch.sh reads it   # "<when> <hook's hash>": the last probe read back moved
READ="${NOTICE_READ:-$D/work/alarms-checked}"    # Cain's reading of the helper: his file
QUEUE="${RELAY_QUEUE:-$D/relay.queue}"
OPTIONS="${NOTICE_OPTIONS:-$D/options.json}"
URL="${NOTICE_URL:-http://homeassistant:8123}"
DAY="${NOTICE_DAY_S:-86400}"
UNSURE_S="${NOTICE_UNSURE_S:-86400}"   # (0.35.8, round 2, 4) how long a sign-in alarm's end maybe never said stays
FEED_STALE_S=900   # feed/core.ts FEED_STALE_S: above its longest step (6 minutes) and the minute between ticks
GROUPS_ALL="stop session switch screen deliver phone probe login restarts self boots asked all update unseen turn tamper watchdog selfrestart panel review decisions holds surfaceoff surfacedrop surfaceempty surfacerot surfacelock surfacestale surfacesetup surfaceready surfacedry surfacewd stuck heals freshlock"
export TZ="${CHECKIN_TZ:-America/New_York}"
GROUPS_ALL+=" usage signinend"   # probe/ahead.ts
# (0.35.21) A group in this list is one the tick tries again: an alarm not yet through, held for the morning, or whose
# notification is still to come down. One left out is tried once, at its raise. siteanswers had been left out.
GROUPS_ALL+=" siteanswers sitecalendar sitelist sitehouse sitequiet remindersoff"   # sitequiet: link/house-quiet.ts
# What can wait for the morning is neither raised nor retried from 9 PM to 9 AM. The link raises site-calendar once, so
# that one is kept, and the tick says it at 9 (tell); not when a removed device is still let in (let_in): that never waits.
# site_page <kind>: a page sealed at home for his devices, his calendar or his open things (link/life.ts).
site_page() { [[ "$1" = site-@(calendar|list|house|quiet) ]]; }
# let_in <kind> <cause>: true when the cause is that a device off his list is, or may be, still let in to that page as the
# site holds it (link/calendar.ts REMOVED and UNSURE; each kind's own words). It is about that device, not about an alarm being let through.
let_in() {
  local what
  case "$1" in site-calendar) what=calendar ;; site-list) what=list ;; site-house) what=readings ;; *) return 1 ;; esac
  [[ "$2" = *"still open the last $what "* ]]
}
# The cause a removal's gives way to once the device is shut out (link/calendar.ts UNREAD).
list_unread() { site_page "$1" && [[ "$2" = *"list "@(of your devices|at home)* ]]; }
waits() {   # waits <kind> [cause]
  local h="${NOTICE_HOUR:-$(date +%-H)}"
  case "$1" in usage-most|signin-ends|surface-stopped|site-calendar|site-list|site-house|site-quiet) ! let_in "$1" "${2:-}" && { [ "$h" -lt 9 ] || [ "$h" -ge 21 ]; } ;; *) return 1 ;; esac
}

# What every alarm says (Cain 0.15.0): the real cause and the step the App takes itself, never a step
# of his (no restart, no settings, no switch), with one exception: the Supervisor's Watchdog switch
# (self-off), the one thing only he can turn on. His one-time Claude sign-in is his too: those alarms
# say where the sign-in link is (cain/tests/stays-on.test.ts checks every text here).
DETAILS="The Cain App's log has the details."
SELFRESTART="If his Discord channel stays down, the App restarts itself."
WAYBACK="The App keeps his link and the calendar App's cards running meanwhile, and the way back is in the App's documentation, under If Cain stops."
# Who asked for a stop (eighth round), as a fact: never to switch the asker off.
ASKED_WHO="The stops were requested: a Restart or update from Home Assistant, a backup, an automation, the Supervisor's watchdog, or the App restarting itself. The Supervisor's log says who asked."
group_of() {
  case "$1" in
    breach|switch-stopped|switch-blocked|damaged|setup|settings|restart|switch-restart|exited|held|self-restart) echo stop ;;
    session|channel|server-gone) echo session ;;
    switch-failed|switch-waits) echo switch ;;
    waiting) echo screen ;;
    stalled|signin) echo deliver ;;
    phone) echo phone ;;
    probe|api-down) echo probe ;;
    needs-signin) echo login ;;
    restarts) echo restarts ;;
    self-loop) echo self ;;
    boots) echo boots ;;
    asked-loop) echo asked ;;
    start-loop) echo all ;;
    update-exits|update-unseen|update-boots|update-asked|update-starts) echo update ;;
    unseen-loop) echo unseen ;;
    turn-long) echo turn ;;
    tampered) echo tamper ;;
    review-files) echo review ;;
    review-decisions) echo decisions ;;
    review-holds) echo holds ;;
    usage-limit|frozen|frozen-unhealed|frozen-again|frozen-tried|frozen-nostart) echo stuck ;;
    heals-unsaid) echo heals ;;
    fresh-lock) echo freshlock ;;
    surface-off) echo surfaceoff ;;
    surface-dropped) echo surfacedrop ;;
    surface-empty) echo surfaceempty ;;
    surface-rotation) echo surfacerot ;;
    surface-lock) echo surfacelock ;;
    surface-stale) echo surfacestale ;;
    surface-setup) echo surfacesetup ;;
    surface-ready) echo surfaceready ;;
    surface-dryrun) echo surfacedry ;;
    surface-stopped) echo surfacewd ;;
    site-answers) echo siteanswers ;;
    site-calendar) echo sitecalendar ;;
    site-list) echo sitelist ;;
    site-house) echo sitehouse ;;
    site-quiet) echo sitequiet ;;
    reminders-stuck) echo remindersoff ;;
    reminder-missed) echo remindermissed ;;
    self-off) echo watchdog ;;
    self-refused|self-loops) echo selfrestart ;;
    nginx) echo panel ;;
    usage-most) echo usage ;;
    signin-ends) echo signinend ;;
    *) return 1 ;;
  esac
}
alarm() {   # alarm <kind> [cause]: sets T (its title) and M (its text); 1 for no such alarm
  local c="${2:+ (${2})}"
  case "$1" in
    breach) T="Cain is stopped"
      M="Cain is stopped: a safety check of his own user failed after his update, so he won't run on this version. A fixed update brings him back by itself. $WAYBACK $DETAILS" ;;
    switch-stopped) T="Cain is stopped"
      M="Cain is stopped: his move to a safer setup stopped part way. $WAYBACK $DETAILS" ;;
    damaged) T="Cain is stopped"
      M="Cain is stopped: his saved start state is damaged, so he isn't started. $WAYBACK $DETAILS" ;;
    setup) T="Cain is stopped"
      M="Cain is stopped: his App's safety setup didn't check out at start, so he isn't started. The App checks again at each start. $WAYBACK $DETAILS" ;;
    settings) T="Cain is stopped"
      M="Cain is stopped: his managed settings in this update aren't the ones it was built with, so he isn't started. A fixed update brings him back by itself. $WAYBACK $DETAILS" ;;
    restart) T="Cain is stopped for a moment"
      M="Cain is stopped for a moment: his App is restarting itself to start him clean. Nothing for you to do." ;;
    switch-restart) T="Cain is stopped for a moment"
      M="Cain's move to his own user, the safer setup in his update, didn't pass its checks${c}, so it was undone, and his App is restarting itself to run him the old way for now. Nothing for you to do." ;;
    exited) T="Cain is stopped"
      M="Cain is stopped: his App ran into something it couldn't get past and stopped itself. With the App's Watchdog switch on, the Supervisor starts it again by itself. $WAYBACK $DETAILS" ;;
    held) T="Cain is paused"
      M="Cain is paused: the safety check of his own user couldn't finish, so his session is held. This isn't a breach. The App tries the check again every 10 minutes, and he comes back by himself once it finishes. $WAYBACK $DETAILS" ;;
    session) T="Cain isn't answering"
      M="Cain isn't answering: his session keeps exiting soon after it starts${c}. The App keeps starting it again by itself. $SELFRESTART $DETAILS" ;;
    channel) T="Cain isn't answering"
      M="Cain isn't answering: his Discord channel keeps going down${c}. The App has restarted his session for it 3 times and keeps doing so. $SELFRESTART $DETAILS" ;;
    server-gone) T="Cain isn't answering"
      M="Cain isn't answering: the Discord plugin's server keeps stopping${c}. The App starts it again within seconds each time, and has restarted his session for it 3 times. $SELFRESTART $DETAILS" ;;
    self-restart) T="Cain's App is restarting itself"
      M="Cain's App is restarting itself: ${2:-his Discord channel stayed down}. The Supervisor starts it again within a minute, and you hear when he's back. Nothing for you to do." ;;
    nginx) T="Cain's App page is down"
      M="Cain's App page and the Supervisor's health check of the App aren't running: its web server didn't start${c}. Cain himself keeps running and answering you. The App tries again at its next start, and this comes down once it starts. $DETAILS" ;;
    self-off) T="Cain needs one switch turned on"
      M="Cain's App can't restart itself: his Discord channel stayed down${c}, and the Supervisor's Watchdog switch for the Cain App is off, so a restart would leave him down. That switch is the one thing only you can turn on: Home Assistant, Settings, Apps, Cain, Watchdog. Meanwhile the App keeps restarting his session by itself. With it on, the App also comes back by itself after a crash or a kill." ;;
    self-refused) T="Cain's App couldn't restart itself"
      M="Cain's App couldn't restart itself${c}, so it stays up and keeps restarting his session by itself. It asks the Supervisor again every minute. $DETAILS" ;;
    self-loops) T="Cain's App keeps restarting itself"
      M="Cain's App keeps restarting itself${c}, each time because his Discord channel stayed down. It comes back each time; the cause is in the App's log, and Cain files it for a fix. $DETAILS" ;;
    switch-failed) T="Cain is back on the old way for now"
      M="Cain's move to his own user, the safer setup in his update, didn't pass its checks${c}, so it was undone and his App went back to the old way. Nothing for you to do: the App tries again by itself, at most three times in six hours. If he doesn't answer you, you'll hear that too." ;;
    switch-waits) T="Cain is back on the old way for now"
      M="Cain's move to his own user didn't pass its checks three times${2:+ (the last: ${2})}, so his App went back to the old way and waits six hours before it tries again. Nothing for you to do. If he doesn't answer you, you'll hear that too." ;;
    switch-blocked) T="Cain is stopped"
      M="Cain is stopped: his move to his own user couldn't begin${c}, and his App couldn't put that on record, so it stopped him rather than carry on unrecorded. The move changed nothing. The App tries again at its next start. $WAYBACK $DETAILS" ;;
    waiting) T="Cain isn't answering"
      M="Cain isn't answering: a question is waiting on his screen, where no one answers it, and Esc didn't clear it. The App starts his session fresh by itself. $DETAILS" ;;
    stalled) T="Cain isn't getting messages"
      M="Cain isn't getting messages: what the App types into his session (your taps, his check-ins) hasn't gone in for a while${c}. The App keeps trying, and clears what it can by itself. $SELFRESTART $DETAILS" ;;
    signin) T="Cain is waiting at a sign-in"
      M="Cain is waiting at his Claude sign-in on his screen${c}, so nothing reaches him. Only you can sign him in: the sign-in link is on the Cain page in Home Assistant, and the code it gives you goes in the box there." ;;
    phone) T="Cain's alarms reach you here only"
      M="Cain's alarms to your phone through Home Assistant didn't pass their test${c}, so for now they reach you only here, from his bot. Nothing for you to do: Cain has it filed for a fix." ;;
    probe) T="Cain's liveness checks failed"
      M="Cain may not be answering: the App's liveness checks of him failed${c}. These checks show his parts are running, not that he answers you. The App keeps bringing him back by itself. $SELFRESTART $DETAILS" ;;
    needs-signin) T="Cain needs sign-in"
      M="Claude doesn't accept Cain's sign-in, so he can't answer. Only you can sign him in. On the Cain page in Home Assistant, type /login in the box and send it, use the sign-in link it shows, and put the code it gives you in the same box. If he is refused again after that, his screen there says why." ;;
    api-down) T="The model's API isn't answering"
      M="The model's API isn't answering Cain: his screen shows its errors, so he can't answer for now. Nothing for you to do: it usually comes back by itself, and the App keeps checking." ;;
    restarts) T="Cain's session keeps exiting early"
      M="Cain's session keeps exiting early: it ended on its own within 5 minutes of starting more than 3 times in half an hour${c}. Each exit was seen. The App keeps starting it by itself. $SELFRESTART $DETAILS" ;;
    self-loop) T="Cain's session keeps ending on its own"
      M="Cain's session keeps ending on its own: it exited with an error after running over 5 minutes more than 4 times in an hour${c}. Possible causes: the model's API or the network not answering him. The App keeps starting it by itself. $SELFRESTART $DETAILS" ;;
    unseen-loop) T="Cain's session keeps restarting"
      M="Cain's session keeps restarting: it started again after a run of which no clean stop was recorded (a crash, a kill, a power cut, or a stop that took too long to finish (the stop drill timings show it)) more than 3 times in half an hour, more than 6 times in an hour, or more than 8 times in a day${c}. The restarts were seen but not the exits, so this is a cadence, not a confirmed crash. The App keeps starting it by itself. $SELFRESTART $DETAILS" ;;
    boots) T="Cain's App keeps restarting"
      M="Cain's App container keeps starting: the whole App, not only his session, started more than 3 times in half an hour${c}, not counting stops and updates asked from Home Assistant. It comes back each time; the cause is in the App's log. $DETAILS" ;;
    asked-loop) T="Cain's App keeps being restarted"
      M="Cain's App keeps being restarted: it was asked to stop or restart more than 6 times in an hour or more than 12 times in a day${c}, so Cain can't stay up. $ASKED_WHO Nothing rolls back by itself. $DETAILS" ;;
    start-loop) T="Cain's App keeps starting"
      M="Cain's App keeps starting: counting every start together, whatever its kind (requested restarts, restarts with no clean stop recorded, restarts of his session after an early or an error exit, and plain starts), it started more than 8 times in an hour or more than 12 times in a day${c}. Each kind is also counted on its own; this count catches a mix of them. Requested ones are named in the Supervisor's log. Nothing rolls back by itself. $DETAILS" ;;
    update-exits) T="Cain keeps exiting early since his update"
      M="Cain's session has exited early several times since the update to ${2:-his last version}. The App keeps starting it by itself, and nothing rolls back by itself. $DETAILS" ;;
    update-unseen) T="Cain's session keeps restarting since his update"
      M="Cain's session has restarted several times since the update to ${2:-his last version}, its exits unseen: an early crash before its exit handlers run looks like this. The App keeps starting it by itself, and nothing rolls back by itself. $DETAILS" ;;
    update-asked) T="Cain's App keeps being restarted since his update"
      M="Cain's App has been asked to restart several times since the update to ${2:-his last version}. $ASKED_WHO Nothing rolls back by itself. $DETAILS" ;;
    update-starts) T="Cain's App keeps starting since his update"
      M="Cain's App has started many times, counting every kind of start, since the update to ${2:-his last version}. It comes back each time, and nothing rolls back by itself. $DETAILS" ;;
    update-boots) T="Cain's App keeps restarting since his update"
      M="Cain's App container has started several times since the update to ${2:-his last version}. It comes back each time, and nothing rolls back by itself. $DETAILS" ;;
    turn-long) local mins; mins="$(printf '%s' "${2:-}" | tr -cd '0-9' | cut -c1-5)"
      T="Cain's turn has been running for ${mins:-over 120} minutes"
      M="Cain's turn has been running for ${mins:-over 120} minutes without a break. This may be normal for a long job, or he may be stuck on one task. The App's liveness check waits no more than 2 hours for a turn, so it goes in anyway. $SELFRESTART $DETAILS" ;;
    tampered) T="Cain's probe folder isn't the App's alone"
      M="Cain's probe folder isn't the App's alone${c}: a folder where the App keeps its liveness records, or one above it, has an owner or mode it must not have, so the App stopped reading and writing there, and its liveness checks and outside heartbeat ping are off until it is right (this alarm comes again each day meanwhile). The App sets its own folders up again at its next start and fixes what it can above them; Cain files the path for a fix if it stays." ;;
    review-files) T="Cain's review safeguards are off"
      M="Cain's review-round cap and usage guard are off: one of their files isn't the App's alone${c}. Until that file is right, Ship decisions are paused for every pull request (no Ship card goes out for any change), and no outside review round and no other-labelled build starts. The App checks the file again every minute and turns them back on by itself once it is right, and this clears then; it also sets those files up again at its next start. Cain files it for a fix. $DETAILS" ;;
    review-decisions) T="Cain's review-cap answers are paused"
      M="Cain's file of your answers on review-cap decision cards didn't parse, so the App moved it aside, never deleting it${c}. While that moved-aside copy stands, no new answer on such a card is kept and Ship cards for changes at the cap stay refused; the App doesn't set this file up again by itself. The step that turns answers back on: as root on the Pi, remove the moved-aside copy named above, or rename it so its name no longer starts with review-decisions.json.corrupt-. Answers are kept again as soon as it is gone, and the link's next sweep clears this. Cain files it for a fix. $DETAILS" ;;
    usage-limit) T="Cain hit his Claude usage limit"
      M="Cain's session stopped on a Claude usage limit${c}, so he can't answer you until it resets. The App keeps asking him its liveness check, and says so once he answers again. $DETAILS" ;;
    frozen) T="Cain is frozen"
      M="Cain's session didn't answer the App's liveness check in time${c}, and nothing on his screen was moving or waiting on you. The App keeps asking him, and says so once he answers again. $WAYBACK $DETAILS" ;;
    frozen-unhealed) T="Cain is frozen"
      M="Cain's session froze, and the App started it fresh without telling you, but the fresh start did not bring him back${c}. The App keeps asking him, and says so once he answers again. $WAYBACK $DETAILS" ;;
    frozen-again) T="Cain froze again"
      M="Cain's session froze again within the hour after a fresh start had brought him back${c}, so this time the App tells you instead of starting it fresh once more. It keeps asking him, and says so once he answers again. $WAYBACK $DETAILS" ;;
    frozen-tried) T="Cain is frozen"
      M="Cain's session froze, and a fresh start was already tried within the hour${c}, so the App tells you instead of starting it fresh again. It keeps asking him, and says so once he answers again. $WAYBACK $DETAILS" ;;
    frozen-nostart) T="Cain is frozen"
      M="Cain's session didn't answer the App's liveness check in time, and the App could not start it fresh${c}. The App keeps asking him, and says so once he answers again. $WAYBACK $DETAILS" ;;
    heals-unsaid) T="Cain was restarted quietly"
      M="Cain froze and the App started him fresh without telling you, and each fresh start brought him back${c}. The short line saying so couldn't reach you from his bot after several tries, so it comes this way, once. Nothing for you to do. $DETAILS" ;;
    fresh-lock) T="Cain's quiet fresh starts are off"
      M="The App can't use the lock its quiet fresh starts of Cain's session need${c}. Until that is fixed, when his session freezes you are told as before instead of the App starting it fresh quietly. Cain files it for a fix. $DETAILS" ;;
    review-holds) T="Cain's usage-guard holds hit their limit"
      M="Cain's usage guard hold route hit its limit${c}. Every held build is still refused; past the limit a hold isn't logged until the next minute, and a full log is rotated keeping one previous file. The App clears this after an hour without another. Cain files it for a fix. $DETAILS" ;;
    surface-off) T="Your site stopped updating"
      M="Cain's App stopped uploading to your site${c}. Your site keeps its last snapshot with its time showing. The App tries again by itself, as the cause says, and this clears at the next good upload. $DETAILS" ;;
    surface-lock) T="Your site's feed can't take its lock"
      M="Cain's App's site feed couldn't take its lock, so it stopped${c}. Your site keeps its last snapshot with its time showing. The App tries again every minute, and this clears at the next good upload. $DETAILS" ;;
    surface-stale) T="Your site's record isn't fresh"
      M="Cain's App couldn't read your record from GitHub for a day${c}. Your site keeps its last snapshot with its time showing. The App keeps trying every few minutes, and this clears at the next good upload. $DETAILS" ;;
    surface-dropped) T="Your site held an upload"
      # Cain 0.35.13: when rows that can't be read are the reason (feed/main.ts, lost), it says so.
      [[ "${2:-}" = *"can't be read" ]] && M="$2, too many to leave off without a word, so the App held the upload. Your site keeps its last snapshot. The list is Cain's to keep, not yours to fix: the App reads it again at each change, and your site updates again by itself once enough of those rows can be read. To go on without them, turn on the dry run that follows. $DETAILS" ||
      M="Many more rows than before would be left off your site, or many new rows would reach it only through a word list${c}, so the App held the upload. Your site keeps its last snapshot. A new dry run line follows, at most one a day for new rows; the hold ends when the count is back down, or when you turn on that dry run. $DETAILS" ;;
    surface-empty) T="Your site held an empty list"
      M="Your open list would reach your site with nothing on it${c}, so the App held the upload. Your site keeps its last snapshot with its time showing, and this clears at the next good upload. $DETAILS" ;;
    surface-rotation) T="Your site's keys need you"
      M="The site feed's keys aren't right${c}. Nothing is uploaded until they are. The App's documentation, under The surface feed, has the setup steps. $DETAILS" ;;
    surface-setup) T="Your site's feed is waiting on its setup"
      M="Cain's App can't start uploading to your site yet${c}. Nothing is uploaded until that is in place; the App checks every minute and this clears by itself once it is. The App's documentation, under The surface feed, has the setup steps. $DETAILS" ;;
    site-calendar) T="Your site's calendar isn't updating"
      M="It still shows the days as of its last update${c}. The App keeps trying, and you hear once it works again." ;;
    site-list) T="Your site's list of open things isn't updating"
      M="It still shows them as of its last update${c}. The App keeps trying, and you hear once it works again." ;;
    site-house) T="Your site's home readings aren't updating"
      M="It still shows them as of its last update${c}. The App keeps trying, and you hear once it works again." ;;
    site-quiet) T="Your home's readings have stopped coming"
      M="Your site has had none ${2:-for over an hour}. Only the readings stop: the rest of your site goes on, and the earlier ones stay on it. You hear when they are back." ;;
    reminder-missed) T="A calendar reminder may not have reached you"
      M="Look at your calendar${2:+ $2}. An alert that named no event may have been this one. If none came, open your site on your phone and see that alerts are on. Until they are, others may not come either." ;;
    reminders-stuck) T="Some of your calendar reminders may not come"
      M="Look at your calendar${2:+ $2}. Until you hear that they are set again, others may not come either." ;;
    site-answers) T="Answers from your site are waiting"
      M="Cain's App couldn't fetch the answers you send from your site${c}. They wait until it can: answer in Discord meanwhile if it matters. The App keeps trying, and this clears once it works again. $DETAILS"
      # link/site.ts's other causes are said as they are.
      case "${2:-}" in "a message you"*|"an answer from"*|"the conversation"*) T="A message on your site may be stuck"; M="${2^}." ;; esac ;;
    surface-stopped) T="Your site isn't being updated"
      M="Your site keeps its last snapshot with its time showing${c}. If it waits on an OK of yours, that came in a message of its own. The App keeps trying, and says so once your site is up to date. $DETAILS" ;;
    usage-most) T="Cain has used most of the week's Claude allowance"
      M="At least 80 percent of this week's Claude allowance is used. It resets ${2:-later this week}. Cain goes on as before; if it runs out first, he can't answer until then, and you hear it." ;;
    signin-ends) T="Cain's sign-in ends soon"
      M="Cain's Claude sign-in ends on or about ${2:-the coming days}. After that he can't answer until you sign him in again, and any time before then is fine. On the Cain page in Home Assistant, type /login in the box and send it, use the sign-in link it shows, and put the code it gives you in the same box." ;;
    surface-ready) T="Your site's old key is checked"
      M="Cain's App checked the site's old signing key live with the new tokens${c}. Rotate now: Cain lands the key list change, then you deploy it from your laptop (the App's documentation, The surface feed)." ;;
    surface-dryrun) T="Your site is paused for a new filter"
      if [[ "${2:-}" =~ ^([0-9a-f]{16})\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)\ ([0-9]+)(\ again)?$ ]]; then local r=("${BASH_REMATCH[@]}") a=""
        [ -n "${r[8]}" ] && a=" This is your filter run again: the dry run you turned on was made before the App kept row digests, so turn this one on to keep uploading."

        # (0.27.2, the format) Counts in plain words and no shell command: a DM is read on his phone. How to
        # turn a dry run on is in the documentation (Your site, step 6), keyed by the id said here.
        local x=""
        [ "${r[6]}" = 0 ] && [ "${r[7]}" = 0 ] || x=" Of those going up, ${r[6]} pass only because of the large word list and ${r[7]} only through your allow list."
        M="Your site is paused for a new filter: of ${r[2]} rows, ${r[5]} would go up and $(( 10#${r[3]} + 10#${r[4]} )) stay home (${r[3]} for a private term, ${r[4]} for an unknown or name-like word).${x} It stays paused until this filter (${r[1]}) is turned on.${a}"
      else M="Site dry run ${2:-failed}. Nothing is uploaded; the App runs it again when its filter changes."; fi ;;
    *) return 1 ;;
  esac
}
cleared_text() {   # sets CT and CM, what a cleared alarm of a group says
  case "$1" in switch) CT="Cain moved to his own user"; CM="Cain now runs as his own user, the safer setup in his update." ;;
    screen) CT="Cain is back"; CM="Cain is answering again: nothing waits on his screen." ;;
    deliver) CT="Cain is getting messages again"; CM="Cain is getting messages again: what the App types goes in." ;;
    phone) CT="Cain's alarms reach your phone again"; CM="Cain's alarms to your phone through Home Assistant passed their test again." ;;
    probe) CT="Cain's checks pass again"; CM="Cain's liveness checks pass again."
      [ "$kind" != needs-signin ] || { CT="Cain is signed in again"; CM="Cain's Claude sign-in works again, and his liveness checks pass."; } ;;
    login) CT="Cain is signed in again"; CM="Cain's Claude sign-in works again." ;;
    restarts) CT="Cain's session stays up"; CM="Cain's session has stopped exiting early." ;;
    self) CT="Cain's session stays up"; CM="Cain's session has stopped ending on its own." ;;
    boots) CT="Cain's App stopped restarting"; CM="Cain's App container has stopped starting again and again." ;;
    asked) CT="Cain's App stopped being restarted"; CM="Cain's App is no longer being restarted again and again." ;;
    all) CT="Cain's App stopped starting again and again"; CM="Cain's App has stopped starting again and again, counting every kind of start." ;;
    update) CT="Cain has settled since his update"; CM="Cain has settled since his update: his session and his App stay up." ;;
    unseen) CT="Cain's session stays up"; CM="Cain's session has stopped restarting again and again." ;;
    turn) CT="Cain's long turn ended"; CM="Cain's long turn ended: his screen is free again." ;;
    watchdog) CT="Cain's App can restart itself again"; CM="The Supervisor's Watchdog switch for the Cain App is on: the App can restart itself, and comes back by itself after a crash or a kill." ;;
    selfrestart) CT="Cain's App stays up"; CM="Cain's App is up, and his Discord channel is connected." ;;
    panel) CT="Cain's App page is back"; CM="Cain's App page and its health check are running again." ;;
    tamper) CT="Cain's probe folders are right again"; CM="Cain's probe folders are the App's alone again, and its liveness checks run." ;;
    review) CT="Cain's review safeguards are back on"; CM="Cain's review-round cap and usage guard are on again, and Ship decisions resume: their files are the App's alone." ;;
    decisions) CT="Cain's review-cap answers are kept again"; CM="The moved-aside copy of Cain's file of your review-cap answers is gone, so new answers are kept again." ;;
    stuck) CT="Cain is answering again"; CM="Cain answered the App's liveness check again: his session is back." ;;
    holds) CT="Cain's usage-guard holds are back under their limit"; CM="Cain's usage guard hold route stayed under its limit for an hour." ;;
    surfaceoff|surfacedrop|surfaceempty|surfacerot|surfacelock) CT="Your site is updating again"; CM="Cain's App uploaded a fresh snapshot to your site." ;;
    surfacestale) CT="Your site's record is fresh again"; CM="Cain's App read your record from GitHub again." ;;
    surfacewd) CT="Your site is up to date again"; CM="Your site is up to date again." ;;
    usage) CT="The week's Claude allowance has reset"; CM="The week's Claude allowance has reset, so the count of what Cain uses starts again." ;;
    # While the sign-in alarm stands, its end is the one he hears.
    signinend) CT="Cain is signed in anew"; CM="Cain is signed in anew, so the warning about his sign-in's end is over."; ! stands login || CM="" ;;
    surfacesetup) CT="Your site's feed setup is in place"; CM="What Cain's App was waiting on for your site is in place now." ;;
    sitecalendar) CT="Your site's calendar can update again"; CM="Cain's App can update the calendar on your site again." ;;
    sitelist) CT="Your site's list of open things can update again"; CM="Cain's App can update the open things on your site again." ;;
    sitehouse) CT="Your site's home readings can update again"; CM="Cain's App can update your home's readings on your site again." ;;
    sitequiet) CT="Your home's readings are back"; CM="Your home's readings are coming to your site again." ;;
    remindersoff) CT="Your calendar reminders are set again"; CM="Your site answers again and your calendar is read, so your calendar reminders are set there again."
      [ "$cause" != changed ] || { CT="Calendar reminders"; CM="The last alert about your calendar reminders no longer applies."; } ;;
    siteanswers) CT="Answers from your site reach home again"; CM="Cain's App fetches the answers you send from your site again." ;;
    *) CT="Cain is back"; CM="Cain is running again." ;; esac
}
# A cause, as it may go to him: one line, plain, short.
plain() { printf '%s' "$1" | tr '\r\n' '  ' | sed 's/ *\xe2\x80\x94 */, /g; s/add-on/App/g; s/  */ /g; s/ $//' | cut -c1-160; }

# A group's state: the alarm raised and its cause, when Home Assistant last had it and from which
# hook (its hash), whether Discord has it, whether Home Assistant shows a notification for the
# group (any alarm of it, a replaced one included: it stays to be taken down), and whether it has
# cleared (its notification still to come down).
load() {   # load <group>
  kind=""; cause=""; sent=0; fp=""; discord=0; clear=0; shown=0; told=0; ref=""; over=""; overat=0; eased=0; G="$1"
  [ -f "$DIR/$G" ] || return 1
  local k v
  while IFS=' ' read -r k v; do
    case "$k" in kind) kind="$v" ;; cause) cause="$v" ;; sent) sent="$v" ;; fp) fp="$v" ;; discord) discord="$v" ;;
      clear) clear="$v" ;; shown) shown="$v" ;; told) told="$v" ;; ref) ref="$v" ;; over) over="$v" ;; overat) overat="$v" ;; eased) eased="$v" ;; esac
  done < "$DIR/$G"
  case "$sent" in ''|*[!0-9]*) sent=0 ;; esac
  case "$told" in ''|*[!0-9]*) told=0 ;; esac
  [[ "$fp" =~ ^[0-9a-f]{16}$ ]] || fp=""
  [[ "$ref" =~ ^[0-9a-f]{1,32}(,[0-9a-f]{1,32})*$ ]] || ref=""
  [ "$shown" = 1 ] || shown=0
  case "$over" in owed|sending|unsure|sent) ;; *) over="" ;; esac
  case "$overat" in ''|*[!0-9]*) overat=0 ;; esac
  [ "$eased" = 1 ] || eased=0
  # (0.35.4) The sign-in alarm has its own group, login; one 0.35.3 kept in probe is still read there.
  { [ "$(group_of "$kind" 2>/dev/null)" = "$G" ] || [ "$G:$kind" = probe:needs-signin ]; } && alarm "$kind" "$cause"
}
save() {
  if mkdir -p "$DIR" 2>/dev/null \
     && printf 'kind %s\ncause %s\nsent %s\nfp %s\ndiscord %s\nclear %s\nshown %s\ntold %s\nref %s\nover %s\noverat %s\neased %s\n' "$kind" "$cause" "$sent" "$fp" "$discord" "$clear" "$shown" "$told" "${ref:-}" "${over:-}" "${overat:-0}" "${eased:-0}" > "$DIR/.$G.tmp" 2>/dev/null \
     && mv -fT "$DIR/.$G.tmp" "$DIR/$G" 2>/dev/null; then return 0; fi
  rm -f "$DIR/.$G.tmp" 2>/dev/null
  echo "[cain] alarm '$kind': its state couldn't be kept ($DIR/$G), so its caller raises it again" >&2
  return 1
}

# The hook: the notice_hook option, a well-formed id, or none.
hook() {
  local h
  h="$(jq -r '.notice_hook // empty' "$OPTIONS" 2>/dev/null)" || return 1
  [[ "$h" =~ ^[A-Za-z0-9_-]{32,128}$ ]] || return 1
  printf '%s' "$h"
}
hash16() { printf '%s' "$1" | sha256sum | cut -c1-16; }
ha_send() {   # ha_send <on|clear|test> <title> <text>: 0 once Home Assistant took it
  local h body
  h="$(hook)" || return 2
  body="$(jq -nc --arg s "$1" --arg g "$G" --arg a "$kind" --arg t "$2" --arg m "$3" \
    '{state: $s, group: $g, alarm: $a, title: $t, message: $m}')" || return 1
  # The hook stays off every command line, which the kernel shows to every user: curl reads the
  # address from its standard input.
  printf 'url = "%s/api/webhook/%s"\n' "$URL" "$h" \
    | curl -fsS -m 15 -K - -o /dev/null -X POST -H 'Content-Type: application/json' --data-binary "$body" 2>/dev/null
}
# His bot, wherever the token is now (root's places after the switch, the old way's before it).
# (0.27.2, the format) discord_send <text> [quiet]: quiet is a message Discord shows in his DM without a
# push to his phone.
discord_send() {
  local tok="$D/link/discord.env" acc="$D/discord/access.json"
  [ -f "$tok" ] || tok="$D/.claude/channels/discord/.env"
  [ -f "$acc" ] || acc="$D/.claude/channels/discord/access.json"
  TOKEN_FILE="$tok" ACCESS_FILE="$acc" "$OPT/alert.sh" "$1" "${2:-}" >/dev/null 2>&1
}
# (0.27.2, the format; Dane: "a wall of text with no format/style/context") What his bot says for an
# alarm: its title in bold, then what it means in a line or two. The stock sentences (where the log is, who
# can ask for a stop, the documentation's way back, that nothing rolls back) stay in Home Assistant's text
# and the documentation, not in his DM, and the title isn't said twice.
# Quiet alarms are the ones the App heals by itself with nothing waiting on him: stops the Supervisor asked for
# (asked-loop, update-asked), the App restarting itself, the fresh lock, the long turn, the review cap's holds
# and the site feed's passing troubles. Each goes to his DM without a push (Discord's silent message) and not
# to Home Assistant's push at all; a restart count says only its count, not the whole rule. (Round 1, 1) The
# restart counts that can mean Cain keeps crashing (restarts, self-loop, unseen-loop, boots, start-loop and
# their update lines) push, as before 0.27.2. (The quiet heals' own alarm, heals-unsaid, isn't quiet: Home Assistant is its way round a bot
# that didn't take the count.) Every other alarm (Cain stopped or not answering, a sign-in, the Watchdog switch, the site
# stopped or waiting on him, a safety check) pushes as before. Clears and the keeper's lines are quiet too.
QUIET_KINDS=" asked-loop update-asked restart switch-restart self-restart fresh-lock turn-long review-holds surface-dropped surface-empty surface-lock "
quiet() { case "$QUIET_KINDS" in *" $1 "*) return 0 ;; esac; return 1; }
qarg() { [ "$1" = quiet ] && echo quiet || true; }   # a held mode as discord_send's second argument
cap1() { local x="$1"; printf '%s' "${x^}"; }
DM_CAUSE_MAX=400
dm_text() {   # dm_text <kind> <title> <text> <cause>
  local t="$2" b="$3" s c="$4" room
  # (round 1, 5) A cause or log line past DM_CAUSE_MAX is cut there, in the text too, so one alarm always fits
  # in one Discord message.
  if [ "${#c}" -gt "$DM_CAUSE_MAX" ]; then b="${b//"$c"/"${c:0:$DM_CAUSE_MAX}..."}"; c="${c:0:$DM_CAUSE_MAX}..."; fi
  for s in "$DETAILS" "$ASKED_WHO" "$WAYBACK" "$SELFRESTART" "Nothing rolls back by itself."; do b="${b//"$s"/}"; done
  case "$b" in "$t: "*) b="$(cap1 "${b#"$t: "}")" ;; esac
  # A restart count (not the update lines, whose cause is a version) says only its count.
  case "$1" in update-*) ;; *) case "$RESTART_KINDS" in *" $1 "*) [ -z "$c" ] || b="$(cap1 "$c")" ;; esac ;; esac
  # One space at a time, a full stop only where none ends it, and Discord's markdown marks in a cause or log
  # line shown as they are: _ * ~ ` and | anywhere (round 1, 5), and a > that starts a line (a quote).
  b="$(printf '%s' "$b" | sed 's/  */ /g; s/^ //; s/ $//; s/[_*~`|]/\\&/g; s/^>/\\>/')"
  case "$b" in *[.!?\)]) ;; ?*) b="$b." ;; esac
  # Whatever its text, one alarm fits in Discord's 2000 (MOMENT_MAX): a body past it is cut, never the title.
  room=$(( MOMENT_MAX - ${#t} - 8 ))
  if [ "${#b}" -gt "$room" ]; then b="${b:0:$room}"; b="${b%\\}..."; fi
  printf '**%s**\n%s' "$t" "$b"
}

ha_deliver() {   # ha_deliver <now>: the loaded alarm to Home Assistant, daily or when its hook changed; adds to said and missed
  local now="$1" h
  if h="$(hook)"; then
    # The switch-off alarm goes once (Cain 0.15.0), and so does the session stop signal (one signal per
    # stop), the sign-in alarm and each site feed alarm (0.21.0): again only when the hook changes.
    if [ "$fp" != "$(hash16 "$h")" ] || { [ $((now - sent)) -ge "$DAY" ] && { case "$kind" in self-off|needs-signin|signin-ends|usage-*|frozen|frozen-*|surface-*|site-*|reminders-*|heals-unsaid|fresh-lock) [ "$sent" = 0 ] ;; *) true ;; esac; }; }; then
      # One of his reminders' that his bot has is kept as taken before it goes: a kill on the way doesn't ring his phone twice.
      local was="$sent $fp"
      if [ "$G:$discord" = remindersoff:1 ]; then sent="$now"; fp="$(hash16 "$h")"; save || { sent="${was% *}"; fp="${was#* }"; missed="Home Assistant"; return 0; }; fi
      if ha_send on "$T" "$M"; then sent="$now"; fp="$(hash16 "$h")"; shown=1; said="${said:+$said and }Home Assistant"
      else sent="${was% *}"; fp="${was#* }"; missed="${missed:+$missed and }Home Assistant"; fi
    fi
  else missed="${missed:+$missed and }Home Assistant (no notice_hook set)"; fi
}
deliver() {   # a group's raised alarm: Discord once, Home Assistant daily or when its hook changed
  alarm "$kind" "$cause" || return 1
  if waits "$kind" "$cause"; then save; return; fi   # kept for the morning's tick
  local now h said="" missed="" held="" dm q="" cut="" again=""
  dm="$(dm_text "$kind" "$T" "$M" "$cause")"; quiet "$kind" && q=quiet
  [ "$kind" != site-quiet ] || [ "$told" = 0 ] || again=quiet
  [ "$G:$discord:$told" != remindersoff:1:0 ] || cut=1
  if [ "$discord" != 1 ]; then
    # (0.27.2) In a moment (tells), his bot's message waits for the moment's others: sent once, all together.
    # Each alarm's own text is held, two of one group included; only the very same text isn't held twice.
    # His reminders' two are kept as said before they go: after a kill on the way his bot isn't told twice, and Home Assistant still is.
    if [ "$G" = remindersoff ]; then discord=1; save || return 1; fi
    if [ -n "$HOLD" ]; then held=1; hold_text "$G" "$dm" "${again:-${q:-push}}"
    elif discord_send "$dm" "${again:-$q}"; then discord=1; told="$(date +%s)"; said="his bot"; else discord=0; missed="his bot"; fi
  fi
  now="$(date +%s)"
  # (0.27.2) A quiet alarm his bot took (or holds for this moment's message) skips Home Assistant's push. One
  # his bot missed falls through to Home Assistant, as any alarm does (round 1, 2): the push is its way round.
  # A held quiet alarm his bot still hasn't taken once the moment's sends are done goes there too (send_held).
  if [ -n "$q" ] && { [ "$discord" = 1 ] || [ -n "$held" ]; }; then :
  else ha_deliver "$now"; fi
  # Kept as said, but with no time (told): a kill came before his bot was known to have it. He has it if Home Assistant
  # shows it. If not, his bot is told, maybe a second time.
  if [ -n "$cut" ]; then
    if [ "$shown" = 1 ]; then told="$now"
    elif discord_send "$dm" "$q"; then told="$now"; said="his bot"; else discord=0; missed="his bot and Home Assistant"; fi
  fi
  save || return 1
  # (0.27.2, round 1, 3) The sign-in alarm delivered (his bot or Home Assistant took it): he is told, and the mark
  # the run script and watch.sh read says so, so watch.sh raises no second sign-in alarm of its own.
  if [ "$kind" = needs-signin ] && { [ "$discord" = 1 ] || [ "$sent" != 0 ]; } && [ ! -f "$ALERTED" ]; then
    touch "$ALERTED" 2>/dev/null || echo "[cain] alarm 'needs-signin' delivered, but its mark ($ALERTED) couldn't be set: watch.sh may raise its own" >&2
  fi
  [ -z "$said" ] || echo "[cain] alarm '$kind' sent to $said"
  [ -z "$held" ] || echo "[cain] alarm '$kind' goes to his bot in this moment's one message"
  [ -z "$missed" ] || echo "[cain] alarm '$kind' not yet through to $missed: tried again in 10 minutes" >&2
  return 0
}
# (0.27.2) The restart alarms one moment raised, as one message to his bot: each alarm's own text, in the
# order raised, joined by a blank line, nothing reworded, nothing left out. Discord takes at most 2000
# characters, so a moment past that goes in as few messages as fit, never splitting an alarm. A message his
# bot didn't take is tried again at once alarm by alarm, each alone, unless it ran out of time (it may have gone:
# the next tick sends each alone instead). Each send's success is saved as soon as
# it returns: a group is marked sent to his bot once every text it held went through, joined or alone, and
# one still not through keeps its own alarm, sent again alone by the next tick, as any alarm his bot missed.
# tells prints "took <alarm>" for each alarm it raised (its tell's exit 0 or 1), so the probe keeps the flag
# of exactly those.
RESTART_KINDS=" restarts self-loop unseen-loop boots asked-loop start-loop update-exits update-unseen update-boots update-asked update-starts "
MOMENT_MAX=2000
hold_text() {   # hold_text <group> <text> <quiet|push>
  local i
  for i in "${!HELD_M[@]}"; do [ "${HELD_G[$i]}" != "$1" ] || [ "${HELD_M[$i]}" != "$2" ] || return 0; done
  HELD_G+=("$1"); HELD_M+=("$2"); HELD_Q+=("${3:-push}")
}
held_ok() {   # held_ok <index>...: those texts went through; each group whose every held text has is saved as sent now
  local i j g all now
  now="$(date +%s)"
  for i in "$@"; do HELD_OK[$i]=1; done
  for i in "$@"; do
    g="${HELD_G[$i]}"; all=1
    for j in "${!HELD_G[@]}"; do [ "${HELD_G[$j]}" != "$g" ] || [ -n "${HELD_OK[$j]:-}" ] || all=""; done
    [ -n "$all" ] && load "$g" && [ "$clear" != 1 ] && [ "$discord" != 1 ] || continue
    discord=1; told="$now"; save || HELD_RC=1
  done
}
send_held() {
  local i j m cur="" curq=quiet nsent=0 alone=0 bad=0 late=0 rc said missed done_g=""
  local -a packs=() pack_i=() pack_q=() cur_i=() one LATE=()
  HELD_OK=(); HELD_RC=0
  [ "${#HELD_M[@]}" -gt 0 ] || return 0
  for i in "${!HELD_M[@]}"; do
    m="${HELD_M[$i]}"
    if [ -n "$cur" ] && [ $(( ${#cur} + 2 + ${#m} )) -gt "$MOMENT_MAX" ]; then
      packs+=("$cur"); pack_i+=("${cur_i[*]}"); pack_q+=("$curq"); cur=""; cur_i=(); curq=quiet
    fi
    cur="${cur:+$cur$'\n\n'}$m"; cur_i+=("$i")
    # (round 1, 1) A message goes silent only when every alarm in it is quiet: one that needs him pushes it.
    [ "${HELD_Q[$i]:-push}" = quiet ] || curq=push
  done
  packs+=("$cur"); pack_i+=("${cur_i[*]}"); pack_q+=("$curq")
  for i in "${!packs[@]}"; do
    rc=0; discord_send "${packs[$i]}" "$(qarg "${pack_q[$i]}")" || rc=$?
    if [ "$rc" = 0 ]; then nsent=$((nsent + 1)); held_ok ${pack_i[$i]}; continue; fi
    read -ra one <<< "${pack_i[$i]}"
    # (round 1, 3) A joined send that ran out of time (curl's 28) may have been posted: its alarms wait for the
    # next tick, each alone then, rather than a second copy now.
    if [ "$rc" = 28 ]; then late=$((late + ${#one[@]})); for j in "${one[@]}"; do LATE[$j]=1; done; HELD_RC=1; continue; fi
    if [ "${#one[@]}" = 1 ]; then bad=$((bad + 1)); HELD_RC=1; continue; fi   # alone already: the tick sends it again
    for j in "${one[@]}"; do
      if discord_send "${HELD_M[$j]}" "$(qarg "${HELD_Q[$j]:-push}")"; then alone=$((alone + 1)); held_ok "$j"; else bad=$((bad + 1)); HELD_RC=1; fi
    done
  done
  echo "[cain] alarms: ${#HELD_M[@]} raised together went to his bot as ${nsent} of ${#packs[@]} message$([ "${#packs[@]}" = 1 ] || echo s)$([ "$alone" = 0 ] || echo ", and $alone alone after a joined one failed")"
  [ "$bad" = 0 ] || echo "[cain] alarms: $bad of this moment's alarm texts didn't reach his bot even alone: each is tried again alone in 10 minutes" >&2
  [ "$late" = 0 ] || echo "[cain] alarms: a joined message of $late alarm texts ran out of time and may have gone: each is sent alone by the next tick, not again now" >&2
  # (round 1, 2) A quiet alarm his bot still hasn't taken (not one that ran out of time, which it may have) goes
  # to Home Assistant now, in this call, as an unheld one his bot missed does: once per group.
  for j in "${!HELD_M[@]}"; do
    [ -z "${HELD_OK[$j]:-}" ] && [ -z "${LATE[$j]:-}" ] && [ "${HELD_Q[$j]:-push}" = quiet ] || continue
    case " $done_g " in *" ${HELD_G[$j]} "*) continue ;; esac
    done_g="$done_g ${HELD_G[$j]}"
    load "${HELD_G[$j]}" && [ "$clear" != 1 ] && [ "$discord" != 1 ] && quiet "$kind" || continue
    # (round 2) Its own title and text, built here so the push never carries another alarm of this moment's words.
    alarm "$kind" "$cause" || continue
    said=""; missed=""; ha_deliver "$(date +%s)"
    save || { HELD_RC=1; continue; }
    [ -z "$said" ] || echo "[cain] alarm '$kind' sent to $said: his bot didn't take this moment's message"
    [ -z "$missed" ] || echo "[cain] alarm '$kind' not yet through to his bot or $missed: tried again in 10 minutes" >&2
  done
  HELD_G=(); HELD_M=(); HELD_Q=(); HELD_OK=()
  return "$HELD_RC"
}
tells() {   # tells <kind> <cause> [<kind> <cause> ...]
  local i a rc=0 r
  if [ $# -lt 2 ] || [ $(( $# % 2 )) != 0 ]; then echo "notice: tells takes alarms in pairs, each with its cause" >&2; return 2; fi
  for ((i = 1; i <= $#; i += 2)); do
    a="${!i}"
    case "$RESTART_KINDS" in *" $a "*) ;; *) echo "notice: tells takes the restart alarms only, not '$a'" >&2; return 2 ;; esac
  done
  HOLD=1
  while [ $# -ge 2 ]; do
    r=0; tell "$1" "$2" || r=$?
    [ "$r" -gt 1 ] || echo "took $1"
    [ "$r" -le "$rc" ] || rc=$r; shift 2
  done
  HOLD=""
  send_held || true
  return "$rc"
}
# (0.35.8, round 2, 4) The sign-in alarm's end owed to his bot, or maybe never said by it, with a notification shown:
# Home Assistant's notification is replaced by plain words that it works again (eased), not left saying it is refused.
EASE_M="Cain's sign-in works again; his bot may not have said so."
ease() {   # 0 once Home Assistant shows the plain words, or there is no notification to replace
  [ "$shown" = 1 ] && [ "$eased" != 1 ] || return 0
  cleared_text "$G"
  if ha_send clear "$CT" "$EASE_M"; then
    eased=1; save || return 1
    echo "[cain] alarm '$kind': Home Assistant's notification now says his sign-in works again"; return 0
  fi
  echo "[cain] alarm '$kind': Home Assistant's notification still shows the refusal: replacing it is tried again in 10 minutes" >&2
  return 1
}
finish_clear() {   # a group's cleared alarm: its notification comes down, then its state goes
  cleared_text "$G"
  # (0.35.8, round 1, 6 and 7) The sign-in alarm's end still owed to his bot, under way, or maybe never said: its state
  # stays, and so does Home Assistant's notification, but (round 2, 4) in plain words (ease), never the refusal's text:
  # the tick puts them up if that couldn't be done at once. Owed, its caller clears it again. Maybe never said
  # (unsure), it stays a day (UNSURE_S from when it went), then (0.35.11) comes down below as any cleared alarm, its
  # state kept until Home Assistant took that.
  if [ "$kind" = needs-signin ]; then case "$over" in
    sending) return 0 ;;
    owed) ease; return ;;
    unsure) [ $(( $(date +%s) - overat )) -ge "$UNSURE_S" ] || { ease; return; }
      echo "[cain] alarm '$kind': its end, maybe never said by his bot, is let go after a day" ;; esac; fi
  if [ "$G" = remindersoff ]; then
    [[ "$ref" != *,*a* ]] || shown=1
    if [[ "$ref" = *,*b* ]]; then discord=1; elif [ "$told" = 0 ] && [ "$shown" != 1 ]; then discord=0; fi
  fi
  # His bot's end of a reminders' alert: owed until it went. Kept as under way first: found so, it may have been said.
  # What is kept says changed: he may turn the switch before a later try, so that one says only that the alert is over.
  if [ "$G:$discord" = remindersoff:1 ] && [ "$over" != sending ]; then
    over=sending; cause=changed; save || return 1
    if ! discord_send "$CM" quiet; then   # one that ran out of time (28) too: said twice rather than never
      over=owed; save; echo "[cain] alarm '$kind' is over, but his bot couldn't say so: tried again in 10 minutes" >&2; return 1
    fi
  fi
  if [ "$shown" != 1 ]; then rm -f "$DIR/$G"; echo "[cain] alarm '$kind' cleared"; return 0; fi
  if ha_send clear "$CT" "$CM"; then rm -f "$DIR/$G"; echo "[cain] alarm '$kind' cleared, and Home Assistant's notification came down"; return 0; fi
  echo "[cain] alarm '$kind' cleared, but Home Assistant's notification is still up: taking it down is tried again in 10 minutes" >&2
  return 1
}
# His reminders' alert, settled in one call: what should stand (stuck, with where to look; none; keep: what does) and the switch as it is.
# One that isn't of the switch ends; while that isn't known, what stands stays. An end he is owed goes first, and nothing
# follows until his bot and Home Assistant have it (the tick tries too). 0: it is so, and for stuck one of the two took it.
# 5: neither took it. The same troubles are told once, by their key: the same words can be of another day's.
reminders() {   # tell reminders stuck|none|keep on|off|dry|unknown [where to look] [key]
  case "$1:$2" in stuck:on|stuck:unknown|none:on|none:off|none:dry|keep:on|keep:off|keep:dry|keep:unknown) ;; *) echo "notice: no reminders '$1' '$2'" >&2; return 2 ;; esac
  if [ "$2" != unknown ]; then clear_groups "remindersset$2" || return 1
  elif load remindersoff && [ "$clear" = 1 ]; then finish_clear || return 1; fi
  case "$1" in none) clear_groups remindersoff; return ;; keep) return 0 ;; esac
  [[ "$4" =~ ^[0-9a-f]{16}$ ]] || { echo "notice: no key for the reminders' alert" >&2; return 2; }
  local heard="" had=""
  if load remindersoff; then [ "$shown" != 1 ] || heard=a; [ "$told" = 0 ] || heard="${heard}b"; [[ "$ref" != *,* ]] || had="${ref#*,}"; fi
  if [ -n "$heard" ]; then
    [ "${ref%%,*}" != "$4" ] || return 0
    [[ "$had" = *"$heard"* ]] || had="$had$heard"
    told=0; sent=0; fp=""; discord=0; shown=0
  fi
  kind=reminders-stuck; cause="$3"; ref="$4${had:+,$had}"; overat="$(date +%s)"; deliver || return 1
  [ "$told" != 0 ] || [ "$shown" = 1 ] || return 5
}
missed() {   # tell reminder-missed [where to look]: 0 once his bot or Home Assistant took it, 5 when neither did
  local took=5
  G="$(group_of reminder-missed)"; kind=reminder-missed; alarm "$kind" "$1"
  # One that ran out of time (28) may never have been sent: twice rather than never.
  if discord_send "$(dm_text "$kind" "$T" "$M" "")"; then took=0; fi
  if ha_send on "$T" "$M"; then took=0; fi
  echo "[cain] alarm '$kind': $([ "$took" = 0 ] && echo sent || echo "neither his bot nor Home Assistant took it")"
  return "$took"
}

# Within a group, an alarm doesn't give way to a lesser one while it stands: a breach isn't
# replaced by the App stopping itself after it, say (C1 fourth outside round). Its repeats run
# instead. The same rank, or a greater, replaces it.
rank() {
  case "$1" in breach) echo 6 ;; switch-stopped) echo 5 ;; switch-blocked|damaged) echo 4 ;; setup|settings) echo 3 ;; exited) echo 2 ;;
    held|switch-restart|session|channel|server-gone|self-restart|self-off|self-refused|self-loops|switch-waits|waiting|stalled|signin|phone|probe|needs-signin|api-down|restarts|self-loop|boots|asked-loop|start-loop|update-exits|update-unseen|update-boots|update-asked|update-starts|unseen-loop|turn-long|tampered|nginx|usage-limit|frozen|frozen-unhealed|frozen-again|frozen-tried|frozen-nostart) echo 1 ;; *) echo 0 ;; esac
}
tell() {   # tell <kind> [cause] [ref]
  local g c r=""
  [ "$1" != reminders ] || { reminders "${2:-}" "${3:-}" "$(plain "${4:-}")" "${5:-}"; return; }
  [ "$1" != reminder-missed ] || { missed "$(plain "${2:-}")"; return; }
  g="$(group_of "$1")" || { echo "notice: no alarm called '$1'" >&2; return 2; }
  c="$(plain "${2:-}")"
  if waits "$1" "$c" && ! site_page "$1"; then return 4; fi
  # A raise's own ref (heals-unsaid only): a new one is a new raise, whatever its words (round 3, 1).
  if [ "$1" = heals-unsaid ]; then
    r="$(printf '%s' "${3:-}" | tr -cd '0-9a-f' | cut -c1-32)"
    [ -n "$r" ] || { echo "notice: heals-unsaid needs its ref" >&2; return 2; }
    tell_heals "$g" "$c" "$r"; return
  fi
  if load "$g" && [ "$clear" != 1 ]; then
    if [ "$kind" = "$1" ] && { [ "$cause" = "$c" ] || { site_page "$1" && { let_in "$1" "$cause" || ! let_in "$1" "$c"; }; }; }; then
      # (0.35.22) The removed device is shut out and the other cause goes on: kept as that, with no new message.
      # (third review) Only the list that can't be read is that other cause: the link says it then, and nothing else over a
      # removal. Any other word leaves the removal standing, so it is never held for the morning as a late update.
      if let_in "$1" "$cause" && list_unread "$1" "$c"; then cause="$c"; fi
      # His home's readings, raised with a guess: an established cause takes its place once, to his bot alone and without a
      # push when that had the first (told). No guess takes a place, and nothing takes an established one's.
      if [ "$1" = site-quiet ] && [[ "$cause" != *". The cause as of "* && "$c" = *". The cause as of "* ]]; then cause="$c"; discord=0; fi
      # The tamper alarm, told again (the probe does so daily while it lasts): his bot hears it again
      # once a day has passed since it last did, as Home Assistant does.
      if [ "$1" = tampered ] && [ "$discord" = 1 ] && [ $(( $(date +%s) - told )) -ge "$DAY" ]; then discord=0; fi
      deliver; return
    fi
    if [ "$(rank "$1")" -lt "$(rank "$kind")" ]; then
      echo "[cain] alarm '$1' kept back: '$kind' stands" >&2
      deliver; return
    fi
  fi
  # A new alarm for the group: delivered afresh, but what Home Assistant shows for the group is
  # kept (shown), so a notification of the alarm it replaces still comes down when it clears.
  G="$g"; kind="$1"; cause="$c"; sent=0; fp=""; discord=0; clear=0; told=0; ref=""; over=""; overat=0; eased=0
  deliver
}
# The day's quiet heals as one alarm (round 3, 1). Delivered: his bot or Home Assistant took it.
heals_through() { [ "$discord" = 1 ] || [ "$sent" != 0 ]; }
tell_heals() {   # tell_heals <group> <cause> <ref>: 0 once delivered, 5 kept but not yet through
  local g="$1" c="$2" r="$3" part
  if load "$g" && [ "$clear" != 1 ] && [ "$kind" = heals-unsaid ]; then
    if heals_through; then
      # That very raise, told again after delivery: acknowledged, nothing sent. A new ref is a new raise.
      case ",$ref," in *",$r,"*) echo "[cain] alarm 'heals-unsaid' was delivered already"; return 0 ;; esac
    else
      # Owed: never replaced. A new raise's counts are folded into it (each count once) and its ref kept.
      case ",$ref," in
        *",$r,"*) ;;
        *) while IFS= read -r part; do
             [ -n "$part" ] || continue
             case "; $cause;" in *"; $part;"*) ;; *) cause="${cause:+$cause; }$part" ;; esac
           done < <(printf '%s\n' "$c" | sed 's/; /\n/g')
           ref="${ref:+$ref,}$r" ;;
      esac
      deliver || return
      heals_through && return 0
      echo "[cain] alarm 'heals-unsaid' kept, not yet through to his bot or Home Assistant: tried again" >&2
      return 5
    fi
  fi
  G="$g"; kind=heals-unsaid; cause="$c"; sent=0; fp=""; discord=0; clear=0; told=0; ref="$r"; over=""; overat=0; eased=0
  deliver || return
  heals_through && return 0
  echo "[cain] alarm 'heals-unsaid' kept, not yet through to his bot or Home Assistant: tried again" >&2
  return 5
}
clear_groups() {   # clear_groups running|switched|screen|delivered|phone
  local groups g rc=0 bad was
  case "$1" in running) groups="stop session" ;; switched) groups="stop session switch" ;; screen) groups="screen" ;;
    usage|signinend|sitequiet) groups="$1" ;;
    delivered) groups="deliver" ;; phone) groups="phone" ;; probe) groups="probe" ;; login) groups="login" ;; restarts) groups="restarts" ;;
    self) groups="self" ;; boots) groups="boots" ;; asked) groups="asked" ;; all) groups="all" ;; update) groups="update" ;; unseen) groups="unseen" ;;
    turn) groups="turn" ;; tampered) groups="tamper" ;; watchdog) groups="watchdog" ;; selfrestart) groups="selfrestart" ;; panel) groups="panel" ;;
    review) groups="review" ;; decisions) groups="decisions" ;; holds) groups="holds" ;; stuck) groups="stuck" ;;
    surface) groups="surfaceoff surfacedrop surfaceempty surfacerot surfacelock" ;; surfacestale|surfacesetup|surfacewd|siteanswers|sitecalendar|sitelist|sitehouse|remindersoff) groups="$1" ;; remindersseton|reminderssetoff|reminderssetdry) groups="remindersoff" ;;
    *) echo "notice: clear running, switched, screen, delivered, phone, probe, restarts, self, boots, asked, all, update, unseen, turn, tampered, watchdog, selfrestart, panel, review, decisions, holds, stuck, surface, surfacestale, surfacesetup, surfacewd, siteanswers, sitecalendar, sitelist, sitehouse, remindersoff or remindersset" >&2; return 2 ;; esac
  for g in $groups; do
    load "$g" || continue
    if [ "$clear" != 1 ]; then case "$1:$kind" in
      remindersseton:*) continue ;; remindersset*) cause=changed ;; esac; fi
    # (0.35.8) The sign-in alarm's end, said to his bot once. Kept first as over with its saying under way (over
    # sending, with its time, overat), then said, then kept as said: a save that fails after it was said (exit 6, its
    # caller clears again) finds it under way and never says it twice. A save that fails before it is said says
    # nothing (exit 6). (Round 1, 8) Exit 6 is the login group's alone: a sign-in alarm kept in another group (0.35.3's
    # in probe) that can't be saved gives 1, as before.
    # (Round 1, 6) One found under way may have been said, or not: at most once to his bot, so it isn't said again. That
    # is said in the App log as a warning, with the time it went, and a notification Home Assistant shows stays up with
    # its state (over unsure) until the group's next alarm replaces it, so the end isn't lost without a trace.
    # (Round 1, 7) His bot not taking it keeps it owed (over owed), and the notification up: exit 5 with no notification
    # shown, 7 with one. Either way its caller keeps its told mark and clears again, until his bot takes it.
    if [ "$kind" = needs-signin ] && [ "$discord" = 1 ] && { [ "$clear" != 1 ] || [ "$over" = owed ] || [ "$over" = sending ]; }; then
      cleared_text "$G"
      if [ "$G" = login ]; then bad=6; else bad=1; fi
      if [ "$over" = sending ]; then
        echo "[cain] warning: alarm '$kind': its end was going to his bot at $(date -d "@$overat" '+%F %T' 2>/dev/null || echo "an unknown time") and may not have reached it; it isn't said again$([ "$shown" != 1 ] || echo ", and Home Assistant's notification stays up")" >&2
        # With no notification shown there is nothing to keep up: it goes as any cleared alarm.
        discord=0; if [ "$shown" = 1 ]; then over=unsure; else over=sent; fi
        # (Round 2, 4) A day from when it went; a time unknown or ahead of the clock counts from now.
        [ "$overat" -gt 0 ] && [ "$overat" -le "$(date +%s)" ] || overat="$(date +%s)"
        save || { rc=$bad; continue; }
        if [ "$over" = unsure ]; then ease || rc=1; continue; fi
      else
        clear=1; over=sending; overat="$(date +%s)"; save || { rc=$bad; continue; }
        if discord_send "$CM" quiet; then discord=0; over=sent; save || { rc=$bad; continue; }
        else
          over=owed; save || { rc=$bad; continue; }
          # (Round 2, 2) 7 is the login group's alone: one kept in another group (0.35.3's in probe) gives 5.
          if [ "$shown" = 1 ] && [ "$G" = login ]; then
            echo "[cain] alarm '$kind' cleared, but his bot couldn't say so: Home Assistant's notification stays up, in plain words, and it is said again" >&2
            rc=7
          else rc=5; fi
          ease || true
          continue
        fi
      fi
    elif [ "$clear" != 1 ]; then
      cleared_text "$G"
      clear=1; was="$cause"; [ "$G" != remindersoff ] || cause=changed   # kept so for a later try (finish_clear)
      # (0.35.7) The sign-in alarm not saved as over says so apart (6): its caller keeps its told mark and clears again.
      save || { case $G in login|usage|signinend) rc=6 ;; *) rc=1 ;; esac; continue; }
      cause="$was"
      # His home's readings: he had the first, so its end is said even while its cause waits to be.
      if { [ "$discord" = 1 ] || { [ "$G" = sitequiet ] && [ "$told" != 0 ]; }; } && [ -n "$CM" ] && [ "$G" != remindersoff ]; then discord_send "$CM" quiet || echo "[cain] alarm '$kind' cleared, but his bot couldn't say so" >&2; fi
    fi
    finish_clear || rc=1
  done
  return "$rc"
}
# (0.35.7) A sign-in alarm 0.35.3 kept in the probe group, moved whole to its own group (login) by one rename, so a
# cut leaves it in one group or the other, never both and never lost; the probe then keeps its told mark.
login_move() {
  load probe || return 0
  [ "$kind" = needs-signin ] || return 0
  if mv -fT "$DIR/probe" "$DIR/login" 2>/dev/null; then echo "[cain] alarm 'needs-signin' moved to its own group"; return 0; fi
  echo "[cain] alarm 'needs-signin' couldn't be moved to its own group: its caller tries again" >&2
  return 1
}
# A line for Cain, typed into his session by checkin.sh once his prompt is free.
relay() { local l; l="$(jq -cn --arg t "$1" '{text: $t}')" && printf '%s\n' "$l" >> "$QUEUE"; }
# His files are read as him the new way (the run script sets CAIN_AS), so no link of his leads root.
as_him() { if [ -n "${CAIN_AS:-}" ]; then timeout -k 2 20 $CAIN_AS "$@"; else timeout -k 2 20 "$@"; fi; }
probe() {   # no notification: Home Assistant's automation only notes the time, which Cain reads back
  local now h
  now="$(date +%s)"
  G="probe"; kind="probe"
  if ha_send test "" ""; then
    h="$(hook)" || h=""
    printf '%s %s\n' "$now" "$(hash16 "$h")" > "$PROBED.tmp" && mv -f "$PROBED.tmp" "$PROBED"
    echo "[cain] alarms: Home Assistant's webhook took the probe; Cain is asked to read it back"
    relay "The App sent its alarm channel's daily test to Home Assistant at $(date -d "@$now" '+%-I:%M %p'). Through your Home Assistant connector, read input_datetime.cain_alarms_checked, and write its last_changed time, exactly as the connector gives it and nothing else, into $READ (the whole file). Nothing to tell him." \
      || echo "[cain] alarms: the readback couldn't be asked of Cain ($QUEUE)" >&2
    return 0
  fi
  echo "[cain] alarms: Home Assistant's webhook didn't take the probe (no notice_hook set, or Home Assistant didn't answer)" >&2
  return 1
}
# What Cain read back for the last probe Home Assistant took: 0 it moved (to the probe's time or
# later: Home Assistant runs on the same clock and sets it after the probe was sent, so no slack,
# and an earlier probe's time never passes for this one: outside round 24), 1 it didn't (his
# reading, written after the probe, is older), 2 nothing to go on yet (no probe, no reading since
# it, or one that isn't a time: a time later than his file was written can't have been read, so
# it proves nothing).
readback() {
  local t m r s
  t="$(head -n 1 "$PROBED" 2>/dev/null | cut -d' ' -f1 | tr -cd '0-9')"; [ -n "$t" ] || return 2
  m="$(as_him stat -c %Y "$READ" 2>/dev/null | tr -cd '0-9')"
  { [ -n "$m" ] && [ "$m" -ge "$t" ]; } || return 2
  r="$(as_him head -c 100 "$READ" 2>/dev/null | head -n 1 | tr -cd '0-9:T .+Z-')"
  [ -n "$r" ] && s="$(date -d "$r" +%s 2>/dev/null)" || return 2
  [ "$s" -le $((m + 60)) ] || return 2
  [ "$s" -ge "$t" ] && return 0
  return 1
}
check_readback() {
  local t f rb=0
  readback || rb=$?
  t="$(head -n 1 "$PROBED" 2>/dev/null | cut -d' ' -f1 | tr -cd '0-9')"
  f="$(head -n 1 "$PROBED" 2>/dev/null | cut -s -d' ' -f2 | tr -cd '0-9a-f')"
  case "$rb" in
    # Kept with the hook it was made with: a proof counts only while that hook is the one set.
    0) if [ "$(head -n 1 "$PROVEN" 2>/dev/null)" != "$t $f" ]; then
         { printf '%s %s\n' "$t" "$f" > "$PROVEN.tmp" && mv -f "$PROVEN.tmp" "$PROVEN"; } 2>/dev/null \
           && echo "[cain] alarms: Cain read the helper moved by the probe: the channel to his phone works"
       fi
       clear_groups phone ;;
    1) # Once for each probe: Dane hears from his bot (the phone group), Cain files it.
       [ "$(head -n 1 "$DIR/phone-told" 2>/dev/null)" = "$t" ] && return 0
       tell phone "the helper didn't move" || return 1
       relay "The App's daily test of its alarm channel to his phone failed: input_datetime.cain_alarms_checked didn't move. File it as a note on P33 for the laptop session. Nothing to tell him: the App told him itself." \
         || echo "[cain] alarms: the failed test couldn't be passed to Cain ($QUEUE)" >&2
       printf '%s\n' "$t" > "$DIR/phone-told" ;;
  esac
  return 0
}
stands() { local g; for g; do ( load "$g" && [ "$clear" != 1 ] ) && return; done; return 1; }   # one of these groups' alarms is up
tick() {
  local rc=0 last fp="" fp_last g h
  last="$(head -n 1 "$PROBED" 2>/dev/null | cut -d' ' -f1 | tr -cd '0-9' || true)"
  fp_last="$(head -n 1 "$PROBED" 2>/dev/null | cut -s -d' ' -f2 || true)"
  if h="$(hook)"; then fp="$(hash16 "$h")"; fi
  # Daily, and at once when the hook is set or changed (the move to his own user waits for it).
  if [ $(( $(date +%s) - ${last:-0} )) -ge "$DAY" ] || { [ -n "$fp" ] && [ "$fp" != "$fp_last" ]; }; then probe || true; fi
  check_readback || rc=1
  # The site feed's catch-all (0.21.0): its status, written every minute and touched before each long step
  # (at most 6 minutes each), over FEED_STALE_S old; or none at all once the App has run that long (round 1).
  # Its own kind and group (round 2). "current": a tick last saw the site up to date. Behind: told after 2 hours (a day
  # when it waits on his OK), not while the feed's stop, lock or setup alarm stands.
  local fs="${NOTICE_FEED_STATUS:-$D/surface-feed/status.txt}" now boot cur why="" by=7200 m c
  now="$(date +%s)"; boot="${NOTICE_BOOT:-$(stat -c %Y /proc/1 2>/dev/null || echo 0)}"; cur="${fs%/*}/current"
  m=$(stat -c %Y "$fs" 2>/dev/null) || m=0; c=$(stat -c %Y "$cur" 2>/dev/null) || c=0
  if [ "$m" = 0 ]; then why="the feed has written no status since the App started"
  elif [ $((now - m)) -gt "$FEED_STALE_S" ]; then why="the feed stopped writing its status"
  elif grep -qE '^surface feed: (up to date|uploaded)' "$fs"; then touch "$cur" || true; clear_groups surfacewd || rc=1
  elif [ "$c" = 0 ]; then touch "$cur" || true   # not known yet
  else
    if grep -q "until the owner enables" "$fs"; then by="$DAY"; fi
    if [ $((now - c)) -gt "$by" ] && ! stands surfaceoff surfacelock surfacesetup; then why="behind your list since $(date -d "@$c" '+%A at %-I:%M %p')"; fi
  fi
  # An owed lag alarm gives way to a stop.
  if [ -n "$why" ] && [ $((now - boot)) -gt "$FEED_STALE_S" ] && { ! stands surfacewd || { [[ "$why" != behind* ]] && ( load surfacewd && [[ "$cause" = behind* ]] && [ "$discord$sent" = 00 ] ); }; }; then tell surface-stopped "$why" || [ $? = 4 ] || rc=1; fi
  for g in $GROUPS_ALL; do
    load "$g" || continue
    if [ "$clear" = 1 ]; then finish_clear || rc=1
    # One cause, one alarm, on a retry too: what of the 80 percent notice hasn't gone when the limit's alarm is up never
    # does. Wholly unsent, it goes; one way done, the other counts as done, and it stays for the line at its reset.
    elif [ "$g" = usage ] && stands stuck && grep -qx 'kind usage-limit' "$DIR/stuck"; then
      if [ "$discord$sent" = 00 ]; then rm -f "$DIR/usage"
      elif [ "$discord" != 1 ] || [ "$sent" = 0 ]; then
        discord=1; if [ "$sent" = 0 ]; then sent="$now"; if h="$(hook)"; then fp="$(hash16 "$h")"; fi; fi
        save || rc=1
      fi
    # Another day its time would be wrong: link/reminders.ts says it again, with the day, until it is taken.
    elif [ "$g" = remindersoff ] && [ "$overat" != 0 ] && [ "$(date -d "@$overat" +%F)" != "$(date +%F)" ]; then :
    elif ! waits "$kind" "$cause" && ! { [[ "$cause" = behind* ]] && stands surfaceoff surfacelock surfacesetup; }; then deliver || rc=1; fi
  done
  return "$rc"
}

case "${1:-}" in tell|tells|clear|tick|probe|login-move) ;; text) alarm "${2:-}" "$(plain "${3:-}")" || exit 2; printf '%s\n%s\n' "$T" "$M"; exit 0 ;;
  # (0.27.2) What his bot says for an alarm, then "quiet" or "push" on its own last line (tests, docs).
  dm) c="$(plain "${3:-}")"; alarm "${2:-}" "$c" || exit 2; dm_text "$2" "$T" "$M" "$c"; printf '\n%s\n' "$(quiet "$2" && echo quiet || echo push)"; exit 0 ;;
  # A proof within two days, made with the hook set now (none set, or another, proves nothing).
  proven) t="$(head -n 1 "$PROVEN" 2>/dev/null | cut -d' ' -f1 | tr -cd '0-9')"
          f="$(head -n 1 "$PROVEN" 2>/dev/null | cut -s -d' ' -f2)"; h="$(hook)" || exit 1
          [ -n "$t" ] && [ "$f" = "$(hash16 "$h")" ] && [ $(( $(date +%s) - t )) -le $((2 * DAY)) ]; exit ;;
  hooked) hook >/dev/null; exit ;;
  # (0.19.0) One line to his bot, as it is, once per call: the probe calls it once per line and keeps
  # which line it said (probe/keeper.ts; since 0.25.2 also the day's quiet heals, probe/main.ts runPass,
  # kept until this exits 0). No group, no repeat, no Home Assistant push. Exit 0 only on delivery; 28 when it
  # ran out of time and may have gone (alert.sh), which a caller that must not say it twice counts (probe/late.ts).
  say) l="$(printf '%s' "${2:-}" | tr '\r\n' '  ' | sed 's/ *\xe2\x80\x94 */, /g; s/add-on/App/g; s/  */ /g; s/ $//' | cut -c1-400)"
    [ -n "$l" ] || exit 2
    # (round 1, 4) It pushes unless its caller says the line is quiet: only the self-healing ones do.
    q=""; [ "${3:-}" = quiet ] && q=quiet
    rc=0; discord_send "$l" "$q" || rc=$?
    if [ "$rc" = 0 ]; then echo "[cain] a line went to his bot"; exit 0; fi
    echo "[cain] a line didn't reach his bot: its caller keeps it and tries again" >&2
    [ "$rc" = 28 ] && exit 28; exit 1 ;;
  *) echo "usage: notice.sh tell <alarm> [cause] [ref] | tells <alarm> <cause> [<alarm> <cause> ...] | clear running|switched|screen|delivered|phone|probe|restarts|self|boots|asked|all|update|unseen|turn|tampered|watchdog|selfrestart|review|decisions|holds|stuck|surface|surfacestale|surfacesetup|surfacewd | login-move | tick | probe | proven | hooked | say <line> [quiet] | text <alarm> [cause] | dm <alarm> [cause]" >&2; exit 2 ;; esac
# One writer at a time: the start, the check and the ticks may all call it, and none goes on
# without the lock.
mkdir -p "$DIR" 2>/dev/null && exec 9>"$DIR/.lock" \
  || { echo "[cain] alarms: no place for their state ($DIR)" >&2; exit 75; }
flock -w "${NOTICE_LOCK_S:-30}" 9 || { echo "[cain] alarms: another writer kept the lock; this one is raised again by its caller or the next tick" >&2; exit 75; }
case "$1" in
  tell) tell "${2:-}" "${3:-}" "${4:-}" "${5:-}" "${6:-}" ;;
  tells) shift; tells "$@" ;;
  clear) clear_groups "${2:-}" ;;
  login-move) login_move ;;
  tick) tick ;;
  probe) probe ;;
esac
