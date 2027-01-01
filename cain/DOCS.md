# Cain

A Claude Code session that stays running on this box and answers your private
Discord bot, with your Claude connectors. It uses Anthropic's Discord channel
plugin (research preview) and your Claude plan; no API key.

## Set up (once)

1. Install the App and leave auto-update off. In its Configuration, set
   `owner_user_id` to your Home Assistant user id (see **Who can open the panel**),
   then start it.
2. Open the **Cain** panel. It shows the Claude Code session.
3. Sign in to Claude when it asks (the link opens in your browser; paste the code back).
4. Type `/discord:configure` and your bot token. Then `/discord:access pair <code>`
   after you DM the bot, and `/discord:access policy allowlist`.
5. Type `/exit`. The session starts again in 5 seconds with Discord connected.
6. On the App's page in Home Assistant (Settings, Apps, Cain), turn on **Watchdog**. It is the
   one switch the App can't turn on itself (below, **The Watchdog switch**).

## What Cain reads in Discord without asking

Cain reads the files you send him (`download_attachment`) and your DM's recent history
(`fetch_messages`) without a prompt, and only in your DM with the bot: a hook refuses
any other chat. Both also stop, with a line in the App's log at start, unless
`/discord:access` is set to the allowlist with exactly one user (you) and no groups, and
unless the Discord plugin is the pinned, reviewed one (`/opt/cain/discord/pin.json`).
Files he downloads land in the plugin's inbox; the App deletes them after 7 days, and
the oldest first whenever the inbox passes 200 MB.

Only one place may run the bot at a time. Stop any other session using the same
token first, or both will answer.

## Who can open the panel

The panel is a live terminal into Cain's session, so it opens for one Home Assistant
user only: the one whose user id is in `owner_user_id`. Home Assistant tells the App
who is signed in, and anyone else gets Forbidden. While `owner_user_id` is empty, the
panel answers Forbidden to everyone, you included. The App's log says which at each
start. This needs Supervisor 2026.10.3 or later (Settings, About).

It keeps other users out, not other Home Assistant admins: an admin can change
`owner_user_id`.

To find your user id, turn on **Advanced mode** in your user profile. Then go to
Settings, People, **Users** and open your user: the id is the 32 letters and digits
shown there. Put it in `owner_user_id` in this App's Configuration, save, and restart
the App.

## Security watch

Cain's App keeps an eye on what it can see of the system's health, and Cain brings you
anything that needs you in his morning update, one thing at a time. Nothing here acts on
its own.

- **Outside heartbeat** (`heartbeat_url`, empty by default). Make a free account at
  Healthchecks.io (or a service like it), add a check with a 5 minute period, and paste its
  ping URL into `heartbeat_url` in this App's Configuration, then restart the App. The App
  pings it every 5 minutes and says so at once when it stops on an error; the service emails
  or pushes to you itself when the pings stop, so a dead Pi reaches you without going through
  the App. Each ping carries only how long the App has been up. The URL is not logged, not in
  any child's environment (only the heartbeat's own process has it, and the stop ping reads it
  through curl's standard input, never a command line); it is stored only in the App's options,
  which is where Supervisor keeps every option, and that is fine. Cain's own Claude session can
  read that options file too, so a compromised session could read the URL: the risk that a leaked
  URL masks an outage or fakes a failure includes that case. Keep it like a key, and make a new
  one in Healthchecks.io if you ever think it leaked. Give the check a grace period of 10 to 15 minutes, so
  one late ping doesn't page you. A second check, pinged only while every liveness check of Cain passes,
  is `probe_heartbeat_url` (**What 0.14.0 does**, below).
- **Overdue promises (0.31.2).** Every check-in tells Cain how many promises are past their date, as the
  record keeper counted them from the record (never from Cain's words), and the three oldest. He takes
  those before his own fixes, and starts no new build of his own fixes while one that waits on him or on
  you is overdue outside Dry dock (the keeper's freeze flag, over the whole list; on while the count is
  unknown or stale). An overdue promise never authorises anything: one that waits on you gets a question. Your morning message always has one small line with it and the last
  morning's count ("none" at zero), so a missing line never means zero. A count that can't be worked out
  is said as unknown, never zero, and a count the keeper hasn't refreshed in 10 minutes is said as stale;
  your morning line says either one too.
- **Review spend.** The morning check-in has yesterday's spend per review seat and the month
  so far against each cap, and flags a day that jumps (over 3 times the week before and at
  least $1, once the seat was used on at least 3 of those 7 days; or over a fifth of the month's
  cap): the cheapest sign of a stolen key or a loop. It also says when the month so far, at its
  rate, would pass a seat's cap. A seat at its monthly cap runs no reviews until the month turns.
  When the file that counts the month's spend is damaged or gone, Cain puts it back from the daily
  record and the last good copy, and says so. When neither has this month, it starts at zero only if the
  damage is from an earlier month that the copy has, or if the file is gone and the copy and the daily
  record both read and are both from before this month; else no paid seat is called for the rest of that
  month, and the spend is shown as unknown. The next month starts by itself, from zero, an hour in.
  Damaged files are kept beside the new ones. After a start, each seat gets the highest count of the
  file, its copy and the daily record; until that is saved, no paid seat is called.
- **Key ages.** The App notes the day it first observed each key or token it holds (by a hash
  of it, never the key itself) in `/data/keys.json`. The morning check-in names a key within 14
  days of an expiry noted for it (`/opt/cain/keeper.sh key-expiry <name> <YYYY-MM-DD>`), and,
  on Mondays, one with no expiry noted that has been the same for over 90 days. A key that never
  expires by design (the link's deploy and Ship keys) can be acknowledged until a date
  (`/opt/cain/keeper.sh key-ack <name> <YYYY-MM-DD>`), and its line stays quiet until then.
- **Links.** Messages from Cain's bot no longer unfold link previews: a reply of Cain's with a
  link goes out through the App with the preview off from the start. A link that isn't plain
  https on its usual port, points to a bare IP address, a punycode host or a link shortener,
  has a user name or password in it, or whose text names another site than where it leads, is
  held for him to rewrite. The short list of sites Cain usually cites is the known hosts, noted
  not blocked: a link to an unknown host is never held, it goes out as usual and is only noted
  in the App's gate report ("unknown host"), apart from the report's "preview flag refused"
  lines (Discord refused the no-preview setting on a card update, which then went without it).
  While the App's link is restarting, a reply of Cain's with a link goes out through Discord's
  own plugin rather than wait, noted in the report as "link down: preview not suppressed at
  post", and its preview is turned off once the link is back.

## Cards and questions

- Cain asks one question at a time. The next one comes when you answer.
- Each card names what it's about (like "P08 Q2") and its buttons answer exactly that.
- Once a card stops mattering its buttons come off, and it says why: "You answered:
  Filed", "Expired" or "Replaced by a newer card". Cain's questions and Ship cards last
  until the next morning check-in (7:10 AM, at least two hours away); a Ship card also
  goes when its pull request changes or closes. One for a change that's already in main
  stays: your tap on it starts the install.
- Tapping an old card does nothing, and says so.
- The card shows what you tapped. When a tap needs words from Cain, they come as a reply
  to that card.
- Stop is red wherever it is.
- While Cain restarts for an update or a restart from Home Assistant (a few minutes), the
  buttons on his open cards show greyed out (the card's words don't change). They come
  back by themselves once he is back. It's done as far as the few seconds of a stop
  allow; a tap that comes while he is stopping gets a line to tap again in a few minutes.
  Stop and Turn back on are never greyed and always work. Tapping Ship on an update of
  Cain greys them right then; if no restart follows, they come back within about 2
  minutes, or at once when the Ship run doesn't start. A card answered, closed or that
  lost its buttons meanwhile stays as it is; one still open that changed in any way
  meanwhile stays greyed and is named to you as a stuck card. A card whose buttons can't be put
  back within 30 minutes is named to you in one line and stays as it is. Link buttons, which only open a page, stay as they are.

## Words that reach you

Rules in the App check what reaches you: no em dashes, Apps not add-ons, nothing hidden
behind "and 3 more", no commit or job ids or ISO times, no button named that the
message (or the card Cain's reply answers) doesn't have, and a "Reviewed:" line from
Cain only as the review service gave it, word for word. "add-on" is fixed as it goes
out. Every em dash of Cain's is held back for him to rewrite, never fixed: only he
knows whether he meant a break (a comma or a new sentence) or a range ("to" or
"through"), and a comma in its place can turn a range into a list. Anything else is
held back for Cain to rewrite before you see it too.
If he's held back twice within 10 minutes, his third try goes out as it is, so the
rules can never silence him, and he hears so. The calendar specialist's cards are
never held back, since a held approval or Undo would be lost to you: their wording is
fixed, but an em dash becomes a comma only between plain words; one near a number, a
day, a month, a time of day, a symbol, a single letter or a link is left as it is, and
Cain hears about it and anything else. Cain can edit only his own replies. A log on the Pi, in Cain's own folder, keeps what the rules caught, as short
excerpts in which a link of any kind, with "https://" or without, or an IP address with
a path, is only its site. After an update that changes
the rules, the App reads back over your DM once with them, posting nothing, and Cain
files what they found, the specialist's kept em dashes counted apart from what would be
held back. Nothing for you to do.

## Stop

The Stop button (on the morning message, the calendar digest and the calendar
specialist's notices) stops what would start next: the calendar specialist, Cain's
Build and Ship jobs, his Ship cards and outside reviews, and nothing lands in main. A
job already running finishes. The notice says what stopped, and the morning message's
button becomes Turn back on. Only your tap turns it back on, and only from a card
that's still current: a tap on an old card does nothing and brings a fresh notice whose
button works. An older notice loses a button that no longer does what it says ("Turned
back on since."). Cain has no button or command for it. While it's stopped, Cain can
still answer you and keep the record.

One red Stop is always near the bottom of your DM. It sits on the newest plain message
from Cain or his App, one that asks nothing, and never on a card that asks something,
so it's never next to Ship, Start, Approve or Undo. It moves down only when none of the
last 5 messages has a Stop (the morning message and the calendar specialist's cards have
their own), and Discord shows "(edited)" on the messages it moves between. If Discord
doesn't answer, the move is tried again after 1, 2 and 5 minutes, then every 10; a
message Discord refuses it on three times is passed over for the newest plain one among
the last 5, and nothing is posted just to carry it. While everything is stopped it comes
off, and Turn back on stays near the bottom instead: on the morning message and the
stopped notice, which is posted again when it's out of reach, at most once an hour, or
10 minutes after the last one once you write. If none is up anywhere, it's posted each
minute until one is, also when the App can't read whether things are stopped, which it
counts as stopped. After Turn back on, the notice's own Stop is the only one near the
bottom; once newer messages push it out of reach, the Stop moves down to the newest
plain message and comes off the notice.

## Ship

`main` is what Home Assistant installs, and it's locked on GitHub so that only Cain's
App can change it, with a key of its own (a deploy key) that never leaves the Pi. Your
Ship tap lands that one pull request at that one commit in `main`, right then: the App
checks it's still open and at that commit, that its tests passed, and that nothing else
landed meanwhile, then puts exactly that commit on `main`. The card says "Shipped" or
why not. If GitHub doesn't answer, the card says it's waiting, and it lands by itself as
soon as it can, for up to 2 hours. While everything is stopped, nothing lands, and a
Stop after your Ship tap ends that tap for good, even once you turn things back on.

Then Cain installs it: his Ship job needs your tap, signed by the App for that pull
request and commit and good for 2 hours. A tap from before a Stop no longer counts.

Installing goes through Claude's Home Assistant connector. Cain checks Home Assistant
answers before he shows you a Ship card and again before the install. If it doesn't,
he waits and checks again every 15 minutes, and goes ahead once it does. Only if the
connector needs you to sign in again do you get one message, with a button that opens
Claude's connector settings. If your Ship tap ran out meanwhile (2 hours), a new Ship
card comes once Home Assistant answers.

A Ship card is built by the App, not by Cain. Its question says what your tap installs
("Ship Cain 0.11.0?", or that nothing installs). A line from GitHub gives how many
commits and files it has, whether it touches the parts that matter most
(Cain's link, his hooks, permissions or rules, Ship and Stop, GitHub's workflows, an
App's image, the release rules), and whether its checks passed; a change whose checks
failed gets no card. The last line is the outside review's verdicts as the review
service recorded them, for a review of the change as it is now, with a note that the
reviewers read Cain's summary of it, not the code; or "No outside review attached." Cain's own line says only what you'll notice. Cards and Cain's messages never
show item codes.

A change that only takes in main (Cain 0.19.6). When another change lands first, a finished change
falls behind main and needs main merged into it, which makes a new version of it. Its outside review,
of the version before, still counts for its Ship card only when the new version adds main and nothing
else: every new commit is a merge of main, each the merge git makes by itself. The only edits allowed
besides merging main are a version step and the CHANGELOG reordering: when the change that landed first
was to the same App, the version goes one step above main's (the same kind of step as before), and the
change's own CHANGELOG section, word for word, moves on top of main's new one under that version. The
Build that catches a change up does exactly that and nothing more. The App checks it with git, on the
card and again when your tap lands it, and the card then says in one line that the review was of an
earlier version and this one only adds main. Anything more (another edit, CHANGELOG text that differs,
a version that isn't one step above main's, another branch merged in) needs a review of its own, as
before. Only the change's newest review can stand this way, and the check fails safe: a conflict
anywhere else, a changed file type, a criss-cross or very long history, or any git error means no, and
nothing in the repository (a `.gitattributes` merge driver, say) can change git's answer. Its checks
must still pass on the new version itself.

Both keys are kept by the App and left out of Home Assistant's backups. Cain's tools
are barred from them, and once his session runs as its own user (the next step) he
can't reach them at all. Once a day the App checks that GitHub still knows its deploy
key, and Cain is told if it doesn't.

Since 0.19.0 and until 0.19.2, Cain could not accept an update of himself: a mix-up in his App's
code gave his drill check the wrong kind of store, so every install of Cain was refused with "the
drill flags' high-water time can't be kept". 0.19.2 fixes it, and his tests now fail on that kind of
mix-up before a change can reach a Ship card.

## The surface feed (since 0.21.0)

Your site fills itself: after each change to your open list (`state/PENDING.md`, `state/holds.json`,
`state/notes/`, and since 0.27.0 `state/surface.md`), after each change to what waits on your tap in Discord,
and after each change to the filter, the App uploads a fresh signed snapshot, with no
approval per upload. Root does it (`/opt/cain/feed/main.ts`), uploading as a user of its own (`surface`),
never as Cain; Cain can't read the signing key, the tokens, the filter or the rows left out.

**Needs you, live (since 0.27.0).** Your site's Needs you starts with what waits on your tap in Discord now:
each open question or card with buttons, in the words you saw, how long ago it was asked, and Open in Discord,
which opens that message. A calendar card counts only when it asks you to choose (since 0.27.5): one the
calendar App says is a receipt or a notice whose only buttons are Undo or Stop, or one whose choice it says is
stored (its used-up Stored: button showing), doesn't show; one posted or changed since without a kind counts, and one from before falls back on its buttons only when they are exactly Undo, Undo both, Undo these or Stop. Root reads them from the link's own records (read only) each minute; an answer, an
expiry or buttons coming off take a row away at the next upload. A question whose words your filter would hold
shows only as "A question waits in Discord" with its link: the filter reads the whole text first, and any word
off the word lists or a money or health word holds it too. Since 0.27.6 a question held only for a name shows with
each name on your names lists (yours included) replaced by "someone", when what is left passes the filter whole; a
capitalised word the lists can't tell is a name keeps it generic, and so does a name part that is also a common word
(Will, Rose, Robin) anywhere but inside one of your full names written out exactly, or a "someone" set off as the one
spoken to, at the start, after a sentence ends or at the very end ("Is it filed someone?"). Only words capitalised as written count as a name. Cain's own notices (a key rotation, a drill, a drill
page, a retry) show a fixed line saying what they ask, given only from the link's own records of them, which the
exporter reads itself at their fixed place and uses only while they belong to root (a check of its own that nothing
else can widen) and no one else can write them, and only for a notice still open there by the exporter's own clock; its private report says why it set them aside, if it did
(the exporter runs as the uploader, which can't read the link's folder, so on the Pi these rows show the generic line
for now); any other text
that reads exactly like one of those lines shows the generic line. A practice failure or try again notice has no time limit of its own
(the link's usual record lifetime still applies) and never closes because a Ship card exists; it closes early only when a
newer notice of the same kind for the same install supersedes it (the same keeper attempt for a retry, the same Cain
version for a drill), one still open, listed in Needs you (the same test the site uses) and not itself closing in the
same sweep, with no expiry of its own or one no sooner than the older notice's. Only the question's words and the link leave
the Pi. Past 50 open questions the newest 50 show, with how many more wait and a link to your conversation.
The filter runs as root: the uploader is handed only the words that passed, never a question's whole text.
The filter is the exporter's own, on the same policy files and environment the exporter runs with.
If the link's records can't be read, or a record in them is incomplete, nothing new goes up: your site keeps
what it last showed (the top of the page says when it was last updated), the feed's status says so at once, and after 10 minutes it
tells you (Your site stopped updating) until they can be read again. This holds from the first read, before
any question went up too: a plain upload goes only once a readable copy shows there is no conversation yet. The
status and that message name the first record that failed and which of its fields. The link keeps two copies;
when the newer one fails and the older is used, the status says so, and an older copy than one already used is
never used (it would bring back a question you answered): that waits, the same way, until the link saves again.
If the link's records were ever lost whole and it started counting its saves afresh, that wait lasts until it
has saved as many times again; the message says how far behind it is. Held texts are listed in `left-out.txt`.
Things on your list marked for you follow, as things to do.
(surface/README.md, Needs you, live.)

**Answering from the site: what the feed sends.** The feed also reads the link's `/data/link/site.json` each minute
(beside `state.json`), as root. It holds the buttons the site may offer on each question, the answers the site
settled, the devices you enrolled and the one device waiting for your Add it tap (its id and the six digit code
its card shows, or none). When it is there and reads well, the feed hands it to the exporter inside the same
pinned waiting file and the snapshot is version 6: each question carries its buttons, or none, and the waiting
device is signed in it, so your site shows its code only on the device it belongs to.
A question shows no buttons when its words are held, it is a fixed notice line, its words were cut short, or any
button's label would not pass your filter (Stop and Turn back on are never offered on the site). An answer's
reason that would not pass shows as "Not applied", and a device whose name would not pass is left out and counted
in the log. When the file is missing or malformed, the snapshot is still version 6, with no buttons, answers or
devices in it, so every question is a link to Discord meanwhile (never version 5: once a version 6 is up, the
Worker refuses an older version until the next record change), and the log says why once, not every minute;
nothing stops. A settled answer, a new device, a device waiting for your tap or a new count in the file makes an
upload due. (surface/README.md, Answering from the site.)

**Your calendar on your site (0.35.21).** The calendar App posts the days ahead to Cain's link, signed. The link keeps
them in memory only, seals them for the devices you added, signs the parcel with the key that signs the snapshot, and
sends it to the site. Nothing of it is written to disk or to a log. A device added, removed or lapsed gets a new parcel
at once. After a restart there are none until the calendar App's next post; the site keeps the last one meanwhile,
unless a device it may be sealed for isn't added any more: then a parcel with no days, for no device, takes its place at
once. While the device list can't be read, or has no last use for one of its devices, nothing new is sealed.
`/data/link/calendar-for.json` keeps those ids and the number and time of the last parcel the site took, so the next goes
past them after a restart or a clock set back. If that note can't be read while the list can't be either, the
parcel for no device goes up, since a removed one could not be told from the rest.

An upload that fails is tried again after 30 seconds, then less often, up to every 5 minutes, and at once when something
changes. One message reaches you, and one line Cain, when none has gone through for 10 minutes or the device list can't
be read for that long; from 9 PM to 9 AM yours waits for the morning. When the one that failed leaves out a device the
site's parcel is, or may be, sealed for, it comes at once, at night too, and over an earlier
one. With that note damaged it comes for a device removed or lapsed since the link started; and whenever the parcel for
no device is the one that failed, since a device may have gone while Cain was down, though none is known to have: that
one says it can't be told whether a device that left your list can still open the calendar, not that one can. A removal's
message stays the standing one over a late update, so it never waits for the morning. It clears with the next upload
the site takes; while the device list can't be read, only the removal is over then, and no new message comes. A device
file that can't be read at all counts as a list that can't be read, whoever the site's calendar is for. Until the
site has taken its first calendar, a site that isn't ready raises nothing, and one that refuses it is told by day. A
first one that never left (no address for the site's name, or nothing took the connection) is noted only by who it was
for, and nothing is told of it. One that may have got there (no answer after it went, or an error once the site had it
whole) is written as maybe there at once: a device you remove while the next one doesn't go is told at once, after a
restart too. Late is told of it only once the site has answered, in this run, as only one that takes a calendar does
(taken, older than the one held, or a field refused, in the Worker's own words: the same number from anything in front
of the site doesn't count); an error of the site's own every time (a 500, or a 5xx in the Worker's words) is told by
day all the same. A note Cain 0.35.21 left (who it was for, no number) counts as maybe there once the site has answered
so. An answer that the site takes no calendar empties a note, unless it was written as maybe there (a send whose answer
was lost may have landed, and a site put back to an older version still holds it), and while that was its last answer
(until a send may have reached it again) nothing it never took is late. A removal is told all the same once the next
send fails any other way, and telling you comes before taking it back: no such answer ends that note or the message,
however many. With a site that answers nothing else for good, the message stands until the first calendar the site
takes; nothing in the App ends it sooner. By hand, `/opt/cain/notice.sh clear sitecalendar` in the App's container
takes the message down and leaves the note. The log says each reason once. (surface/README.md, His calendar.)

**Your open things on your site.** The App reads `state/life.json` in its copy of your record every minute, seals the list for
the devices you added, and sends it to the site when it changes and about once an hour. The record's own numbers and proofs
stay home. A file that is gone, broken or can't be read sends nothing: the site keeps the last list with its time showing,
the log says why once, Cain, who writes the file, is told, and after 20 minutes so are you. Only a file that was never there is quiet. A list that is suddenly empty, or less than half as long, goes only when the next look, a minute
later, finds the same. A thing the site wouldn't take is left out
and counted, and Cain is told its place and field, never its words. What your papers say of your money may stand in the same file (`money`): it goes whole or, when something in it is wrong or your things leave no room for it, not at all, and Cain is told which. A card that other bills there are paid on is marked `holds`, so its payment isn't counted twice. Every coming charge there says whose it is: `own: true` when it is no bill there, or `of` with its bill's exact name and `turn`, which time of that bill it pays: the day that one was due, as its paper says (`"2027-01-14"`), or the month (`"2027-01"`) for a bill with no known day. A bill paid in several charges has `part: true` on each of them, two or more, and they come to the bill's amount, no less and no more. The charge is within two weeks of its turn, a turn has one charge, and no name stands twice on one day. A bill with no known day has its charges whole periods apart. A turn may be up to five days off the day its bill is due, as its paper gives it. When a bill's amount changed and its parts come to the old one, they are left out till one of the two is put right. Nothing can tell a wrong bill that is also due within those two weeks, so where two bills have one amount, take the name from the paper, never from the day. One that can't be so is left out with the others of its turn (all of the bill's, when its months don't fit) and counted on the page, its bill still shows as due, and Cain is told which row and what to write, unless its day and turn are both over. His workouts go up inside the same list: each
one's day, its name, its minutes and whether its main part was left unfinished, the day the training log (`projects/train/log`) was copied into the
record (`whole`), and which one that log says is next (`next`), left out when the log can't settle it. The newest 200 go, finished or not, and fewer when the list is full; a deleted one never does. One of a kind the App doesn't name goes only as "an earlier workout", from before the round he is on, or "another session", and the log's own word for it stays home. They are only as new as that copy. A log that isn't all
there, or has a session file that can't be used, sends no workouts from the second look in a row, whatever is wrong at each, and Cain is told once until it reads
whole again, over a restart too. The list goes all the same; only the first one after a restart waits one look for the log. Minutes outside 0 to 300 are left out, and Cain is told how many, once for each such session's file: a renamed one counts as a new one. A restart just
after he was told, or while what he was told can't be saved, may have him told again. All that is said above of the calendar's sending, its
alarm and a removed device holds here too, with three differences: the note is `/data/link/life-for.json`, the alarm is
`sitelist` (`/opt/cain/notice.sh clear sitelist`), and a late update is told after 20 minutes, not 10, and only while the
calendar's alarm isn't already up, so a site that is down is one message. (surface/README.md, His open things.)

**Your taps on your open things.** This half is at home: the list says home takes taps (`acts`), and a page shows the buttons only then. A tap (I did this step, Done, Let go, Later, Cain take it, a choice, Bring it back, Undo) comes sealed, as
a message of yours does, and signed once more by the device itself. The App reads `state/life.json` again, checks that the
thing is still as you saw it, and files the change with the record keeper; your site says it is done only once the record
has it, and its list goes there at once. A thing that changed meanwhile is left alone and you are told so. A step you did ends nothing: like a choice you made, it leaves the thing with Cain, who works out what comes after. If it has a track of steps and what you tapped under is its step now, word for word, that step is done and the next one is on; anything else leaves the track to Cain. Your part of it is cleared, and what showed while your site is locked still shows. How each tap
ended is kept in `/data/link/acts.json` for 30 days, and what it changed with its request in the record, so for those days you can take it back as long as the thing is as that tap left it.
A tap the keeper hasn't taken in a day is withdrawn and shown as not saved. One whose device you remove first is withdrawn
too; if the keeper has taken it by then it goes in, your site says so, and Cain tells you and can put it back. Nothing about a tap is posted in Discord, and
the log names the act and how it ended, never the thing. ("Who a request is from" below; `link/act.ts`.)

**Your home's readings.** Home Assistant can send the App your rooms' temperature and humidity, what each heating and
cooling unit is doing, and what the few plugs that measure say, with what it has of each from the last 2 days and 5 weeks.
The App only listens. It has no address, token or permission for Home Assistant, so it can't ask the house anything or
change anything in it, and `homeassistant_api` and `hassio_api` stay off. It listens on port 8101 inside Home Assistant's own
network; no port is opened to your home network. It takes a post only from Home Assistant's own address there, with the App's
secret, at most one a minute and 257 KB, in one fixed shape. Doors, locks, motion, who is home, cameras and lights are refused
in the code, whatever the list says, and a reading counts, now and before, only if Home Assistant has its device down as what
its kind says: a temperature sensor in °F or °C, a humidity sensor in %, a power sensor in W, an energy sensor in kWh, or a
heating and cooling unit. A temperature in other degrees than the list's (`deg`) counts as silent, and only that one. A unit's
own number comes with no degrees, so it shows only when a temperature on the list, in the same post, is in the list's and none
is in the other. What the unit is doing shows either way. Temperatures in the wrong degrees are
left out of your site, and only the App's log says why.
Any post from that address gets an empty 204, taken or not and whatever its secret, since Home Assistant would log a refused one
whole; one with a wrong secret is counted and never read. Everything else gets an empty 404. So what was refused shows only in the
App's own log, by number and reason, never what it held.
A post to a wrong address or path never counts as one, so it never counts as refused: it shows as no readings coming, below. One to a wrong path
is in the App's log, in the hourly line that starts "readings from his home not taken". One to a wrong address or port never gets
here, and one Home Assistant couldn't write is never sent: both are only in Home Assistant's own log.
- A post is JSON like this, every time in it included. `val` or `at` is null for what isn't there, and only a unit has a `state`:
  `{"v": 2, "at": "2027-01-05T14:00:00Z", "read": [{"k": "den_t", "kind": "temp", "dom": "sensor", "cls": "temperature", "unit": "°F", "at": "2027-01-05T13:58:00Z", "val": 70.9}, {"k": "attic_u", "kind": "unit", "dom": "climate", "cls": null, "unit": null, "at": "2027-01-05T13:59:00Z", "val": 68.0, "state": "heating"}], "past": {"from": "2027-01-05T13:45:00Z", "of": {"den_t": {"m5": [70.2, null, 70.4], "day": [[1799038800, 66.1, 72.3, 69.8]]}}}}`
- `past` is what Home Assistant's own statistics have, and may be left out. `m5` is a value for each 5 minutes from `from` on,
  null for a gap: the mean, or where a meter stood. `day` is a row for each day: when it began, in seconds since 1970, then its
  low, high and mean, or where the meter stood at its end. A unit has none. A day on which a meter fell shows no number.
- The list of readings, with their names and rooms, is `state/house.json` in your record. What isn't on it is dropped. A list
  with a temperature or a unit must have `deg`, `"F"` or `"C"`: without it the list is not whole. The last whole one is kept as `/data/link/house-list.json`, only what was checked of it, and stands while the record's can't be
  used; Cain is told.
- An `energy` reading must be a meter that only counts up, never one for today's or this month's energy. The App takes a day as
  the meter's rise since the day before, so one that starts again each day shows wrong days, and nothing in a post tells them apart.
- After Home Assistant restarts, a dead sensor's old number can look current for up to the hours below, since some devices'
  last value is put back with the restart's time on it.
- Each reading comes with the time its device last reported. One past 12 hours old (temperature, humidity) or a day old
  (the rest) shows as not heard from, whatever its past says. So does one stamped over 5 minutes later than its post.
- The secret is `/data/link/house-key`. The App makes it, shows it nowhere, and only root can read it. It goes into Home
  Assistant's `secrets.yaml` as `cain_house_key` by one command on the machine itself that prints nothing of it. To change
  it, pause the automation that sends the readings, delete the file, restart the App, run that command again, then turn the
  automation back on. If the file is damaged the App makes a new secret at its start and Cain is told: run the command again. Like the App's other data it is in your backups; all it
  can do is send readings.
- The history is Home Assistant's. The App keeps no file of it: it holds the last of each reading in memory. A post without a
  reading's history, with nothing in it that can be shown, or with another kind for it, leaves the one that reading had; one whose degrees
  or kind on the list changed, or that left the list, starts again. A silent sensor's history ends when it last
  reported, and that gap stays once it reports again, until the App restarts: then it is drawn with the last value carried on. A stop
  in the posts doesn't break a silence: the sensor's own time tells, also while it is unavailable. Only when that time moved over a stop of
  more than 11 minutes, or isn't sent, is what its history holds from the stop shown as it was sent. After a clock is set back, a gap goes up to where the clock then was. A restart of Home Assistant may give a dead
  sensor a new time, and then it counts as having reported.
- Your site gets the last 2 days and 5 weeks, sealed for the devices you added, once each quarter hour. After a start the
  page your site has stays, and shows its age, until every reading on the list but the units has a history with something in it.
  After 30 minutes one is enough, so a sensor Home Assistant keeps no history of doesn't hold up the rest. A blank page never
  replaces one that isn't: with no history at all it stays, and that is an alarm if readings do come. A list of units alone
  waits for the first post only. A site with no page yet gets one without a history after 30 minutes. The note of what was sent is
  `/data/link/house-for.json`.
- If an update hasn't gone through for 30 minutes, or for 20 none can be made, nothing your home sends could be taken, or all it
  did send was refused, the alarm is `sitehouse`. It ends by itself; by hand, `/opt/cain/notice.sh clear sitehouse`. If no reading on the list
  has said anything for 30 minutes, the page shows none as now and says since when.
- If the App has taken no post at all for an hour, the alarm is `sitequiet`. It is apart from the one above, so both can stand. When
  a post was last taken is kept in `/data/link/house-heard`, so a restart doesn't forget it, with the
  minutes the App was up since: 30 of them are needed, and 5 after each start. Only a post that is taken ends it. To stop sending for good, delete that file once the alarm came and restart the App: with no such file and no post, nothing is said. By hand, `/opt/cain/notice.sh clear sitequiet`.
  While no cause is established it names the likely ones, what was seen first. Only refusals that go on steadily for 20 minutes or more establish one, also when they begin after the first alert. That follows once, without a push, and says as of when it was so.
  A way in that is shut is always named as a possible cause. If the App restarts after readings returned and before it said so, it says that they are back as it starts, if the time it kept is later than the alert.
  (surface/README.md, The house.)

**Reminders on your phone.** The option `site_reminders` is `off`, as it ships, `dry` or `on`. With `on` the App works out when
your site is to remind you and sends it those minutes, and your site reminds you on each device where
its alerts are on. An alert shows your event's name and place, on a locked screen too, unless you set the device to hide it. That
works only once your site accepts reminders: until then none come, and you are told. With `dry` it sends them marked
as a dry run and counts them, and no reminder is sent. Saving keeps your choice, and it counts once you restart this App; until
then the last one goes on. While your choice can't be read, or isn't one of the three, nothing goes.
Each event has the minutes your own calendar has for it, of several, the one nearest its start. With a drive to it, they
count back from when you leave, the event's start less the length of the drive, so 0 minutes means "leave now". A drive
that begins at another time, as for a flight you are early for, brings one more, your minutes before that drive. An event
you set to no reminder, an all-day one, and the drives themselves get none. One you changed just now keeps the minutes it had until they
are read again, and a new one goes by your usual ones until its own are read.
So a new one can alert you twice, at your usual minutes and again at its own, or once though you set it to none. If its own minute is past when it is read, that alert comes at once.
Two with the same reminder minute and the same start are
one reminder. A calendar that Harness couldn't read whole changes nothing: the last whole one stands, and Cain hears after 10 minutes.
The same goes once one was last read whole over 45 minutes ago, whether or not days still come. If your reminder times can't be read, each
event keeps the ones it had, on your devices too, and one that is gone has none. With reminders on, a restart of the App loses none: the last read are in
`/data/link/reminders-minutes`, by the events' keys, with no title or time, and with whether they were ever over a day old. One the App doesn't know, as when the calendar App gave each a new key, gets
your usual ones, and you hear of it. Where your usual ones were never read it has no alert, and you hear of that, also while the other reminder times are read. If your usual is no reminder, it has none.

With `dry` or `on`, beside each calendar and once an hour, the link sends the site a signed list for the next 7 days: for each alert the minute it is due
and the minute its event starts (or its drive, or a day after the alert, if that is sooner), and nothing else, no title, place or
calendar. Each list has a later number than the last and names the site's store it is for. The site takes no other, so no earlier list
can undo a later one. The minutes go by the site's clock, so a wrong clock on the Pi moves none.

Off counts once the site has said so. The link keeps one word on disk for it, `/data/link/reminders-told`: what the site last said of
the switch, written before a list that could change it goes. A list with no answer is followed by another, within seconds and then
slower, to each 5 minutes; an off every 15 seconds if reminders may still be on there, for an hour, whatever the site answers.
At a site that keeps no list nothing would remind you while the App starts, so on is refused there. After each start the link asks first,
with no minute in the question. No list goes as on until the site has said that it keeps one; after a no it goes as a dry run. A site
that says yes and then no isn't tried with on again for an hour. With reminders on, a list also goes each minute while one that is due
hasn't been said sent, from half a minute after its time.
Two alerts come to your phone. "Reminders may still be on": you turned them off, the word above says they were on at your site, and it hasn't
said otherwise in 2 minutes; another says when it's done. "Your reminders can't be relied on right now": they are on, and the word above
can't be read or written, so no list goes (after 2 minutes); or for 10 minutes no list was taken and a reminder came due meanwhile, a
calendar of yours wasn't read whole, an event is new and your reminder times can't be read, or its own aren't read and your usual ones never were, or its own aren't read for 20 minutes
(the script that reads them may have stopped), or, at once, one that starts within the hour has no minutes at all to go by (or, 15 minutes after a start, none were read since
and those on disk are missing, or those read last are over a day old: that stands until they are read again), your choice in the options can't be read, or the site keeps no list. Another says when your site has them again. If the script that sends them fails, it is run again, within minutes and then each hour.
An error in this part of the App, or a try that hangs, for 10 minutes gets you the same alert, and Cain a line, that one with any choice.
You get it too after 7 minutes in which your site hasn't said what your phone showed, if a reminder came due in them. A restart of the App
doesn't start these minutes again: with reminders on it keeps the time all was last well, to 5 minutes, and whether one came due that nobody confirmed, in `/data/link/reminders-well`.
That counts only if the App was running until 10 minutes before the start. If the script fails 3 times in a row, Cain gets a line.
The word can be lost with the App's folder, or be an old one from a backup. So with no word there, or the word off, the site is still sent
an off after each start, once, and then each hour until it has said so. You hear nothing of that unless the site says they are on; Cain
gets one line after an hour without it saying off, whatever came instead. One answer is no fault: a site that has no part for
reminders yet, while `/data/link/reminders-ever` says that no list ever went as on. It is asked each hour too. If that file is lost
with the folder, reminders may have been on, and Cain gets his line. A backup from before they were first on brings the file back
as it was then: after one is put back, such a site is no fault either, though reminders were on since. With no tokens for a site set up, nothing is asked. After a start no list with minutes goes until your calendar has come with your reminder times, so the site keeps the list it has.

With reminders on, the App asks your site each minute which of them none of your devices has confirmed. One still open 4 minutes after it
went is told you by Home Assistant and your bot: "None of your devices confirmed a reminder", with the time to look at in your calendar, or without it if the App doesn't know it. A device that couldn't read your calendar showed an alert with no event's name, which confirms none, so the message says that one may have been this. It is
tried each minute until one of the two takes it or the site closes the reminder, and comes once, but after a restart of the App
it can come again. It can also come for one you did see, when a device's word didn't reach the site. The log has no times of these, and Cain hears only how many ended unconfirmed.

Cain gets a line when what should be at your site hasn't been taken for 10 minutes, whatever the reason, with the latest one, and another
when the site has it as you chose it (not if the App restarted in between). With reminders on he gets it for two more: a new event while your
reminder times can't be read, your usual ones never were or its own aren't for 20 minutes, so that its reminder may be missing or at the wrong time, and, 15 minutes after a start, no calendar with them yet, or none for over a day. A line that can't reach him waits and
goes again, after a minute and then slower, so one may reach him twice. Past 50 the oldest goes, an outage's beginning only with its
end, and neither if he may have the beginning already; the log has each. He gets one too, once each time it begins, when the Pi's clock is over
2 minutes off the site's, when an error of the App's own stops a part of this, and when your own reminder times (your calendar App's page, Your reminder times) come no more: each
event then keeps the minutes last read, and a new one may have none. If none have come in a dry run's first half hour, he hears that
as well, and so when your calendar has been going up to your site for 10 minutes and doesn't end: an alert may then not name its event.
The log has one line of counts for each day of a dry run that had any, and no times. A restart loses the day's count so far.

**Talking to Cain from your site (0.30.0).** What you type in the Talk sheet is sealed on your device for home alone.
The link posts a silent copy in your DM ("From your site: ..."), keeps it in `/data/link/talk.json`, and leaves it in
`/data/site-talk/in` until Cain's session has it: it never expires, and one alarm reaches your phone after 10 minutes.
Cain's replies to it are read back from Discord and join the conversation, sealed for each device you added (your site
shows at most the last 40 messages and 128 KB; the file keeps the last 200, or more while more of yours wait on Cain
or an answer, each until 30 days after Cain had it or said it). Only a reply to that message joins it. If Cain's session has had it 10 minutes
and no answer is threaded to it, the link reminds Cain once, naming the copy to reply to, and your site says "No answer here
yet. Cain has been reminded; it may be in Discord." until one joins; still none 10 minutes later, one alarm reaches your
phone. Both marks are kept in `talk.json`, so a restart neither repeats them nor loses one. It is never your go: what needs your tap still gets its card, and a calendar
change is still asked for in Discord. (surface/README.md, Talking to Cain on the site.)

**Tapping something on your site (0.35.24).** An answer you tap on your site comes the same sealed way as what you type,
with your device's own signed tap inside: what it was on, your answer, and a digest of what the page showed. The link posts
its copy in your DM ("Tapped on your site: ..."), gives that copy's id to Harness, and never leaves it for Cain's session.
Harness fetches the signed tap from the link and checks it itself; the link's word counts for nothing but that a device was
removed. When Harness takes it, the page shows how it goes. When it doesn't, the reason joins your talk as the answer.
While Harness says nothing the link asks again, and Harness says the same of a tap it already has, so asking twice never
acts twice. The signed tap is kept only until Harness has settled it.

**Answering from your site (0.28.0).** A question of Cain's, a Ship card and a calendar card that asks you to
choose can be answered from your site, on a device you added. Never Stop or Turn back on, and never Cain's own
notices. Adding a device: your site sends its keys, and a card in Discord asks "Add Safari on iPhone so you can
answer from your site? Tap Add it only if your site shows code 123 456." Your site shows the code of the device
waiting from what the link sends it, so tap Add it only when the two match. Only your Add it tap adds it; one
device waits at a time, and the card closes after 30 minutes. A device unused for 120 days is dropped. To remove
one, ask Cain ("forget my iPad"): he finds the one you name, and a card in Discord asks "Remove Safari on iPad so
it can't answer your cards from your site any more?" Only your Remove it tap there removes it, once.
The link reads your site's answers every 5 seconds while something waits on you (every 10 seconds otherwise),
with the feed's own Access token, and checks each one before anything happens: the device and its signature,
its time within 10 minutes, that it was never sent before, that the card is still open and unchanged since your
site showed it, that the button is on it, and that no Stop or Turn back on came after you sent it (an answer's time
is never taken as later than when it reached home, so a device clock running ahead changes nothing). Ship needs
Face ID or Windows Hello, and so do a calendar card's choices that reach past your calendar (settings, rules,
letting changes through without a card, opening a calendar without its check, and moving or restoring the
specialist's records); its Approve, Decline and other choices don't. Then it goes the same way as your tap in
Discord, under the same lock, so the first of the two wins; a tap in Discord that comes meanwhile waits its turn
without timing out. The card says "Answered on your site: ..." with no new ping. A Ship from your site first shows on
its card and comes to you as a new message that notifies you, with Stop on it: "You tapped Ship on your site: it
lands in 30 seconds unless you tap Stop." Only then do the 30 seconds start, and a Stop in that time cancels it. If
Discord won't show it, it doesn't land, the card stays as it was, and your site says Not applied. A calendar card's
answer counts only once the specialist says how it went: when it's busy, the answer waits for its word (the card
offers nothing on your site meanwhile), and after 2 minutes without one the card is offered again and nothing is
recorded. Each answer's outcome (applied, refused or expired, with a short reason: Too late, Answered in Discord
first, The question changed or Not applied) goes back to your site; one refused on a card still up also gets one
quiet line under it in Discord. A forged or unknown device's answer is only logged. If the link can't read your
site's answers for 10 minutes, one alarm reaches your phone, and it clears once reading works again; meanwhile it
tries less often, up to every 5 minutes. The link keeps its files in `/data/link`, root's and readable by root
only: `site-key` (made once, so a card's tag on your site can't be guessed from its words), `devices.json` (the
devices you added, with their public keys), `site.json` (what goes to your site: open choices, the last 50
outcomes, each device's name, never a key, and the device waiting to be added with its code) and
`site-state.json` (where the reading is, and how far your site has been told it was read). One of the last three
that is damaged is set aside as `.bad` and begun again; while one can't be read, nothing is written over it, your
answers wait in your site's queue, and the same alarm comes after 10 minutes. The link's `/health`
shows whether the reading works (`site`).

**What it keeps.** `/data/surface-feed` is root's (0711): `status.txt` (one line Cain may read: counts, the
key-list line, the rotation, the last upload), `state.json`, `rotation.json` (each probe's real answer and
time), `dry-run/`, `left-out.txt` (the words of rows left out: root's alone), `enabled`, `old/` (the old key,
read once as Cain), `mirror` (root's own clone of the record from GitHub, read with `github_token`, never
pushed), `key/` (the fresh key, the uploader's alone) and `uploader/` (the uploader's own HOME and TMPDIR,
0700). `/data/surface-policy` holds your
`private-terms.txt` and `exporter.json` and the terms Cain proposed (`added-terms.txt`: plain words only,
only ever added, the whole file replaced at once and at most 64 KB; the exporter reads it apart from your file,
as plain private terms only, so it can only add to your filter). An added terms file that can't be read holds
uploads and says so at once.

**How it decides.** Every minute it asks GitHub whether main moved and fetches only then (every 5 minutes
after an error). Before each upload it pins the commit and the filter, runs the exporter's check on them
(rows in, left out and up), holds the upload when the list is empty or far more rows than before would be
left out (at least 5 more and at least twice as many, against the last upload; rows that can't be read are counted
apart from private ones and ones with no line yet, against the dry run you last turned on, so they can't go missing a
few at a time, and you and Cain, who keeps the list, are told of each once, by its item, and at most once a day if it keeps breaking) or many new rows pass only through the large word list
or your allow list, and only then sends the very bytes it checked. A row counts as new for that only when the
dry run you turned on and the last upload both lacked it (the App keeps a digest of each such row, never its
text, in its own state); new rows hold the upload by the same rule as rows left out (at least 5 new, and at
least as many as before), so a new task or two in plain English goes up with no tap. A hold for new rows sends
a new dry run line for you to turn on, at most one a day. Rows kept only by your allow list are counted exactly
like rows kept only by the large word list: a word you add to your allow list changes your filter, so it
already needs a new dry run of yours, and after that only many new rows hold. A dry run you turned on before
0.24.0 has no row digests: the App runs it once again and its line says so; turn that one on. A
filter changed meanwhile sends nothing. Since 0.29.1 your dry run covers your filter (your terms, your
`exporter.json`, the added terms and the exporter's own word lists, every `.txt` under its `export/` and `shared/`;
the App checks the exporter's code reads no other file, and carries nothing if it does), not the exporter's code,
which reaches the Pi only through outside review and your Ship tap. When an update moved only the code since the last
upload, and your enabled file still names what it named then, the new exporter's check uploads under that approval if
no row the last upload held back would go up (each row known by a digest of its id, so a swap of one held row for a
new one is caught), it holds the gate above against the last upload, and it sends up no more rows than the list grew
by; otherwise the dry run line comes as before. The carry is kept only once that upload succeeds, and is checked
against the filter, the added terms and your enabled file on every use. The App log says when an approval carried;
writing another id, emptying the file or making it unreadable, or a change of the filter or the added terms, ends it
and the last upload as its source for good, even once the old value is back. A carry needs an earlier upload made by
0.29.1 or later (it keeps the digests of the rows it held back), so the first exporter update after installing 0.29.1
may still ask for a dry run. Since 0.35.7 what a carry protects is a row's words, not its number: for each row held
back at your approval the App keeps a digest of the words of its line in `state/surface.md` (title, status, waits,
done) as the dry run you approved read them, by root from the record itself, and adds the words of every later check that still held it. Under a
carry such a row goes up only with words never held, as it would under your own approval, and the App log says
so; with the same words, words held before, no single line or none kept, it is refused and the dry run ask goes
out, as before. A new exporter's first upload lets up no such row at all, reworded or not, unless it is on your site already with those very words.
Only a row whose first words were kept at your approval may go up reworded: each kept digest says whether it was
taken at your approval or at a later check, and at most the newest 32 are kept a row (a row that loses its first
one that way is refused from then on); a row closed in the record loses its words. **An install from before 0.35.7
kept no words at your approval, so until your next approval of a dry run every rewording of a held row under a
carry is refused and asks for a dry run, as before 0.35.7.** Your next Turn it on starts a baseline that keeps them.
Since 0.35.7 too, an open row with no line in `state/surface.md` yet (the exporter's dry run line counts them) no longer
counts toward the jump in rows left out, when it was never on your site: new rows are added all day. A row that was
on your site at the last upload, is still open and isn't up now (a truncated or badly merged `state/surface.md`) still counts,
so that upload stops. When the App can't tell which rows were on your site (an upload from before 0.35.7 whose
report doesn't match it), every row with no line counts, as before, and the upload that follows saves its count without
them (none is on your site after it). Counts of rows left out saved before 0.35.7
(the last upload's, a dry run's) counted those rows too: they are worked out again from that upload's or dry run's
held rows (never higher than a count made now), and where they can't be, the next upload waits on a fresh dry run.
A failed check runs again at the next change of the record or the
filter, and not before, when it is a refusal (the exporter's own answer no, its exit 5, given only when the bytes themselves are refused: the same record fails the same
way); any other failed check (one that crashed, even after its counts, timed out, left no result or gave no approval),
a failed upload, or a failed run copy, is tried
again after 5, 10, 20, 40 minutes and then hourly (0.27.1: before, these could wait a day, and a wait saved by an
older version no longer holds); a failed dry run runs again on the next change, or after 1, 2, 4 hours and on (at most a
day). A rewritten record history means one full upload, logged, checked and sent alike. Unattended, a row
with a word off the lists or a name-like word ("will") is left out, unless that word is on your allow list
(`allow_words`: words on it skip the name-like drop), and the dry run line says how many of the rows up pass
only because of the large word list and how many only because of your allow list. Every helper it starts as
Cain or as the uploader gets a fixed minimal environment and a time limit; its alarm script gets only the
variables that script reads.

**Setup, once (yours).**
1. Cloudflare, Zero Trust, Access, Service credentials: create the service token `surface feed` with a set
   duration; in Applications, `surface ingest`, policy `exporter`, include only `surface feed`; delete the
   old service token outright.
2. At your laptop: a new publisher token, `openssl rand -base64 48`; `wrangler secret put PUBLISHER_CLIENT_ID`
   (the new Client ID), `wrangler secret put PUBLISHER_TOKEN`, `wrangler secret delete PUBLISHER_TOKEN_PREVIOUS`,
   `echo none | wrangler secret put EXPORTER_ROTATION`.
3. Settings, Apps, Cain, Configuration: `surface_access_client_id`, `surface_access_client_secret`,
   `surface_publisher_token` and `surface_access_expires` (the token's expiry day), then Save.
4. At the Pi, as root: your terms and config
   (`sudo docker exec -i <container> sh -c 'cat > /data/surface-policy/private-terms.txt' < private-terms.txt`,
   the same for `exporter.json`).
5. "Your site's old key is checked" reaches your phone: Cain starts the Build that adds the status's key-list
   line and retires the old key. After its Ship, from that main: the key list pipe and `wrangler pages deploy`
   (surface/README.md, Deploy by hand), then the live check.
6. The App then proves the rotation (the new key works, the old one is refused) and sends the dry run line,
   "Your site is paused for a new filter", with the counts and the filter's id. To turn that filter on, at the Pi
   (0.27.2: the command is here, not in the message, which is read on a phone):
   `echo <id> | sudo docker exec -i $(sudo docker ps --format '{{.Names}}' | grep 0fcc2575_cain) sh -c 'cat > /data/surface-feed/enabled'`.
   (0.35.8: the enabled file names the dry run's id and its run's token. An id alone, written after the pending file
   names that run, is bound by the feed to that run, and never turns on a later run of the same report.)
   Since 0.35.7 the ask comes as a card in your DM with one button, Turn it on, and the command above is only the
   way back. The feed names the dry run it waits on in `/data/surface-feed/pending` (root's) and asks the link for the
   card on root's socket, which Cain can't open. Only your own tap in your DM counts, never while everything is
   stopped, and only for the dry run named there: a card for an older one is dead and writes nothing. Only the
   newest filter run can be turned on: when the filter changes, or a newer dry run fails under any filter (a fresh dry
   run follows when the filter goes back), the feed takes the pending
   id away and the old card loses its button, saying it was replaced; a tap on it writes nothing and says so. Each
   dry run's card carries a token of its own, new at each run, named with the dry run's id in the pending file: a card
   from an earlier run of the same filter, the same report again, turns nothing on (0.35.8), and a tap's approval counts
   for its own run alone: a later run of the same report asks again. A dry run from before 0.35.8 whose counts come from
   its message gives words and other reasons as one number on the card. While the App can't tell
   which rows are on your site, a dry run's count of rows left out leaves out every row with no line yet, and the
   upload after your tap counts a row that was up in that dry run and has lost its line, so rows that turn private
   before your tap still stop it. His
   tap writes the enabled file as the command above leaves it (the link's user, root, and 0644). The feed still
   checks the id against the filter in force before any upload. If the link doesn't take the card, the plain message
   goes as before and the card follows once it does. When a site that has uploaded before stays behind for half an
   hour, the App tells Cain once, through the link's own relay, to open an item in his record, and once more when it
   clears; it counts as told only once the link takes the line. A setup wait or the backoff after a failed dry run
   doesn't start the half hour alone, but two in a row do, and a pause already running goes on through them, so a dry
   run that keeps failing is told too (0.35.8). When a carried approval ends because a held row would go up, the line
   says why. A tap the link can't check against the pending file (it can't be read) says so and keeps the button; only
   a pending file that is gone or names another run makes the card stale. The feed alike: a pending file it can't read
   keeps the card, logged once, and is read again next tick. An exporter from before 0.35.8, whose report doesn't list
   its rows with no line, has those rows counted as left out in the saved count, said in one log line.

**Alarms** come through the App's own channel (Discord and your phone), once each, each kind on its own so
none replaces another: "Your site stopped updating" (a failed check or upload, a broken run copy, an added
terms file it can't read; a failed check says whether it retries soon or waits for the next change to your list, and
is told again only when that changes: one notice per refusal, and one per outage however its failures alternate; a notice that couldn't be sent is tried again after 5, 10, 20, 40 minutes, then hourly; right after installing 0.27.1 one more notice may come for an outage already told), "Your site's feed can't take its lock" (an alarm of its own, told once per cause),
"Your site isn't being updated" (the feed's
status over 15 minutes old, or missing 15 minutes after the App started; or a feed that
runs while your site stays behind your list for 2 hours, a site that never uploaded included; when it waits on an OK of yours, a day, for you were asked).
That one pushes, comes once an outage and only from 9 AM to 9 PM, not in the App's first 15 minutes nor for a site
behind while the feed's own stop, lock or setup alarm stands (one not yet through stays back too, and gives way to the stop alarm if the feed stops); one line says when your site is up to date again, not merely when the feed runs. "Your site's record isn't fresh" (no fetch for a day; it clears once the App's copy
matches GitHub), "Your site held an upload" or "...an empty list", "Your site's keys need you" (options
unset or the old key unchecked a day after the first start, the rotation unproven a day, failing after
uploads began, any probe answered 200, or the token 30 days from expiring), "Your site's feed is waiting on
its setup" (the key list, the record or your filter files still missing a day on; it clears by itself) and
"Your site's dry run". Setup's day of grace runs from the first blocked minute until every prerequisite is met,
whatever stood in the way meanwhile; the setup alarm comes again when the reason changes. A good upload always
clears the first, the lock one, the two held ones and the keys one.

## If the calendar specialist stops

Cain's App and the Harness App check each other every minute. If Harness hasn't
answered for 5 minutes, you get one Discord message from Cain's App, and one more when
it's back. If it's still down after 30 minutes, one more line says how to restart it
(Settings > Apps > Harness > Restart). If Cain's App is the one that stops, or its
Discord connection stays down, Harness tells you itself, the same way. Restarts and
updates are shorter than 5 minutes and say nothing.

## Outside reviews (once)

1. ChatGPT, for the OpenAI reviewer: in ChatGPT, Settings, Security, turn on device
   code sign-in for Codex. Then on the Cain page tap **ChatGPT sign-in**, tap Start,
   copy the code, open the link and enter it. It stays signed in until ChatGPT ends it.
   What the page shows: **Signed in. Nothing else to do.**, with a smaller **Sign in again**
   button under it for a fresh code whenever you want one. When the sign-in has expired or
   was revoked (an OpenAI review or nightly check that ran on this very sign-in failed with
   Codex saying the sign-in itself ended, or Codex's own status check says so; a file left on
   disk doesn't count, nor does a review still running on an earlier sign-in), it shows **Your
   ChatGPT sign-in has expired. Get a new code.** with a **Get a new code** button, and the
   OpenAI reviewer is off until you do. When a review or check fails on its sign-in in other
   words (Codex wording the list doesn't know), it shows **Your ChatGPT sign-in may need
   attention. Get a new code.** with the same button; two such failures in a row on this
   sign-in, with no good run between them, turn the OpenAI reviewer off too. Signing in again keeps the old sign-in until the new
   one works; if the new one fails or its code runs out, the old one is put back as it was,
   unless a working sign-in was written meanwhile, which is kept.
2. Keys, in this add-on's Configuration (hidden fields, never shown or logged):
   `gemini_api_key` (Google AI Studio, prepaid, auto-reload off),
   `perplexity_api_key` (Perplexity API, prepaid, auto-reload off),
   `anthropic_api_key` (Claude Console, in the organization linked to your Claude plan,
   so it uses the plan's monthly API credit),
   `openrouter_api_key` (OpenRouter, prepaid, auto top-up off; the trial reviewer below). Save and restart the add-on.
3. Caps: `review_limit_usd` per review; `gemini_monthly_usd`, `perplexity_monthly_usd`,
   `anthropic_monthly_usd`, `openrouter_monthly_usd` and `codex_monthly_runs` per month. A consequential review asks a
   reviewer over its month's cap again hourly. One it has no room left for itself isn't asked again, and it ends incomplete.

A seat with no key or sign-in is simply off; Cain is told once, with the fix. The trial reviewer is off without a word.

### The trial reviewer (since 0.35.35)

With `openrouter_api_key` set, the first full review of a pull request that Gemini reads too gets one more reader: Kimi,
GLM, Grok, Nemotron or DeepSeek, in turn by the review's id.

- **Public text only.** The review service reads the change from GitHub with no login and sends that, with a fixed
  question. Nothing of the brief goes. A line with a private term is left out, and a change
  that holds one of the App's own secret values isn't sent.
- **Hosts that keep nothing.** Each call asks for zero data retention and no training, and names the hosts that promise
  both. With no such host, nothing is sent. It never moves to another model.
- **Scored, never gating.** Its findings are at the end of the review's file under its model's name. They count for no
  verdict, no independent family and no fix round. `review.sh useful <id> router <n>` scores them.
- **It holds nothing up.** It reads beside the others, and a finished review waits for it 20 seconds at most. What comes
  later goes into `trial.md` beside the review's file. A restart ends it.
- **Its own money.** `openrouter_monthly_usd` (5), never above `gemini_monthly_usd`. A call's worst case is set aside
  first. It is asked once, and given up after 4 minutes. It is skipped unless `review_limit_usd` still
  holds the others' worst cases and one more call. It isn't in the cost a review shows and never counts against the
  other reviewers, so a review can pass that limit by this one call at most.

### Which model reads what (since 0.35.33)

One table, `review/models.ts`, says which model each reviewer uses in each kind of round, how hard it thinks and
whether it runs. Nothing else in the review service names a model.

| Reviewer | First round | Later, fix-only rounds | Cut check | Costly to undo |
| --- | --- | --- | --- | --- |
| OpenAI (the model your ChatGPT plan picks) | high effort | medium | medium | high |
| Claude (Opus) | high | medium | never | high |
| Gemini | low, the Flash model | only when OpenAI is down | only when OpenAI is down | the big model |
| Perplexity | only when facts are needed | the same | never | the same |

When OpenAI is down in a later round, Gemini answers instead and counts as an independent reviewer; Claude
stands in only if Gemini is down too. A decision that is costly to undo still needs OpenAI and Gemini both, in every
round. A brief that names its reviewers keeps them. OpenAI's model isn't set here, only its
effort. Each review's record says which model and effort every
reviewer it called was set to, a failed one too.

**The picker (since 0.35.36).** `review/picker.ts` can read a list, meant for `state/models.json` in the record: the models
we know, and for each review job the approved ones in order, the leader first. In 0.35.36 nothing calls it yet, and the
table above answers every review. Each reviewer takes its own vendor's models in that order. A model we aren't connected to can be in the list, but never in an order. What text a connection may take, the
spending limits, the connections and who must answer are set in the code, and an entry that tries to change them is dropped
and named. One check stands before every model, the table's own too: its text is allowed there, its vendor still lists
it, the text fits, and the most it is estimated to cost fits what is left. There are two exceptions to "still lists it": the
table's model may answer while its vendor's list has never been read, and OpenAI's own default has no name to look for. A
model that only a limit stops is named as stopped, never sent. A model whose price isn't in the code counts at $10 and $50
per million tokens, whatever the list says below that. Without a usable list, the table above answers.

Since 0.35.37 the runner picks for the whole round in one step. A costly-to-undo review that can't have two outside
families ends incomplete before anything is sent, and Cain is told. The most each call could cost is set aside while it is
out. A refused or gone model is followed by the next in order, which counts as a try. Each switch after a failed try, or away from a
reviewer that is down, is counted by reason in the review's result and the month's spend file. A model passed over before
any try isn't counted there; the result says why it was passed over. The result also names the models we aren't connected to.

Once a day the App asks each service for its own list of models (`review/vendors.ts`). A failed check keeps the last good
answer and is tried again an hour later; a model missing from a good answer isn't used. What changed, a price step within
14 days and a list older than 8 days are kept in `/data/review-models.json` and told to Cain, 30 at a time; one that
couldn't be sent goes with the next check.

Cain himself is set to high effort, and shortens his history at about 400,000 tokens, a guard against very long ones. His helpers use
Sonnet unless he, or the helper's own file, names another model.

### The privacy backstop (since 0.18.1)

Before anything goes to a seat, the review runner checks it in code and fails closed. Over the
brief (its topic, question, body and id) it runs every built-in pattern (an email address, a phone
number, an account or card number, an SSN-shaped number) and your private-terms list
(`/data/review-private-terms.txt`); a brief that matches is blocked and nothing is sent.

Over the earlier findings a fix-only round carries it runs the same email, phone and SSN-shaped
patterns and your private-terms list. Only the account-or-card pattern is relaxed there, and only
for an unbroken run of exactly eight digits that is a valid date written year, month, day, years 1900
to 2099 (`20250305`), whether glued to an identifier (a letter or an underscore right before it, as in
a web search tool's name ending in a date, `web_search_20250305`) or bare. A bare eight-digit date in
the findings is accepted on purpose: it can't be told from a date, and it is shorter than any card
number. Since 0.30.4 any other run the account-or-card pattern matches in a fix-only round's
earlier findings is blanked to `[number]` instead of blocking the round: a bare `12345678`, a longer
or non-date run glued to an identifier (`card_4111111111111111` goes as `card_[number]`), a spaced or
Luhn-valid card number, or a float a reviewer quoted (`$0.30000000000000004` goes as `$0.[number]`).
The findings are the reviewers' own words and can't be edited, so blocking protected nothing, and the
digits still never leave. The runner does this at the one place it assembles the earlier findings
for sending, in three steps. First it runs the email, phone and SSN-shaped patterns and your
private-terms list over the findings as they were, before anything is blanked (a missing or broken
list fails closed), so a blanked run can't break up what they would catch: an email address whose
local part is a run of digits, a phone number, or a private term with digits in it still blocks the
round, nothing sent, and the round keeps only the reasons, never the findings. Only then does it
blank the runs, and finally it runs the whole check over the blanked text, so what is checked is
exactly what is sent. The blanking and the check find the runs with one shared matcher, and look
for them in each finding on its own, as each is sent (one numbered line each). In a fix-only round
the earlier findings are therefore sent in normalized form (the canonical form the check reads:
compatibility characters folded, invisible characters dropped, each run of spaces or line breaks one
space), with the runs blanked. The round's record keeps how many runs were blanked (`earlier_blanked`,
and a line in its verdicts.md), never the digits. A brief's own text is checked as before, and the
cut check is not blanked (it needs the serious findings whole, so a digit run there, even one across
two findings, still ends it as partly hidden). A run that also fits the phone or SSN-shaped pattern blocks
rather than blanks, since those are checked first: a phone number written with spaces, dots, dashes or
brackets, or with a plus sign (`+1` and the digits), blocks the round. A bare ten-digit run with none of
those fits neither phone pattern, so it is blanked like any other run. Since 0.30.6 the runner keeps a
digest of the private-terms list the findings were prepared under, and just before it sends it compares
that with the list as it is now: when the list changed, it prepares the findings again from the previous
round's own record, the same three steps, so a term added after the round was taken is checked against the
findings as they were (a rounds file it can't read, or findings that no longer match what was kept, block
the round too). Since the second round of 0.30.6 that check runs before every send (a first send, a retry, a
stand-in, a send picked up after a restart or a backoff), each with one read of the list that all its checks
use; the earlier findings must come from the same earlier round, matching a digest of them as they were taken
(before blanking), or the round is blocked as changed since it was taken. A fix-only round queued under 0.30.5
and still waiting when 0.30.6 or later is installed was taken before that digest was kept: if it holds earlier
findings it is blocked once on the upgrade, whatever the terms list says and whether or not the list changed,
since what it was taken from can't be confirmed, and it should be sent again (the round sent again is taken
under the new version and goes out). A list that is there but can't be read, or isn't valid UTF-8, blocks
with its own reason, when the round is taken as well as when it is sent, and `review.sh` reads the list the
same way (0.31.2); no list at all blocks as before. A match names its kind (or the list's line), never the text. A blocked round sends nothing
and doesn't count toward the cap.

The earlier findings come only from the runner's own record: it reads the change's previous round
from the rounds recorded under that change's own key in its rounds file (each round by its id) and the
queue record that round left, which must be that round of that change. A brief has no field for them,
so a brief carrying earlier findings, or any field not in its allowlist, is refused whole and nothing
is queued. A round id is one change's: a brief whose id is already a round of another change is
refused and nothing is queued.

### The review-round cap (since 0.16.0)

A piece of work gets at most three outside review rounds, and the review runner keeps that count
itself, where Cain can't change it. Each brief names its change (a pull request's address, or a
stable `change` key for a plan or document); a replacement pull request or a new key names the one
it `supersedes`, and the count carries over, so a new id or a new pull request doesn't start it
again. The first round reads the whole change; every later round is fix-only: the seats get only the
fixes and the earlier findings, and mark each finding serious or follow-up by your test (below). A
fourth round is refused, with the count and the rule.

### The cut check (since 0.26.0)

After a change's third and last round, if a serious finding is left, Cain may cut (remove) the parts
that finding is about, then ask for ONE check of the cut with `review.sh cut-check <brief>`. It is not
a round. The runner allows it only for a change that used all three rounds and whose last round left
something serious, and only once for that change, ever. The pull request, its repository, the target
branch (main) and the head the last round reviewed come from the runner's own record of the change,
never from the brief: a brief naming another repository, another change or another reviewed head is
refused. The cap is counted as for rounds (your grants included), the decision must be of the change's
counted final round, and once you have answered that decision (a tap on its card, or a grant) a cut check
is refused. The runner fetches both heads from GitHub itself, into a folder only it can write, with no
git config of anyone's honoured, and diffs the reviewed head to the cut head there. The seat sees the
whole diff and the last round's serious findings in full, or nothing: if anything would be left out
(privacy, size, vendored or generated files, a file type git shows no content of), the check ends
"can't check: too big or partly hidden", the change stays held, and Cain tells you so plainly. Since
0.31.1 a cut that changes only documents (a held design document) is checked the same way: its whole
document diff goes to the seat, under the same privacy check and size limit as code; a cut with no
changed line of code or document is refused before anything is queued. Cain's
statement of what was cut is kept in the runner's record only and never reaches the seat: at most 400
characters, and one with a diff-like line or an angle bracket or tag-like text is refused. One seat
answers: OpenAI, or Gemini when OpenAI is down, never a Claude stand-in. It answers two questions: does
the cut remove each serious risk, and does it add one. Tests are not its to judge: the link shows the cut
head's Ship card only once every required check for main (pytest, bun and pr) is on exactly that head and
passed on GitHub: an empty list, a missing check or one that can't be read refuses it, and a failed one is
named as failed. Your answer is checked again after admission: a reserved check resumed after a restart is
dropped once you have answered its decision (or granted rounds) since, and a passed check's Ship card is
refused once you have answered that decision, or granted rounds for the change, since the check was
reserved. Its verdict
goes under reviews/ in the record like any review's, with its line ("Cut checked: OpenAI, pass." or
fail), and it never stands as a review of any other head but one that only merges main into the cut
head. A pass lets the link show the Ship card for the cut head, naming the cut in one line, with the last
round's Reviewed line and the cut check's. Since 0.28.9 the card may also be for a head that only merges
main into the cut head (with the version step and CHANGELOG order of any catch-up, checked with git as
for an ordinary review of an earlier head, on the card and again at the landing), with one more line
saying so; its checks are judged on that head itself. A fail keeps the change held: no second cut and no second check. The check is reserved and
queued as one step: a restart between the two resumes the same check, never a second, with the usage
guard and its start count taken again. The privacy check and the usage guard run over it as over any
review.

### What the reviewers judge by, and what they read (since 0.21.0)

Your severity test is in the seats' prompt word for word, in full rounds and fix-only rounds, for every
seat: a finding holds a change only if the change itself causes it, and a risk that already exists
without it is filed as its own Build item instead. Every seat marks each finding SERIOUS or FOLLOW-UP;
in a fix-only round an unmarked one still counts as serious.

A review of a pull request can carry the real diff in its brief, after Cain's short statement of
scope, so the seats judge code they were shown rather than a summary. `review.sh diff <base> <head>
[checkout] [room]` builds that part from a checkout on the Pi with git alone. Vendored and generated
files are left out and named. When the rest doesn't fit the room (50,000 characters by default, of the
brief's 60,000), tests and docs go first and are named; a code file that still doesn't fit is named
plainly as not shown, never replaced by a summary, and a part with no code hunk is refused. The privacy
check is unchanged. Spans it would block that a reviewer doesn't need (git's index lines, a hash then a
file mode, a dashed date, an email address) are replaced by a plain placeholder (`[mode]`, `[date]`,
`[email]`); a line it still blocks (a private term, a key, an account number) is left out, with its
file and line count named; and the whole part must pass the check before it is printed. The brief is
checked again as always when it is submitted.

A design document (a plan with no pull request) gets one outside review, for advice: it is never held
by its findings. That is Cain's practice, not something the runner checks.

**Since 0.19.1** (your review rule as you changed it on Nov 26, 2026): if the third round still leaves
something serious, the change is held and Cain tells you in one line, with no card. The review runner
no longer sends the ship-or-hold card, the link refuses it and Cain's grant card, and `keeper.sh
review-grant` answers that grants are retired. A tap on an old grant or ship-or-hold card still up
writes nothing: its buttons come off with one line saying it's retired. A Ship card for a held change
is refused. The rest of this section, and "More rounds, granted by your tap" below, describe how those
cards worked before 0.19.1; the code behind them goes in a later release.

**Since 0.30.3** (the same rule: "If Dane himself asks for more rounds, that is his call"): your own ask
for more rounds works again. Before, the review service refused round 4 even when you asked, because the
only way to grant a round, your tap on the grant card, was retired with the card. Posting the grant card
only when you yourself asked is an instruction to Cain, which he follows; the link can't tell whether a
message of yours means "more rounds". What the link checks depends on where you asked:

- In Discord: Cain names your message (`keeper.sh review-grant --reply-to <your message>`). The link reads
  it from your DM and refuses the card unless you wrote it, it is at most 24 hours old (its Discord time
  against the link's clock), and it isn't already recorded on a grant or on another grant card (the same
  change may use it again only for the card that replaces its own open card). The card shows your whole
  message as the link read it, under "Your message in Discord:", and goes as a reply to it. `--asked`
  isn't taken there: the link refuses it, so the card never shows Cain's words for a Discord ask. A message
  longer than 300 characters is cut with an ellipsis, and the card says so.
- Anywhere else, for example a laptop session's note on the item (`--from laptop --asked "<your words>"`):
  the link has no way to check those words. The card opens "Cain quotes your words from a laptop session,
  which the link can't check:". `--from` takes only the exact word `laptop`.

No card says "You asked". The message gate refuses em dashes in a card, so the link turns each run of
them into a comma (one at the very start or end is left out) and runs of spaces and line breaks into one
space, and the card's note says exactly which of those happened ("Dashes shown as commas, spacing tidied."),
with no note when nothing changed; if the gate would change the words any other way, the card is refused
with that reason. Then come what the change does, the runner's own count and what its last round left,
with "Grant <n> more rounds" (1 to 3) and "No". Whatever the source, only your Grant tap ever grants
rounds: the card itself grants nothing. In the grant kept in `/data/review-grants.json`, the counts, the
change key and the ids (the card's message and your Discord message) come from the link's own state; the
reason, and a laptop quote, come from Cain's request after the checks above. For a Discord ask the grant
keeps the text the link read from your message. Everything below about the grant card holds (it is
checked again at your tap, one open card a change, it expires at the next morning check-in), except that
it no longer mentions shipping with a risk, which stays retired: after the last granted round Cain sorts
it by your rule as after any last round, and a change with something serious left is held with one line
to you. A grant card from before 0.19.1 carries no words of yours and stays retired. Cain still never asks
or suggests more rounds.

Before 0.19.1: if the third still leaves something serious, the
runner itself sends you one card: what the piece is, the serious finding in one line, and "Hold it"
or "Ship it with that risk", holding recommended. Cain can't send that card or ask for another
round: the link refuses both. Its Ship card waits for your tap; after "Hold it" there is none, and
after "Ship it with that risk" it goes only while the rollback of a bad install is armed for that App.
Since 0.19.0 the link reads that from the Keeper App (`GET /armed` with Cain's `keeper_token`, every
minute): a refused token, any error, an answer for another App, a timestamp older than 2 minutes, or a
binding that doesn't match (the verdict protocol, the backup scope, the Keeper's version, and for Cain
the hash of the verdict probe installed in this App) all read as not armed, and the card says which.
Until the Keeper has run both drills for the App, its Healthchecks checks are set (Keeper 0.1.3: a
dead-man check too, and an alert check of its own for each watched App), its phone test drill is
confirmed, and (worked out at every read) its heartbeat, its dead-man ping and a non-paging log ping to
each of its alert checks reached Healthchecks within the last 10 minutes with no alert of it stuck for
over 2 minutes, that card is refused and says what isn't armed (the Keeper's own documentation has the
drills and the conditions). The cap is the option
`review_round_cap` (default 3); the rounds are kept in `/data/review-rounds.json`, your taps on the
card in the link's `/data/link/review-decisions.json`.

The two-round rules (0.32.0) are off until the option `review_rules` is set to `two-round` (it starts at
`today`: a brief, a finding's mark and the cut check are read exactly as before). It can't be set yet: the
option takes only `today` until the follow-up piece, which enforces one second version per held change: it
binds the successor to trusted pull request and branch identity and stores that lineage apart from the hold
decisions. Set `review_round_cap` to 2 with it (one full round, one fix-only
round): the cap stays what that option says. On, only six classes of finding are serious, and the reviewers
mark each with its class. The last round's brief names `successor` (a second version's branch) or `close`
(the one-line reason the item closes); a hold keeps what the round that caused it named, or a closure if it
named nothing, and Cain is told which. A held change has no cut check. `review.sh` and Cain's instructions
don't carry the two fields yet (the follow-up piece adds them), so switched on early, every last round is
refused.

Since the second round of fixes in 0.16.0:
- Your tap on that card is written to disk first, and the card counts as answered only once it is.
  If the write fails, the card stays up and you get one line saying your answer couldn't be saved and
  you can tap again. A decisions file that doesn't parse is never written over: it's moved aside under
  a name with the time in it, no new tap is written while it stands, and the App's alarm names it.
- Each round is kept as started, then answered or lost (it ended without a result: every seat failed,
  or the runner stopped before the review was queued). A lost round still counts, and when the last
  round the cap allows is lost, the card comes anyway, saying the final review did not complete.
- The card's words pass the same checks as every other card to you; if they don't, the card says "A
  serious finding remains; see the item" with the piece's name. If its item is held by another
  session, the card waits and goes out once the hold clears.
- While the rollback isn't armed, the card says so first, in one sentence: a Ship would be refused
  until a release arms it, so holding is the working choice. A tap on "Ship it with that risk" then
  records the change as held, on the guard's log below, and Cain is told.
- At each start the review runner and the link check the owner and mode of these files (the rounds
  file, `/data/review-settings.json`, `/data/review-guard.log`, the decisions file; the rollback record
  is no longer a file since 0.19.0). One that's wrong turns the cap and the guard off (no review round, no `other`
  Build, and Ship decisions paused for every pull request: no Ship card for any change) and raises
  one alarm naming it. Since the third round of fixes the check runs again every minute, so they come
  back on by themselves, and the alarm clears, once the file is right; no restart needed.
- A decisions file that doesn't parse is moved aside, never deleted, and no new answer is kept while
  that copy stands; the App doesn't set it up again by itself. The alarm names the copy and the step
  back: as root on the Pi, remove it or rename it so its name no longer starts with
  `review-decisions.json.corrupt-`. Answers are kept again at once, and the alarm clears at the link's
  next sweep. If you tap the other answer after a restart cut a tap short, your first answer stands,
  and the card says "Already answered".

#### More rounds, granted by your tap (since 0.18.0)

The rule stays three rounds a change. Your decision on Nov 21: for a critical change whose last round
still left something serious, the exception is more fix rounds, granted by you, never an exemption
from the rule. So:

- Only you can grant, and only by a tap. Cain can ask with
  `keeper.sh review-grant --item <item> --change <pull request or change key> --rounds <1 to 3> "<why>"`.
  You get a card: what the change does (Cain's words) and its pull request number, how many rounds it
  has used and what the last one left (the review runner's own count of serious findings, never
  Cain's), how many rounds the grant adds, and two buttons, "Grant <n> more rounds" and "No". It
  expires at the next morning check-in like Cain's asks. Cain's command writes nothing: only your
  "Grant" tap does. The link refuses the command while the change still has rounds left (nothing to
  grant), while its last round is still running, while its item is held by another session, while
  Stop holds, and while another grant card for the same change is still open (one open card a change:
  the refusal names when the open one went up).
- Your "Grant" tap checks all of that again before anything is written: the change is still at its
  cap, no round of it is running, no other session holds its item, Stop is clear, and its round count
  and cap are still the ones the card was posted with. If any of it no longer holds, nothing is
  written, the card loses its buttons, and you see one plain line saying why (for example "That change
  has rounds left now, so this grant isn't needed"). When a grant is written, any other open grant card
  for the same change loses its buttons ("Replaced by a newer grant").
- Your tap is written to disk first, in `/data/review-grants.json` (root:cain 0640 at every write and
  every time it's made again, so the review runner and review.sh can read it; written only by the
  link): the change, how many rounds, that you granted it, when, the card's message and Cain's reason.
  It is also noted in the link's log and beside your other taps in `/data/link/review-decisions.json`.
  If it can't be written, the card stays up and you're told your grant wasn't saved. A grant is for
  one change; a replacement pull request carries it over, as it carries the rounds.
- The cap for that change is then 3 plus what you granted. Each granted round is fix-only, carrying
  the earlier findings, like any round after the first. When the cap is reached again, the runner's
  refusal says how a grant works.
- If a granted round at the raised cap still leaves something serious, the decision card ("Hold it" or
  "Ship it with that risk") comes again, for that round. A "Hold it" on an earlier card doesn't stop a
  later granted round. The Ship card rules stay: it needs a review whose last round left nothing
  serious, or your "Ship it with that risk" on the newest decision card, which still needs the App's
  rollback armed. While a granted round is running, or left something serious with rounds still to
  go, no Ship card goes out.
- What a grant never does: exempt a change from the rule, or from the armed-rollback condition on
  shipping with a risk named.

Since the second review of 0.18.0:

- Your tap is one operation at a time for each change. The re-check, the grant's write and the card's
  consumption (marked used, its buttons off, any other open grant card for that change retired) run
  under one lock for the change key, inside the link. A second delivery of the same tap, or a second
  quick tap on the same card, waits for the first and then finds the card used: nothing more is
  written. A tap on another grant card for the same change waits the same way and is refused.
- The card is bound to the change as it was when the card went up: beside the round count and cap it
  keeps the pull request's head commit and the newest decision on the change (none, if there was
  none). Your Grant tap reads both again: if the pull request has new commits, or a newer decision has
  come, nothing is written, the card loses its buttons and you see one line saying why, as for the
  other checks. No card goes out while the pull request's head can't be read from GitHub.
- An open grant card never blocks for good. Before Cain's next grant card for the same change is
  refused because one is open, the link looks at the open one: when its head moved, a newer decision
  came, its round count or cap changed, or its message is gone from the chat, it loses its buttons
  ("Replaced by a newer card"), stops counting as open, and the new card goes up. A card that is still
  current keeps refusing a second one. A card whose buttons were taken off for any reason no longer
  counts as open, and what counts as open is read from the link's own records on disk, so it holds
  across a restart of the link.
- A passing failure at your tap (the review records, who holds the change, or the pull request's head
  can't be read just then) writes nothing and keeps the card up: you see one line saying to try again
  in a minute.
- `review.sh status <id>`, `review.sh spend` and Cain's "Review done" line show the raised cap and the
  grants, for example "round 4 of 5, 2 granted by Dane on Nov 21".

### Labels (since 0.16.0)

Every brief, and every Build or Ship job Cain starts, carries one label: `core` (Cain answering you,
the calendar, reminders, the morning message, and work on your site: its builds, reviews, fixes and
deploy, `core` since your decision of Nov 28, 2026), `commitment` (your course first), `necessary-fix`
(something broken now) or `other`. A missing label counts as `other`. A brief carries it in its
`label` field; a job, in its `label` field or a `Label: <label>` line of its text. The first three
always pass the usage guard (still within the round cap); `other` is what the guard can hold.

### The usage guard (since 0.16.0)

One Claude subscription and four paid review seats serve Cain's own work, the builds, the reviews
and your own projects. The guard keeps `other` work from spending what your commitments need: the
review runner asks it for every brief, and Cain's Build hook for every Build job. It refuses `other`
work while the week's plan allowance left, or any review seat's monthly cap left (the caps the
runner really uses), is below the reserve floor, the option `usage_reserve_percent` (default 25).
For a review only the seats it needs count: the ones its round reads with, and Claude, who stands in. The trial
reviewer, and Gemini stepping in for OpenAI on a fix-only round, hold nothing and aren't called for `other` work while low.
There's no tap or flag that gets around it. Each refusal is one line in `/data/review-guard.log`
(time, label, what was refused, which floor), and Cain lists those holds on the open list; the guard
never sends you a card. The log is root's (root:cain 0640, since the second round of fixes): Cain
reads it but can't write it. The runner writes its own refusals; Cain's Build hook and `review.sh`
send theirs to the link, which checks the guard again itself and writes only a real refusal. If the
link can't be reached the run is still refused, and the refusal says the hold wasn't logged. Since
the third round of fixes that route is bounded: at most 6 holds a minute from each caller, an
identical hold logged once in 10 minutes, its description checked like a card (one that fails is
logged as "a build labelled" and its label), and the log rotated at 256 KB keeping one previous file
(`/data/review-guard.log.1`), with one alarm when a limit is hit. The
guard's, the cap's and the plan reader's paths are fixed in the code; the environment can move them
only in the tests' own mode (`CAIN_TEST_MODE`), which the App never sets, and the Build hook refuses
every run while that variable is set. `/opt/cain/review.sh guard` prints its reading in two lines, and the morning
check-in hands Cain the same two lines for his daily usage row.

What holds ordinary work (since 0.20.0; since 0.20.3 no daily cap; the App still counts starts). An `other` Build run or review
starts when the usage guard's reserve floor allows it: the plan reading below and each review seat's
month-to-date spend against its monthly cap. There is no daily cap; the App still counts starts: until 0.20.3 a
fifth `other` start in 24 hours was refused whatever the readings said; that limit is gone, and a fifth,
tenth or fiftieth ordinary start in a day runs when the floor allows it.

- **The start counts, for visibility.** Root still records every start, in `/data/link/other-starts.json`
  (in the link's own folder, root:root, which Cain's user can't list, read or write): the link records a
  Build when it lets one through, the review runner a review when it queues one. `other` starts and
  `core`, `commitment` and `necessary-fix` starts are counted apart over the last 24 hours, and
  `review.sh guard`'s second line ends "Starts in the last 24 hours: N ordinary; M urgent". The label is
  Cain's to set, so an urgent count that looks high for the day is the sign to ask Cain what those were.
  The file is written under the kernel's lock (`flock` on `/data/link/other-starts.json.lock`) so the link
  and the runner never lose each other's records. A start that can't be recorded never holds its work;
  the line then says unknown. A count file that doesn't parse shows unknown until it is removed on the
  Pi, which starts the count afresh.
- **The plan reading, advisory.** For a Pro or Max plan, Claude Code hands its status line the week's share
  used (`rate_limits.seven_day`: a percentage, and when the week resets). Cain's status line
  (`/opt/cain/statusline.ts`, set in his managed settings) keeps it in `/data/cain/plan-usage.json` on every
  refresh of his session, and shows "Cain, week N% used" at the foot of his screen. The guard reads the
  share left against the reserve floor. That file is in Cain's own home and his status line runs as his
  user, so his own session could write any figure there: Claude Code's permission rules are not the
  boundary here (his managed settings deny his edit tool on the file, but that doesn't stop a shell
  command). So the reading can only hold work: `other` passes only when the reading says more than the
  floor is left (and each seat is above it too). Since 0.20.3 no daily cap stands behind it (the App still counts starts), so a forged
  figure could let ordinary Builds through without a daily limit; the seats' monthly caps, which root
  keeps, still bound review spend. It counts as below the floor (holds)
  when the file is missing, isn't a regular file owned by Cain's user (a symlink, a pipe or a device), is
  over 4 KB, doesn't parse, is out of range, has a reset that isn't after its own time or is more than a
  week and an hour after it, is past its reset (until a fresh reading of the new week arrives), or is more
  than 2 hours old (by the file's modification time or its own time, the older), or has either of those
  times more than 5 minutes in the future. The guard, the link and
  the review runner all read it through the one reader (`plan-usage.ts`); the link and the runner, as
  root, open it without following a symlink and without blocking, judge the opened file itself (a regular
  file, Cain's, at most 4 KB) and read at most 4 KB and one byte. His session refreshes it at least
  hourly, since the App's liveness probe is a turn. The transcripts under `/data/cain/.claude/projects`
  still give the week's token count, for information.

Because the reading can now let ordinary work through, the Build hook no longer decides an `other`
run alone: it asks the link every time, and the run starts only on the link's own pass (a link that
can't be asked holds it, failing closed). How to tell it's working: `review.sh guard`'s first line says "Plan: N% of the
week's allowance left" with when it was read; "Plan: unknown" with "hasn't written the week's usage yet"
means the status line hasn't run (an API key session gets no weekly figure). Its second line names
each seat's share left and whether other work is held, then the starts in the last 24 hours, ordinary
and urgent (asked of the link, since Cain can't read root's file). `review.sh spend` shows the runner's own caps
and each open change's round count.

The sign-in, token and allowlist live in this add-on's private storage (`/data`),
which is included in Home Assistant backups.

### What a backup leaves out

A backup takes all of `/data` but `config.yaml`'s `backup_exclude`. The folders it leaves out are ones their tools build
again when they need them; nothing here checks that they do:

| Left out of `/data` | Built again by |
|---|---|
| the two keys and the drill flags | new keys are made by hand (RELEASING.md, "If the deploy key is remade"); no drill is armed |
| `surface-feed/mirror` | the site feed, which clones the record when it has no copy |
| `surface-feed/run` | the site feed, before each check and upload |
| `link/repo.git` | the link, at its first git step; it only holds what GitHub has |
| `codex/.tmp` | Codex, which downloads its plugins when it needs them |
| `.cache`, `cain/.cache` | each tool, into its own cache |
| `.bun/install/cache`, `cain/.bun/install/cache` | Bun, which fetches and compiles again |

Once a day `data-upkeep.ts` clears Bun's compiled copies over 30 days old and Codex's half-made downloads over 7 days old,
and logs one `[data]` line: how much `/data` holds and its biggest folders, with the count of failed days in a row. After 3 failed days in a row Cain hears, and again after each 30 more.
If neither `/data` nor `/run` can keep its mark, nothing runs and Cain hears that once, then again after each 30 days while it lasts
(a small stamp in `/run` keeps a restart from telling him twice).

### Your Claude sign-in across restarts (since 0.27.2)

Cain's session keeps his sign-in in his own Claude Code folder, `/data/cain/.claude`
(`.credentials.json` there): his session runs with `HOME=/data/cain` and nothing sets
`CLAUDE_CONFIG_DIR`, a token or a key helper. A sign-in on the Cain page is typed into that same
session, as his user, so it is saved in that same file.

Each start of his session logs one line about his sign-in, read as him, beginning
`[cain] his sign-in at this start:`. It gives the config folder (`/data/cain/.claude`, with
"HOME/.claude, CLAUDE_CONFIG_DIR unset"), whether the sign-in file there is readable as cain, the
time its access runs out and the time its renewal runs out, each in his time zone with how far off
it is, and, from 3 days before the renewal runs out, that Claude Code shows its "run /login to
renew" notice at each start now.

Only the two times are read from the file (`claudeAiOauth.expiresAt` and
`claudeAiOauth.refreshTokenExpiresAt`), never a token. Access running out is normal: Claude Code
renews it by itself. When the renewal runs out, a real sign-in on the Cain page is needed; the
line says when, and from 3 days before it Claude Code's note shows at each start. That step is
bounded at 20 seconds; if it fails or runs past that, the log says so in a fixed line with its exit
code ("the sign-in facts step failed (exit N)") and his session starts anyway. The same fixed line is
logged when the step exits 0 but gives an empty line (its exit given as "empty"), and when the step
couldn't look at the sign-in at all (it then exits 3).

The sign-in file is opened once, without following a link, checked to be a plain file and read at
most 1 MB; a link, a folder, a pipe, a file too big or one that can't be read gets a fixed line saying
so, and the start goes on.

Every start also makes that folder exactly cain:cain 0700, and the sign-in file in it exactly cain:cain
0600 (owner, group and every mode bit checked, so a folder of his left at 0755 is put right too), before
his session starts, and says so in the log when it had to ("his Claude folder: ... made his own"):
Claude Code can't save a sign-in in a folder that isn't his, and says nothing of it. That step never
reads the file, follows no link and changes nothing outside his Claude folder. It hands him only a
folder or file that he or root owns now; one another user owns is left as it is, and the log says so
("... belongs to ..., neither his nor root's: left as it is"). It checks the open flags it needs before
it opens or makes anything; if the runtime lacks one, it changes nothing, says so in a fixed line and
exits 3. It is bounded at 20
seconds: past that it is stopped (timeout's exit 124, 137 when it had to be killed, or 143), the log
says so with the exit code, and his session starts anyway.

## Cain's own user (since 0.12.0)

Cain's Claude Code session runs as its own user, `cain`, not as root. The App's keys, the
Discord bot's token and the Supervisor's token stay root's; the Discord plugin's server runs
as a third user, `discord`, behind a broker that checks every send (the message gate). His
rules are Claude Code's managed settings, under `/etc/claude-code`, installed from the image
and checked at every start. The whole design, and its review, is in the record:
`projects/org-v2/c1-plan.md`.

The move happens once, at the first start after the calendar App signs its requests (the
calendar App 0.24.0) and the App's alarms to your phone are shown to work (below): the App
restarts itself, checks the new setup on the Pi, and only then switches (`/opt/cain/c1/cutover.sh`, with its journal in `/data/c1`). Until then Cain runs as
0.11.0 did. After the move there is no way back to root but restoring the backup taken before
the update. `/data/trust/c1check.json` holds the check that runs as `cain` at every start.

### If Cain stops

Nothing of Cain's runs unchecked, and no stop is silent. The App stops him when a check of
his own user finds a breach, when the move stops part way, when his start state is damaged,
when its safety setup doesn't check out at start, or, at a start as his own user, when his managed settings in the
update aren't the ones it was built with (their hash is made when the image is built). The old way's starts don't check
that hash. On the first switch to his own user, a mismatch fails the switch before it installs his rules: the switch is
undone, he runs the old way, and you are told of the failed switch. It pauses him (not a breach) when the check of
his own user can't finish, and tries it again every 10 minutes until it does. If his session keeps
ending soon after it starts, the App keeps starting it again, and says so at the third time.
If a question waits on his screen, where no one answers it (one of Claude Code's own, or his
own asked there by mistake), he can't take a message until it's answered: the App presses Esc
after 5 minutes (15 for what looks like a sign-in or his folder's trust question, yours to answer
on the panel if you're at it), and if that doesn't close it, starts his session fresh 5 minutes
later (at most once an hour, and he's told to read your messages he may have missed). You hear
only when that can't clear it (a question back within the hour of a fresh start, three closed
with Esc within an hour, or a step the App can't keep track of), and it comes down once his
prompt has been back 5 minutes. A draft left in his input box (not the App's own), unchanged
for 15 minutes, is saved in his folder and cleared, and a screen the App doesn't know is saved
and his session started fresh; he's told each time.
The App types your taps and his check-ins into his session only after that session has passed
its check of his own user (at every start, and every start is the App's: when Claude Code ends,
his session ends and the App starts it again), only at his prompt, empty and steady, and it
presses Enter only once what it typed sits whole in his input box. Each line it types carries its
own random mark, and leaves its queue only once that mark shows in his session's transcript or
on his screen above his input box: a question that takes the Enter leaves the line to go in later,
once, and a line that can't be known in or not is never typed again as new (he gets it as a file,
told to check first). A text too long or unusual to type goes as a file in his folder, the line
typed naming it. A tap that can't go in waits, never lost, and check-ins that miss their hour
are named in the next one, however many. If nothing goes in for half an hour while something
waits (his screen not busy), or for two hours in all, or a draft or a screen the App doesn't know
stays half an hour, you hear "Cain isn't getting messages", once, and when it's back; a sign-in
waiting half an hour that no sign-in alarm told you of gets "Cain is waiting at a sign-in", with
the way to sign in, unless his saved sign-in is still good: then "Cain isn't getting messages",
saying what his screen shows.
If a try of the move fails, he keeps running the old way (after a restart of the App, when the
try ran as his user) and the App says so. Each time, the App tells you itself, from outside his
session (`/opt/cain/notice.sh`), what happened and the way back:

- in Discord, from his bot, once;
- as a push to your phone, through Home Assistant, again each day until it's fixed, and
  replaced (with "Cain is back") once he has run two minutes and passed his check (for a
  question on his screen, once his prompt has been back 5 minutes). It goes to your phone
  only: no Home Assistant notification, which everyone in the house would see.

Alarms are kept apart by what they're about (whether he's running, whether his session keeps
ending, whether his move went through, whether a question keeps coming back on his screen,
whether what the App types goes in, whether its alarms reach your phone), so one never takes
down another.

The Home Assistant side is one automation with a webhook trigger. The App has no Home
Assistant API access, on purpose: the Supervisor's route to a notification would give every
process of the App the run of all of Home Assistant, and this webhook can only pass an alarm on
to your phone.
Its id is a long random one (32 to 128 letters, digits, `-` or `_`) in this App's
`notice_hook` option, which only the App's root and Home Assistant's admins can read, never
Cain's own user: an id he could work out would let him send or take down an alarm. Until it's
set, the alarms go to Discord only, and those still standing reach Home Assistant once it is
(the App reads it at its next start). The App also posts a probe (`state: test`) daily, and
at once when the hook is set or changed, which notifies no one: the automation notes its time
in a helper. The App can't read Home Assistant, so it asks Cain to read that helper through his
read-only connector and write what it says into his folder, and checks it against the probe:
moved, the channel counts as working (the move to his own user waits for that); read and not
moved, you hear it from his bot ("Cain's alarms reach you here only"), and Cain files it for a
fix. No one needs to check it by hand.

```yaml
alias: Cain App alarms
mode: queued
max: 20
triggers:
  - trigger: webhook
    webhook_id: <the notice_hook id>
    allowed_methods: [POST]
    local_only: true
actions:
  - choose:
      - conditions: "{{ trigger.json.state == 'test' }}"
        sequence:
          - action: input_datetime.set_datetime
            target: {entity_id: input_datetime.cain_alarms_checked}
            data: {timestamp: "{{ now().timestamp() }}"}
      - conditions: "{{ trigger.json.state in ['on', 'clear'] }}"
        sequence:
          - action: notify.mobile_app_<your phone>
            data:
              title: "{{ trigger.json.title }}"
              message: "{{ trigger.json.message }}"
              data:
                tag: "cain_app_{{ trigger.json.group }}"
                push:
                  interruption-level: "{{ 'time-sensitive' if trigger.json.state == 'on' else 'active' }}"
```

The tag is what lets "Cain is back", or a newer alarm about the same thing, replace the one on
your phone. `input_datetime.cain_alarms_checked` is a date-and-time helper. An alarm raised while Home
Assistant can't be reached is sent once it can; one that clears while it can't stays to be
taken down. Home Assistant answers every webhook post alike, found or not, so the probe's time
in the helper is the only proof the channel works end to end, and the App has Cain read it back
each time (above): after an update, set `notice_hook` and restart the App if it hasn't restarted
since; the probe and its readback follow by themselves.

**The way back** (the alarms say which applies): when he's stopped for a moment, nothing: the
App restarts itself. Where an alarm says to (his session keeps ending, a question waits on his
screen, messages don't go in, or a stop at start that a restart may clear), restart the Cain App
(Settings, Apps, Cain, Restart). For a hard stop (first after a restart where the alarm says so),
or a pause that lasts, restore two backups from just before the update, Cain's first and then the
calendar App's (Settings, System, Backups). Either order is safe: neither App drops a card
while the other is on its old version, it waits. After a restore, the calendar App may send
again a card it sent after its backup was taken; the newest card is the one to answer.

## What 0.19.0 does: working with the Keeper

The Keeper App (in this repository, `keeper/`) checks every install of Cain for 15 minutes and rolls a
bad one back from the backup taken just before it. Cain's part:

- Right after each start of his session, the App asks the Keeper whether an install of this version is
  being watched. If one is, it asks his session the liveness line once and gives the Keeper its
  verdict: PASS, or FAIL when he didn't answer within 10 minutes.
- If the Keeper's last line about Cain is a rollback or a give-up, his bot says that line to you once.
- Two checks on port 8098, both for Home Assistant's internal network only (404 to any other address
  and on any other path):
  - `/health`, the Watchdog's URL, is liveness: 200 while the App runs, 503 only while a self-restart
    is due. It doesn't depend on Discord, so a Discord outage doesn't make the Watchdog restart him.
  - `/ready` (its `health` option names the path) is readiness: 200 only while the link's Discord
    connection is up and Discord acknowledged it within 5 minutes, 503 otherwise. Since Keeper 0.1.3 the
    Keeper decides an install and a rollback on `/health` alone and only reports `/ready`, as "chat
    connected" or "chat not connected (degraded)": a Discord outage never rolls Cain back.
- One Ship run per Ship tap, and its registration with the Keeper (with Keeper 0.1.3). When Cain starts a
  Ship run, his RemoteTrigger hook checks the token as before, then asks the link (`POST /ship-pass`,
  Cain's key). The link refuses a token it has already let through (a second Ship run on one tap), keeps
  the spent ids (hashes, never the token) in root's `/data/trust/ship-passes.json`, and registers each
  install the tap makes with the Keeper over the Keeper's own service (`POST /attempt` with Cain's
  `keeper_token`): the token itself, the pull request, the head, the App's version before and after (each
  `config.yaml` at the pull request's base and head) and the verdict probe's hash at the head. The Keeper
  checks the token's signature with the link's public Ship key (its `ship_public_key` option: the line
  `Ship key (public): ...` in this App's log; since Keeper 0.1.4 pinned on first use, a changed one needs
  confirming at the device), spends it once per App and takes the App-only backup itself. A link that
  doesn't answer refuses the Ship run. Nothing writes the Keeper's options. The link registers only the
  Apps the Keeper watches by default (Cain).
- With Keeper 0.1.4, the Ship run waits for the Keeper's acceptance. The Keeper answers a registration
  only once its backup is complete and verified, with the backup's slug, and the link answers the hook
  "ok" only once every watched App the run installs is accepted (a run that installs no watched App
  passes at once). Meanwhile the link answers "pending" and the hook refuses the run with "This Ship run
  hasn't started yet: ... start the same Ship run again in a minute"; Cain does so, up to 6 times. A
  Keeper refusal, no answer within 5 minutes, anything the link can't read, or no acceptance within 6
  minutes refuses the pass for good: nothing is installed, and a new Ship card makes a new token. So while
  the Keeper isn't installed or set up (its `ship_public_key`, its `tokens` and this App's `keeper_token`),
  no Ship run that installs Cain starts. The Ship run itself still reads the Keeper's `accepting <id> ...`
  line before it installs and stops without it (RELEASING.md, Ship).
- With Keeper 0.1.5:
  - Register, then poll: the Keeper answers a registration at once and makes the backup in the
    background; the link checks back (`GET /attempt/<id>`) every 5 seconds, up to 5 minutes per watched
    App, and the whole pass waits 5 minutes per watched App plus 1. When it gives up it cancels each
    registration it made at the Keeper, so no acceptance is left lying around.
  - The claim: once every watched App is accepted, at the hook's next ask, the link claims each
    acceptance at the Keeper (single use, valid 30 minutes) and only then answers "ok", with each claim's
    id and deadline, and writes `Ship pass ok: <attempt id> claim <claim id> until <time>` to this App's
    log. The Ship run needs that line and the Keeper's `claimed ...` line for the same attempt before it
    installs, and aborts once the claim's deadline has passed. A refused or unanswered claim refuses the
    pass for good.
  - The key's fingerprint: `cain/SHIP_KEY_FINGERPRINT` in the repository holds the fingerprint of the
    link's Ship key (this App's log prints it, `Ship key fingerprint: ...`). The link refuses the pass
    unless the Keeper's pinned key has that fingerprint at the pull request's head, it is the link's own
    key's, the owner has confirmed the pin at the Keeper (`key-confirm`), and the Keeper's state is no
    newer than the one the link recorded at the last confirmed enrollment it saw (root's
    `/data/trust/keeper-enrollment.json`). Until a Build commits the fingerprint, every Ship run that
    installs Cain is refused.
- With Keeper 0.1.6:
  - The claim's deadline in code: the link refuses (and cancels) a claim the Keeper answers with under 20
    minutes left, and the RemoteTrigger hook checks every claim's deadline again just before it lets the
    Ship run start. Under 20 minutes left, or a deadline it can't read, refuses the run and asks the link to
    cancel the pass and its claims (`POST /ship-pass {token, cancel}`); a new Ship card for the same pull
    request and head starts again. The Ship run's own check of the two log lines stays, as belt and braces.
  - The enrollment record: the link records the owner's confirm of the Keeper's key from its
    minute-by-minute `/armed` read as well as from a Ship pass, and a pass needs the Keeper's state creation
    and confirm times to equal the recorded ones (an older or newer state is refused until the owner
    confirms again at the Keeper).
- With Keeper 0.1.7:
  - The enrollment id and counter: every Keeper answer carries the owner's confirm's own enrollment id and a
    counter that only goes up. The link records both and refuses a lower counter (an older Keeper state, from
    a restore) and an earlier enrollment id it has seen replaced (a replayed confirm). Each answer is judged
    against the record as it stood before the request was sent. The way back after a restore of the Keeper or a
    clock correction is the owner's `key-confirm` at the Keeper with a fresh code (Keeper 0.1.8: from `key-code`):
    a new enrollment id, which the link records.
  - The claim's request id: the link's claim carries one, and a claim that got no answer is asked once more with
    it; the Keeper answers that retry with the claim it recorded, never a second claim. A cancel the Keeper
    already recorded is answered the same way, and the Keeper's own expiry of an unused claim deletes its
    backup, so a lost cancel leaves nothing behind.
  - The Keeper is unarmed and refuses registrations while one of its drills runs, so a Ship pass during a drill
    is refused (the drill is then void, and is run again).
  - Two limits of the design are recorded in the Keeper's DOCS ("Accepted limits") and accepted by the owner at
    the Keeper; the rollback reads as armed only once they are.
- With Keeper 0.1.8:
  - Enrollment after a restore: a brand-new enrollment id (one the link has never seen, the owner's `key-confirm`)
    is recorded at the counter it carries, however far below the old record, and counters only go up within that id
    after. A reply for an enrollment the link has replaced meanwhile (a concurrent `/armed` read recorded a newer
    one) is discarded, even when the record before its request allowed it. The fresh code for `key-confirm` comes
    from the Keeper's `key-code` (or its start, while it isn't enrolled or after a refusal).
  - A pass refused on the enrollment cancels its registrations saying so: "enrollment counter behind the link" for
    an older Keeper state, "enrollment refused by the link" otherwise. The Keeper logs `enrollment counter behind
    the link: re-enroll with key-confirm` and prints a code.
  - One Ship run per attempt: a second run on a token that already passed is refused naming the claims' latest
    expiry while one is live, since a claim at the Keeper can stay live for up to 30 minutes after a refused or
    failed run (the Keeper's first accepted limit, text version 2). The Keeper logs each claim's start and end.
  - The Keeper's cancel is refused while Home Assistant shows an install, update, rebuild or restore of Cain, a job
    on Cain it doesn't recognize, or a jobs list it can't read; the claim then runs out by itself, and its backup is
    kept until one more poll after the deadline shows no version change.
- The two options: `keeper_url` (filled in) and `keeper_token`, the same token as the Keeper's
  `tokens` entry for Cain. Empty: no verdicts, and the rollback never reads as armed.

### Since 0.19.4: Cain's own installs don't go through the keeper

Cain's backup is cold, so the keeper's backup of him stopped and started him in the middle of his own install, and the restarted link called the install off (Nov 27). Since 0.19.4 the link no longer asks the keeper about Cain (`KEEPER_WATCHES` is WATCHED minus Cain): a Ship tap for Cain lands, and the Ship job installs him through Home Assistant's update with a backup taken first, like every other App. The keeper no longer rolls back a bad Cain update by itself; the backup Home Assistant takes before the install can be restored by hand (Settings, System, Backups, the backup named for that update). Other Apps the keeper watches keep its registration and rollback; only Cain is left out. The one-time install of 0.19.4 itself is in RELEASING.md ("The one-time install of Cain 0.19.4"): his Ship tap lands it, the running 0.19.3 link's keeper pass fails as expected, and the laptop runs the Ship job once on that tap, installing with a backup.

## What 0.15.0 does: Cain stays on Discord

On Nov 20 two drills found gaps: when the Discord plugin's server stopped, nothing started it again,
and Cain was off Discord for 19 minutes until the App was restarted by hand; and after the App's
container was killed, it stayed down 10 minutes with no alarm, since every alarm runs inside the App.

- **The plugin's server is supervised.** When it stops for any reason, the App starts it again
  within seconds (waits of 1, 2, 4, 8, then 15 seconds), logs each restart with its exit code
  ("the plugin's server stopped (0): starting it again in 1 s"), and hands it Cain's session's own
  handshake again, so his session keeps its channel. Each stop is logged with its exit code, the
  signal that ended it, and the last lines it wrote. While it's down, and until the new server has
  taken that handshake, a call from his session is answered at once ("the Discord channel is
  restarting its server; nothing was sent"), never dropped or sent to a server that isn't ready; a
  new server that refuses the handshake, or doesn't answer it in 10 seconds, leaves the channel down
  for the watchdog. While it's down the App names it as its own state, "the Discord plugin's
  server", apart from his session exiting. A restart of the broker itself (the part that holds his
  connection) is different: it ends his connection, so the state says down from that moment and the
  App restarts his session after 90 seconds; the plugin's server comes back with his new session.
- **The App restarts itself, as a last resort.** When his Discord channel stays down across 3
  restarts of his session, or for 10 minutes, whichever comes first, the App ends his session and
  asks the Supervisor to restart it (the Supervisor's own restart call, which every App may make);
  should the Supervisor refuse, the App stops on an error (exit code 3) at once, and should the
  Supervisor take the call, or not answer it within 30 seconds, but not stop the App within 2 minutes
  after, it stops on an error then; the Supervisor's watchdog starts it again. The two can overlap only
  if the Supervisor takes longer than about 150 seconds to stop the App. A Stop of yours, or a crash,
  inside that window is not called a self-restart: the window measures from the App's last step of the
  restart (it notes the time again just before its 2-minute wait), and a crash in it, a kill by any
  signal but the Supervisor's normal stop (an out-of-memory kill, say) included, alarms and is reported
  as a crash. If the Supervisor can't be reached at all, the App's log says so, apart from a refusal. The App's log says "Asking the Supervisor for the
  App's restart" just before the call. A line saying the Supervisor took it rarely shows, because on
  a real success the Supervisor stops the App before it answers. The real sign of a self-restart is
  the outside heartbeat's failure ping, "restarting itself (self-restart, exit code 256)", followed
  by a fresh start of the App. One restart per incident (30 minutes), each kept
  in `/data/probe` with its cause and time, named in the next morning check-in, counted in 0.14.0's
  restart counts as a restart the App asked for itself, and an alarm after 3 in 24 hours or 2 for the
  same cause. Every self-restart also pings the outside heartbeat's failure address, so one that never
  comes back is raised from outside. Never while his screen waits on your one-time sign-in: the 10
  minutes and the wait for a first connection start again when the sign-in ends.
- **A first session that never connects** (signed in, but no Discord connection 3 minutes after it
  started) is restarted; one waiting on your sign-in never is.
- **No alarm hands you a manual step.** Each names the real cause (the plugin's server gone, his
  session exiting, his channel down past its restarts, the App restarting itself) and what the App
  does about it. The one exception is the Watchdog switch below; your Claude sign-in is yours too.
- The panel's terminal opens again: since 0.14.0 nginx couldn't reach its socket or the sign-in page.
- A loop within a day of an install now says so for the first version that keeps the install record
  too (0.14.0's own install didn't).

### The Watchdog switch

The **Watchdog** switch on the Cain App's page in Home Assistant (Settings, Apps, Cain) is the one
thing only you can turn on, once. With it on, Home Assistant's Supervisor starts the App again by
itself whenever its container stops on an error: a crash, a kill, running out of memory, or the App
restarting itself by its exit route because Cain's Discord channel stayed down. It also asks the App's
health page (`/health`, the `watchdog` URL in its configuration, answered to Home Assistant's own
internal network, 172.30.32.0/23, where the Supervisor is, and 404 to any other address and on any
other path; the answer is only whether the App is up) and restarts the App when that answers an
error, which it does only in the moment a self-restart is under way. Each `/health` 404 shows in the
App's log, at most once a minute, with the address it came from ("The health check URL (/health)
answered 404 to: ..."), so a probe from an unexpected address can't restart the App in a loop
unseen. With it off, a killed App stays down until someone starts it, and the App
never restarts itself (its exit route would leave it down): it tells you once, naming this switch, and
keeps restarting Cain's session instead. The App reads the switch through the Supervisor's own-info
call and asks for its restart through the Supervisor's own restart call, both of which every App may
make without an API role (`hassio_api` stays off); it has no wider access than before. Only a
successful answer whose `watchdog` is exactly true or false counts; anything else is "unknown".

If the App's web server (nginx, which serves its page and `/health`) doesn't start after 3 tries, the
App logs nginx's own words as the cause and raises an alarm of its own, "Cain's App page is down";
Cain himself keeps running. It comes down at the next start that works.

**The exit route is relied on only once Pi drill 7 has passed** (below): it proves that the App
stopping with exit code 3 is started again by the Supervisor within a minute. Until then the
Supervisor's restart call is the route the App uses, with the exit route only behind it.

**Drill 7 starts with a release gate: the Supervisor's health probe.** With the Watchdog switch on,
it reads the address the Supervisor probes from, checks it is inside 172.30.32.0/23, asks `/health`
from the Supervisor's own container and wants 200, then watches the App's log for 3 minutes for any
`/health` 404 line. It also reads the Watchdog switch through the Supervisor's info call and wants
it on, and wants at least one `/health` 200 to the Supervisor's own address in those 3 minutes (nginx
notes each 200 with its time and address). If any of that fails, the exit route is not relied on and the result goes back to
the laptop session. `bash probe-drill.sh 7 gate` runs the gate alone.

## What 0.14.0 does: liveness alarms

The outside heartbeat above says the App is alive. That is not the same as Cain answering: on
Nov 19 his session restarted every two and a half minutes for about six hours while the heartbeat
kept saying alive. 0.14.0 adds alarms for that. It only alarms: nothing in it restores or rolls
back anything, it has no Supervisor access, and no switch.

- **Liveness checks, every 5 minutes**, with no model call, from a part of the App outside Cain's
  session: his Discord plugin is running, his session is there, the App's own Discord connection is
  up and acknowledged in the last 3 minutes, and something the App typed reached his session since
  the last check-in over an hour old. Two failed passes in a row alarm, once for the stretch, with
  its all-clear when a pass goes through. The model's API errors on his screen alarm "The model's API
  isn't answering" instead of a failure.
- **Late builds and installs** (0.35.12). Cain keeps one file in `/data/jobs` for each cloud build or
  install, until he has dealt with its end. A build's file still there after 4 hours, or an install's after
  90 minutes, is said to him once; 2 hours later it is said to you, once, between 7 AM and 10 PM, at most
  one line an hour. What was said is kept in `/data/probe/late.json`; one that can't be read is set
  aside as `late.json.bad`, a new one started, and Cain told. A job Cain never wrote a file for isn't seen.
- **His Claude sign-in.** "Cain needs sign-in" goes out when Claude refused it or it is gone, and nothing
  has worked since. Two things show that, and his screen is neither of them: Claude Code's own error entry in
  his session's transcript (a field it writes, which no text he reads or prints can make; only the session the App
  started, by the id it gave it, and only what it wrote since that session started), and his sign-in
  file holding no sign-in any more (`c1/signin-facts.ts state`). Two show that it works: a reply of the
  model's in that transcript, and a liveness check he answered. The newest one counts, and a tie counts as
  refused. Seen refused or gone, he is asked again at once and at the next 5-minute pass, and you are told
  once it has stood for 10 minutes with no newer success, so within about 15 minutes of the refusal. A restart of
  his session starts those 10 minutes again, but 35 minutes after the refusal you are told whatever restarts. If he
  is signed in again in the last few minutes of that wait, the alarm can still go out, with its all-clear
  after it. You hear it once, and once when he works again, on your phone and from his bot, never again daily and
  not again after a restart. Of his bot's word that he works again, one cut off while it was being sent, by a stop of the
  App, isn't sent again, and the App log warns of it. While his bot hasn't said it, or may not have, Home Assistant's notification
  no longer says his sign-in is refused: it says "Cain's sign-in works again; his bot may not have said so". One his
  bot didn't take is tried again until it does, but for the first window below; one that may not have been said stays a
  day, then that notification comes down with the usual "Cain's Claude sign-in works again", tried until it does.
  Two windows remain where the all-clear can go wrong. It can be lost: his bot refuses it and the App then can't
  save that it is still owed, so the next try finds it under way and, as it may have gone, never says it (where a
  notification was shown, Home Assistant's words above still tell you). It can come twice: his bot takes it but the send runs out of time before
  his bot answers, so the App counts it as not taken and says it again. A sign-in file seen gone counts only until his next success, and is looked at
  afresh after each one: while his replies or checks succeed you are not told. While the App is stopped nothing of this is
  told or cleared, and its waits start again once it is back. This alarm
  is kept apart from the liveness alarms, so one never replaces the other. A usage limit, a network error or an API
  error is none of this and keeps its own alarm. Until it is settled no all-clear and no quiet fresh start go out; the outside heartbeat goes on, for the
  App is alive. In the old way of running him nothing shows this sign-in works, so no all-clear for it goes out there. At a sign-in menu
  with nothing refused and his file good, the only word is "Cain isn't getting messages" after half an hour, saying that
  his screen shows a sign-in though his file doesn't say he is signed out; "Cain is waiting at a sign-in", with the
  steps, comes when the file holds no sign-in or can't be read (in the old way, on the screen's words alone).
- **When his sign-in ends.** Every 5 minutes the App looks at when it ends and tells you once, when 7 days or fewer
  are left, with the date and the steps; one that comes due at night waits for 9 AM. Signing in again brings it down with one line.
  The date is the one Claude Code keeps, its own count when Claude's service gives none, so it says "about"; one that
  can't be read says nothing. Once he is refused, "Cain needs sign-in" takes its place, and its end is the one you hear.
- **The liveness check of his session** (every 15 minutes since 0.21.0; it was hourly): the App
  hands his session one fixed line on his Discord channel and he must answer it with a fixed reply.
  It shows his session takes a turn. It never reaches Discord or you, and costs a few short turns of
  your Claude usage: 96 a day, 72 more than the hourly check made. It waits while he is excused (a
  draft of yours in his box, a permission prompt or other question on his screen, or a turn at work
  whose transcript keeps growing or whose tool is still running), and for 5 minutes after a message
  of yours reaches him, and is asked at the next 5-minute pass instead. Every such wait counts inside
  the 30 minutes below. The wait has a cap: once the line has been held back for 2 hours, it goes in
  anyway. A turn at work for 2 hours without a break also raises "Cain's turn has been running for N
  minutes", once for that stretch, and it comes down when the turn ends. The 5-minute checks above
  never wait on a turn.
- **If his session stops** (0.21.0): when his session stops on a Claude usage limit, your phone and
  your chat hear it within 30 minutes, with nothing needed from his session. A frozen session is
  healed first, without a word to you (0.25.2): the probe leaves a fresh mark naming his current run and
  the pass that asked, and the run script, right before it ends that run, checks the mark again (the same
  run, the App's own way, under 5 minutes old, still asked for, no answer or transcript change since, and
  his screen read again with no unsent draft, dialog or turn at work on it; a screen it can't read counts
  against) and writes a taken marker before it ends the run. The fresh start counts only once the
  replacement run's own start is recorded, and the hour runs from that start; only an
  answer to a liveness check asked after it counts as healed, never one from the old run before it ended.
  You hear "Cain is frozen" only if he still hasn't answered 30 minutes after his last sign of life, whatever
  step the fresh start is at (meanwhile the probe looks every 30 seconds instead of every 5 minutes); one line says when he
  answers. While another alarm tells of the same outage (his parts down, a sign-in, the App's own stop) this one is held,
  and the 30 minutes start again once that is over; while a sign-in is only being settled, or a probe alarm stands that
  isn't this outage's (raised over 30 minutes before the freeze, or his parts work again, or only what the App types hasn't gone in), for an hour at most, then judged from his last sign of life. A freeze first seen with his last sign of life already 30 minutes old is told within a minute when the App looked
  on time; after the clock jumped, or the App didn't look for 30 minutes, he gets his fresh start first. You hear it at once, worded as a session that
  could not be started fresh, if a step is more than 5 minutes and the slack late: the mark not taken, the
  taken run not ended, or no replacement run after the old one ended. "Cain froze again" comes at once if
  he freezes within an hour of a fresh start that brought him back, and a freeze within an hour of one
  that didn't is told as a fresh start already tried. A session excused by a draft, a
  dialog or a turn at work until the 25-minute cap ran out is never started fresh: it is told as before.
  When the fresh start brings him back you hear nothing, neither the stop nor "Cain is answering again";
  the fourth such quiet heal within a day brings one short line from his bot ("Cain froze and was
  restarted 4 times today"), never lost: kept on its queue marked in flight while it is sent and taken off
  only once his bot took it (a send whose outcome was lost goes out once more as the alarm below, so a
  repeat is possible, a loss is not), tried again on the
  next pass when his bot doesn't take it, and after 3 failed sends told once as the alarm "Cain was
  restarted quietly" with every count still owed. That alarm is kept with its own ref and its counts before
  its first send and told again with the same ref on every pass until his bot or Home Assistant took it
  (notice.sh answers 0 only then, and 5 while it is kept but reached neither); one that reached neither is
  never replaced: a later alarm's counts are folded into it, so each count is told once when a channel
  comes back. A count waits behind an older one, never replaces it,
  is reworded the day after ("In the 24 hours up to yesterday at 9:15 PM, ...") and dropped once its day
  has passed (0.25.3). A pass that sees him answer just as the run script takes the fresh mark reads the
  take again under the probe's fresh lock, which the take's own last check also holds, and keeps the
  fresh start tracked (that lock is the kernel's, let go when its holder ends, and never removed); fresh-take
  reads his screen, his transcript and the mark's age again once it holds the lock. A take with no
  fresh-done after 7 minutes 13 seconds (the run script's worst case of 2 minutes 13 seconds, plus one probe
  interval) counts as abandoned and adds no quiet heal to the day's count. Its no-start deadline runs from
  the taken marker, 14 minutes 43 seconds (a full probe interval and half another past the expiry), so a
  pass lands after the expiry: his answer to a check asked after the take, read by then, brings the stop
  down quietly, and it is read again just before the "Cain is frozen" (couldn't start him fresh) tell. With
  no such answer by the deadline, that tell comes. The fresh lock is flock(2), found first in the C library
  the probe's own process has loaded, then by the usual names; any non-zero answer counts as held and is
  tried again for up to 3 seconds. If flock can't be loaded at all, the probe logs it at each pass and
  raises one alarm, "Cain's quiet fresh starts are off", once a process, and frozen sessions are told as
  before. The image build runs `bun /opt/cain/probe/main.ts lock-selftest` and fails if the lock can't be
  taken, seen held and let go. A stop raised by an earlier version, which kept no record of whether you
  were told, counts as told, so its "Cain is answering again" still comes. A usage
  limit is told on the pass that sees Claude Code's own limit line on his screen (its own line under
  a turn, or its limit menu), or its own error entry in his active session's transcript ("Cain hit
  his Claude usage limit"), during a planned restart too. The limit's words at the start of any other line of
  his screen raise nothing by themselves: only when the next
  liveness check also goes unanswered, and then as the limit, with no fresh start first. So does Claude Code's own line for a limit
  that another model, or paid use, may still work past (one model's, a spend limit, no usage credits left): while he still answers you
  hear nothing. Quoted inside a line (his own output, a message of yours) the words count for nothing. Frozen ("Cain is frozen") is the
  liveness check not answered within 10 minutes while nothing excuses him, or, whatever excuses him,
  no answer and no change to his transcript for 25 minutes: every excuse ends. His screen moving is
  never progress (Claude Code's timer and spinner move by themselves). The bound: an ask every 15
  minutes, 10 minutes to answer it, and one 5-minute pass, 15 + 10 + 5 = 30 minutes at most
  (`probe/core.ts`, `ASK_EVERY_S`, `ANSWER_S`, `STOP_BOUND_S`), each deadline read with half a pass of
  slack so a pass a moment early or late still counts. No frozen judgement while his session
  restarts on purpose, while one of his parts is down or his screen can't be read, or at a sign-in or
  API error screen (the 5-minute checks tell those): it starts afresh after, and a check asked before
  doesn't count. Each stop you hear of is told once, from his bot in your chat and as a push to your
  phone through the Cain App alarms automation, never again daily; a frozen stop later seen to be the
  usage limit is told as the limit, whether or not the freeze was told. While a stop stands the
  liveness check is asked every 15 minutes whatever holds, and the stop comes down only when he
  answers one asked after it ("Cain is answering again", sent only for a stop you were told of): what
  his session writes on its screen or in its transcript can raise it, never clear it. Its state is the App's own, in `/data/probe/stuck.json`, so a restart of
  his session or of the App neither raises nor clears it. The limit's words aren't from a real
  capture yet: they are Claude Code's known wordings, and those in the program itself (2.1.317), kept in `probe/core.ts`
  (`LIMIT_PATTERNS`, `LIMIT_HINTS`). A limit they miss is still told as frozen.
- **Plainly: these are liveness checks.** They show his parts run, not that he answers you. They
  can say alive while your messages are lost. A real round trip (a message of yours seen reaching
  his session) is a later item; this release has none, and the App reads nothing of your messages
  (only the time one came in, for the wait above).
- **The probe's second heartbeat check**: set `probe_heartbeat_url` to the ping URL of a second
  check at your heartbeat service (Healthchecks.io: a check with a 5 minute period and a 15 minute
  grace). The App pings it only after a pass where every liveness check passed, so when his parts
  stop, or the Pi or the App is down, the pings stop and the service alarms your phone itself. The
  URL is read only by the probe's own process, never logged, never on a command line, and never
  reaches Cain's session.
- **Your Stop doesn't touch any of this.** Stop stops jobs, cards and merges, not Cain's session:
  he keeps running and answering through a Stop, so the 5-minute checks, the hourly line and both
  heartbeat pings go on as usual, and a failure during your Stop alarms like any other. Only the
  App's own stopped mode silences the liveness alarms and the probe's pings: when the App itself
  stops his session on purpose (a failed safety check of his own user, for example), it has already
  told you why with its own "Cain is stopped" notice. That is rare, and always caused by the App.
- **Repeated early exits of his session**, counted in `/data`: every start of his session is
  written there with how the run before it ended, from what root alone saw: the first start in a
  container ("boot"); a stop the App's start script asked for that very run ("asked": root's mark,
  written before the session ends, naming the run the start script holds in memory, never guessed
  from an exit code or a signal); or how long the run lasted to when the start script saw it gone.
  A run that ended unasked within 5 minutes of its start is an early exit, whatever exit code it
  left. A run with no recorded exit and no valid asked mark (the start script was itself restarted
  meanwhile, or the run died before its exit handlers ran) is an unseen end, however long it ran.
  More than 3 early exits in 30 minutes is "Cain's session keeps exiting early", on
  your phone through Home Assistant and in Discord; it comes down once the count is back under.
- **Unseen ends** have their own three windows: more than 3 in 30 minutes, more than 6 in 60 minutes, or more than 8 in 24 hours
  is "Cain's session keeps restarting", with the count and the window that tripped. The 24-hour
  window catches a slow loop the others miss (a restart every 11 minutes all day); a pace slower than
  all three stays under them. Its text says no clean stop was recorded (a crash, a kill, a power
  cut, or a stop that took too long to finish (the stop drill timings show it)), and that the restarts were seen but not the exits, so it is a cadence, not a confirmed crash;
  it never counts as an early exit. Within a day of an update it carries the update line too, since an early crash
  before the exit handlers run looks unseen.
- **Repeated late error exits of his session**: an unasked end after the 5-minute mark with an
  error code is counted apart (Cain's own user can end his own session, so these never count as
  early exits). More than 4 in 60 minutes is "Cain's session keeps ending on its own". Its text names
  the model's API or the network as possible causes.
- **What each of these alarms says**: the count and its window, the last exit code root kept, and,
  when there is one, the last line of his session's log, after "session log says:" (plain characters
  only, links taken out, at most 60 characters; the log is opened without following a link, and read
  only when the open file is a plain file with one name, owned by root or Cain). Outside a day of an update, that is all: nothing about updates or backups.
- **Repeated starts of his App's container**, counted in `/data` too, once per container. More than
  3 counted in 30 minutes is "Cain's App keeps restarting". Not counted: a start after a stop the
  Supervisor asked for, and the first two starts within 10 minutes of a version change, since an
  update restarts the container. How a stop counts as asked: each start of the App's start script
  makes its own id, which root keeps as the last start record in `/data`. A stop signal (a Stop,
  Restart or update of the App from Home Assistant, or the same asked by an automation or a watchdog)
  reaches the start script's stop handler, which leaves a nonce for that start and a pending mark
  naming its id and the time. The stop is marked in two phases: the finish script promotes the
  pending mark to asked only for a real stop, the start script ended by SIGTERM (s6 passes 256 and
  signal 15), with the handler's nonce equal to the last start record's id. A plain exit 15, a death
  by SIGKILL (the out-of-memory killer, or `docker kill`), SIGSEGV or SIGABRT is never asked, and
  clears the mark. The next container start counts only a promoted mark, when its id is the last
  start record's and it is under 5 minutes old. A pending mark left over means the stop never
  finished (the container was killed, the power was lost, the finish script never ran): that start
  counts as a plain boot, and the mark is cleared; every start of the start script, a restart by s6
  alone included, clears any mark, so a stale one can never hide a later crash. The stop's budget sits
  inside the Supervisor's 30 seconds with margin: 8 seconds for the services to stop (the stop
  handler takes at most 6), 5 for a finish script (its mark at most 4), then 3 before everything left
  is killed. The count and the record of the installed version live in `/data`, so a
  restart of the container keeps them.
- **Repeated asked restarts of his App**: every stop the Supervisor asks for arrives as the same
  signal, whoever asked, so a loop of them (a Home Assistant automation, repeated restarts from the
  App's page, a watchdog) would otherwise never count. Asked starts are kept in their own window in
  `/data`, with two windows: more than 6 in 60 minutes, or more than 12 in 24 hours (so a requested
  restart every 11 minutes, at most 6 an hour, still alarms within a day), is "Cain's App keeps being
  restarted". Its text says the previous runs ended with a stop that was requested (a Restart or
  update from Home Assistant, a backup, an automation, or the Supervisor's watchdog restarting an App
  that looked unhealthy), to check the Supervisor log for who asked and why, and that if the watchdog
  asked, the App looked unhealthy to it, and that is what to fix, not the watchdog. Nothing rolls
  back by itself. Within a day of an update it carries the update line too, with the same words.
- **One message per moment** (0.27.2): the restart alarms one probe call raises (a container start, a start
  of his session, or a pass's start count) go to `notice.sh tells` together, and his bot sends their texts as
  one message, in the order raised, joined by a blank line (in more than one only past Discord's 2000
  characters, never splitting an alarm). Each alarm's own text goes in, two alarms of one group included,
  and each keeps its own group, cause and Home Assistant push. The probe keeps an alarm's flag only for each
  alarm `tells` says it took (its `took <alarm>` line). A joined message his bot didn't take is tried again
  at once alarm by alarm, unless the send ran out of time (Discord may have posted it): then its alarms wait for
  the next tick, each alone, rather than a second copy at once. A quiet alarm his bot still hasn't taken after
  that goes to Home Assistant in the same call, as a quiet alarm on its own does. Each send that went through is saved at once, and a group is marked sent only once
  every text it held went through; one still not through keeps its own alarm, sent alone by the next tick.
  One install's start once sent four messages at once.
- **The week's plan usage:** every 5 minutes the probe reads the week's figure Claude Code reports (the plan reading,
  above) and tells you once when 80 percent of the week's allowance is used, with the day and time it resets. It comes only
  from 9 AM to 9 PM; one reached at night waits for the morning, and is dropped if the week was reset meanwhile. A figure
  that is missing, over 2 hours old or past its reset says nothing. Running out is the usage limit's own alarm, at any
  hour, and while that stands nothing is said here (a reading of 100 percent included; an 80 percent notice not yet through is dropped, and one only his bot or only Home Assistant has goes no further). After the 80 percent notice, one
  quiet line comes at the reset, and at an early one, whether or not the week's end moves: a figure 3 points or more under the highest one seen, or of another week, starts the count again
  once another taken half an hour or more later agrees. What was told is in `/data/probe/usage.json`, so a restart of the
  App never repeats it.
- **What his bot says** (0.27.2, the format): each alarm reaches his DM as its title in bold, then a line or
  two (`notice.sh dm <alarm> [cause]` shows it). The stock sentences (that the App's log has the details,
  who can ask for a stop, the documentation's way back, that nothing rolls back by itself) stay in Home
  Assistant's text and here, and a title isn't said twice. Alarms the App heals by itself with nothing
  waiting on him are quiet: the stops the Supervisor asked for (asked-loop and update-asked),
  the App restarting itself, the fresh lock, a long turn, the review cap's holds, and the site feed's passing
  troubles (dropped, empty, lock). The restart counts that can mean Cain keeps crashing push, on his
  bot and in Home Assistant (review round 1): restarts, self-loop, unseen-loop, boots, start-loop and their
  update lines (update-exits, update-unseen, update-boots, update-starts). A
  quiet alarm goes to his DM as Discord's silent message (no push) and not to Home Assistant's push, unless his bot
  missed it: then Home Assistant pushes it as any alarm;
  a restart count says only its count (the update lines keep their sentence). The review cap's paused answers
  and a feed that hasn't read the record for a day push: each waits on a fix. Discord's markdown marks in a
  cause are shown as they are (`_ * ~` and backtick, `|`, and a `>` that starts a line), and a cause or log
  line is cut at 400 characters, so one alarm always fits in one Discord message. The quiet heals' own alarm (heals-unsaid) still pushes: Home
  Assistant is its way round a bot that didn't take the count. Everything else pushes as before: Cain stopped
  or not answering, a sign-in, the Watchdog switch, his site stopped or paused for a new filter, its keys,
  and the safety checks. Clears are quiet too, and so is a moment's packed message when every alarm in it is quiet (one that needs him makes it push). The keeper's lines (a rollback, a give-up) push; the probe's count of quiet heals is quiet. The site's
  dry run says its counts in plain words and the filter's id, with no command (the command is under Your
  site, step 6). The run script no longer sends a sign-in DM of its own: the probe's sign-in alarm is the
  one, and notice.sh itself sets the mark watch.sh reads as "he was told" once that alarm reached his bot or Home
  Assistant, so watch.sh's sign-in alarm stays the fallback when the probe isn't running. One install once sent eight DMs, four of them restart counts and two for one sign-in.
- **Every start together**: each kind of start above is counted in its own windows, so a loop that
  mixes kinds (5 asked restarts and 3 unseen ends in an hour) or paces one kind under its own limits
  would stay under each of them. One combined window counts them all, whatever the kind: each
  container start (plain, asked, or one of an update's own) and each restart of his session after an
  early exit, an unseen end or a late error exit. More than 8 in 60 minutes, or more than 12 in 24
  hours, is "Cain's App keeps starting", whose cause gives the counts by kind, for example "9 starts
  in an hour: 5 asked, 3 with no clean stop recorded, 1 plain". Within a day of an update it carries
  the update line too. The per-kind windows stay as they are. In short, the windows are: early exits,
  more than 3 in 30 minutes; unseen ends, more than 3 in 30 minutes, more than 6 in 60 minutes, or
  more than 8 in 24 hours; late error exits, more than 4 in 60 minutes; counted container starts, more
  than 3 in 30 minutes; asked restarts, more than 6 in 60 minutes, or more than 12 in 24 hours; every
  start together, more than 8 in 60 minutes, or more than 12 in 24 hours.
- **The line that names the update**: when a loop (early exits, unseen ends, container starts, asked restarts or every start together) begins
  within a day of a version change, a second alarm goes with it, for example: "Cain's session has
  exited early several times since the update to Cain 0.14.0, installed 3 hours ago. Nothing rolls
  back by itself. If a backup was made before the update, restoring it from Backups undoes the update
  and any changes since." Only then: past that day, no alarm mentions an update. It comes down once neither
  loop stands, and goes out again with each new loop.
- **A long turn**: "Cain's turn has been running for N minutes" adds "This may be normal for a long
  job."; it comes down when the turn ends.
- **Asked stops never count as crashes**: an owner's Stop, Restart or update from Home Assistant
  reaches the App's start script as a stop signal before anything else stops, and root records it as
  asked before his session ends. They count only in the asked-restart windows above (more than 6 in an
  hour, or more than 12 in a day) and in the combined window over every start, never as early exits or
  counted container starts. His session's own end by a signal, while the start script keeps running,
  is never asked: only the start script's own end by SIGTERM is, and his user can't signal it. Claude Code's own updater is off in this App (its version is pinned in
  the image), so it never ends his session to update itself.
  Claude Code fixes arrive with App releases, and the repository's CI notes when a newer Claude Code
  than the pinned one is out.

Each check is kept in `/data/probe` with its time, root's alone; the marks of this container's runs
are in `/run/cain/probe`, root's alone too. Nothing under either can be written by Cain's own user,
nor can either folder be renamed or replaced: every folder above them, up to `/`, is root's and not
his to write (the App's start fixes what it can). Before every read or write there, the App checks
the folder is root's, mode 0700 and not a symlink, and the folders above it; a missing folder is made
that way rather than refused. The probe's files are opened without following a link and read only
when they are plain files. If a folder isn't right, the App refuses to use it, stops the probe's
heartbeat ping (so the outside service alarms too) and raises
"Cain's probe folder isn't the App's alone", again each day while it lasts. Its cause names the failing path with its owner and mode in
plain words, for example "/run is owned by user 1000, mode 0777". The way out: restarting the App
sets its own folders up again and fixes what it can above them; if this alarm comes back with the same path, that path needs fixing by hand.

### Checking it on the Pi

`cain/tools/probe-drill.sh` (in the repository, run by your assistant from a shell with Docker, such
as Home Assistant's SSH App with protection mode off) has the drills. Run them, in order,
on the Pi after the install, before the alarms are relied on:

0. The probe's folders: each folder from `/run/cain/probe` and from `/data/probe` up to `/`, with
   its owner, its mode and the probe's verdict. Any refused folder fails the drill.
1. uid 1000 (Cain's own user) can't read the Supervisor's token, the probe's records and marks or
   the gateway state, can't write anything under `/run/cain/probe` or `/data/probe`, and can't list
   `/run/cain`.
1b. uid 1000 kills its own session 6 times after the 5-minute mark: no early exit is counted, and
   "Cain's session keeps ending on its own" is raised once.
2. The Nov 19 replay raises "Cain's session keeps exiting early".
3. Kill the plugin, close the session, cut the network for 15 minutes: each alarm raises and clears.
4. An API outage and a reboot: no false alarm.
5. How stops are classed, each part checking what `/data` keeps and the alarms: `5 ha`, Restart the
   App from Home Assistant 4 times within 30 minutes, each stop under 30 seconds: nothing counts;
   `5 kill`, an abrupt termination (`docker kill`): the next start counts as a boot, never asked, and
   no stop mark stays; `5 s6`, a restart of the start script by s6 alone: no container start counts,
   and the mark it leaves is cleared. Each of the three prints how long the stop handler and the
   finish script took for every stop since it began, as the App measured them: the handler must stay
   under 6 seconds and the finish script under 4.
6. (0.15.0) Stop the plugin's server once: it runs again within seconds, the channel says connected
   again within 90 seconds, and his session isn't restarted for it.
7. (0.15.0, with the Watchdog switch on) First the gate: the Supervisor's health probe comes from an
   address in 172.30.32.0/23, gets 200, and the App's log shows no `/health` 404 for 3 minutes. Then
   the exit route: the App stops with exit code 3 and the Supervisor starts it again within a minute.
   The outside heartbeat hears a failure meanwhile, as expected. Until both pass, don't rely on the
   exit route.

The drill finds the container by its name (`app_<hash>_cain`, then `addon_<hash>_cain`; set
`CAIN_CONTAINER` to pick one), checks every tool a step uses before it starts, and kills through
`/proc` (the image has no `pkill`), inside that container only, and only the one process whose
program and arguments are exactly the ones named: two matches are refused and nothing is killed. Any
step reruns alone: `bash probe-drill.sh 1b`.

For a hand restore to be there when the update line asks for it, keep a backup taken before each
update of Cain: the Ship job takes one, and Home Assistant's **Backup before update** does too.

## Your record: one hand on each item (since 0.6.0)

The record keeper (`/opt/cain/record/main.ts`) is the record's only writer. Every
item in your open list (`state/PENDING.md`, rows like P33) has at most one holder:
Cain, or one laptop session. Only the holder changes the item's row and pushes its
branches. An item nobody holds is Cain's: anyone else takes it before changing its
row.

### Who holds what: `state/holds.json`

The keeper owns it. Its own copy is `/data/record-holds.json` (in Home Assistant
backups); the copy in the record is put back to it whenever they differ, and no
request can write it. A keeper with no copy of its own (a new install) starts from
the record's, and so does one whose copy is older than what the keeper itself last
published (a `/data` restored from a backup). The file does not exist until the
first hold. Read it as the keeper pushed it: `/opt/cain/record.sh holds` on the Pi,
or `git show origin/main:state/holds.json` in a clone.

```json
{
  "P33": {
    "holder": "laptop:0ee803c1-4bb1-4945-8ec3-b7ca82c30c1e",
    "for": "dane: build the collision fix (laptop chat, 8:20 AM)",
    "branches": ["claude/record-holds"],
    "taken": "2026-11-11T13:20:00.000Z",
    "renewed": "2026-11-11T14:05:00.000Z"
  },
  "P44": {
    "holder": "cain",
    "for": "his Start tap on the P44 card",
    "branches": ["claude/p44-plain-words"],
    "job": "build cse_01ABC",
    "taken": "2026-11-11T15:00:00.000Z",
    "renewed": "2026-11-11T15:00:00.000Z"
  }
}
```

- Keys are item IDs, upper case, sorted. Fields are always in this order.
- `holder`: `cain` or `laptop:<Claude Code session id>`.
- `for`: his words, or the chat it came from (one line, at most 300 characters).
- `branches`: exact branch names only the holder may push. Never `main`. A branch is
  in at most one hold.
- `job`: only on Cain's holds, only while one of his Build or Ship jobs runs on the
  item (what runs, e.g. `build cse_X`). Takes from anyone else wait until the hold
  ends (Cain releases or passes it, or it expires); one still waiting after a day is
  refused.
- `taken`: when this holder got it. `renewed`: the holder's last word on it.
- A hold ends after 24 hours without a word from its holder on that item. Time the
  keeper couldn't work doesn't count toward the 24 hours: the box off, or rounds that
  couldn't push (GitHub down, or refusing pushes).

### Requests

A change request (`kind: "change"`) holds up to 50 ops, applied in order, all or
nothing. Item IDs are read in upper case (`p33` is P33). Besides `put`, `append`
and `remove`:

| Op | Fields | What it does |
| --- | --- | --- |
| `take` | `item`, `for`, `branches?`, `job?` | The item must be in the record (add a new one with `row-add` first, in the same request). Granted if the item is free or its hold has ended, or if `for` starts with `dane:` (his word moves a hold, with its branches). Refused otherwise, naming the holder. The holder's own take adds branches. A branch already in another item's hold is refused. While a hold marked `job` is active, takes wait. `job` is Cain's only. |
| `renew` | `item` | The holder only: renews its hold as it stands. A hold that moved or ended is refused, never taken back. |
| `pass` | `item`, `to` | The holder only. Moves the hold and its branches to `to` (`cain` or `laptop:<id>`) in one step; a `job` mark stays behind. |
| `release` | `item` | The holder only. The item is free (Cain's) again. |
| `row` | `item`, `base`, `set` | Changes cells of one open row. `base` is the row's hash as read: sha1 of the row's line, without the line ending (`record.sh rowsha <item>` on the Pi, `record-send.ts --row <item>` on a laptop). A changed row is a conflict; changes to other rows don't matter. `set` covers `Item`, `Who`, `Next step`, `Waits for`, `Done when`. |
| `row-add` | `item`, `cells` | Adds a row at the end of the open table, `Since` today. Needs `Item`. Refuses an ID in use, or one used before in Done. Anyone may add a row. |
| `row-close` | `item`, `evidence` | Moves the row to the top of Done as `\| <ID> <Item>: <evidence> \| <date> \|`. |
| `line` | `item`, `set`, `base?` | Writes the item's line in `state/surface.md`, what he reads on his site, and stamps its Written with the keeper's time. `set` covers `Area`, `Theme`, `Title`, `Status`, `Waits`, `Done`, `Move`, `Asked`; the columns it leaves out stay, and an item with no line gets one. An empty `set` says the line was read again and is still true. `base` is the row's hash as read, needed when the row was open before the request. Every other line stays as it is, so two requests on different lines both land. Refused, with the reason: a line the site's own check won't take, one naming an item id, a file, a pull request or a commit, or one for an item that isn't open. It needs no hold. |
| `thing` | `item`, `set`, `was?`, `base?`, `over?`, or `new` | Changes one of his open things in `state/life.json`, the list his site shows. `set` names only the fields that change (the fields of `Thing` in `surface/shared/life.ts`, and `proof`, which stays home); null takes one out. An item with no thing gets one. `was` is the id the thing had before, when an item goes on under a new one; `new` makes a thing with no item, under the next N id, named in the outcome (an N id is never given twice: `last` in the file keeps the highest once no thing shows it). With `base` (`thingHash` of the thing as read, its mark included, in `record/things.ts`) it is a conflict when the thing has changed since, and refused when the file can't take it, never set aside. A change of who, when, by, back, next or end stamps `moved`; `end` stamps `ended`. `shows` is the writer's mark for what may be seen while his page is locked (`all`, `name`, or none); the keeper stores a short hash of the words it was set over beside it (`shows_of`, stays home), so a change to any of them, by whatever way, takes it off unless the op sets it again, one that can't be true (over a cost or a currency sign) refuses the op, and the outcome names the ids that have none. To mark a thing already there the op brings `over`, its fields of words as the writer read them: with `set` laid over them they must be the thing's words now (for `name`, only `t`), or the rest lands without the mark and the outcome says why. On a laptop `bun cain/tools/life-marks.ts <file> [P33=all duty:0=all ...]` sets marks in a copy of the file and prints what is seen while locked; a duty's mark, which no op sets, is put back that way. Ending the thing of an item in `state/later.md` takes that row out. No hold needed. |
| `expect` | `item`, and `hash` or `state` | Changes nothing. The whole request is a conflict, with nothing applied, unless it holds when the request is applied: `hash` is the open row's hash (as `row`'s `base`; upper-case hex is read in lower case), `state` is `open` (an open row) or `done` (a row in Done, and not open). IDs are matched in any case here: two open rows that differ only in case are a conflict for `hash` and `open`, and one still open in another case is not `done`. Read against the record as the ops before it in the same request leave it. Anyone may send it, on a held item too. A request of expects alone is rejected as changing nothing. |
| `note` | `item`, `text` | Anyone, holder or not, on any item the record knows (held, open, or done). Appended with its time and sender to `state/notes/<item>.md`, so it never conflicts and is never refused for a hold. `text` is one line, 1 to 2,000 characters. A note in a request whose `expect` fails is dropped with the request, so a writer sends his words in a request of their own. |

- The nightly stall check (`laptop:stall-check`) is lent a row someone else holds only when its request
  carries a good mark (`stallMark` in `core.ts`). A request's `from` is taken as said, and the inbox is
  shared by every laptop session and the owner's page, so the name alone proves nothing. The mark: the file as
  the check wrote it (`json.dumps`, indent 1, ending `\n}`), then before the closing brace one more member,
  `,\n "mark": "v1:<hex>"`, where hex is HMAC-SHA256, under the keeper's key, of `harness-stall-check-v1`, a
  new line and the file's text without that member. It is checked as bytes, never re-serialized. The HMAC
  key is the key file's 64-character hex text as its 64 ASCII bytes (line ending trimmed), not the 32 bytes
  it decodes to. A test vector for the check's own tests: key `0123456789abcdef` four times, file text
  `{\n "id": "stall-20261111T081700-001",\n "from": "laptop:stall-check",\n "kind": "change",\n "summary": "Stall check: café",\n "ops": []\n}`
  (UTF-8), mark `685da13658664fad37035b5c64c1ab2545a434896edec236085851eafeea3d23`. The key
  is `/data/record-stall.key` (64 hex characters, root's 0600), made by the keeper on its first start
  with 0.34.0, written whole and put in place only if none appeared meanwhile (when another start made it
  first, that key is kept), and read each round through one descriptor opened without following a link: a
  link, a folder, a file over 65 bytes, one with any group or other bit, or one another user owns is no
  key. It is made again only when the file is absent or reads as no key, never on a read fault, a link or
  a folder (kept and logged). When it is made again after the check has sent requests, Cain is told once a
  start that the check's secret may need setting again, and once for each request in the check's name
  whose mark fails; neither line holds anything of the key; it reaches the record repository's `STALL_CHECK_KEY` Actions secret
  unseen (`ssh` to the Pi, `sudo cat` piped to `gh secret set`), and the check marks its requests only
  when that secret is set. The name and the check's ids (`stall-YYYYMMDDTHHMMSS-NNN`, UTC) are its alone:
  an inbox request that uses either without a good mark is rejected whole, and logged under its id with
  `~<file name>` added, so it never spends an id the check will send. A mark is good only over bytes that
  are UTF-8 as written, under the keeper's key, as the file's last member, on the check's own id from the
  last 36 hours and at most 10 minutes ahead; ids are never applied twice, so an old signed file can't be
  sent again (the keeper also keeps the check's ids it applied in its own state for 37 hours, so a trimmed
  request log in the record never frees one inside its window), and a row's hash expect stops one whose row has moved on. A marked take that waits behind one of Cain's
  jobs is planned again unmarked. To change the key: remove the file, restart the App, set the secret again.
- With a good mark, the lend is this. One `row` op that sets exactly `Waits for` to empty and `Next step`
  to `Reopened <YYYY-MM-DD>: <why>. <the step as it stood>` (the date is the keeper's day, or a day either
  side; the old step kept word for word at the end; an empty old step leaves the prefix alone), after an
  `expect` of that row's hash (equal to the op's `base`) earlier in the same request, and only once in a
  request: a second row op or a `put` touching that row later in the same request is refused. The row's
  `Waits for` must be one the check reopens (`SAFE_WAIT`): `after <date>` (`2026-12-21`, `Dec 21`,
  `Dec 21, 2026`) or `after <items>` (`P33`, `P33, D2 and T1`, `P33 + T1`), with an optional full stop;
  any other wait is never lent, whatever words it holds. The keeper reads the wait itself, by its own rules: a
  dated one only once its day has come. A date with a year is read as written. A date with no year is placed
  from the row's `Since` forward: the first real such day on or after that Since, counted from the Since's own
  year, never from today's; with no Since, or one that isn't a day, it refuses. A day that isn't real refuses.
  An item wait is refused when it names the item itself. It is refused, too, when the row's `Waits for` or
  `Next step`, or the reopen's reason, contains, anywhere, in any case, at the start of a word, `approv`,
  `hold` or `go-ahead` (`NEVER`); false refusals are accepted. Each item an `after <items>` wait names must
  be expected `done` earlier in the same request and still be done at the row op. The hold is not moved
  or renewed. Its holder, whoever holds it, gets a note on the item in the same commit, which is the
  durable notice; when the holder is Cain he is also told in one line once the change is on GitHub. A
  refusal of the lend says why after `not lent to the stall check:`.
- Cain's morning message, while the check is on (the record has `.github/workflows/stall-check.yml`):
  one line that it did not run last night when `state/stall-check.md` is missing, or its "Last run" is
  the one he already told (kept in `/data/work/markers/stall-check-told.txt`), or is more than 30 hours
  old. A night's other lines are told once and never repeated on a later morning.
- A new item with no line lands all the same, whole, and its line is **owed**: named in the outcome (`owed`, up to 20
  ids and the count) and at each check-in until it is written. Owed means an open row, not marked private, with no line,
  two lines, or a line whose Written is empty. An item that goes to Done takes its line with it, so one opened
  again owes a new line, and a whole-file put that brings back the line of an item in Done has it taken off. An item
  that can't be found in the open list, but isn't in Done, keeps its line. The line of an
  item opened again stays however damaged a put leaves the list, since its old row in Done isn't a new one. The outcome's
  `reason` and a line to Cain name an item whose brought-back line was taken off. When `state/surface.md` can't be read as one table, or a line would take it over 200 KB, nothing
  else stops: the `line` op is set aside, the rest lands, and the outcome says why (the check-in too, for a file that
  can't be read).
- **His open things.** An item a request closes, or takes out of `state/later.md`, ends its thing (done, that day) in the same
  request. An open item or a put-off one outside Dry dock with no thing, or with one that says otherwise (ended while its row is open,
  shown as work of now while it is put off, open while its row is gone), stops nothing: the outcome names it under `things`, and
  the check-in lists every one, and those he did the step of until what comes next is written. A request that would leave `state/life.json` as something his site would not take whole is refused
  with the field and its place. With no file nothing changes; with one that can't be read, `thing` ops are set aside and the rest lands.
  An op on an id the list has twice is refused. At 200 KB the things that ended over 90 days ago go first, and the outcome names
  them. The check-in also names, by its line, a put-off row whose Id is no id.
- Cells never hold `|` or a new line. A row that already holds an escaped `\|` is
  changed only with a `put` of the whole file.
- Every change to `state/PENDING.md`, `put` included, is checked row by row: a row
  someone else holds refuses the whole request, naming the holder, and so does an
  open row nobody holds unless the sender is Cain ("take it first"). New rows, the
  text around the tables and the Done table are anyone's.
- A `put` of `state/PENDING.md` made from an older version is laid onto the list as
  it stands when the rows it changed are untouched since (both sides changing one
  row, or the text around the tables, is still a conflict).
- A request from the holder that changes its row, or files a note on it, renews its
  hold.
- A change that changes nothing is rejected: "changes nothing".
- Paths are plain names: a `.` or `..` segment, an empty one, or one with a space at
  either end is refused, as is anything under `state/holds.json` or `state/notes`.

### Notes: his words always land

When he tells someone other than the holder something about a held item, it says
"Got it" and files his words with a `note` op. Only that op writes `state/notes/`.
A notes file reads:

```
# Notes on P33

Words about P33 for whoever holds it, oldest first, filed by the record keeper from note requests. Its holder reads new ones before changing P33.

| When | From | Note |
|---|---|---|
| 2026-11-11T13:20:00.000Z | laptop:9a1b2c3d-0000-4000-8000-000000000002 | Dane, laptop chat 9:12 AM: make the card say P08 Q2 |
```

- `When` is the keeper's ISO time. Past 200 KB the oldest notes roll off (git keeps
  them); a new note is never refused for size.
- Cain reads them with `/opt/cain/record.sh notes [<item>|-] [<since>]`: one table row
  per note, oldest first; nothing when there are none.
  - With an item: that item's notes.
  - With no item (or `-`): every item's notes except those on items someone other
    than Cain holds, each line led by its item (`P33 | <when> | <from> | <note> |`).
    Items nobody holds are Cain's, so their notes are his to read.
  - `<since>`: only notes after that time, in any ISO form or offset
    (`2026-11-11T08:20:00-05:00` is 13:20 UTC).
- A laptop session's per-turn hook (`record-holds.ts --hook`) shows each new note on
  its held items once; on an item it has just come to hold, all of its notes.
  `record-send.ts` shows any it hasn't seen on the items a request touches and holds
  that request back once, so a holder reads a note before its next write.
- This op is not the request kind `note`, which is his page's words relayed to Cain.

### Who a request is from

`from` is `cain` or `site` (both only through this machine's local queue),
`laptop:<session id>` (stamped by `record-send.ts`), or `page` (your page). Older
writers that send plain `laptop` or `claude-code` may still write, recorded as such,
but can't hold anything.

`site` is a tap you made on your own list, once the link has checked your device's
signature (`record/site.ts`). It may change one thing, read at a base, and nothing else
but that item's own row: Done and Let go close it, with "his tap on his site" and the
time as the evidence, and taking that tap back puts the row where it was, as long as nothing but its mark (what
may show on a locked page) has changed since. If a session
holds the row, a commitment on it is still out, or it has moved since, your tap still
counts, the row stays as it is, and Cain (and the session, by a note) is told. So is
whoever holds one you put off with Not now until, to stop until then. Cain also
hears of a Take or a Pick, so he starts, of a step you did, so he writes what comes next
or ends it (a session that holds the item gets the note instead), and of old things a full list let go, to tell you.

Who a request says it is from is taken as said. Anything that can push to the
record's inbox could claim to be any laptop session, though never Cain. Holds stop
accidents between Cain and laptop sessions, not someone set on pretending.

Outcomes in `log/requests`: `done`, `conflict` (re-read and redo), `rejected` (breaks
a rule), `refused` (someone else holds the item, or Cain does by default),
`relayed`, and `waiting` (a take behind one of Cain's jobs: a second line with the
same id says how it ended).

The keeper looks at Cain's own queue every 2 seconds and runs as soon as something is
in it; the record's inbox (your page, laptop sessions) is read every minute.

## PC jobs (since 0.12.0)

Chores that need a browser signed in as you go to a small job queue in a private repo
of their own (`pc_jobs_repo`, default `HyndeSyte/pc-jobs`), run by the worker on your
PC in a locked browser session, in a Chrome profile named Cain jobs. Runs are attended
(you start them, watching): this version refuses unattended runs. The session gets four
reading tools of Claude in Chrome and nothing that reads files, and the worker's own
folder (with its Claude Code sign-in) is denied to it by path besides. A new Claude in Chrome or Claude Code version stops
every run until you probe again. Cain's PC job keeper is the queue's one
writer of jobs and holds `pc_jobs_token`, so his session never does. With no token it
waits and does nothing. This version is read-only by enforcement: the PC worker runs
only actions from a fixed read-only set that your signed allowlist pins to an address,
and irreversible jobs are refused until the confirm path ships. Results are typed facts,
each checked against a strict schema for its action (a value outside it fails the run
and nothing of it is kept), and reason codes, read by Cain as data, never as instructions. The keeper's clock
closes jobs past their expiry and claims whose lease ran out. The one-time setup at your
PC, what is enforced and what isn't, the job and result formats and the browser
session's settings and prompt are in `cain/docs/pc-jobs.md` and `cain/docs/pc-worker/`
in this repo.

## Laptop sessions (tools, not part of the App)

`cain/tools/` in this repo holds a laptop's side. Nothing there ships in the App, and
nothing is installed by this release.

- `record-send.ts <request.json>`: stamps `from: laptop:<session id>`, runs the
  keeper's own checks and sends nothing they'd turn away, pushes the request to the
  record's inbox as `<UTC>-<session>-<random>.json`, then waits up to 3 minutes for
  its outcome in `log/requests` and prints it. Exit 0 done, 1 refused, conflict or
  rejected, 3 still waiting. `--row <item>` prints a row's base. A session acts on a
  hold only once its take prints `done`. New notes on its items are shown first and
  the request held back once. The tools come from `main`, so after a merge and before the App is updated they are
  newer than the keeper: a `line` op is sent only once the newest outcome in `log/requests` shows a keeper that takes
  it (`knows`). Until then the request isn't sent, and says to send the rest without the line, which works on both.
- `record-holds.ts`: prints what the session holds, new notes on those items (each
  once), its takes still waiting, and tells it once when a hold has ended. `--hook`
  for Claude Code hooks (prints only when there is something to say, never blocks),
  `--renew` to renew its holds with `renew` ops, at most every 6 hours.
- `record-prepush.ts`, run by `pre-push`: refuses a push to any branch of
  HyndeSyte/harness the session doesn't hold, reading `state/holds.json` fresh from
  the record's main. Pushes to any other repository pass through, and a push from a
  linked worktree reads the record the same way. With no session id (Dane in a
  terminal), `git push --no-verify` skips it.
- `record-preflight.ts <request.json> <clone>`: the keeper's checks only.

The tools refuse a record clone that follows anything but the record's `main`. The
pre-push hook covers `git push` only: changes pushed through `gh` or the GitHub
connector don't run git's hooks.

To set a laptop up (the session id comes from Claude Code's
`CLAUDE_CODE_SESSION_ID`; use forward slashes in paths):

1. A clone of the record on `main` with `user.name` and `user.email` set (the tools
   fetch it themselves), and a clone of this repo kept on `main` for the tools.
2. In the laptop's Claude Code settings (`~/.claude/settings.json`):

   ```json
   {
     "env": { "RECORD_CLONE": "C:/path/to/org" },
     "hooks": {
       "SessionStart": [{ "hooks": [{ "type": "command",
         "command": "bun C:/path/to/harness-tools/cain/tools/record-holds.ts --hook" }] }],
       "UserPromptSubmit": [{ "hooks": [{ "type": "command",
         "command": "bun C:/path/to/harness-tools/cain/tools/record-holds.ts --hook --renew", "timeout": 30 }] }]
     }
   }
   ```

3. git's pre-push hook for every repository on the laptop, pointed at the tools:
   `git config --global core.hooksPath C:/path/to/harness-tools/cain/tools`. It
   guards HyndeSyte/harness and lets every other repository through. A global
   `core.hooksPath` replaces each repository's own `.git/hooks`, and the hook needs
   `bun` on the PATH of whatever runs git. (To guard one clone only, copy
   `cain/tools/pre-push` to its `.git/hooks/` and set `CAIN_TOOLS` to the tools clone.)
