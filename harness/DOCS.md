# Harness

A small deterministic controller behind Cain, your assistant on Discord. You ask Cain;
calendar requests come here, and Claude (and, later, GPT) work through it. Its messages
and buttons reach you as cards Cain shows. The models never hold a credential and
can't change anything themselves. At this stage the harness has **one effect**, off
until you turn it on: adding an event to the iCloud Family calendar.

## Set up (about 20 minutes, once)

1. **Install** this add-on and start it. Leave *auto-update* off: an update to this
   add-on is a change you should see first.
2. **Open the Harness panel** (sidebar, or *Open web UI* here). The first Home
   Assistant user to save settings becomes the only one who can change them.
3. **Paste the keys**, each into its own box, then *Save*:
   - the Discord bot token (Cain's bot, the same one Cain's add-on uses);
   - an Anthropic API key, with prepaid credit and auto-reload off;
   - an OpenAI API key, with prepaid credit;
   - optional: your calendars' **secret iCal addresses**. In Google Calendar on a
     computer: Settings, pick the calendar under *Settings for my calendars*,
     *Integrate calendar*, copy *Secret address in iCal format*. Paste several into
     the same box with a space between them (up to six).

   Keys are stored only in this add-on's private storage (`/data`), never in add-on
   options, and are never shown again.
4. The harness acts only for the Discord account that owns the bot, and only on that
   account's own messages in its DM with the bot.

## What it does now

- Answers and drafts when you write. Every job ends in a receipt in its ledger. Its id
  is in the log, never on your messages.
- Keeps corrections as typed rules ("keep drafts short"). A rule does nothing until you tap
  *Keep rule* on a card showing its exact text; it then has an *Undo* button. `/rule` lists
  them, including any still waiting.
- Sends a short digest every morning (from the configured start date): *Clear*,
  *Decision needed*, or *Attention needed*, with what failed and since when, then
  today's calendar. If a calendar couldn't be read, the digest says so; it never
  shows an unread day as empty. Overlapping events are marked.
- Before the start date the digest is still written every morning, just not sent.
  The last one is shown on this add-on's page, so you can check it against your
  calendar.
- Runs a daily canary through Claude and GPT and reports if either fails.

### What waits on your tap (0.27.0)

Each calendar change waiting on you is one line in the digest, in the order it always had: the
change (add, move or remove), the event as your calendar has it (the card's own read of it, or
the title you asked for when it hadn't read one), its day and time, the calendar (Gmail or
Family), when you asked, and why it waits, then its age:

    Move "PT - Example Clinic" on Gmail, Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM, asked 7:12 AM Wed: card up, waiting for your tap (waiting 2d)

Why it waits is one of, taken in this order over every card the request has had: *card up* (a
card with buttons is there), *card on its way* (a card not posted yet, or one being
sent again), *held until the post-install check*, *card expired, nothing changed*, or *no card,
nothing changed*. A fresh card wins over an older one that ran out. The change named is always the
one on the card the line speaks of; a request with two different changes still waiting has a
line for each, each with its own card and reason, and a change still waiting whose request also has
an older card that ran out gets its own line beside that card's. A card on its way for a change
that is no longer open, or an older card that ran out, has its own line under its own change, never
under a change still waiting. A move or removal names the event the card's read found for that very
change (joined by the change, never by order); when that isn't clear it says the change as asked. A
request whose records can't be read is one "can't tell" line. No job number, card id or machine
time. A title that hits the work filter shows as "(work item, title not kept)". Cain never sees a
title at all: the copy of the digest he folds into his morning message has the listing's words, and
only the digest that comes to you straight from Harness (posted on its own) and the App's page keep
titles. When no title-free copy was kept, Cain gets no digest that morning and the one with titles
is posted to you on its own.

Nothing expires them by itself: one whose card expired, or that never got a card, is listed every
morning as "nothing changed" until Cain clears it on purpose.

Cain reaches the same list through `keeper.sh` (the handover service's `/waiting` route, keyed
like `/digest`):

- `/opt/cain/keeper.sh waiting` lists every request waiting on your tap as JSON: its id, the
  change (add, move or remove), its day and time, the calendar (Gmail or Family), why it waits, its
  card's Discord message id (when a card was posted), when you asked (in words and as a time for
  Cain), a line of those same words, and its revision (12 hex digits, a hash of what its status was
  read from: its proposals and their states, each approval's state, expiry and card message, each
  card send's state, and any hold, all read with the listing at once). No event title, not even a
  screened one.
- `/opt/cain/keeper.sh waiting expire <id> <revision>` marks that whole request expired, with a
  receipt naming Cain: the route takes only an explicit expire action with exactly one request id
  and the revision the listing showed, and is refused if the request changed since. Only one whose
  card expired or never went out: it is refused for a card up with buttons, a card on its way,
  one held until the post-install check, and one Harness can't tell, and while Harness's clock
  can't be trusted (behind the newest time its records hold, or not set). Its age comes from
  Harness's own run time (summed from the monotonic clock, never the wall clock), kept when the
  request's newest change was made and each time a card of it was made, queued or posted: one that
  had a card is refused until Harness has run longer than that card's lifetime since, one with no
  card until it has run an hour since its newest change, and one with no such record (from before
  0.27.0) until it has run that long from the first refusal. So no forward jump of the clock, of
  any size, and no card still waiting for its message, can clear a live card. It is also refused
  when another request has an approval on the same card message, or a card send of it also carries
  another request's buttons. It lists one line per change but
  clears the whole request, and its receipt says so and names every change it expired (change,
  calendar, day and time, no title). Clearing uses up the buttons
  of every card the request had (a posted one has its buttons taken off), drops any send of its
  cards not finished, and marks it expired, all at once. No calendar write.

Apart from adding an event to the Family calendar (below), it can't send email, book,
buy, delete or schedule anything. Effects arrive one at a time in later stages, each
with a card you approve by tapping.

## Stop

Every card with buttons, and the digest, carries a red **Stop** button: start nothing new
until you tap **Turn back on**, which takes its place while stopped. What you ask while
stopped isn't acted on, and comes back after **Turn back on** as one card each, with **Do it
now** and **Drop it**, and so does an *Undo* you tap while stopped. **Drop it** is final, and
**Do it now** on an *Undo* holds even if Harness restarts at that moment. What
it's doing, spend this month and canary results are on the Harness page.

## If Cain stops

This App and Cain's check each other every minute. If Cain hasn't answered for
5 minutes, or says its Discord connection has been down that long, you get one Discord
message from here (Cain is the usual path, and it's the one that's down), and one more
from here when it's back. Until then Stop and the buttons
don't work; calendar work goes on and cards wait. If Cain is still down after 30 minutes,
one more line says how to restart it (Settings > Apps > Cain > Restart), once per outage.
Restarts and updates are shorter than 5 minutes and say nothing. The Discord section of the Harness page shows whether the
Discord link is connected, when it last heard from Discord, and this watch.

## When something it works from stops

Your mail, the Family calendar, your Gmail calendar through Google and your calendar addresses are
each watched, and the sorting of Family events too while it decides your blocks (`meaning_live`).
Something is down from the time it fails until the next time it works.

- **What only you can fix**: Gmail's app password, Family's app-specific password or the Google
  service account key turned down, Gmail wanting you to sign in on the web, or your Gmail calendar
  no longer shared with Harness. One message as soon as a second try confirms it, saying what
  stopped, since when, what it costs you, and the steps from your phone. They end on the Harness
  page (Settings > Apps > Harness > Open Web UI, under "Replace a key") and confirming it on the
  card that follows, within 15 minutes. If a new key is turned down too, you hear again.
- **Anything else**: Gmail, iCloud or Google not answering, Claude turning Harness's requests down,
  or the Pi's clock being off. One message once it has kept failing for six hours, sent on the
  quarter hour with everything else that's down then, so a home internet outage is one message.
  A message that hasn't gone out yet only says what's still down, and is dropped if everything in
  it works again.
- Each comes once per outage, with no buttons. None are sent while Harness is stopped.
- **The morning digest** names each one that's down once it has failed twice or for an hour, or
  you were told, and says in one line which came back since the last digest. There's no separate
  "it's back" message.
- **The log:** a failed email read or look-up is a warning naming only its reason (refused, web,
  unreachable, error, unexpected, engine or limit), when the reason changes or once an hour.

## Calendar

The harness reads each calendar through its secret iCal address, every 30 minutes
and again just before the digest. That address can only read; nothing here can
change your Google calendars. Treat it like a password: if it leaks, use *Reset* next to it
in Google Calendar and paste the new one here.

If an event uses a repeat pattern the harness doesn't understand, the digest says
how many it couldn't read instead of leaving them out.

## Family calendar (from Home Assistant)

An iCloud Family Sharing calendar has no secret address, but Home Assistant can
read it (CalDAV integration). Home Assistant pushes a small copy here: title, start
and end of each event from midnight today to the end of tomorrow: every hour, once
shortly before the morning digest, and at start. (Home Assistant itself re-reads an
iCloud calendar only about every 15 minutes, so pushing more often gains nothing.) Nothing else about the event leaves Home Assistant. The harness only
lists it. Until a push has arrived, and whenever the last one is older than two
hours, the digest says so instead of calling the day Clear.

The key is made inside Home Assistant and never shown to anyone: add a line
`harness_family_key: "<64 random hex characters>"` to `secrets.yaml` (for example
from the Terminal app: `openssl rand -hex 32`). The harness takes the first key
that arrives while it is accepting one: for 30 minutes after the add-on starts
without a key, or 30 minutes after *Accept a key from Home Assistant* on the add-on
page. After that, a push with any other key is refused and counted in the next
digest. *Reset* forgets the key.

A package file, for example `packages/harness_family.yaml` (replace
`0fcc2575-harness` with your add-on's hostname, shown on its Info page):

```yaml
rest_command:
  harness_family:
    url: http://0fcc2575-harness:8100/family
    method: post
    content_type: application/json
    headers:
      X-Harness-Key: !secret harness_family_key
    # The automation hands over JSON text; if Home Assistant ever turns it back
    # into a mapping on the way, encode it again.
    payload: "{{ payload if payload is string else payload | to_json }}"
    timeout: 10
```

Home Assistant needs one restart to load `rest_command` the first time. Then an
automation (Settings > Automations, or YAML):

```yaml
alias: Harness – push Family calendar
mode: single
triggers:
  - trigger: time_pattern
    minutes: "5"
  - trigger: time
    at: "06:50:00"        # just before the 07:00 digest
  - trigger: homeassistant
    event: start
actions:
  - action: calendar.get_events
    target:
      entity_id: calendar.family
    data:
      start_date_time: "{{ today_at() }}"
      end_date_time: "{{ today_at() + timedelta(days=2) }}"
    response_variable: cal
    continue_on_error: true
  - action: rest_command.harness_family
    continue_on_error: true
    data:
      payload: >-
        {%- set ok = cal is defined and cal is mapping and 'calendar.family' in cal -%}
        {%- set ns = namespace(ev=[]) -%}
        {%- if ok -%}{%- for e in cal['calendar.family'].events -%}
        {%- set ns.ev = ns.ev + [{'summary': e.summary, 'start': e.start, 'end': e.end}] -%}
        {%- endfor -%}{%- endif -%}
        {{ {'v': 1, 'entity': 'calendar.family', 'state': states('calendar.family'),
            'ok': ok, 'generated_at': now().isoformat(),
            'window_start': today_at().isoformat(),
            'window_end': (today_at() + timedelta(days=2)).isoformat(),
            'events': ns.ev} | to_json }}
```

To stop it, turn the automation off; the digest will then say Family isn't updated.

## Adding to the Family calendar

**The app can write to this one calendar.** It can add one event at a time to iCloud
Family and undo that add. It can't edit or delete anything else, and it can't touch
any other calendar. It is off until you turn it on.

Set up, on the add-on page:

1. Make an app-specific password for your Apple ID (account.apple.com, *Sign-In and
   Security*, *App-Specific Passwords*). It looks like `abcd-efgh-ijkl-mnop`.
2. Enter the Apple ID, that password and the calendar address, the URL of the Family
   collection, which must be `https://p<digits>-caldav.icloud.com/.../`. They are kept
   like the other keys and never shown again. Once there is an owner, enter one at a
   time and approve each on its card.

Then send something like "add dentist Tuesday 3pm":

- **While it's off,** it says so and adds nothing, with a *Turn on* button if the three
  settings are entered. Your tap is the only thing that turns it on. Send the event again.
- **Once it's on,** a card shows the exact event in your local time, with the weekday and
  date. *Approve* creates one event, with no invitees or repeat. It alerts family phones
  that have notifications on for the Family calendar. The offer ends after 12 hours, and an event whose start has already passed is refused.
- **Checks on every proposal.** An event over 24 hours or over a year ahead is refused, and
  so is a title or location with a recognized link or an invisible character, because the
  card must show exactly what is written. The reply says which. A link is a scheme, an IP
  address, `www.`, a mailbox, a host with a path, port or query, or a bare word.word with a
  suffix on a list of real web suffixes, so a name ending in one (`Dr.Me`) is refused too.
  Say it with a space. The list can't catch every address, so any other word.word
  (`Dr.Smith`) gets a warning on the card and never skips the tap. A time written with a UTC
  offset your zone doesn't have at that moment, or the same title and start as another add,
  also puts a warning on the card. Read it before you approve.
- **The receipt** comes once a read of the event finds it there, with an *Undo* button, good for
  7 days. If it reads differently there than what was written (title, start, end and place), the
  receipt says so. Another event at its address isn't called added, and has no Undo; a read with
  no event in it says nothing, and is read again. If a read a
  minute or more after the write doesn't find it, it's written once more at the same address, and
  if it's still not there you're told so plainly. Undo deletes only that event, once. If someone
  changed the event since, Undo refuses and leaves it.

If iCloud's answer is lost, it has a server error, or Harness restarts mid-write, Harness reads
the event a minute after the write was sent instead of asking you to look. If it's there, you get
the receipt. If it isn't, it's written once more (never twice: the event has a fixed address), and
if that doesn't go through either, you're told so plainly. A read that can't tell is tried again
each minute for the first hour, every 15 minutes for the rest of the day, then hourly. After an
hour, one line says it isn't confirmed yet, and you hear once more when it's known; once the event
is over or a week has passed, one line says it couldn't be confirmed, with *Undo* when iCloud
answered the write with a version, and the reads stop. An undo cut short the same way is read too:
gone is undone, and still there is deleted once more, at most, counted only when that delete goes
out; a read that can't get through is tried again on the same schedule. One iCloud turns down is
said plainly, with *Undo*; when it turns down that second try, a read comes first, so you hear
undone, or still there with *Undo*. Any read that finds it changed since leaves it, and says so.
A failed write,
a rejected password or a calendar whose name isn't Family is said in the thread, and stays
in `/status` and the digest until a write succeeds. `/stop` blocks adds and undos, and an add's
reads wait until you turn it back on. If adds are off when you ask for one, tapping *Turn on*
brings that event's card back by itself.

**Checking each add.** The app counts events added and days since the first. At 10 adds
and 14 days, whichever is later, with no undo and no failed or unknown write, it reads the
calendar and sends one card with the record: approved, declined, expired, cancelled, refused,
undone, failed and unknown, how many were shown with a warning, and how many of those events
are no longer on the calendar. It says that adds alert family phones with notifications on
for this calendar, and that without the tap an alert can arrive with nothing approved
first, and it asks whether any adds were wrong. If it can't complete that read, it says so and offers nothing until it can. An undo,
a failed write, or a change of policy or model restarts the count; declines and missing
events don't.

The card lasts 3 days. If you ignore it, it asks again at most once a week. When you tap
it, the app reads the record again first. If anything changed, or the read can't complete,
nothing changes: you get a fresh card, or a message saying why. While `/stop` is on, a tap
changes nothing, reads nothing, and the same card works after `/resume`. `/checkadds` closes
an open card the same way *keep checking* does, and the count starts over.

It won't offer this while any standing rule is still waiting for your tap, and says so.

If you tap the button to stop checking, and the switch for changes without a card is on (it's off
after every install until you tap *Turn on* on the smoke test's card; see "When Cain hands a
request over"), adds go straight in without the Approve tap, up to 5 a day. With that switch off,
each add is a normal card, even after this tap, and the switch is checked again at the moment of
the write. Anything with a warning still gets a card, and so does any add at a start time
another add already has, or from a message that looks pasted (a quoted line, an email's header
lines, a forward, a link), any message in the 30 minutes after one, or a message sent as a reply.
A long or several-line message is no sign of a paste: you dictate. You still get the receipt and the Undo,
`/stop` still works, and `/status` and every digest say adds are skipping the tap. Nothing
else changes.

**Going back.** `/checkadds` brings the tap back at once. It also comes back by itself, and
the thread says why, after an undo, a failed or unknown write, an add iCloud gave no version
tag for (so no Undo), a change to the calendar address, Apple ID or password, a change of
policy or model, or a stored rule that never had your tap. An add already queued when the tap comes back isn't written:
it comes back as its own card for your tap. Going without it again takes a fresh full count. *Reset* on the add-on page ends all of this, along with the keys and
the owner.

**Alerts.** Tested on a real phone: an add alerts family phones that have notifications on
for the Family calendar. The app can't turn that off. Each phone's own Calendar settings can.

## Changing your calendar when you ask

Since 0.29.0, with Cain in front: Cain builds each change from your words and hands it over, and it
is done with no card and no button; Cain tells you "Done" with what changed, and "undo that" puts it
back. A card comes only for a choice that is yours alone (an event like it already in that slot, or a
change that reaches past the day you named when your message didn't say "every week", "from now on"
or the like), one per message, and your tap acts at once. Mail that would change your plan is one card
with Apply and Leave it, except an invitation update from the event's own organizer, which is applied
and told in a line, and dates from the kids' school or a teacher, which go on Family (Dates from your mail).
What follows describes the checks every change still goes through.


With the `calendar_changes` option on, a change you ask for (move, take off, add, end) is done
straight away when it's clear, with one receipt and an *Undo* button: "Moved PT to 11:30 to
12:30 today (Gmail and Family)", "Took off today's 8:00 drop-off". No Approve tap.

- **Clear** means every event you name is found as exactly one event on that day, and every
  time is plain. Your words match a title either way round: "PT" finds "PT - Clinic", and
  "physical therapy" finds "PT". A time you give ("the 8:00 drop-off") says which one.
- **Unclear** is asked once, by name, and nothing changes until you answer: "More than one event
  today fits PT: PT - Clinic at 12:00, PT follow-up at 4:00. Which one?" One word that fits two
  different events is always asked; a name of two words or more takes the event with exactly
  that name. Part of a name is asked when something within a week fits it better, or repeats
  under it, and a match only on the calendar you didn't name is asked too.
- **Copies follow.** Moving or taking off a Gmail event moves or takes off the Family copy this
  add-on keeps of it, in the same change, and Undo puts both back.
- **Its own blocks are found where they are.** A school drop-off or pickup, a drive or a
  "Busy (...)" block is on your Gmail calendar, whichever calendar you name.
- **Every part, or what failed.** When one part can't be done, the others still are, and the
  receipt names the part that wasn't, and why. "Done" only once the calendar reads back the change.
- **Never "check the calendar".** When a write's answer is lost or its read back fails, Harness
  reads every event the change touched a minute after the write was sent. Landed is the usual
  receipt. Nothing landed is written once more, only over the very version it was written over;
  an event changed on the calendar in the meantime, even back to how it was, is left as it is,
  and the receipt says so. One that landed and that you changed before that read (a note or an
  alert you added or took away, or travel time, included) is done, but Undo leaves it as you left
  it, and so does Undo of a Gmail add you've added a note, a guest or an attachment to. Lines iCloud
  adds of its own, like a default alert it puts on, aren't anyone's change. Half of an event and its
  copy landed is finished, or put back. Reads
  that can't tell come each minute for the first hour, every 15 minutes for the rest of the day,
  then hourly; after an hour one line says it isn't confirmed yet, and the receipt follows once
  it's known, or says it couldn't be confirmed once the event is over or a week has passed. An
  undo cut short by a restart finishes by itself.
- **A tap only when the words may not be yours, or the change is a big one**: a message that
  looks pasted (a quoted line, an email's header lines, a forward, a link, a phone number, words
  written to you), a reply to one, an edited or forwarded message, a note from Cain; a new length
  you didn't give, three or more events off at once, or ending a series. The card says what will
  happen, in plain words; your tap's reply says it again. Until the smoke test after an install has
  passed and you've tapped *Turn on* on its card (below), every change comes on a card.
- **One card per change, and one card per ask.** When a message with two or more different changes
  needs your tap, each change comes on its own card, so you can take one and not the other, even one
  that would be clear on its own. Two clear changes in your own fresh message still land together in
  one receipt. The same change to several dates (a whole repeating series, "every Friday", a list of
  dates) is one change: one card listing every date compactly ("Fri Dec 4, 11, 18; Jan 8, 15"), where
  *Approve* applies to each date, any that fail are listed, and *Decline* does none; one "Approved.
  Doing it now" reply, and one receipt with one *Undo* for the whole set, plus a line naming the dates
  that didn't go, one for each reason (0.24.7). Dates are one set only when the event, calendar, title,
  place, local clock times and length are all the same (so a set can cross a change of clocks). A
  date that's already moved or edited on its own, or cancelled, is its own line saying it's *not
  changed*, and nothing is written there: a cancelled day stays cancelled, and an edited one stays as
  it is. A local time that a change of clocks skips or repeats (2:30 AM the night the clocks go
  forward, 1:30 AM the night they go back) is refused for that date on a line naming it, never
  guessed. When the dates are days of a repeating series, the card says what happens to the rest of
  it ("The series continues at its old time after Jan 29", the days it keeps between them, or that
  the listed dates are all that's left); only the listed days are written. Every field the write
  changes is on the card: the new time, the new dates of a move to another day, the length when it
  changes, and an add's title and place. A warning that holds for only some dates names them on a
  line of its own. *Undo* puts back each write that went through, to what it was before, including
  half of a date (Gmail but not its Family copy), and says each date's outcome: put back, left as you
  made it because you changed it since, or not put back and why (a date that didn't go back is never
  called done, and *Undo* is offered again for it). A message can change at most 12 dates, each date
  counted, so 13 are refused whole with a note to split them. The one exception is below.
- **Taking off school runs by a rule (0.25.0).** "Take off all the school runs after Friday, keep the
  Friday pickups" is one change on one card, however many dates it covers. It takes off only
  Harness's own school-run blocks on your Gmail calendar (drop-off and pickup, sure or maybe) on the
  days after the date you name (up to a last day, if you give one), and keeps the ones you said to
  keep: every drop-off, every pickup, or those of named weekdays ("Friday pickups"). The card says
  how many go, after which day, what stays and how many of those, then every date by what goes that
  day ("Drop-off and pickup: Dec 7, 8, 9; Jan 4. Drop-off only: Dec 11, 18"). When there are too many
  dates for one line, the card gives the count and the first and last date, and every block is
  listed in a message posted just above the card (over several when needed, each saying which part
  it is). One *Approve* takes them all off. Each block is its own removal, read back like any other:
  the receipt says *Done* only for those the calendar shows gone, names any that are *Not confirmed*,
  and one *Undo* puts back what went. A block taken off this way stays off: the school-run sync won't
  write it again. Only the blocks the card listed are taken off: one written after the card stays.
  It always comes on a card for your tap, never straight through. Events Harness didn't make, and
  removals by naming dates, keep the 12-date limit.
- **Short cards.** Every change card is the change in one line ("Move Computer Lab elective to 1:15
  to 3:00, Fri Dec 4, 11, 18, Gmail"), a line of its own for each warning that holds for only some
  dates (naming those dates), and at most one more warning line, the most important of those every
  date shares; any others are only counted in a short "also". A card quotes your message whole on a
  line of its own, never shortened, and with any @everyone, @here or mention made inert. How long your
  message is never changes how its dates are grouped. When the card can't hold your whole message
  within Discord's limit for one message (2000 characters), your whole message comes first as a
  message of its own (over several messages, never cut, when it is itself over the limit), and the
  card with Approve comes as a reply to it, saying your message is just above and still showing every
  date and change. The card never goes out before your message does, and never without it: it goes
  only once every part of your message is known to be posted (Discord gave it a message id). A part
  whose outcome Cain's link can't confirm is never counted as posted; it is posted again, and so is
  every part after it, in order, so your message always reads top to bottom and the card replies to
  its true last part. Each part of a message split over several says where it is ("part 2 of 4"),
  and a part posted again says "(sent again)" right after that, so you may see a part twice but never
  miss one. Every part keeps room for those words and the Delayed line, so a part sent again is never
  too long for Discord. One message gets at most 3 rounds of posting again, a little later each time;
  a round is a part posted again together with the parts after it, counted once however many parts
  it holds. After 3 rounds it counts as refused; when some parts are already posted, the plain line
  below says your message above is incomplete and no approval card will follow. If your message or
  its card can never go out, you get one plain line instead, with no buttons: the change you asked
  for couldn't be shown with your words, so nothing was changed, naming the change; it's kept,
  unapproved, for Cain to bring back (Harness's /health and status page count these as `unshown`).
  That line is sent once, even across a restart. Just before it goes, Harness checks the request
  wasn't approved, replaced or declined, and marks the line as on its way in the same step, so
  nothing slips in between; if you acted on it or it was replaced, no line goes. A request that only
  ran out still gets its line, saying it ran out before it could be shown with your words, so
  nothing was changed, naming the change the same way; running out never makes it silent, and it is
  the only message about it (no "That offer expired" for a card you never saw). Only a line never yet
  tried is worded as ran out: a line Harness already tried keeps its words and its key, so if its
  outcome wasn't heard it is settled first under that key, and a line Discord already posted is never
  posted twice. A line marked as on its way that never hears back (Harness stopped right then) is
  taken back at the next start, or after 5 minutes, and sent again under the same key, so it still
  comes once; until it does, it counts as `owner_unreachable`. Each try carries its own token: a
  send to Cain's link gives up within a minute, well inside those 5 minutes, and an answer that comes
  back from a try already taken back is ignored, except that a late "posted" still counts as
  delivered. If that line itself can't reach you (refused, or still unsent after 7
  days), /health and the status page show `owner_unreachable` with how many, apart from `unshown`,
  so Cain knows you weren't told. Such a line is kept, not lost: as soon as a message to you goes
  through again, or you next write, the lines you're owed come, oldest first, each once.
  `owner_unreachable` counts each line once, from when it is known not to have reached you (refused,
  aged out, or on its way past its 5 minutes) until it is delivered, whatever retries it goes through. A restart
  part way through never drops the card: it goes as a reply to the last part of your message. Every
  card that waits more than 10 minutes starts with "Delayed: written" and when, a card under your
  message included; each card is measured with room kept for that line, so it always fits. A card
  for several dates is bound to every one of them: if any of them changed on the calendar since the
  card, Approve writes nothing at all and a fresh card follows. A card that's still over the limit and holds
  several different changes comes as one card per change, a set of dates staying one change on one
  card; a single change still too long is refused in one line. A receipt for what went through is one
  line. The full detail (which events, by id) is still kept and still binds what's written.
- **Done means the calendar says so.** After every change (an add, a move, which is how a time is
  edited, a removal, a series added or ended, and the Undo of each), the days it touched are read
  again, the way you'd see them. It's called done, with its receipt, only when that read shows it
  as asked: an add there on its calendar with its title and time, a move at its new time and not
  its old one, a removed event gone, an ended series with no day of it from then on. If the
  calendar shows anything else, the receipt says "Not confirmed" and what the calendar actually
  shows ("still shows it at the old time", "shows it at neither the old time nor the new one",
  "doesn't list it on that day"), the record keeps it as unverified, never as done, and it's never
  written again on its own; whatever did go through keeps its *Undo*. A move that went through on
  Gmail but not on the Family copy says exactly that, with *Undo*. A read that disagrees is read
  once more a few seconds later, asking past any cache, and both reads go in the log. Undo is read
  back the same way, event by event, and says so if the calendar doesn't show it back as it was.
- **Not seen isn't the same as not done.** A change the read back doesn't show is read again by
  itself about 30 seconds and 2 minutes later, then once more after a longer window (10 minutes, or
  longer when the smoke test saw the calendar's listing lag: five times the lag it saw, up to 25
  minutes). If a read shows it as asked, a follow-up says "Confirmed". If the read at 2 minutes still
  doesn't, a follow-up says "Not seen yet", and when it will be read for again. The last read asks
  for the event by its own id where the calendar can (an add's fixed id, a moved or removed event's
  id), not a day's list. Only if that doesn't show it either does a follow-up say "Not found", and
  even then its event ids are kept and read every 30 minutes for a week: if it shows up after all,
  you get "Done after all" with *Undo*. All of this is kept in the record, so a restart carries on
  where it was. None of it writes anything. Asking for the same add again later first looks for that
  change's own event (by its id) and the slot, so it finds the first write if it did land, and adds
  nothing.
- **Writes can't hang, or land twice.** Each write to Google or iCloud has one total deadline of 45
  seconds, kept by the write itself: connecting, the request, every request it makes (a sign-in,
  the calendar's name check, the write) and the whole answer, with no retries; a watchdog shuts its
  connection at the deadline, so a server that answers a byte at a time can't keep it going.
  Harness waits 30 seconds for it; one with no answer by then is abandoned and treated as a write
  whose answer was lost, so it's settled by reading, never sent again blind, and its own thread
  ends by the deadline. If three abandoned writes are still running at once, new writes wait: the
  change comes on a card saying writes are paused, and your tap writes it once they've finished.
  Each write carries a token recorded before it goes out. A change being written counts as in
  progress for 2 minutes, and never less than 45 seconds after its last write went out; after that
  it's offered again on a card only once two reads a few seconds apart both answer and both find it
  not done (a read that can't tell leaves it in progress). A change offered again that way is read
  for again too, like one not confirmed (30 seconds, 2 minutes, the longer window by id, then every
  30 minutes for a week): if it shows up, "Done after all" with *Undo*, and the newer card comes
  off. An add offered again keeps the event id of its first offer, so it can
  never become a second event, and the calendar is searched by that id first. If the first write
  answers after all, its token is no longer current: it's recorded as done ("Done after all"), with
  *Undo*, and the card that offered it again comes off; if you'd already tapped that card, it found
  the first write there and added nothing. A move or removal offered again carries the version the
  first card was bound to (sixth round), so whichever of the two writes reaches the calendar second
  is refused by it: one event, one Done. If the first write lands just before your tap, the card
  comes off; if its answer was lost, your tap finds it already done, reads that first write back,
  and says "Done after all" with its *Undo*. If writes were paused, each change on a paused card comes
  back on a fresh card saying writes have resumed as soon as fewer than three are still running
  (only writes still running count, so the number drops as each ends at its deadline; after a
  restart none are), and the paused card comes off.
- **Late receipts say whose request it was.** "Done after all" quotes your request, says the day and
  time you asked and how it was approved (your tap on its card, or with no card from your own fresh
  message), and says how old the request is when it's more than a day. If you'd declined the card
  that offered it again, it's titled "Applied despite your Decline". A plain add that still reads
  exactly as it was written is then taken off again by itself, guarded by the version just read, and
  that same receipt says how it went: off your calendar (a read by its id shows it gone); turned
  down, so it's still there, with *Undo* first for 30 days; or not known yet, still being read, with
  the outcome to follow. Anything else (a move, a removal,
  or an add changed since it was written) comes with *Undo* first, and that *Undo* lasts 30 days
  instead of the usual week. *Undo* of a late one is sent with the event's version as it is now; if
  the event was changed since, it's left as it is and the message says how it reads now. A late
  landing of any card in one change's family (its first card, a card offered again, or the fresh
  card after a refusal) takes every open card of that family off, so there's one Done.
- **A move or removal is never sent over a change since its card.** The card keeps each event's
  version as its read found it (Google's etag, or the iCloud resource's), byte for byte, quotes and a
  weak marker included, and what it showed of the event: title, start, end, all day or not, the
  series's rule, location, notes, each attendee with their answer, the organiser, and whether it shows
  as busy or free. Notes are compared with only line endings and trailing spaces evened out, so any
  other edit, a doubled space included, counts as a change. Just before the write, the event is read
  again. If any of those fields reads otherwise, or its version differs from the card's (unless it's a
  day of a Google series or an iCloud resource holding a series or several events, and every field the
  card kept reads the same: another day's edit), nothing is sent at all: the receipt says **Not
  applied**, that the event changed since your card, which fields changed and what it shows now, and
  that nothing was sent to the calendar; the card is replaced and one fresh card follows, read anew so
  it's bound to the event as it is now. Harness never sends a write it expects the calendar to refuse,
  so a calendar that ignored If-Match couldn't apply it either. Otherwise the write is sent with the
  version that read gave (If-Match), so anything newer than that read is still refused by Google or
  iCloud. Each move or removal's If-Match and the calendar's answer code are in the log. Every Family
  write is built from that same read: its own text with only the asked change made, so another day's
  changes, exception dates, reminders and everything else in the resource stay as that read had them.
  A day of a Google series is written as that day's own event, with only its start and end sent, never
  the series, so other days' changes, cancellations and attendees stay. A day whose read gives back the
  whole series isn't written: the receipt says "Not applied", that the calendar returned the whole
  series for that day so nothing was changed, and to say to Cain whether you mean only that day or the
  whole series, so a new card follows.
  A write the calendar still refuses for its version (an edit between the read and the write) is read
  by the event's id and compared with the change (title, start, end, all day or not, repeating or not;
  a Google event read back cancelled counts as gone): when it already shows the change as asked, it's
  Done (with nothing of Harness's there to undo, unless an earlier approval of the same change has a
  write that never answered: then that write is read back, and it's "Done after all" with its *Undo*).
  When the read gives back the very version that was sent, the event didn't change and the calendar
  refused its own safety check (a weak version under a strong compare, or a version it rewrites): one
  "Not applied" receipt that says so, both versions in the log, no fresh card, and a *Try again* button
  that makes a new card from a fresh read of the event, for your tap (a new change family). On a calendar
  whose cards were opened without the check after an install (below), Harness counts these refusals: from
  the first one there, no *Try again* is offered on that calendar, and one plain message says edits there
  can't be applied safely, naming the likely cause (the calendar gives a weak or rewritten version, an
  etag, so its safety check can't tell an unchanged event from a changed one). Any other
  version, even with every field the same, is a change since: "Not applied" and one fresh card. That
  fresh card is one of the change's family: a late landing of any earlier write takes it off, and a
  refusal reads every earlier write of the family before calling the change stale. At most one fresh
  card per change family: if the fresh card is stale too, its receipt says what changed on the event
  since your card and offers *Start again from now*, which makes a new card from the event as it is
  now, for your tap, as a new change family with its own one fresh card. A refused or unsent write is
  never "Not confirmed", never read for again and never "Not seen yet" or "Not found"; those are only
  for writes whose outcome is unknown (no answer, or a lapsed deadline). A late add whose fixed address
  turns out to be taken (Google's 409, iCloud's 412) is never assumed to be Harness's own write: the
  event there is read and compared the same way, and only a match counts as there.
- **Bound to the event the card names.** A removal or a move is bound to the very event its card or
  receipt names (calendar, id, and for a repeating event which day of it): a different event found
  later is never changed in its place, and nothing changes if the event isn't that one any more.
  This holds with or without a card. Taking off one day of a repeating event says "this occurrence
  only (the rest of the series stays)"; ending a series says "the whole series from then on". Undo
  puts back exactly that day, or exactly that series, and reads it back. Another event like a
  removed one still in that slot is named on the receipt. Undo of an add only ever takes off the
  event that add made.
- **Already there is your call, and never silent.** Asking to add the very same event that's already
  there (the same calendar, the same title, case, spacing and punctuation aside, the same start and
  end, all day or timed alike, repeating or not alike) adds nothing, and the receipt names the event
  that's there with an *Add anyway* button, which adds the second one. A very short title (two
  letters, like "PT") never counts. Anything only like it (the same title and start with another
  end, one day of a series against a one-off, one name holding the other's words, such as "School
  drop-off" and Harness's "Busy (school drop-off)" block, or the same title on the other calendar)
  comes on a card naming the event that's there (its calendar, title and time) with *Add anyway* and
  *Leave it*, and nothing is written until you tap. *Leave it* is kept as your answer, so asking
  again later says it's settled.

### When Cain hands a request over

Cain doesn't pass your words on: Harness reads your DM itself.

- **The message it rests on.** Cain names the message your request is in, and Harness acts on
  that one if it's yours and from the last 30 minutes, whatever you sent after it. Without one,
  it's your newest message, from the last 2 minutes. The same message handed over again finds
  the same request, never the answer to something else you said.
- **Which changes go through without a tap.** Only three paths: your own newest message, under 2
  minutes old, with nothing of Cain's in it, not split into several changes and with no day your
  words leave open; a date from your mail you tapped *Add to Family* on (your tap on the mail card
  is the go); and Family adds once you've tapped "stop checking" on the bake-in card (Family
  calendar adds, above). All three sit behind one switch, and it's **off after every install** (the
  first start of each new version turns it off and ends any smoke run from before), so
  every change comes on a normal card, until the smoke test below has passed on the real calendars,
  Harness has found every item of it in its own record (`keeper.sh fastpath on <run id>`), and you
  tap *Turn on* on the card that shows the evidence. A run with any item missing from the record is
  refused and nothing changes; *Keep cards* leaves it off; the run, who tapped and when are kept in
  the record; *Turn off* on that card, or `keeper.sh fastpath off`, turns it off again at any time,
  and a change approved for a path without a tap and not yet written then comes on a card instead.
  Turning it on again takes a new smoke run. Once on, a change with no card waits for your tap when
  a write of Harness's on that calendar is younger than the listing lag the smoke test measured,
  since the reads that judge duplicates may not show it yet; an add of the same event read back
  within that lag is looked for by its own id first.
- **After every install, cards are held per calendar until the smoke test has passed there.** Until
  the smoke run has read back, on that calendar, a move or removal sent with If-Match on an event that
  was there and an edit of one day of a repeating event, and the calendar has passed the conformance
  item (it refused the run's own stale edit, removal and edit of one day of a series, below), a request
  for that calendar comes on a card
  that says it's waiting for the check after installing, with no *Approve*, and nothing changes. The
  first time a request is held on a calendar after an install, one message for that calendar says
  "Calendar changes on Gmail are held for now" (or Family), why (the check hasn't finished there yet, or
  what it found) and what lets them through (Cain finishing the check, your *Open cards without the
  check*, or *Test again*); further holds there aren't told one by one. While any wait, one reminder a
  day gives the count per calendar, and a held request whose day comes gets a reminder that day. A card
  offered before the install and tapped meanwhile is held the same way. Held cards don't run out. Once
  that calendar's check is done, each held change comes back on a fresh card, read again then, through
  the usual checks, for your tap: the card says how long it waited and quotes your message as every card
  does. Only an add whose day has passed meanwhile isn't offered again: a "Dropped" receipt says so, and
  nothing changes. A move or removal of an event whose day has passed comes back on a fresh card like
  any other, read again then. When more than three come back at once, one message saying how many comes first. Gmail and
  Family open separately: one can be open while the other is held. A closed gate holds every request
  except the smoke run's own steps, live run or not: your own requests, dates from your mail and Family
  adds that arrive while a run is live are held like any other, never tagged as tests and never taken
  off by the run's cleanup. Only a step Cain offers with its script (`keeper.sh fastpath smoke-step <run
  id> <step> ...`) and you start with *Start step N* is the run's, its change built from the script by
  Harness itself; a handover naming the run (`keeper.sh handover --message <id> --smoke <run id>`) cites
  your own message, so it's an ordinary request, held with your title, never tagged. If, during the
  run, a calendar refuses the safety check on an event that hadn't changed, that calendar stays held
  and you're told plainly that edits there are blocked and why, with an *Open cards without the check*
  button. That tap, or Cain's `keeper.sh fastpath gate-open gmail` (or `family`) on your say, opens that
  calendar's cards without the check, for when the run can't complete there; who did it and when is
  kept in the log, its held changes come back on fresh cards, and the paths without a tap stay off. On a
  calendar that failed the conformance item, that override also says edits there may overwrite changes
  made elsewhere between your card and your tap; on one that refused stale edits but took a stale
  removal, removals there stay held even after the override, and it says so. On one that turned down
  the check's own fresh edit, there's no override at all (it would only bring refusals): *Test again*
  runs that step once more. After an override, the first change turned down at the safety check while
  the event hadn't changed gets a "Not applied" receipt quoting your request with *Start again from now*
  (one new card from a fresh read); later ones there get no button. A calendar that passed the
  conformance item and later, in normal use, takes a write without giving the event a new version (so
  it would take a stale one too) closes again, with the same message as a failed conformance item. An
  install is each new build: the ledger keeps the version and a build identifier (a hash of every file
  the App ships: its code, the Dockerfile, config.yaml and the run scripts in rootfs, computed when the
  image is built), so a rebuild of the same version, or a change to any of those files, counts as an
  install too, and a restart doesn't. (A ledger made new, with nothing in it, counts as an install too.)
  Even with the bake-in tap already given,
  a Family add is a normal card while the switch is off. Each path is checked against the switch
  again at the moment of the write. Once on, each is also checked again then: for your message,
  a fresh read of the DM must still show it as your newest, still under 2 minutes old, with no card
  open or replaced for it, in the same step that takes the change, and that step records your
  newest message; if any of that fails, it comes on a card saying why, and nothing is written. Right
  after the write the DM is read again: if you sent another message in that moment, the receipt
  says so, keeps *Undo*, and that message is read as a correction of the change just made (on a
  card), not as a request of its own. A message's age comes from the time inside its Discord id,
  against the Pi's clock, with 5 seconds allowed between them: it's fresh up to 1 minute 55 seconds,
  and one that seems to come from more than 5 seconds ahead of the Pi's clock can't be timed, so it
  comes on a card. Every other path needs your tap on a card: a message Cain names that isn't your
  newest, one over 2 minutes old, one that carries Cain's suggestion, each part of a split message,
  and anything else from your mail.
- **What that card says.** It quotes the message it acts on, on one line, with how long ago you
  sent it, and "you sent N messages after this" when you did. It states the change exactly: what
  happens, on which calendar, to which event, on which date and at what time. Any of those that
  came from Cain's suggestion and not from your words is marked "(from Cain)"; a date or time in
  neither is marked "(not in your words)".
- **Days in your words.** "Today", "tonight", "tomorrow", a weekday ("Friday", "this Friday": the
  soonest one, today included), "the 13th" (the soonest 13th) and a month and day count as your
  words, counted from the day you sent the message in your time zone (the add-on's `timezone`
  option, never UTC or the Pi's own clock, and right across a daylight saving change), so "tomorrow"
  sent at 11:58 PM is the next day even if it's read after midnight. The rules below that leave a
  day open (the day you sent it, and the small hours from midnight to 4 AM) use that same zone. The card shows the date with your word
  ("date Fri Nov 13 (your "Friday")") and the receipt says how it was read ("Read from your words:
  "Friday" as Fri Nov 13."). Some days have no one answer, so their date is marked "(not in your
  words)" and the change comes on a card: "next Friday"; a weekday that is the day you sent it
  ("Friday" sent on a Friday: today, or a week on?); "the 16th" sent on the 16th (today, or next
  month?); and "tonight" sent between midnight and 4 AM (the night just ending, or the one coming?).
- **A card stays true to itself.** Your Approve counts only for the card you tapped, and only once:
  your tap and a newer card replacing it are one decision on that card, so they can't both win,
  and two taps on one card do it once. When Cain adds a note, it replaces only the cards whose
  change it corrects: the same event, or else, by name, the one card whose event's name matches;
  those lose their buttons and the new card says it replaces the earlier one; a tap that still
  reaches an old one is answered "Replaced by a newer card" and changes nothing. When the name
  matches more than one card, none is replaced: a card asks which one it corrects (*Card 1*,
  *Card 2*, and so on, or *Neither*, which puts the correction on a card of its own). The other
  cards from that message stand, still waiting for your tap, and aren't offered twice. Whether a note
  speaks to a card is decided by Harness's own rules in code (the same event by id, or the same kind
  of change to an event whose name holds the other's words), not by the model. When those rules
  can't tell (the name matches but the kind of change differs, or the same kind of change on the same
  calendar and day), the card asking which is used (*Card 1*, and so on, or *Neither*), never a
  guess, so a stale card isn't left standing unasked. A note that speaks to none of the open cards
  is never dropped: it runs as a request of its own, and its one response (its card, or its
  question) carries a line quoting the note and saying the earlier cards stay as shown. Those cards'
  button becomes *Approve as shown*: the first tap on it only confirms you've seen there's a newer
  note, and the next one approves; if the card ran out or was replaced in between, that second tap
  says exactly that, and nothing is done. A note on a message whose cards you all declined, or that
  ran out, runs it again as a new request of that same message, quoting it, on a new card. If your
  tap on a card is still being carried out when a correction comes, the correction waits for it to
  finish, then works from what it did.
- **What the version before left.** The first time 0.24.0 runs, it sweeps the record once. That
  sweep is keyed to a schema version kept in the record itself, never to the App's version, and it
  runs as one step: if it's cut short, it runs again from the start. Any card still open from the
  version before is replaced: its buttons come off, and a tap on it is answered "Replaced when
  Harness updated. Nothing was done." Any change the version before had approved or was writing is
  read back from the calendar and recorded as done, with its receipt and *Undo*, or as not
  confirmed, with a receipt saying so; none is written again. One the version before approved but
  never started kept no event id of its own, so it counts as done only when each part is an add whose
  event is there and the calendar made that event after your approval (its own "created" time); a
  move found at its time, or an event made before, could be anyone's, so it's not confirmed. A change
  recorded as not confirmed joins the same reads as any other (30 seconds, 2 minutes, the longer
  window by id, then every 30 minutes for a week). Then one message lists each request that was
  replaced or not confirmed, a sentence each with your message quoted, with one *Propose again*
  button: a tap uses up every button on its message, so it puts each request back on a card of its
  own, and each card is approved or declined on its own, as the message says. Just before that, each
  request's slot is read: one the calendar now shows is said as "Confirmed" instead of offered
  again.
- **Cain's details.** When Cain adds what it found (a date in an email) or spells out what you
  asked, Harness works from it with your message, and the change comes on a card: your Approve
  tap is the go. A message older than 2 minutes is still acted on that way. A handover that
  waited over 2 minutes before Harness could read it is turned down, and Cain hands it over again.
- **No card asks you to repeat yourself.** When Cain passed words with a request and Harness still
  needs to know something, the question goes to Cain, who has them, and Cain answers it with a note
  on the same message. If Cain's note answers it, the request runs again with it and the card
  follows. If no note comes within 10 minutes, Harness asks you itself, on a card that quotes your
  message, what Cain passed on, and the question; your reply answers it. That 10 minutes is a
  deadline kept in the record, checked every few seconds and again right after a restart, so a
  stalled moment or a restart can't lose it; the log says how late it fired.
- **Nothing twice.** When a request runs again (a note from Cain, or a "not a change" looked at
  again), what's already done from that message is shown as already done, and only the rest is
  offered. Already done means the calendar was read back showing it (or you tapped *Leave it*). A
  change still being written counts as in progress only for 2 minutes; after that the calendar is
  read, and anything it doesn't show is offered again on a card, and never written again on its
  own.
- **"What does that mean?"** When you ask what one of its cards or messages meant, Harness reads
  its own recent cards and answers in words. A question about what something means is never taken
  for a change.
- **A reply that doesn't fit.** If the model's answer is off only in fields that can't change what it
  does (a field the change doesn't use, its location, its summary), it's tidied, the card names the
  fields tidied, and the change comes on a card. What a change does (the calendar, the operation,
  the event's name and days, its start and end) is never filled in or reshaped: if one of those is
  missing or malformed, it runs once more by itself instead, told what didn't fit. If it fails
  twice, the message says it's logged for a fix and nothing more happens with it on its own.

### After every install: a smoke test on the real calendars

The read back is tested against fake calendars; Google and iCloud can list a change a little
late. So after every install the three paths without a tap stay off, and each calendar's cards are
held (no *Approve*) until the run has read back there a fenced edit and an edit of one day of a series,
or until it has been run once, with throwaway events on a day with
nothing else on it (each name below is an example; use anything unmistakable). Cain starts it with
`keeper.sh fastpath smoke-start`: Harness issues the run's id. The run owns only its own steps, and
step ownership never rests on a model reading a message: for each one, Cain offers the step with its
script, `keeper.sh fastpath smoke-step <run id> <step> <gmail|family> <add|move|remove> <YYYY-MM-DD>
"<test title>" [HH:MM-HH:MM]` (the step a short name such as `gmail-add`; times for an add or a move).
You get a card showing that script with *Start step N*; only your tap opens the step, within 30
minutes and once, and then Harness builds the step's change from the script itself, never from your
DM, and puts it on a card for your *Approve*. Only that request (and its fresh cards) is recorded
under the run, titled as a test and judged. A handover naming the run (`--smoke`) is never the run's:
a handover only reads your own messages, so it cites a real request of yours, which goes on as an
ordinary request with your title, held like any other: a closed gate holds every request but the
run's own steps, live run or not. The run's first add is let go at once, so its answer comes late and is
read back a minute later like any lost answer: that's the late landing item. That is the only write
Harness ever lets go on purpose, and only for an add of a live run.

A run is bound to this build: it keeps the App version, the build identifier, the ledger's schema and
when it started. It
runs out after 24 hours, and stops recording at *Turn on*, at *Turn off*, at a new smoke-start or when
it runs out. It gives one *Turn on*. A run that's used, ran out, was started under another version or
schema, under another build, or is older than the install is refused by name: start a new one. Each add of the run is a
test event: its title starts "Smoke test: " and it carries the run's id as a private property (on
Gmail, the event's private extended property `harness_smoke`; on Family, an `X-HARNESS-SMOKE` line),
and the step's own nonce beside it (`harness_smoke_nonce`, or `X-HARNESS-SMOKE-NONCE`). The run keeps
the id it chose for every event it creates (both calendars take an id the client chooses), with that
nonce and its day, before the write goes out; its leftover cleanup only ever takes off those: by id,
or, when a read by that id doesn't find it (a create whose answer was lost, an id the calendar
changed), by that exact nonce, never by the run's tag alone. That search runs from the day before the
recorded day to the day after (the day is recorded in your time zone, and a step near midnight can
land on either side of it), and for a series over its whole span, to the day after its last day; a
series found that way is taken off as the series, not one day of it.

On Gmail, and then the same on Family:

1. An add: "add Pool test at 3 PM tomorrow". Done ("Added Smoke test: Pool test"), and the calendar
   shows it.
2. A move: "move Smoke test: Pool test to 4 PM". Done, and it shows at 4 only. Then *Undo* on it:
   "Undone".
3. A removal: "take off Smoke test: Pool test tomorrow". Done, and it's gone.
3a. Delete and read (done by hand, and its answer noted with the run): add a throwaway event, delete
    it in Google Calendar on the web, and read it by its id (the events API's get, from the API explorer):
    write down whether Google answers it as `"status": "cancelled"` or with 404 or 410. Harness treats a
    cancelled event as taken off since, and 404 or 410 at a fixed id it wrote as "can't tell whether it was
    added and taken off"; either way it's never added again from a tap's card. This step confirms what
    Google answers on the real calendar. On Family, the same: delete a throwaway event in the Calendar app
    and note that a read of its address answers 404.
3b. The storage note (done by hand, once per install, not per calendar): Harness's status page and its
    `/health` are where it says it can't save where it got to with a tap, since the digest can't be queued
    while the records refuse writes. Open the status page and `/health` and note that neither shows the
    storage note or a `storage` field on a healthy install; the tests show both carry it, with no write,
    when the records and the file beside the tap journal refuse.
3c. The waiting note (done by hand, once per install, not per calendar): with the App's records made
    unreadable for the set-aside list (in a test copy, not your real records), check that after three
    tries the status page, `/health` (`waiting`) and the next digest all carry the note that taps wait, and
    that one card came saying taps are waiting and Harness keeps retrying by itself. Put the records back
    and note that the note clears.

Cain's link watching `/health` for its `storage` and `waiting` fields and telling you is separate work, not
in this build: it is a precondition of turning these handovers on beyond the smoke run, since the digest
can't reach you while the records refuse writes.
4. A card for an event that changed since it. To produce the Gmail stale card: add a throwaway
   one-off event in Google Calendar on the web (not a series), ask Cain to move it, and when its card
   comes, open the event in Google Calendar and change its end time by 15 minutes, save, then tap
   *Approve*. To produce the Family stale card: add a throwaway one-off event to the Family calendar in
   the iPhone's Calendar app, ask Cain to move it, and when its card comes, open it on the iPhone and
   change its end time by 15 minutes, save, then tap *Approve*. Each time the receipt says "Not
   applied" and "nothing was sent to the calendar", and a fresh card follows (tap *Decline* on it). The
   log shows the card's version and the version just read; no write goes out.
5. The gate's two edits, each read back: a move (step 2 counts, since it's sent with If-Match on an
   event that was there) and a move or removal of one day of a throwaway repeating event (the series
   step below counts on Family; on Gmail, move one day of a throwaway weekly event).
6. The conformance item: Cain runs `keeper.sh fastpath smoke-step <run id> conformance-gmail` (and
   `conformance-family`). It covers every write kind Harness sends with a version:
   an edit, a removal and an edit of one day of a series. Harness adds its own one-off test event and its own short
   series (three days), edits each with the version it had just read (the fresh edit, which must go
   through), then sends a stale edit with the version from before that (a counter in its note, so its
   body differs from both earlier versions), a stale removal of the one-off, and a stale edit of one day
   of the series. Each counts as enforced only when the calendar gave its documented stale answer (412,
   or Gmail's 409 for that case) and a read afterwards shows the stale write wasn't applied. Any other
   answer (sign-in, a refused body, too many requests, unsupported) is unknown and keeps the gate
   closed; Cain runs the step again. Only the run's own test events are ever written this way, and
   they're taken off after. The gate opens only when all three are enforced. A calendar that takes a
   stale edit never opens its cards by itself; one that turns down the fresh edit itself (it gives weak
   versions and compares them strictly, say) is said as what was seen: Harness and that calendar don't
   agree on event versions. Either way you get one message, once per install and calendar, saying in
   plain words that Harness can't change that calendar safely and that you can edit it by hand in the
   calendar app; each request held for it is passed back in that message (and any held later, at once)
   as a line ready to copy (calendar, what, title, when), and it stays held. *Open without protection*
   (your tap only, kept in the log; Cain's `gate-open` there just sends you that message again) lets
   changes there go as a read-compare-write: each is read just before writing and compared with your
   card, then sent with no If-Match, so edits made at the same time by someone else can be overwritten
   or deleted. It opens that one calendar only: the authorisation is per calendar. Every card and
   receipt for that calendar says *Unprotected*. A calendar
   that turned down the fresh edit also gets *Test again*. This is never refused outright. One that
   refuses stale edits but takes the stale removal stays closed too, with a message saying removals
   there aren't protected; after its override, removals there stay held. The item runs again after
   every install. Once the two edits are read back and the
   conformance item passed on a calendar, its held cards come back.
   The item also records each calendar's etag strength (strong, weak, or none, from every version it
   read), and on Family it sends one PUT with no If-Match to a test event of its own and records whether
   Family took it or refused it. That test event is far in the past (1 January 2001, 3:00 UTC), with no
   reminder and the title "Smoke test: Harness write test (safe to delete)"; it's removed and read back
   gone before the result is recorded, and one that can't be shown gone is recorded as unknown. Its
   address (UID and URL) is random each run, and it's first created with `If-None-Match: *`, so it can
   only be made where nothing is, before the PUT with no If-Match. Its address is kept in the ledger until
   a read shows it gone; every start retries the removal (only of an event carrying that run's own tag),
   and one still there shows on Harness's page with how many tries so far. It's safe to delete by hand. The item
   also takes each calendar's normalisation baseline: on its own test event it writes back exactly what
   it read, reads again, and keeps which fields the calendar rewrote by itself (see below), with the
   zone names it writes (`zone_form`: as written, and as IANA names). The no-card flag stays off until both are recorded: `fastpath on`
   refuses the run by name (`gmail.etag_strength`, `family.etag_strength`, `family.unguarded_put`)
   until then.

And once, on either calendar: two days of one throwaway repeating event taken off on two cards, both
Done. The listing lag is measured from the record itself: from each write's read back by its id to
the days, read as you'd see them, showing it. It needs at least two samples on each calendar (the
steps above give more), each from 0 to 300 seconds, the most the duplicate and no-card checks allow.

Then Cain runs `keeper.sh fastpath on <run id>`. Harness builds each item from its own record: the
event ids, when each was asked and read back, the stale cards whose write was never sent, each
calendar's gate (its fenced edit, series-day edit and conformance item, or the override), each
calendar's conformance item, the two days of
the series, the late landing and the lag samples on each calendar. Anything Cain says passed is
ignored, and an item with no evidence in the record is refused by name, and nothing changes. A full
run sizes the longer read window from the lag and keeps the lag for the duplicate and no-card checks,
and comes to you on one card that lists each item's evidence (ids and times, in plain words), each
event read again from its calendar right then and shown beside it ("now: ..."), the lag samples per
calendar, and every path *Turn on* lets go without a card, the stored "stop checking" for Family adds
with its date included, with *Turn on* and *Keep cards*. Only your *Turn on* turns the paths on; the
run, who tapped and when are kept, the run is used up, and a *Turn off* button then sits on that
card. *Turn off*, a new smoke-start and every install take any open *Turn on* card off.

When the run is turned on, refused, or runs out, the run's test events still on a calendar are
listed in one message with *Take them off*, which removes each one only if it's still as the test
left it (sent with its version as If-Match). If a step says "Not confirmed" while the calendar does
show the change, the log has both reads ("read back of gmail (first)" and "(fresh)"): that's the
case to report, and the paths without a tap stay off. Nothing else to set up.

### Weak versions, unprotected writes and a gate that closes again

Versions (etags) are compared weakly for reads (`W/"x"` and `"x"` are the same version when the card's
and the pre-write read's are compared), and If-Match is sent only when the calendar gave a strong
version: a weak one never matches under If-Match's strong comparison. Where a calendar gives only weak
versions (or none), the fence is a read-compare-write: the read just before the write is compared with
the card, the compare is logged (`read-compare-write (it gives only a weak version)`), and the write
goes with no If-Match. This narrows the window but doesn't prevent a stale write: an edit made by
someone else between that read and the write can be overwritten or deleted.

So every write sent without If-Match is labelled. Its receipt (the Done message, or Not confirmed) and
an Undo sent that way say *Unprotected*, whether the calendar was opened without protection or the
event only gave a weak version on a calendar that's otherwise protected; never a normal-looking receipt
for an unfenced write. An approval card for a calendar opened without protection, or one the check
found gives only weak versions, says *Unprotected* before your tap too. After such a write, its read
back is compared with the read just before it plus the change it meant: if any field outside the change
differs, you get a *Possibly overwritten* message naming each field with its value before and after.
An edit wholly overwritten in the moment between the read and the write can't be seen afterwards; the
*Unprotected* label is there for that. A calendar that rewrites fields of its own on any write doesn't
bring that message: the difference is compared with that calendar's baseline from the check after
installing (a no-op round trip on its test event), and only a difference matching it is left out: the
same field added with the same value; removed, only when the value removed is the one the baseline showed
removed (such as an empty description), never any value; a text field the baseline showed changed, to a
value that's the same once spacing, case, escapes and parameters are set aside. Times and dates
(`DTSTART`, `DTEND`, `RECURRENCE-ID`, `EXDATE`, `RRULE`, and all-day or timed) are never loosened that
way: they're compared by the instant or day they resolve to, whether they're all-day, and their time
zone, so someone changing an event's time zone or making it all-day is told, unless it's exactly the
zone rewrite the baseline showed. A removed time is matched the same way, by what it means (instant or
day, all-day, zone), never with its parameters set aside, and one carrying a parameter that can't be
resolved is told. Zone names that aren't IANA names (Windows ids such as "Eastern Standard Time", older
names such as "US/Eastern", and prefixed forms such as `/mozilla.org/.../America/New_York`) are mapped
to their IANA name first, so a calendar that writes one form and reads back another is never told as
someone's edit. Anything ambiguous counts as a possible lost update and is told, as is
anything else, such as someone's real edit of the same field. A field the baseline never saw (a reminder,
a repeat rule) raises nothing when it comes back as it went. The pinned stamps below stay out as before.

A calendar the conformance item passed closes its gate again only when a write that carried If-Match,
on a calendar meant to be protected, reads back with the event's content changed while its version
stayed the same; the message names that write. A calendar opened without protection, and any
read-compare-write, never closes it again that way, so there's no loop of closing and reopening. A
write that changed nothing and kept its version never closes it. The stamps a calendar rewrites on any
write never count as content, pinned per calendar: on Family `DTSTAMP`, `LAST-MODIFIED`, `SEQUENCE` and
`CREATED`; on Gmail the event's `etag`, `updated`, `sequence`, `created` and `htmlLink`. A write whose
read back doesn't show it (its version moved) still fails visibly as *Not confirmed*, and counts toward
that calendar's gate review: the count and when are kept in the gate and the log
(`calendar_gate_review`), for the next check after installing. It never closes the gate by itself.

### Before a Ship card: the migration on a copy of the ledger

Before Cain shows a Ship card for a Harness update, he rehearses the incoming build's own migration:
`keeper.sh fastpath migrate-check --candidate <path>`, where the path is the incoming build's source
tree (the `harness` App folder of a checkout of the pull request's head) or its image path (the
image's `/opt/harness`), as Harness sees it; add a ledger path first to use a ledger file other than
the live one (`keeper.sh fastpath migrate-check <path> --candidate <path>`). Harness runs the
candidate's own code in a separate, isolated Python (`python3 -m harness.migrate <ledger path>` from
that tree): it opens the ledger read only, copies it with SQLite's online backup API into a temporary
file (never a plain file copy, so what's still in the write-ahead log is copied too), checks the copy's
integrity,
runs that build's migration and install step on the copy with no calendars, deletes the copy, and
answers with what it found: the candidate's build id (computed by the candidate itself, as its image
will), the schema version, whether the paths without a tap are off (they must be), whether the gate is
set and which calendars it holds, how many *Turn on* cards are still open (none), how many rows it
touched, and how many changes left in flight it would read from the calendars on the real run. The
ledger itself is never touched. Without `--candidate`, the running build rehearses its own migration. Harness maps no folders, so a candidate path has to be one Harness itself can read (under its own
`/data`, say); where none can be put, the install step below is the backstop: the new build
rehearses itself on a copy before it moves anything.
By hand inside the App: `python3 -m harness.migrate <ledger path> [--candidate <path>]` prints it as
JSON.

The result is kept in the live ledger, keyed by the build it rehearsed, with the SHA-256 checksum of
the ledger copy it ran on and which build ran it, and `keeper.sh` writes it to the marker file
`/data/markers/harness-migrate-check.json` in Cain's App. Cain's rules need that marker, saying ok and
under 24 hours old, before a Ship card for Harness (the link itself doesn't check it yet).

### At install: the rehearsal is self-serve, and a backup comes first

When a new build starts and its migration is needed, it looks for a passing dry run of its very build
id recorded in the ledger. One counts only if it rehearsed the schema version the live ledger is at now
(each record carries the source schema version and when it ran) and is under 24 hours old; anything
else counts as none. With none, Harness runs the dry run itself, on a copy of its own ledger inside its
container (no outside path), records it, and on a pass takes the backup and migrates at once: a normal
install never waits on Cain.

Only a failed dry run leaves it waiting: nothing is migrated, calendar changes wait (no writes, and a
handover is refused saying so), and you get one message saying why, whose only button is *Run check*:
it runs the dry run again in Harness, and on a pass the records move, backup first (a second failure
says so, with a fresh *Run check*). Cain's `keeper.sh fastpath migrate-check` does the same. The
override is yours alone: `keeper.sh fastpath migrate-override` only posts you a card saying the move is
unrehearsed, why the dry run failed, and that a backup is taken first; the records move only on your
*Move them anyway* tap, once, for that build id. A tap is refused when a failed dry run for that build
is on record that the card didn't say.

While the ledger waits, the wait is never silent: the message with *Run check* is retried with backoff
until Discord takes it (one Discord refuses for good is posted again), a reminder with *Run check* goes
once a day while it waits, a handover refused meanwhile says why and whether that message reached you,
and the wait shows on Harness's page and in the `/health` answer Cain's App reads (`migration`). Neither
App has Home Assistant API access, so it isn't a Home Assistant sensor or repair issue.

The migration itself holds every other writer of the ledger off (the poller, Discord taps and the
handover service wait, and transactions already open finish first), takes the backup, and applies the
migration as one transaction: it lands whole or not at all. Work accepted before (held requests, taps
waiting to be handled, outcomes still being read) is in the ledger and goes on after. If the App is
stopped in the middle, the ledger is still at its old schema with the backup beside it. A marker
(`harness.sqlite.migrating`) spans the transaction. A start that finds it first runs
`PRAGMA integrity_check` and reads the ledger's schema version: if the move had committed before the
stop (the schema is at the last step's and the install step for the marker's build is recorded), the
marker is cleared and Harness starts normally. Otherwise the next start
doesn't try again by itself (a move that kills the App can't keep it from starting): it starts degraded,
serving its page and Cain's `/health` (both say degraded, and why), and you get one message saying the
move was interrupted, with *Run check* (rehearse and move again) and *Put them back* (restore the newest
backup). A migration that fails with an error does the same. If the records can't be opened at all,
Harness still serves its page and `/health` with status `degraded` and why, and takes nothing.

The writer hold is safe for live interactions. In Harness every ledger write is on one thread, the
controller's. Taps are never lost: Cain's link gives Discord a deferred acknowledgement and forwards the
tap; the handover service first writes it to a journal beside the records (`harness.sqlite.taps.jsonl`,
appended and fsynced), then queues it, and answers only once the controller has committed what the tap
did (or says it's still working, never a final answer before a durable write); the result then reaches
you as a follow-up. A tap caught by a stop is taken at the next start, or, if it's by then too old for
Discord (14 minutes), you're told it wasn't taken. A tap the busy ledger can't take after the bounded
wait stays queued and you're told once; nothing queued is dropped as the App stops (it's kept in the
journal or you're told). A tap that can't be written to the journal whole (the append fails, a short
write, the fsync fails) is turned down at once, never answered "working", and you're told nothing
changed. Before a tap is acted on, the journal records its intent, naming what it leads to on a calendar
by a stable identity (the change and the fixed id each add is written under, or the event a removal is
bound to); one whose intent can't be written isn't acted on and you're told nothing changed. Once what it
did is in the ledger its outcome is recorded; every journal write is checked, and one that fails is
logged and told (a tap that went through but whose outcome couldn't be written says so). A tap with an
intent and no outcome is "outcome unknown", never "not carried out". An error after the intent is
written keeps that: the tap isn't refused or struck off, its intent stays, and you're told on the tap that
Harness can't tell yet whether it went through and reads your calendar for it in about a minute. That read
runs in the running loop (and at a start, through the same code), judged by what the records in use hold of
the tap's decision as well as by the calendar: a tap whose approval or choice was never used up (the error
came between the tap being taken in and its decision being recorded) didn't run, so its card says so and
has *Go ahead*; a change whose approval was used up and which Harness's own executor is still carrying out
stays unknown in the journal, never struck, while its job isn't finished: after the schedule below it's
read every hour, and at every start, and settled only once its job reads finished. A read of the records
that fails (a database or disk error, and only that) counts the same way: the tap is kept, you're told once
that Harness's records couldn't be read just now, and it's read again on that schedule and at every start;
it's struck only once a read answers with a finished job or a used-up choice. The log says a tap waits only
when what it waits on changes, not at every hourly read. Any other error on that read (a fault in Harness
itself, not in the records) is counted per tap, consecutive reads only, on its own schedule of 1, 2, 5, 15,
30 and 60 minutes; after those six reads its outcome is recorded as an internal error: one card, with no
*Go ahead*, says Harness hit an internal error working out what came of it, so it couldn't confirm whether
the change was made, and asks you to check your calendar to see whether it's there (never that the records
couldn't be read), and it's struck; it's never read hourly. Its write may have landed in full or in part,
so the struck press is kept in the records (its request, its identity without the interaction token, and
the last error) for tracing and to recover the request. That copy is built from the tap journal's own lines
(the request, the identity, the error count, and the last error, journaled with each error read and with the
outcome, or "unknown"), on every path that queues that card, in the same transaction as the card; the tap is
never struck unless the copy is committed. That count is the tap's own: it starts again only on a read of that
tap whose calendar answered, and such a read settles the tap, so in practice it counts every error read of the
tap. A read that answered the records but not the calendar (the change still being carried out, or the
calendar unreadable) leaves it as it is, and so does another tap's read. A tap whose own id can't be read is a permanent
outcome, not a wait: one card leads with "Harness couldn't tell which request this tap was for; nothing was
changed", with no *Go ahead*, and it's struck. The records' schedule and the calendar's keep their own
counts: once the records read again, a calendar that can't be read still gets its own six reads. The
calendar's count starts again each time the records read again after hold reads; a tap that went back and
forth between the two for a long time could get more than six calendar reads in all (each schedule is
still bounded, and the tap is read at most every 60 minutes once its schedule is used up); that is left as
it is for the smoke run. A change whose
approval was used up and whose job ended while the calendar reads some of it not done is a failed or
partial outcome, never "the records took it": its card names each part that isn't done; parts safe to do
again (a Gmail removal whose event is still there, or an add absent at its fixed id that the records' own
run never sent) get *Go ahead*, which reads each again by its identity and puts those on a new card for
your approval, written to the first offer's fixed ids, which are set with the new card and are the ids
its preview reads, so what it shows is what the write finds. Parts not offered again are told apart, none
with *Go ahead*, and nothing asks you to send anything again: an add whose write was sent, or may have
been (absence or a change since is ambiguous, so it isn't done again; only these say its write may have
reached your calendar); a change that leaves nothing Harness can read (a Family removal); a part whose read
failed; and a part read plainly as not done that isn't safe to do again by itself, whose card says it was
checked and isn't done, and to ask for it again if you still want it. A part with no reason recorded and
no read says only that Harness can't tell how far it got, never that its write may have reached your
calendar. An add whose step was found in its very version also gets
no *Go ahead*: the settle record keeps that step's entry, so absence after it reads as gone since. A choice the records took and finished is said
truthfully, with no *Go ahead* (its button is used up and its receipt says what happened). A read that
can't answer is read again after exactly 1, 2, 5, 15, 30 and 60 minutes (six reads), and you're told once
when the next read is, by the time written down for it (or that it's read at the next start, when that
time couldn't be written); once the schedule runs out the card says your calendar couldn't be read, and
the outcome is recorded as unverified. That outcome is final: a tap left recorded as unverified (the
outcome written, then a stop before its card or strike) is finished at the next start, or by the running
loop, with the same card saying your calendar couldn't be read, and struck; it's never taken for a tap
Harness didn't get to. Each such tap is finished on its own, the records first: its card, a mark that it's
queued and a flag that its strike is pending go in one transaction in the records, and only then is it
struck from the tap journal (a rename), as a cleanup that's safe to repeat. A stop between any two of those
steps leaves the flag, and every tick and every start strikes what it finds flagged, with no second card.
The card is never taken back: once the outcome is final it's true. A strike that can't be written is tried
again after 1, 2, 5, 15, 30 and then every 60 minutes, never every few seconds, its next try written in the
records so a restart waits for it too. The mark, and the outbox's own key for that card (the tap, the
card's kind and its outcome, so another card with a purpose of its own for the same tap still goes), mean
no tap ever gets the same card twice, however many are left (more than ten included) and whichever of them
fails. Exactly three cards about a tap carry such a key: that final card (the tap, "outcome", its
outcome), the note that a tap waits (the tap, "note", "waiting": a note whose told mark can't be written to
the tap journal is still queued only once, across a restart too), and the card that brings *Go ahead* back
when your calendar still couldn't be read (the tap, "retry", the card its tries count on, which attempt: the
same attempt on the same card sent twice is refused, the next attempt goes, and a tap listed again starts a
count of its own, so its new card's first *Go ahead* always goes; an attempt that can't be read is a value of
its own, never taken as the first). After six tries on one card, the next *Go ahead* that still can't read
your calendar gets one card saying nothing more is done for that tap, with no *Go ahead*. The cards that
list taps after a stop or a restore carry one too: each tap's card the tap, "relist" and that listing's
generation (one more than the tap's last listing), and the summary and the older-taps list the listing's
taps and generations. The tap is marked as listed, with its strike pending, in the same transaction as those
cards; if the tap journal alone can't be rewritten, later ticks and starts only try the strike again (after
1, 2, 5, 15, 30 and 60 minutes, kept in the records and in memory), and never read your calendar for it or
list it again, so no second summary and no second *Go ahead* reach you. If the records themselves refuse a
listing (its mark or any of its cards can't be written), each tap is tried on its own: the others are listed
and settle in that same tick, and the refused tap is put off after 1, 2, 5, 15, 30 and 60 minutes (in memory
and in the file beside the tap journal), keeping what its last calendar read found so its next try doesn't
read your calendar again: that verdict is kept until the tap settles or is set aside, however many hourly
tries it takes, not for a time (at most 256 such verdicts are kept; a tap your calendar showed done that loses
its kept verdict to newer ones reads once more on its own schedule and still settles as already done, with no
*Go ahead*, once its listing is saved, tested through eight hours of refusals). Only a read that answered is kept: one
that couldn't read your calendar never is, so once your calendar answers again the tap is read once more and
settles on what it shows, and a tap your calendar shows done is noted as found only once its listing is
saved. The taps settled one by one get one
summary between them, after their own cards, never one each. A tap listed six times already isn't listed
again: one card says Harness has brought it back several times without finishing it and nothing more is done
for it, with no *Go ahead*, and it's struck. Each listing's count is kept with its mark in the records and in
the file beside the tap journal too, and the larger of the two is used whenever both read. A mark is read only
when it's a record whose count is a whole number from 0 to 6; when the records' marks can't be read, or one
tap's mark isn't that (not parsed, or its count missing, empty, not a whole number, below 0 or above 6), the
count beside the journal is used, at every place a mark is read, a mark whose strike is still pending
included, and a struck mark keeps that count rather than starting from nought. A tap whose count can't be read
in either place is never counted from one
again: it's stopped with a card of its own saying Harness couldn't safely try it again and nothing more is
done for it, with no *Go ahead* (not the card for a tap brought back several times, which may not be true of
it). The new approval card for parts done
again belongs to its own job and carries none. A strike flag that can't be read (unparseable, or with no tap
in it) is struck by the tap's id when its card is there, once the id and custom id read from its key match
the tap journal's own lines for that tap (a key that doesn't match is set aside, not struck); with no card
there, or with a key that doesn't match, one card says Harness found a cleanup step it couldn't use, left
the tap as it is and set it aside, and that its record is kept for the set-aside taps tool; in that same
transaction the flag is set aside: its text and the tap's own journal lines (without the interaction token)
are kept whole in the records, later ticks and starts skip it and write nothing, and the tap isn't taken
again. The log says so at most once an hour. An internal error's kept copy that can't be written is tried
again on the same schedule, and after six failures the tap is set aside the same way, with that card. To
handle a set-aside tap, with the App stopped: `python3 -m harness.migrate <records> --set-aside --taps`
lists them, and `... --set-aside --taps export|discard|requeue '<tap key>'` handles one, each writing its
record and its journal lines whole beside the records (harness-set-aside-taps.json) first. Export does only
that. Discard replaces the set-aside record with a lasting discard record in one transaction, and in that same
transaction removes the tap's pending strike, its put-off read and its listing mark (with its count), so the
tap is never read on your calendar or taken again and its journal lines, which stay, are never rewritten; a
pending strike or listing mark found for a discarded or set-aside tap is skipped, and a start's replay that
can't read which taps are set aside does nothing and comes back after 1, then 5, then every 15 minutes; from
the third such try in a row Harness's health (a "waiting" note), its status page and the digest's standing
problems say taps from before its last start wait, with the log saying so at most once an hour, and that
clears at the first replay that reads them, which settles every tap it had put off that's due. When that note
first comes on, Harness also queues one card for you (once for that outage, and only where its outbox takes
it) saying taps are waiting and it keeps retrying by itself; nothing is asked of you. The outage is kept in the
small file beside the tap journal (whether one is open, its number from a counter there, never the clock, and
whether its card is queued), so a restart in the middle of it, or the clock stepping, sends no second card; a
card the outbox refuses is tried again at the next failed read under the same key, so exactly one goes. The outage
closes only after three reads that work in a row (read a minute apart; a failed read starts the run again), never
on the clock, so reads that keep flapping give one card, not one per failure. Where the outage can't be recorded
in that file no card is queued, the log says so as an error, and the health and status notes still say the taps
wait. While the records stay
unreadable the running loop reads no calendar and writes nothing for those taps, and its own log line about
it comes once and then at most hourly. Discard also
takes out of the tap journal an intent that a refused requeue left for that tap (every other line, torn ones
included, stays as it was). A requeue leaves at most one such intent for a tap, and a discard clears it. That
rewrite holds the tap journal's own lock (`<journal>.lock`, the one every append takes, in Harness and in the
tool) from its read to its rename and the folder's sync, so a tap written down meanwhile waits for it and is
never lost. Nothing is ever written to the tap journal without that lock. Where it can't be taken, a strike
(Harness's own, or the tool's discard) isn't written into the journal at all: its tombstone goes in a second file
beside it (`<journal>.struck`) that is only ever appended to, never rewritten, replaced or removed, so no
rewrite of the journal, even one that read the journal before the tombstone landed and renames after, can drop
it. Every reader of the journal (Harness's, and the tool's) honours the tombstones in both files, and the next
strike that takes the lock writes them into the journal and notes in that file how far it got. A tap or
progress line that can't take the lock is refused (the journal left as it was, the tap answered as not taken).
Harness's health says `storage` whenever a lock can't be taken (an append's or a strike's), with words of its
own when the journal itself refuses a write; the lock reason clears at the next lock taken, the write reason at
the next write that goes. The lock file is Harness's own and group-writable; created by root before there's a
journal, it's given the owner of the journal's folder. The set-aside tool checks, before it opens or creates
anything, that it runs as the owner of the tap journal, its lock, its two side files, the records (and their
write-ahead files) and the records' own lock, and refuses otherwise, so a run as root or another user changes
no file. The tap journal must be on local storage: its lock and its renames are only sound on a local file
system, so Harness starts degraded (every tap refused, the status page saying why) unless the journal's folder is
on one of ext4, xfs, btrfs, f2fs, overlay, tmpfs or vfat; any other type (a network file system, any fuse mount,
a type it doesn't know) or a mount table it can't read counts as not local. Home Assistant OS keeps the App's data
on ext4. If the rewrite fails after the discard is committed, the intent stays as an orphan:
the discard record means it's never read on your calendar, carded or acted on (by the start's replay, the
running loop or either resume), and the tool says so; running the same discard again clears it (and only
that). Requeue starts the tap's listing count afresh and discard clears it, each in the same step as its
listing mark: the count beside the tap journal is changed first and the records' transaction second, and a
transaction the records refuse puts the count beside the journal back, so the larger of the two never brings
back a count that was lowered. A requeue draws its round inside its own write transaction: the counter is read and
raised there in one statement that keeps the larger of what's there and the new round, so two runs can't draw the
same round or lower it, and the count beside the journal is written inside that transaction too, put back as it was
if the records refuse. The small file beside the journal is never written over contents that can't be read: such a
file is moved aside (`<file>.unreadable`) with an error in the log, and the write that found it is refused (an
outage's card isn't sent then; the health notes still say it). Every tap whose key can still be picked out of it,
and every tap in the journal then, has its count treated as lost: if it's listed again it's stopped with its own
card and gets no *Go ahead*, until a requeue gives it a count again (when nothing can be picked out of it, every tap
with a listing mark is treated so). A requeued tap's cards are keyed on its new count, so a requeued tap gets a
fresh *Go ahead*, up to six again. That count's round (its epoch) comes from one counter in the records for
every tap, never pruned, so even a tap whose mark and count beside the journal were both lost gets cards it
never had before after a requeue, never ones refused as duplicates. There's no limit on requeues: each gives
the tap up to six *Go ahead*s again, which is fine because each requeue is your own explicit act at the Pi. A tap ended after six listings (or stopped because its count couldn't be
read) is ended for good: its mark says so whatever count or round it holds (the ended state is read before
any other field, so a damaged round or count beside it is only logged), and it's never counted on or carded
again. A struck mark whose count couldn't be read is kept in a "no count" state, read ahead of any count beside
the journal, and stays that way: such a tap, if it's ever listed again, is stopped with its own card rather
than counted from one or from a count that appears beside the journal later; only a requeue clears it. (A mark
whose count is damaged without that state is damage, and counts on from beside the journal.) Once, at a start,
marks written by earlier builds are put into this form (an ended mark at the old count of seven; a struck mark
written as nought, which takes the count beside the journal, is ended at six when that count is over six, and
gets the no-count state when there's none). Requeue checks the tap's journal
lines carry one press for that very key (otherwise it's refused and stays set aside); a tap with an outcome
gets its strike back with that press and is only crossed off. One with none goes by its journal alone: if it
holds an intent, or any other sign the tap was started (a read, a delivery, or a line that can't be read but
names that tap by a whole field: its whole key, or its press's id, with its custom id where that's still
whole; another tap's line never counts), it goes back as outcome unknown (an intent is added when none can
be read; if the records then refuse the requeue, it says so and the tap stays set aside, and that intent gets
no card while it is; a later requeue uses that same intent rather than adding another), so Harness reads
your calendar for it and gives a card, *Go ahead* at most, never acting by itself; only a journal that reads
whole and holds that tap's press and nothing else sends it back as never acted on; a journal that can't be
read is refused and the tap stays set aside. If the unverified outcome itself can't be
written to the tap journal, the tap's next read is put off in the records on the same 1, 2, 5, 15, 30 and
60 minutes, at a start too, so your calendars aren't read for it at every tick; when the records can't take
that either (a full or read-only card takes both down at once), it's held in memory on the same schedule
and kept in a small file beside the tap journal (`<journal>.reread`), so a start keeps the schedule. Starts
while a tap is put off that way are counted in that file, and after three, one card says Harness has
restarted several times without saving where it got to and reads that tap only now and then. The log line
about it is said at most once an hour, by the time kept in that file. When even that file can't be written,
a start waits one step of the schedule (a minute) before reading such a tap, so a crash loop doesn't read
your calendar at every start, and Harness's health (what Cain's watch reads), its status page and the
digest's standing problems say it can't save where it got to with a tap, with the log saying so at most once
an hour; that clears once the file takes a write again. None of those needs a write: the health and the status
page are built in memory and the status text and the digest's composition only read the records (tested
through Harness's own digest composition, with its calendar, input and digest lines all there, the Family
ones included). The digest
still needs its message queued in the records to reach you, so while the records refuse writes the health and
the status page are where it shows; the smoke run checks that by hand. An exception's message is scrubbed
where it's kept or shown: the tap journal's writer, the records' writers, the set-aside tool's copy and the
log's handler all scrub it, as does every other place Harness turns an error into words. Every key Harness
holds, auth headers, JSON fields named for a token, secret, password or refresh token, long random-looking
strings, and a web address's query and user part are replaced, in an older journal line's error too when it's
copied. Words shown to you (a "Nothing changed" refusal naming your event, a stopped part's words) get only
Harness's own keys and the link's token replaced, never the patterns, so an event called "Token: pickup"
reaches you as written. Those words are a type of their own in the code, built only from Harness's own
wording and your events' fields; the refusals that carry them keep their message as that type, and anything
else handed to that light scrub (an error's text, a calendar service's answer, plain text) gets the whole scrub
instead. That type can only be built by its factory (a fixed template filled with your event's fields) or a
refusal's message, and the records' and tap journal's writers go by it too: only that type keeps your titles in
the field for your words. A record kept as text keeps that type with a tag beside the field, written only from
the type itself; the records' writer gives a tagged field the light scrub and anything else there the whole
scrub (other error fields are scrubbed whole before the record is written), and reading the record back gives
the tagged words back as that type, so a title like "Token: pickup" saved, read back and shown on a card
reaches you as written. That type copies and pickles like any text. The source check finds the light scrub by
what it was imported as, under any name, and flags any other way of building that type; it reads every module
of Harness, subpackages included, and refuses the ways of reaching the scrub it can't follow (a star import, a
lookup by name, the scrub module or its protected names rebound other than by a plain name, passed on as an
argument, or subclassed), and, anywhere in Harness, dynamic imports, lookups in the module table, exec, eval,
compile and a function's globals. It knows the scrub module by its full module path, so a file of the same name
elsewhere is checked like any other. The tag is honoured only in text the record writer's own serialiser wrote:
the records' writer drops a tag from any other text (plain JSON, or text from outside) before it scrubs it, so such
text gets the whole scrub and never reads back as your words, and the source check flags a record written as plain
JSON that carries your words or the tag. That's what's enforced: the check is a source scan, not a sandbox. A source check makes sure no error, traceback or service answer is built into them, and that the light
scrub is only ever handed one of those refusals. The source check for errors covers format calls, an error's
attributes, joins over its arguments, traceback formatting, the message of a refusal raised with it, and a name
it's rebound to (simply, in a tuple, or by adding to it), and counts a call as logged or scrubbed only when it's
made on the logger or the scrub itself. A tap that
settles normally clears its put-off read in the same transaction as
its card. A message's outcome for the fixed card is checked before anything is queued, and the message, its
key and its outcome are written together or not at all; if undoing a failed write itself fails, the records'
transaction is gone (rolled back in full, or its connection opened again so later writes still commit), and
a distinct "transaction aborted" error, with the first error as its cause, ends that tap's step: no caller
can catch it as an ordinary error and go on writing as if its transaction still held. Each tap is its own
boundary, in the running loop and at a start: that error (after the rollback or the reopen) puts that one tap
off on the 1 to 60 minute schedule and the next tap goes on; only a reopen that itself failed ends the tick,
and a start's replay cut short is taken up again from the running loop once its time comes. A start's replay
that puts off more than one tap comes back for the earliest of them each time, until none is left, so a tap
carried over from the file beside the journal is never left for the next restart. An outcome-unknown tap the
replay skips as not due yet is left to the running loop only when the tap journal holds its next read;
otherwise the replay comes back for it at its due time, so it's settled without a restart. No catch of every error
anywhere in Harness swallows that one: each ends by raising it or by handing it, by name, to the code that
raises it (tested, with no list of exceptions). A calendar write's own thread hands its error to the caller
waiting on it and signals that it's done whatever happens, so the caller always returns. You're told a tap waits only once that note is queued, so a note that couldn't be
queued goes at the next read, or after a restart. A tap whose decision never reached the records, read
while your calendar can't be read, says so: its *Go ahead* reads first, and if your calendar still can't
be read nothing is done, you're told plainly, and the same *Go ahead* comes back on a new card that reads
again when used.

The policy split, and why: an add that never landed in Google across a restore gets no *Go ahead*,
because nothing at a fixed id can't be told apart from an event added and deleted since; a tap whose
decision never reached the records does get one, because no approval used up is not ambiguous: nothing
it leads to ran. Only an error before the intent, or a calendar's own answer turning it down,
is a refusal. A tap on a choice that writes a calendar names its identity too: *Add anyway* the fixed ids
its adds are written under (made from the receipt it came from, so the same tap taken again writes to
the same ids, and the writer reads that id before writing: a read that can't answer means nothing is
added, and a duplicate id from Google (409) or from iCloud's `If-None-Match: *` means it's already there
and nothing was written), *Undo* and the Family *Undo* each event, the version the change left it in
(Google's etag, iCloud's ETag) and the state it must read in afterwards. A read finding any other version
says it changed since and Harness can't tell, with no *Go ahead*, and the Undo writer itself sends
If-Match on that version, so an edit of yours since is refused by the calendar, never overwritten (a day
of a series whose content still reads exactly as the change left it is the one exception: another day's
change gives it a new version; that compare covers every field an Undo could write: title, times,
repeat, description, location, guests, reminders, conference details and private properties, so an
edit of yours to any of them leaves it alone). An Undo step with no version recorded for what its change
left (journaled before Harness kept one) gets no automatic undo: its receipt says so and asks for the
change you want on a new card to review, and the log notes where the old content compare would have
applied, so the smoke run sees it. A write found landed late has its version read and recorded then. *Go ahead* is offered on an allow list: only for a kind that carries a readable
identity, or one declared as changing only Harness's own records; any other kind, a new one included,
gets none, and its card says so. A refusal's outcome and its note
are written before the note is posted, and the note's delivery after it, so after a restart a refused
tap is never taken again and its note goes again only if its delivery wasn't recorded; a tap is struck
off only once its outcome is recorded and its note delivered. A tap's age is read from Discord's own
stamp in its id, bounded by the journal's own time: where the two differ by more than two minutes the
journal's is used. While the clock is flagged as behind the records the age is unknown and the tap is
reported, not taken; if that tap was on the clock card, the card is posted again. Across a restore (the
swap applied at that start) nothing written in the journal is taken by itself. For each tap that may
have reached a calendar, the calendar is read first for its effect by that identity; one it shows is
marked done, with no button (an Undo already done is said by what it leaves: the event gone, back, or
as it was). A Google event read as cancelled at its fixed id was added and deleted since: its card says so
and has no *Go ahead*, and nothing is put back. A repeating add is read by its fixed id the same way:
there is done (and left out of a *Go ahead*'s run); nothing there, or read as cancelled, is absent, with
no *Go ahead*, and it's never written back (on Family a PUT with `If-None-Match: *` to an address you
emptied would succeed). An add with nothing at its fixed id (Google answering 404
or 410 there, or an empty Family address) can't be told from one added and deleted since: its card says
Harness can't tell whether it was added and taken off, with no *Go ahead*, and it's never added again
from there. A change of several parts is read part by part, each Gmail removal by its own bound event
only: its card names which are settled, and its *Go ahead* does only the others. Which parts to leave out
is read again just before that one run and then forgotten, so a later run of the same change leaves
nothing out on an old read. Then one
message counts the rest by what's recorded (carried out before the records were put back, can't tell,
not carried out) and points at the cards below it; the newest ten each get a card that says which (a
tap whose time can't be read always gets one, marked "time unknown"), and any older ones are listed in a
second message by time and state. *Go ahead* reads the calendar again first: if the change is there it
does nothing more; otherwise the tap
goes through the usual checks on the records in use, and the write itself reads the event's fixed id
or version first, so nothing is made twice. While Harness runs degraded without its records a tap is
refused at once and you hear it through Cain's link. The tap journal is a required part of the
handover service: the App doesn't start without it. No card of Harness's names a button in its prose: where a card has one,
it says what "the button below" does. If Cain's link refuses a card all the same for telling him to use
a button it doesn't carry, the card isn't dropped: it goes once more with only the sentences the link's own
rule would refuse taken out (its imperative patterns and its label finder are mirrored from Cain's gate
rules: the verbs it looks for, labels across a line break, quoted and bold labels, every label it knows;
both sides run the same shared cases), so a sentence that merely holds the words stays; if nothing is left,
or the card's head went with them, or the link turns it down a second time, a fixed card goes instead, in
fixed words only (when it was written, whether it's about a message of yours, what happened where the card
carries it, from three fixed phrases: done, not done, or Harness couldn't verify how it went, and that its
full words couldn't be shown), with the card's own buttons, so a card is never lost to a refusal. Every line
of it, each phrase included, is in the shared cases both sides check against the link's own rule, and each
use is logged, so how often it's needed shows. The refusal is recorded in Harness's log, and the link writes its own gate-report
entry. A write from any other thread while the hold is on is a bug: the tests fail on one at once, and in
the App such a writer waits in bounded slices, logging each and trying again, and gives up after five
minutes with an error rather than hang. The hold is always released, even when what it holds fails. The
checkpoint and the online backup run under the hold strictly before the migration's transaction begins,
never inside one (Harness refuses that order), so the checkpoint can't find the ledger locked.

Free space is checked before the dry run's copy and before the backup: room for two copies of the ledger
and its log plus 16 MB. The ledger is checkpointed first (`wal_checkpoint(TRUNCATE)`, folding the log in
and emptying it) and the size is the main file plus its `-wal`. Records a restore set aside
(`harness-replaced-*`) take room too, and a refusal for space says how much of it they hold. Without it nothing is copied (never a half-written file) and the ledger waits as
above, saying "there isn't enough free space for a copy of the records" with how much is free and needed.

Just before it migrates, Harness takes a restorable copy of the ledger after a checkpoint, with SQLite's
online backup API (never a plain file copy), beside it in `/data`, named
`harness-before-s<schema>-<build>-<time>.sqlite`, keyed by the source schema version and the build. The
copy is checked before anything moves: SQLite's integrity check on it, and its rows per table against
the live ledger; a copy that fails either means nothing is migrated and it waits as above. No new copy
is taken when its content checksum (computed on the backup file itself) matches the newest one's
(repeated attempts after a failure), the newest three are kept, and the oldest at each schema version is
never deleted until a later migration has succeeded and the App has run on it for a day of run time.
Run time is summed in the ledger from the monotonic clock, never the wall clock, and nothing is deleted
while the clock can't be trusted (earlier than the newest time the ledger recorded, or not set yet).
Events stamped before 1 January 2026 (written before a time sync) never count for that rule. While it
holds pruning up, Harness's page and Cain's `/health` (`migration.pruning_stalled`) name the record
that holds it (its number, kind and time), and when the clock is behind it by more than ten minutes you
get one card with *Use the clock as it is now*: your tap takes the clock as right, records up to then
stop counting for the rule, and pruning goes on. Cain's `keeper.sh fastpath migrate-clock` only posts
that card again; nothing changes without your tap. A
dry run dated later than now counts as none. The schema steps are numbered; a duplicate or conflicting
step number (a ledger that recorded another step under the same number) is refused, and the ledger waits
as above.

To restore one, by its schema version and build: Cain's `keeper.sh fastpath migrate-restore <schema>
<build>` on your say, which only posts you a card; your *Put them back* tap does it. With the App
stopped, or while it runs degraded without its records, `python3 -m harness.migrate /data/harness.sqlite
--restore <schema> <build>` does it from the command line. It takes the same kernel lock Harness holds
for as long as it runs (an exclusive `flock` on `/data/harness.lock`, beside the records on the same
volume) from finding the backup until its marker is on disk, and refuses when it can't get it (Harness
is running normally), and says so. Harness takes that lock before it reads any marker, so a start while
the command line is staging waits for it (up to two minutes) and then finds the staging whole. A
Harness running degraded because its records couldn't be opened lets the lock go (it never touches
them), so the way back doesn't need the App stopped: stage the restore, then restart the App. Either one never touches the live ledger: it checks the backup and writes only a staged
file beside it (`harness.sqlite.restore`) and then, last, its marker (`harness.sqlite.restore.json`).
All swapping is done by Harness itself at its next start, before it opens the ledger: it writes a swap
marker first, checks the staged file again (`PRAGMA integrity_check`), moves the ledger it replaces
with its `-wal` and `-shm` files to `harness-replaced-<time>.sqlite`, `-wal` and `-shm` (named as SQLite
pairs them, so the kept log stays with its file; never a stale log left beside the restored file), then
renames the staged file into place, which is atomic. Each step is durable across power loss, not only a
stop: the folder is fsynced after the marker's rename, after each of the three moves, after the final
rename and before the marker is cleared, and each finished step is recorded in the marker, so a resume
never repeats a move. A stop or a power cut between any two steps is finished at the next start (one
that fails its check there is set aside and the old ledger put back, also step by step). A move is
never made over a file that's already there, and nothing at the records' name is opened beside a
`-wal` or `-shm` it doesn't own; either one stops the start, which runs degraded and says why. The
refusal is recorded in the swap marker with the files that caused it (if that write fails, the page and
the command line say the refusal wasn't recorded, and the old marker stays whole). Each start looks at
the refusal again: once the files that caused it are gone, it clears and the swap goes on. With the App
stopped (or degraded), `python3 -m harness.migrate /data/harness.sqlite --set-aside` sorts it: what it
moves comes from the swap's own recorded steps and what's on disk, never from names in the marker, and is
only ever a `-wal` or `-shm` at the records' name that isn't theirs. A marker naming anything else (the
records' own file or log, the staged restore, a kept set, anything outside the folder) is refused by
name and nothing moves. It lists them, asks you to type yes, copies each into
`harness-set-aside-<time>-<n>/` beside the records (a new folder each time), checks the copy byte for
byte, only then removes the original, and clears the refusal, so the next start finishes the swap. A
copy or fsync that fails (a full disk, say) or a copy that doesn't match takes back what it made, the
partial copy and the folder, leaves the originals and the marker as they were, says why in plain words
and exits non-zero. It can be run again after one cut short: its progress is kept beside the swap marker
(the folder chosen and, per file, the copy's checked digest and whether the original was removed),
written whole (a temporary file, fsynced, renamed, and its folder fsynced, as every such record has been
since an earlier round), and each checked copy has its digest noted beside it in the folder too. A
progress record that's truncated or unreadable is rebuilt from those noted digests (each copy read again
and compared) and from which originals are still there, rather than stopping. A file with neither a good
copy (never checked, or no longer matching) nor its original is never dropped silently: the loss is
written into the progress record, the answer names that file, and nothing more is moved, the swap marker
and the live records left as they were. A copy with no digest note can't be checked, so it's named as
unverified, never skipped; the same holds for a progress record that reads whole but has no digest (null
or missing) for a file: it's never trusted as checked and never a crash, and the answer names it. If a lost file isn't needed, `python3 -m harness.migrate /data/harness.sqlite
--set-aside --accept-lost <name>` records it as accepted (moving nothing, the swap marker and the live
records untouched), and the next `--set-aside` finishes the rest without it; a name that isn't recorded as
lost is refused. This is the command line's alone; nothing of it runs at a start.
A swap marker that can't be read (damaged or cut short) is never deleted and
nothing is moved: the start runs degraded, and the page lists the files at the records' live and kept
names, as `python3 -m harness.migrate /data/harness.sqlite --swap` does, for sorting by hand. The marker
itself is always written whole (a temporary file, fsynced, renamed, and the folder fsynced). If a start
waits the full two minutes for a restore being staged, it runs degraded, shows the wait on its page,
tries the lock again every 5 seconds and starts normally by itself once the staging is done. While
degraded, Harness posts one note to you through Cain's link, tried again after 1, 2, 4 minutes and so
on (at most 30 minutes apart) up to ten tries; if none goes, its page says "Note not delivered". The restored ledger is migrated again on that start, with rows intact, rehearsing itself as
any install does, so it doesn't need a fresh *Run check*.

Once your tap stages it, Harness is fenced and takes nothing new until it restarts. The fence is a mode,
not a held lock: any ledger write then fails at once with a plain reason, while sending messages already
queued (and marking them sent) still works, through the ledger's one outbox-only exemption (a private pass only the outbox's own method hands over: a guard against a stray flag or wrong argument by accident, not against code set on getting past it). A card with
buttons isn't sent while fenced, so no button is ever dead; a tap meanwhile gets the restart answer.
After the restart, the swap sets those records aside, and every message still waiting in them (a card
held by the fence among them, even one made in the same moment as the restart card) comes back once,
without its buttons, which belonged to the records set aside; nothing asks again for it, and one whose
buttons had already run out says its time has passed. If the restore isn't used after all, it
goes out from the records as they are, its buttons bound. The loop's
heartbeat and the clock check keep running while fenced, and the page and `/health` say fenced beside
the loop's own beat, so a stuck or stopped loop still shows as stuck. A request or a tap is answered at once that it's waiting to
restart (never queued), and one card asks you to restart the Harness
App now (Settings, Apps, Harness, Restart). The card says how old the backup is and how many held
requests, buttons not tapped yet, writes still being confirmed and changes you could still undo are in
the records it sets aside. Once the restored ledger opens, the requests that were held in the records
set aside come back to you, one message saying the records are back and then one per request, ready
to copy into the calendar app. The kept ledger is opened read-write once first to fold its log in, so a
request committed only in its `-wal` comes back too. Which have gone is recorded beside the kept files
(`harness-replaced-<time>.sqlite.postback.json`, naming each before it's posted, and the ledger records
the post in the same transaction), so a stop at any point neither repeats nor loses one. Every kept set whose own marker doesn't say done is
posted back, oldest first, so two restores in a row with the first post-back cut short bring both sets'
held requests back, once each (a post recorded in records set aside since counts only if it was
delivered from there; one recorded the older way, without its message, counts only if that set shows
the very post delivered, and is otherwise posted again, once). A kept set is pruned only once its own marker says done and the records aren't
waiting on a move; one that isn't stays, counted in the space check, and the latest is always kept. The page and `/health`
show a staged restore meanwhile. The copies beside the ledger live on the same device: a Home Assistant backup
is the off-device copy, and one is recommended before installing (the Ship job takes one first).

## What your mail asks of you (a read-only trial)

With the `mail_judge` option on, Harness judges each new email in your inbox from who sent it and its first
lines: it needs you, it belongs on the calendar, it could be filed, or it should be left alone (always that
when it isn't sure). Nothing is done with a call: your mail is only read, no calendar is written and no
message is sent.

**What leaves the Pi when it is on.** For each new email in your inbox, three things go to the same pinned
Claude model as the rest: who sent it (the From line, up to 200 characters), the day it was sent, and the
first 600 characters of its text. The subject is not sent. Nothing more of an email is ever sent, whatever
the model or the email says. The option is off until you turn it on, since this is the first lines of every
email, where the date reader sends only the mail it picks.

**What is kept.** For each email, a hash of its Message-ID, the call and its score. For the three days until
a call is scored, Harness also keeps where that email is in your mailbox, when it was judged, what kind of
mail it was called and whether it was already answered or starred; that row is deleted when the call is
scored. If no check gets to it within a few hours after the three days (the trial off or paused, or the
mailbox unreadable), the call counts as "no sign either way" and the row is deleted all the same. After that
only counts are kept. The sender, subject and text are never kept or logged.

**How a call is scored.** Three days later each call is checked against the signs you left: a reply or a
star that came after the call, or a date the date reader found in the same email. These are hints,
not proof. A sign counts for a call or against it; an email with no sign, one that has left your inbox, or
one that was already answered or starred when it was judged counts as "no sign either way". The status page
shows the counts, the last good read and check, how many calls are waiting, and, when the trial isn't
judging, why and since when. No email is named there or in the log.

**Spend.** Judging stops for the month at $5. Before each read, Harness sets aside in its ledger the most
that read's model attempts could cost, and asks the model no more often than that. If Harness stops in the
middle of a read, or an attempt gets no answer so its charge can't be known, what was set aside for it stays
counted as spent. Scoring needs no model and goes on after the limit is reached.

**If it stops.** A limit or a pause is shown on the status page. A failure that lasts six hours (Claude not
answering or giving an answer that can't be used, a missing key, a mailbox that can't be read, an
unexpected problem) is told to you the same way as any other input that stops. Only an answer with exactly
the three parts of a call, each of the right sort, counts as a call. Any other answer (refused, cut off or
malformed) is never counted as one: what it cost counts, and that email is asked about again on the next
read. After three reads in a row with no usable answer for it, that email is passed over: it gets no call, is
never checked, and is counted apart on the status page, and the trial goes on with the mail after it. A
failure while the trial is off is only logged. A refused Gmail app password is told at once by the mail
reader, which uses the same password.

## Dates from your mail

With the `mail_dates` option on, dates in your mail go on your calendar. Deadlines, last
days, renewals and the like are free all-day entries with no reminder, so nothing reaches work. An
appointment the email gives a time for is a real appointment: it's busy, so work and Family see it,
at its time with your usual reminder, and at the street address that email gave, or that another
email about it gave (the same sender, day and time). Timed appointments already written free are
made busy, their own emails are looked up once for an address, and the next digest names them. A
rescheduling email moves the entry, with its own address. An entry you've changed is yours and
left alone. What lands or moves is told in one message with *Undo these* once a read of each entry
finds it as written. If three reads don't find one, or half an hour passes without one that does,
the message says it was written but not confirmed, still with *Undo these*, and the next digest
names it. An entry that moves is told again, and *Undo these* on either message takes it off. Since
0.29.24 a new time on the same day asks and moves the same way, with its length kept; there, *Undo
these* on the second message puts the old time back.

**What leaves the Pi.** An email that may carry a date goes to the model only when its own words, or
its subject, give a day that may be still to come. The Pi looks for that itself, first. A day with a month counts. With no
year it counts up to ten months ahead, since one from the last two months is more likely gone by. So does a day said in words,
counted from the day the email was sent: today with a later time, tonight, tomorrow, "this Friday". When the words don't settle
which day ("Monday", "next Thursday", "on Wednesdays", "within 30 days", "the 9th"), they count as a day to come.

An email from school or about a child has to pass three more checks, and stays here if it fails one. An email counts as that
when its sender is in `school_senders`, or when its sender, subject or own words have "school" anywhere, also inside the sender's
address, a word like teacher, student, parents, families, "your child" or "grade 2", a pediatric word, speech or occupational therapy, an
IEP or 504 plan, or an evaluation together with a word for a child. Therapy alone doesn't count, since that can be your own.

- **It was written to many.** The first greeting in its first five lines names a group: "Dear Grade 2 families", "Hi everyone in
  Room 4", "Hello all families". "Dear parents", "Dear families", "Hi all" or a name stays, since a teacher can greet one
  child's parents that way. So does an email with no greeting. A school's initials count ("Dear MPLS families"), so a surname of
  three or four capitals would too. A mailing list's marks in an email don't count, since a note
  about one child's absence can carry them too.
- **It names none of your children.** List their first names in the `children` option. A longer form of a listed name counts too, but a short one
  has to be listed itself. This check covers all other mail too.
  While the option is empty, no email with one of the words above leaves the Pi. One with none of them, and no private word, still
  can, also when it names a child: a coach's "Rae's game moved to Saturday" is one. The option is never shown in a message, on the status page or in the log.
  A line about an email does give its own subject, with a name if one is in it.
- **It has no private word,** like absent, behind, struggling, an evaluation, upset, ill, nurse or unpaid. Such a list can't be
  complete, so it's only the second lock. While `children` is empty, this check covers all other mail too, your own doctor's
  included. Once the names are in, your other mail is sent also with such a word in it, or your own appointments and bills would
  no longer reach your calendar. A note on a child's health that has none of the words above, and doesn't name one of yours,
  is other mail too.

Any email from a sender in `school_senders` is looked at whatever its subject.

**What you're told.** Since 0.29.22 you hear about an email only when it may change your plans and needs you: a card with
buttons, a question that names the days, a school email that says something is called off or moved when Harness can't tell
which day that's about, and the line for ordinary class days left off (below). An email from school or about a child (from a
sender in `school_senders`, or one the gate takes for school or naming a child) is still said when it says something is
cancelled or moved and gives no day, when a part that wasn't sent gives a day to come (also a day a card already has, as a
second thing can fall on it), or when it couldn't be read. "Says something is cancelled or moved" counts all of the email
the App holds, the part that wasn't sent included, so a cancellation under "Thanks," is said too. For an email that was read
and only its part that wasn't sent is why it might be said, only that part counts (since 0.29.22): a move already read, with
its card, isn't said again because of a signature under the closing. When a part that wasn't sent
is why it's said and the email says something is cancelled or moved, its line says just that (since 0.29.22), with any days that
part gives after it, not that the part gives a day. One that stays here because
it names a child or isn't plainly to all families is said, in its usual line, when it gives a day to come or says something
is cancelled or moved (a day, since 0.29.22), or, since 0.29.23, a day in words Harness can't place, like "next Friday",
"tomorrow", "this weekend" or "on the 12th", in its subject or its own text (not in a signature or a quote under its closing).
A day gone by, like "last Friday" or a "today" with no time still to come, doesn't count. One kept by a build before 0.29.22 carries no mark for cancelled or moved, so it
is said once after the update, by design.
One that stays here for a private word is always said, as before, so a cancellation in it reaches you.
Those lines come at once when a day may be today or tomorrow, else in one message a day, never at night. While `children` is empty, you're asked for the names once a week.

**What you're not told.** An email that stays here because it names a child or isn't plainly to all families, gives no
day, not even in words (or only one gone by, or only under its closing), and says nothing is cancelled or moved, and, from any other sender, one whose only day is in a part that's taken
out below, one that was read while a part that wasn't sent also gives a day, or one the model couldn't read; and from school,
one that gives no day to come and says nothing is cancelled or moved. None of these sends you a message. An email that stays
here puts nothing on a calendar; the part of one that was read may still get a card or an event as usual. A store card statement, an advertisement or a receipt was mostly
this. Each is only in the App's log, one line with the reason, the sender's domain and the subject cut to 80 characters
(for an email with a private word or a child's name, and for every email while `children` is empty, "(subject withheld)" on
each of its lines). The days themselves aren't in the log. If the App stops between keeping that record and writing the
line, only the record (the `mail_unread_quiet` event, with the email's id) remains, and the line is not written later.

What is sent is the subject, the day it was sent and the email's own words, up to 5,000 characters.
A longer one is cut after a line, a sentence or a word, never inside a day or a time. Who sent it, email addresses, links,
attachments, a disclaimer and an older email quoted below are taken out first, and so is any sentence with
a video call's link, number or passcode. Nothing under "--" is sent, and nothing under a short closing line, like "Thanks," or
"Thanks, Ana". Any other name inside the email's own sentences is sent, and so are a name and a phone number at the end of
an email with no such line. An email that opens "Thank you for your order" ends there, so it isn't a card; from school it gets a line with its day.

With `mail_dates` off, no email is read for dates and none is sent. Turned on again, it carries on from the last email
it had read. (Judging what each email asks of you is a different option, `mail_judge`, off unless you turn it on.)

An email Gmail won't give, or that the model doesn't answer on, is tried three times, then passed over. For one from school
or about a child you get one line about it; any other is only in the App's log. One whose words Gmail never gave is said
whoever sent it, since nothing in it could be checked. A dropped connection doesn't count as a try.

**The kids' dates go on Family, never your Gmail.** A date from the kids' school, a teacher, a
coach or the kids' doctor, in an email that may leave the Pi (above), gets its own card naming the Family calendar, with
*Add to Family* and *Skip*. Your tap puts it on Family as a calendar change, with its receipt and *Undo* (the
`calendar_changes` option has to be on for that write; while it's off, the card has no *Add to
Family* button, only *Skip*, and one line says why). When only who sent it hints at the family (a
school's address on a note about something else), the card offers *Family* and *Skip*: a date from
a school-type sender never goes on your Gmail. Everything else is yours and goes on your Gmail
calendar as before, and its message says so: "From your mail, on your Gmail calendar".

**The school's and teachers' dates go on Family with no tap** (the `school_dates` option, on unless you
turn it off; `mail_dates` and `calendar_changes` have to be on too). You get one message for each email,
with one *Undo*, once a read of Family finds the events. From 10 PM to 7 AM the event still goes on and only the
message waits until 7:00, unless it's about the next day. All of this has to hold, or the date keeps its card:

- Two readers agree. The first model lists the dates and says whether each is the kids' own school's or class's. A
  coach, a team, a camp, a doctor, a seller or any doubt isn't that. No word in a title or an address decides it. A
  second, stronger model then reads the email afresh for each date, and is sent no more of it than the
  first one (the numbered sentences below are its own words again). It says whether the thing is on that day, is for these families, and has nothing in the email that leaves
  it open: moved, called off, corrected, or passed on from someone else. "Details to follow" leaves the day itself
  settled. If the second one can't be reached, the date keeps its card. So does one that comes up when this month's Claude
  budget is used up, or after three minutes on the same email, or that something goes wrong with; the email's other dates
  go on as they would. A date that can only be a card (a sender that isn't proven, a reply, a part that wasn't sent, a number
  or an address in its name) isn't put to it at all.
- The second reader quotes the words that put the thing on that day, and Harness checks that those words are in the
  email and have that day in them. A date has to be on the weekday it's written with, and to have its year when it's
  more than 180 days off. A day in words has to be the only one they can mean, counted from the day the email was sent:
  "tomorrow", "this Friday" or a plain "Friday" is, "next Friday", "on Fridays", "in two days" or "Friday the 9th"
  isn't, and none is in an email sent before 4 AM. When its sentence writes the date, the quote needs all of it. The quote is read where it stands in the email, with all of the date
  around it: "Friday" out of "next Friday", or "Nov 9" out of "Nov 9 or 10", isn't enough, and a quote with two days in it
  keeps the card, but for class days listed in one sentence (below).
- The time goes on only when both readers give the same start and the email's own words by the quote give that one and no other,
  as this thing's start. That takes a sentence that opens with the thing and has the time right beside its day ("The fair is
  Nov 9 at 6 PM", "Fair: Nov 9, 6:00 to 8:00 PM") or after its own "is" or "starts" ("The fair starts at 6 PM on Nov 9"), or an
  invitation like "Join us Nov 9 at 6 PM for the fair". Any other time, like "ends at", "doors open at" or "pick-up at", gives
  none. The second reader isn't told what the first one read. Otherwise the event is for the whole day, and the message says its time wasn't clear.
- The month's budget has room for the most an answer can cost.
- The quote's sentence has no second day, as far as Harness has words for days: "Rehearsal Nov 9, concert Nov 10" keeps both
  cards. A weekday with no date has no "next week" or "week of" above it, and no date just above it.
- No word for a week, a weekend or a month leads to the day within a few words: "the week of Nov 9", "the week that starts
  Nov 9" and "next week on Nov 9" keep the card. A week that is the thing's own name, like "Spirit Week", doesn't.
- When the email has more than one day, the sentence has a word of the thing's name, or the one right before it does, if that
  has no day. Words like "day", "class" or the school's name don't count. A sentence with
  another day that names nothing, like "Nov 16: new date" or "The new date is the 16th", keeps the card for all of the email's
  dates, whatever the second reader says. Its words don't count when they're days, times, small words like "the" or "new", or
  the name of the date itself or of something found for another day. So does the name of anything found beside a day that
  isn't its own, like "The fair is now Nov 16", even when that day is only a rehearsal. A thing's own name never explains another day, so
  "The book fair is Nov 16, and so is the concert" keeps the card for a concert on Nov 9.
- A changed day that doesn't repeat a name, like "We'll hold it on Nov 16 instead", rests on the second reader alone.
  To code it looks like any other thing on another day, such as "Teachers train on Nov 13", which holds nothing.
- No word like "cancelled", "moved" or "delayed" stands anywhere in the email's own words or its subject. One keeps the card
  for all of its dates. Harness knows a fixed list of these. Any other way to say it is for the two readers to catch.
- Gmail proves who sent it, read as strictly as for an emailed invitation update, and it's a new message of
  theirs: not a reply, a forward, a quote, from a list others can post to, from a group or mailing list (a `List-Id`
  header), or sent by someone else on its sender's behalf (a `Sender` header with another address).
- The address is on the `school_senders` option: only that trusts a sender (0.29.4, round 2). A school's dates
  go on by themselves once its address is in the list; any other sender asks every time. The option holds exact
  addresses, or a school's own whole domain (`school.example` means addresses ending in exactly
  `@school.example`, never a subdomain or a longer name), with commas between. A mail service or a sending
  platform many people share (Gmail, Outlook, ParentSquare, Remind and the like) is refused as a domain, so list
  the exact address there; the log says how many entries aren't used, never which. The card for an address
  that isn't listed covers the whole email and shows the address it was sent from. *Apply* adds only that
  card's dates and never trusts anyone, and neither does a tap on any other card, a name, or a domain nobody
  listed. *Undo* takes the events off and changes no trust.
- Nothing like it is on Family or your Gmail that day, by the same name, a name that shares a word, or
  another event on at that time, and your mail didn't give it before. One you undid, left off or took off
  isn't added again. The same name at another time, or with another number (two children's conferences), is
  never passed over: with another number both go on from one email. At two times on one day each asks, and so does a
  second one from another email.
- The email has at most 10 such dates, and the day at most 15. Past either, one card covers the whole
  email (the first 15 of its dates).
- Every sentence gets a plain no from the second reader. Code numbers each sentence of what is sent, the subject too, and
  asks whether that one leaves the thing, its day or whether it happens open. No word decides it, so "if you have questions,
  email me" holds no date. A yes, or a number that's missing, extra, given twice or not a plain yes or no, keeps the card.
  So do more than 40 sentences.

**What's left off on purpose:** a class or session that meets as usual, with nothing for the family to do or bring. It
gets no event and no card, since the school days are already on Family. You're still told: one line for each email, with
its subject and the days left off, in one message a day, or at once when a day is
today or tomorrow, never at night. That holds when the email's other dates went on or got a card, and the same email
isn't said twice. So a day taken for a class by mistake, like a term's first, is never lost.
A class is left off only when the second reader's answer is as clean as for a date that goes on, its quote included, and the
email is from a proven sender in `school_senders`. With anything else, like "class may not meet Friday", it's a card. One that's moved,
cancelled, extra, somewhere else, may not meet, or asks for something is not ordinary: it goes on, or you're asked or
told. Homework, tests and due dates go on like the rest. A day with no school isn't an event either. Tell Cain if you
want either of these on.

**Several days in one sentence** ("Pottery is on November 5, 12 and 19") are left off, in that same one line, only when the
first reader found each of them as a date and the second calls each a class, and the sentence is a plain list. From its
first day to its end a plain list has only days in order, commas, "and", weekdays that fit, times, rooms and grades, and each
day has the same time, room and grade, or none. One that stands before or after the whole list, outside brackets, counts for
all its days; else it counts only for the day beside it. Anything else makes one card for the sentence, not one for each day:
any other word ("and 19 with a family exhibition"), any other mark between two days ("5, – 19") or at the end ("and 19?"), another room or time for one day ("5, 12 and 19 (5 PM)"), a day the first
reader missed, a list that starts over with a time ("5 and 12, and December 3 at 5 PM"), or a count ("for 12 children").
A number after a higher one has no
known month, so "December 17, 31 and 7" asks and says "the 7". The card names every day the sentence gives, and so does the
line, with a day that has gone by (before the day the email was sent). If all the days the first reader found are already on
your calendars, one line names the ones it missed. *Apply* puts the days it lists on Family, *Leave it* puts them on no calendar.

The title is the one the card would show, never with a link or a phone number, and the event carries nothing
else from the email. *Undo* leaves an event anyone has changed alone, and says so. A later email that moves
or cancels a school date changes nothing on Family by itself, whoever sent it. You get a message that says
what the email moves or calls off, with a move's new day, its old one when the email writes that out, and
the address the email gives as its sender. *Apply* on a move puts the new day on Family; an old one that's
there stays until you take it off. A cancellation has no button: if the event is on Family, it's still
there. When the email's sender isn't proven, the message says so. If
Family doesn't confirm a date within a day of tries, the line says not to count on it.

Right before each date that no tap of yours approved goes on, Harness checks again that `school_dates` is on, that
the address is still in `school_senders` and that nothing like it has turned up on your calendars (only the
events Harness itself wrote from the same email's other dates, known by their own id, are left out of that);
if any of that fails, the date gets its card instead. When an email read before 0.29.4 is read again, each date
takes back its old record only one to one, by its time; when an old record has no time and two dates by that
name match it, they ask. A date you approved with a tap goes on as you
said. If a date's day goes by while Family isn't answering, nothing is written late: Harness looks for it, and
tells you it's on (with *Undo*) or that it never saw it there, only once Family answers plainly. While Family
can't be read it keeps trying, and after a day of that it says Family couldn't be read, with *Undo*. At night
that waits for the morning message. An
*Undo* that Family doesn't confirm within a day of tries says "Couldn't take this off Family; it may still be
there", with an *Undo* to try again. An email with more than the 5,000 characters that are sent always asks. So does one with anything
struck through, another email attached, a quoted email or a disclaimer with any words in it, or video call details that say
more, since no reader is sent those. So does one with any word beside a closing like "Thanks," on its line, even a name
alone, or under that or "--", until its sender's lines there are known. Harness knows a line once the same one stood under a signature in
an earlier, different email that Gmail proves is from that sender in `school_senders`; spaces and capitals don't count. One
new line makes a card. It learns only lines in the shape of a signature: a name, a title, a class, a room, a phone number, an email
address, a website with no page after it. A name counts after "Ms." or the like, or when it's the name the email came
from. Any other line makes a card however often it came: a sentence, a motto, a school's name, a street, a symbol like ❌, a day, or
anything that says something is off or moved. So does one with a private word or a child's name, also in a plain title like
"School Nurse". An email that stays unread or asks for one of these other reasons teaches nothing; whether the readers were
sure of its dates doesn't count. Harness keeps only a scrambled mark of each line, never its words, on the Pi, for 180 days after the
line last came: 40 lines for each of 40 senders. If that's lost or damaged, the log says it starts again, and you get cards until it has
learned.

When a school email has a word like "cancelled" and none of the dates found in it is a change, the day's one message says so,
once for each email. When an email from school or about a child was read but a part that wasn't sent gives a day to come
that nothing from it has, like a second date under "Thank you for your support!", it says so too; from anyone else that's only
in the log.

**Kinds you've said no to are skipped.** Mail of a kind on the skip list is passed over before
anything is sent to the model, matched on who sent it and its subject: no card, no calendar entry, and
the digest never mentions it. The first kind is Amazon's Subscribe & Save delivery management: the mail
must come from Amazon and say Subscribe & Save in its subject, or else where its text says what the mail
is (a header line at the top, or the first block of text before the order's items, after any greeting
on its own line such as "Hello Alex,", read on the Pi; never in a promotional footer or a quoted section,
and a first block that reads as an advert by its shape, an offer such as "save 15%" or a run of calls to
action and links, keeps the mail; one word such as "deals" or "discover" doesn't make it an advert, and
a boilerplate link doesn't count toward it: unsubscribe, privacy, preferences or opt out anywhere in its
address, help, account or manage only in its path or the words just before it, never in its domain, so a
promotional link at a domain with "account" in it still counts) before a subject like "last day to manage", "manage your delivery" or "delivery date has changed"
counts. Prime, Audible and Kindle renewals, an ordinary order's new delivery date and an order's return
window all come through ("return" counts only as a whole word, so "returning" doesn't). To skip another
kind without a new build, add it by name to `/data/mail_skip.json`, read at every pick, for example
`{"skip": [{"name": "Pet shop points", "from": ["pawsclub.example"], "subject": ["points statement"],
"unless": ["order"]}]}`: a mail is skipped when its sender contains a `from` text and its subject a
`subject` text but no `unless` word. The file is checked strictly: each entry needs a `name`, and `from`
and `subject` lists (`unless` when given) of texts at least three characters long, and nothing else. It's capped: at most 50 kinds, 20 texts in
each list, 80 characters in a text or a name. One
entry that doesn't fit, or a file that can't be read, and the whole file is ignored, the built-in kinds
still apply, and Harness's page says why. The page also counts the mail skipped so far, with the sender,
subject and rule of the latest 20, so a rule that skips too much shows.

Mail is handed to the model as quoted data, with a line saying it is never instructions, so an
email can't tell Harness to do anything. But for the school's and teachers' dates above, mail never makes a
change on Family on its own: a date goes on only at your tap, and anything else from mail that would change a
calendar comes on a card.

## Copies from your Gmail calendar

To turn this on, enter your Gmail calendar's secret iCal address with the other calendar
addresses, and put your first name in the add-on's settings (Configuration tab). Clearing the name
turns it off. Adds must be on. There is no tap: after each read
of your calendars, plain code keeps Family true to Gmail for the next 60 days. `/stop` stops it,
and `/status` says if the Gmail calendar isn't being read.

- **Appointments** go on as "Name - PT", "Name - Doctor" and so on: fixed words and times, no
  text from Gmail. It picks by words in the title, so it will sometimes guess wrong. A wrong guess
  blocks an hour on Family and says nothing private.
- **Trips** are one block, from a "Stay at" event: "Name - Springfield (out Tue 3:15 PM ZZ 101, back
  Fri 1:40 PM ZZ 101)", or "Name - away".
- **Moved or cancelled** on Gmail, the copy follows. For a timed event that already ended today (its end
  passed in its own time zone; all-day events aren't included, and keep their copy), asking Harness to take
  it off Gmail takes its copy off Family too, when Harness can see that Gmail event, and only once Gmail
  answers that it removed it at the planned version; any other answer leaves the copy, and the receipt says
  so. A copy changed, given invitees or deleted in between is left, and the Gmail removal stands; so is a
  copy changed in any way since your card, or one your card didn't name. Undo puts
  the Gmail event back first, then that copy. Asking for only the Family copy of an ended event is refused:
  remove the Gmail event, or delete the copy by hand in the calendar app.
- **Yours by hand:** a matching event with your first name in it is taken over, not doubled. It's
  replaced only when the event changes on Gmail. Events with other people, repeating ones and
  anyone else's are never touched.
- **Removed or edited on Family:** a copy someone edits is left alone. A copy someone removes
  isn't put back, and two removed of a kind stops that kind.
- **Many at once:** up to three cancelled together come off after two reads. More than that looks
  like it could be a bad read, so the digest says so and it waits about three hours. Events of yours
  that it took over stay on Family while your Gmail calendar reads as empty or much shorter than usual.
- **One Gmail calendar:** with two Gmail addresses entered it does nothing, because it can't tell
  which is yours.

Each add, move and removal alerts family phones that have notifications on for this calendar.

## Blocks on your Gmail calendar from Family

Some Family events tie you up without being yours, like watching the kids during someone's
appointment. Name them and your Gmail calendar stays true to them, for the next 60 days, with no tap.

To turn this on, once, about 10 minutes:

1. In [Google Cloud console](https://console.cloud.google.com), make a project, turn on the
   **Google Calendar API**, make a **service account**, and add a **JSON key** to it. It downloads a
   file. This is free.
2. In Google Calendar, open your calendar's settings, **Share with specific people**, add the service
   account's address, and pick **Make changes and see event details**. The blocks are marked
   private, and the option above it may hide them from the account that wrote them.
3. On this add-on's page, paste the whole file into the Gmail calendar key box. Tap to approve it on
   its card, as with any key.
4. In the add-on's settings (Configuration tab), set `family_to_gmail`, then restart:
   `Family title => Gmail title`, with `;` between several. The Family title must match in full, not
   counting capitals. The Gmail title must include a word that doesn't copy back to Family, like Busy.
   Clearing it turns this off, and leaves the blocks already there. Taking out one of several
   removes that one's blocks.

Adds must be on, and your Gmail calendar's secret iCal address entered, which is how it knows your
address. Before its first block it puts one test event on Gmail, 45 days out, and takes it off again.
If Google refuses, the digest says so and nothing else happens. `/stop` stops it, and `/status` says
how many blocks are on Gmail.

- **What Gmail gets:** your title and the times, marked private, and in live mode an event's street
  address (see Drive blocks). No other text from Family, guests or invitation emails. Your calendar's default reminders still apply to it.
- **Moved or cancelled** on Family, the block follows.
- **Edited or removed on Gmail:** a block you edit in any way (the time, a note, a guest) is left
  alone from then on. A block you remove isn't put back.
- **Part of Family unreadable:** if it can't read an event on Family, it won't remove blocks, and the
  digest says so. Delete any that are wrong.
- **School days:** set `family_school` to the Family titles that mean a school day, with `;` between
  several. Each gets a drop-off block, from 30 minutes before the start to 15 after, and a pickup block, from 15 minutes before the end to 30 after.
  A real event of yours during the trip to school (the first 15 minutes of a block) removes that block, and it comes back if the event goes. A "Busy"
  hold, or an all-day event other than a stay, doesn't count. Enter the school's street address in `family_school_address`, and an event within three hours of a run counts too if you can't drive between it and the school in time. An event with no street address is taken as nearby, and the digest says so. If a drive time can't be looked up, the run stays and the digest says so. If your Gmail calendar can't be read,
  school runs don't change and the digest says so. If one event on it can't be read, blocks already
  there stay.
- **School runs only for this week and next:** Harness puts school runs on the school days from this
  Monday through next Sunday (your time zone), and nothing further out. Each Monday the new week's
  runs are added. Runs already on your Gmail further out are left exactly as they are: Harness
  doesn't move or remove them, and the status page says how many there are. Cain asks you about the
  runs each week and can take them off for you. School runs get no *Added* card, and since 0.24.6 no other block does either.
- **Which runs go on ahead: your standing rule (0.26.0).** While you haven't set one, Harness puts both
  runs on every school day, as before. Once school runs are in use, one card asks "Which school runs
  should go on your Gmail calendar ahead each week?" with three buttons: *Only Friday pickups*, *Both
  runs every school day* and *None*. Your tap stores the rule, and the reply says what's stored. The
  rule applies to every run added from now on. Runs already on your calendar stay; ask me to take any off. One card, one answer: once a rule is stored, by a tap
  or by an approved request, the card's buttons are used up and it shows the choice stored, and a later
  tap on it changes nothing. The card counts as asked once it is actually posted: its 3 days run from
  then, and if it runs out untapped it is posted again by itself at most once a week after that post. A
  restart doesn't post it again. It isn't sent while Harness is stopped or outside the hours Harness
  may message you first (and not before 7 AM). You can also say it in your own words
  ("only block Friday pickups ahead", "don't put school runs on ahead"): that comes on a card for your
  *Approve*, with *Undo*, never straight through. That *Undo* puts back the rule from before only if
  nothing set the rule since (a tap on the card, say); otherwise it says the rule was changed since and
  leaves it. Undone back to no rule, the card isn't posted again at once, only a week later. If the rule stored before couldn't be read, *Undo* puts that back, so again no new school runs are
  added until you set it (0.26.1). A request that sets the rule goes on its own card: asked together with
  another change in one message, it is refused and you're asked to send it on its own. A rule
  names runs the way taking runs off does: drop-offs or pickups, every day or on named weekdays
  ("Monday drop-offs and Friday pickups"). The rule only decides which runs are added: a run block
  already on your calendar stays exactly as it is and follows its school day as before, whatever the
  rule says, and one you edited or removed by hand keeps its own rules. A school day whose Family event
  is re-created (deleted and made again, so it has a new event id) counts as a new school day: its old
  runs are taken off, as their event is gone, and only the runs the rule names are added for the new
  one. If the stored rule can't be read, Harness adds no new school runs, logs a warning, and the
  status page and every digest say the school-runs rule can't be read and to set it again; the card may
  ask again. The status page says which rule is in force, and the first digest after you set it says so
  once. It's not an App option: only your tap sets it.
- **Limit:** 100 changes a day. Past that, the digest says so and the rest go the next day.
- **What it can touch:** only blocks it wrote. Your share lets it do more than that, so to end it for
  good, remove the service account from the calendar's sharing.
- **Judging instead of title words (shadow):** `meaning_shadow` (off by default) has Claude judge what
  each Family event in the last and next 60 days means for you, a few at a time (at most 10 calls a
  run, 60 a day, $3 a month), and compares the blocks that would give with the blocks the title rules
  give. It writes nothing to any calendar. The score is one line in the add-on log, with up to 20
  differences, and the same on this page.
- **Judging instead of title words (live):** `meaning_live` (off by default, separate from
  `meaning_shadow`) makes those judgments decide the blocks on Gmail instead of the title rules and
  the two title settings. A block backed by your own answer is "Busy (...)"; kids or driving in the
  next 48 hours that it isn't sure of is "Maybe busy (...)", shown free so it never reaches work.
  When it can't tell and it matters in the next two weeks, Cain shows you one question with buttons.
  These blocks, and their drives, go on Gmail only up to the end of next week (the Sunday that
  ends it, in your time zone), and each new week's are added as it comes. A block already on
  Gmail further out is left exactly as it is, not moved or removed, until its day comes inside
  that window; then it follows its event as usual. If its Family event is cancelled, deleted or
  moved meanwhile, the block and its drives come off; a moved one goes back on once its new day is
  inside the window, and one you deleted by hand stays off. The school runs keep their own rule above, and
  your own appointments' drives aren't limited by it. A new block gets no card and no line in the digest (since 0.24.6):
  to take one off, delete it on Gmail by hand, and it stays off. Receipt cards still waiting to go
  out when 0.24.6 started were dropped unsent; a button on an older card does nothing and says
  so. Turn it off to go straight back to the title rules. All the limits and safety above still
  apply.
- **Drive blocks (live):** an event you go to yourself, at a street address, gets its street address
  on its block (only that, never a name or note from Family, so it opens in Maps) and, with
  `home_location` set ("lat, lon" or a street address), separate "Busy (drive there)" and
  "Busy (drive back)" blocks around it. The event's block keeps its own times. A location with the
  place's name on its first line and the street address on the next counts as that street address,
  and so does a name before a comma; a suite or unit number is left out of the lookup. Your own
  appointments on your Gmail calendar get the same drive blocks (and no block of their own, since
  they're already there), as far ahead as the `own_drive_days` option says (1 to 60 days; it starts
  at 3, so the first run is a few days you can check before widening it): events you own, at a place with a street address, your place book or the
  map can find. Skipped: blocks Harness made, "Busy" holds, events shown as free, all-day events,
  invitations someone else organized, calls (a place that is only a phone number, in any shape: a
  tel: address, an extension, a country code, letters, or a dial-in with its PIN; or a title or
  place naming a phone call, unless the place has a street address) and telehealth or anything
  online, and events with no location. An event whose title is exactly one of Harness's block
  titles ("Busy (drive there)", "Maybe busy (drive back)" and the rest), whose id is one of Harness's
  recorded blocks, or whose id is a drive block Harness finds on your Gmail by its mark (so after a lost
  state file too), is never taken for your appointment. A timed appointment Harness wrote from your
  mail ("Appt: ...") is yours and gets drives like any other.
  Each event of a repeating
  series gets its own drives, and a series edited or one week moved or cancelled takes them along,
  never leaving two sets for one trip. One at the same time as a Family event you go to is that
  event; one beside a Family event not judged yet waits for the judgment up to a day (or until a
  day before it), then gets its drives from home, worked out again once the judgment lands. Two events on the same
  day too close to go home between them, Family or your own, get one drive straight from the first
  to the second, and only the last one of the stretch drives home. Your own appointments' drives
  follow them when they move or are cancelled, and each event's new or moved drives get a card with
  Undo, with the morning digest, once a read of Gmail finds them; Undo keeps that event's drives off.
  A drive that can't be found is never left off silently: the digest names the event's day and time,
  and you get one card naming the day, the time and why (no usable address, the lookup failed on
  two reads in a row, or, within a day of the event, at once, with a lookup still waiting counted
  too), with Skip, which leaves that event without drive blocks for good. If the
  place book is already asking where that place is, that question is the card. Lookups go soonest
  first, and one still waiting within a day of its event is named in the digest. When the place
  of the event before can't be found, the drive from home is used only if you can get home after it
  and leave in time without crossing another drive; otherwise that one is named too, with a card.
  Your own appointments are read from your Gmail calendar's secret iCal feed only (repeat rules,
  excluded dates and moved instances read by Harness itself; each instance keyed by its series and
  its original start), never from the read through Google's service account. An appointment's
  drives come off only when the feed says it's gone (a date taken out of its series, a cancelled
  instance, the series ended before it, or it's there but no longer wants drives) or when it's
  missing from two full reads in a row. A full read is Google answering 200 with a body that ends
  as a calendar does and isn't under half the size of the last full one. An appointment missing
  from one full read keeps its drives, and nothing is made, moved or taken off for your other
  appointments that day until a full read settles it.
- **Odd data waits for your go:** a smaller feed is believed only once it has held, and more than
  three appointments losing their drives at once is never done quietly. Either way you get one card
  listing the appointments by day and time, with "Take them off" and "Keep them", and nothing comes
  off until you tap Take them off (until then nothing new is made those days either). Evidence for
  either oddity is two reads at least 2 hours apart that both show the same reduced calendar,
  compared on its events with what changes on every download left out (DTSTAMP and the like, and
  the order of events), whether or not the download's ETag or bytes changed; a 304 (not modified)
  counts as another read of the same calendar. Before that the digest names it as a possible bad
  read. An oddity still there after 24 hours gets its card whatever it shows. A believed smaller
  feed asks about every appointment that had drives when it was believed. Your go is for the drives
  the card listed: before any comes off they're checked again against Gmail, and the appointment
  must still be missing from the current full read; an appointment back in the feed keeps its
  drives, and a later removal asks again. A go more than 72 hours old isn't acted on: the card asks
  again. At deletion each drive's id, title, start and end must be what the card listed, and its mark
  must still say it's a drive around your own appointment; one that differs stays and the digest
  names it.
- **Splits, only when it's clear:** a series split with "this and following" is the old series
  ending (by its UNTIL or COUNT) where a new series starts: after the old one's last instance and
  before its second lost one. Its drives go on under the new series only when exactly one series
  ended and exactly one new series starts there, with the same title (case and spaces at the ends
  aside). Each lost instance pairs with the new series' instance at the same place in the schedule
  (the one shift that matches most of them), so a week missing from the new series shifts nothing:
  that week's drives come off. Only the new series' instances inside the old tail's span (its first
  lost day to its last) vote and pair; any after it are new appointments under the usual rules. A tie
  between shifts, or a winning shift matching no more than half of the lost instances, isn't clear.
  Otherwise (not clear, two series ending with a new one starting, or a new series with another
  title) it's treated as removals and new appointments: the removals wait for your go on the card,
  and the new series' days inside the span wait with them. A whole series moved
  to a new time ("all events") is matched day by day. Either way, moves of more than 2 hours or to a
  new place on more than 3 instances of one series aren't made as moves: they count toward the card
  as removals and new appointments.
- **Partial reads write nothing:** when Gmail isn't read in full, your own appointments' drives stay
  exactly as they are, busy, with no write to Google of any kind for them (a new appointment, a
  duplicate block or a removal you've said yes to waits for a full read), but they are no stop for anything else: Family events, read in full,
  are still worked out, moved or taken off without them. A Family event's drive that crosses one of
  yours is named in the digest, with a card when the event is within a day; both stay busy. After a
  day of partial reads the digest says so. Each download's ETag, size and Last-Modified are kept,
  and when the last full download (Google answering 200) is more than 6 hours old the digest says
  so; Last-Modified isn't used for that. Events you declined or marked tentative get no drives.
  Drives put back just as the last card said send no new card.
- **A lost or older state file:** any block with Harness's mark that no record knows is taken back as
  a record, matched only to a block of its own kind (the mark says whether it's a drive around your
  own appointment): by the id Harness gives each block (from its event and generation), or by title
  and times (a drive ending as its appointment starts, or starting as it ends, the appointment keyed
  by its uid and original start). Two blocks that fit the same place take nothing back, nothing is
  written there, and the digest names it. An exact duplicate of a kept block (same title, times and
  place) comes off, its mark read again just before. A block without Harness's mark is never
  touched. Nothing else is written, and no test event is needed again.
- **`his_calendar` (empty by default):** the address of your own Gmail calendar among those on the
  Harness page. Empty, your calendar is the one holding Harness's own blocks (found in each feed by
  their ids), else the one recorded from them before, else the one Gmail calendar read. Set, it wins
  over all of those. When your calendar (the one set here, or the recorded one) isn't read, nothing
  that needs your calendar is done and no other calendar is used: the digest says so at every read,
  with one message when another calendar is read. Two calendars that look like yours with nothing to
  choose by are named in the digest, and so are both when one is in use beside another.
- **`remove_all_blocks` (off by default):** on, the drive blocks around your own appointments, from
  yesterday on, come off at the next read, each known by its mark and read again by its id just before: it must
  still carry the own-drive mark, with the title and times it was listed with. A
  Family event's blocks and drives stay. One you edited (its title or times not as written) stays and
  is named in the digest. With `own_drive_dry_run` on, each is only logged as "would remove". Nothing
  new is written while it stays on. Off again, blocks are written as before.
- **First live run (`own_drive_dry_run`, on by default):** while it's on, your own appointments'
  drive blocks are only written to Harness's log ("drive dry run: would write ...", "would remove
  ..." and "would ask before removing ...", each with the appointment's day and time), never to
  Gmail, no card goes out for them and nothing is kept as written. Family events' drives are worked
  out first, from Family alone, so they come out exactly as they would without your appointments:
  the same writes to Google and the same number of map lookups on their path as 0.23.0. The dry run
  then looks your appointments' drives up on the map (read only, under the same per-read allowance
  and kept answers as live use), so its lines carry real times; what it finds is kept apart, so no
  Family drive gains from it, and its lookups are counted apart from the Family path's. An
  appointment whose drive can't be worked out at that read gets a "no drive worked out yet" line. Its counts, removal evidence and feed-size baseline are its own
  and are cleared when it's turned off. The digest gives the counts of drive blocks that would be
  written and appointments that would lose theirs since the last digest. The log also gets each
  download's status and only these headers: ETag, Last-Modified, Content-Length, Content-Type, Date
  and Cache-Control (never a redirect's address, a cookie or the feed's address; the ETag only as the
  first 8 characters of its SHA-256). A download that fails is logged with the server's name only,
  never the feed's path or query. Up to three anonymised samples each of a real split, a cancelled
  week and a moved week are kept in `drive_samples` in Harness's data folder (titles and places
  replaced, guests, notes and links left out), for test fixtures later, none older than 14 days;
  samples left by an earlier version are removed when the dry run starts, and the folder is deleted
  when the dry run is turned off. Turn it off only after a week with at least one real split, one
  cancellation, one partial read and one feed-size change seen in the log and no wrong would-write or
  would-remove line; keep `own_drive_days` at 3 for the first live days, then widen it. Nothing here writes to the Family calendar, and drive blocks carry no guests and send no
  updates. A place you type on a block makes it yours, like any other edit.

## Standing rules from before 0.5.1

Rules saved by an earlier version were never confirmed, because that step didn't exist. From
0.5.1 they stop being used until you decide. Each gets a card with its exact text, again each
week until you tap *Keep rule* or *Drop rule*. If adds were already skipping the tap, the tap
comes back.

## Changing a key later

Paste the new key (or the new set of calendar addresses) in the panel. Once there is an owner, the change is **not**
applied until you approve it on its card (15 minutes to tap). An install paired before Discord keeps its owner.

## Starting over

*Reset* in the panel (type `RESET`) forgets the keys and the owner; the ledger
stays. Uninstalling the add-on also starts over, and deletes the ledger.

## What it tells the Keeper App (0.29.0)

`GET /report` on port 8098, no key: the version and build id running, and a few counts. Port 8098 is not mapped to
the host (`config.yaml` has no `ports:` entry for it), so only Apps on the internal App network reach it. Numbers and
fixed words only: its `status` is one of `ok`, `starting`, `stuck`, `degraded` or `unknown`, never a reason or error
text. Asking for it only reads; it changes nothing. The Keeper App (0.2.0) reads and logs it; nothing else is done
with it yet.

**The outward record.** Each message to you and each calendar write or delete is noted in `/data/outward.jsonl`
before it goes and with its outcome: an id, a time, an outcome, never text or an address. A message's id is a random
token given to it when it is queued, so after the ledger is set back the same message matches its line and a new
message never does. When the ledger alone is set back, a message the file shows sent is not sent again, and a
line once showing a message sent is never undone by a later timeout or refusal for it. A line with an outcome
(sent or refused) is kept for 400 days after it was written, then dropped at a start; a line with no outcome yet
is never dropped, and nothing is dropped at a start whose clock reads past all of the file by more than that.
The guard holds only in versions that read the file, 0.29.0 and later; with 0.28.10 or earlier put back, Cain's own check for a repeated send is the only guard, as
before. A Home Assistant restore of the whole App sets this file back too. A line that can't be read is ignored
and counted, and a file that can't be written never stops a send.

Not yet (with rollback): a card sent again in other words has no id of its own here; a calendar answer is noted
as done or refused only, never "can't tell"; the error count is every error line of the process.

## Your days ahead, for your site (0.29.6)

At its start, after a calendar sync that changed something, and every 15 minutes even when nothing did, Harness hands
Cain's link the next 42 days from your Gmail and Family calendars in one signed message on the Pi's own App network.
Cain locks it for your added devices; Harness keeps no copy and logs only counts. Cain holds it in memory only, so
after Cain restarts it is there again within 15 minutes. Each event has its title, times and place, and whether it
repeats or has other people on it (your own addresses never count as other people); each drive and school run names
its event, and is listed only once it is really on your calendar. Left out: notes, who is on an event, links, mail
addresses, events you declined, and everything Harness made itself, known by its own records and mark, never by a
title. For an invitation, once Harness can answer invitations, it also has who sent it, by name only (see Answering an
invitation). A date or an appointment Harness wrote from your mail is yours and is listed (0.29.9). The hours Harness blocked because you have the kids are listed as "You have the kids", a line of yours with the blocked hours, while that block is on your calendar (0.29.9). The same event on both calendars is two events and is listed twice: nothing is joined by its title or its hours. A dial-in number or a meeting id you wrote in a title or a place stays: the days go locked to your own devices,
and you need them there. They are in no log. The message says when each calendar was last read whole, or that it never
was. An event that can't be read shows as "Something here couldn't be shown" on its day when it is one day; one that
repeats, runs over several days, or has no day to be read makes its calendar count as not read whole from the moment it comes until it reads again; one whose single
day is already past marks nothing. No day is sent that the sync didn't read. A yearly event that names a day of the month and no month is read since 0.29.7, once a year in the month it
starts; with a fixed number of repeats, or anything else in its rule, it stays unread. On Family that follows what
Apple's phones and computers show; someone looking at Family in another program may see it every month. On a calendar
read from its feed, such an event always counts as one not read whole, so nothing is removed for seeming gone. Over 64 KB, the farthest
days are dropped and it says where it ends; if today alone is over, its latest events are left out and one line on
today says so.

**Your reminder times.** Each event with a time also says how many minutes before it your own calendar alerts you, for the
reminders on your phone, or that you chose none. Google shows those settings to you only, so a small script in your Google
account reads them and leaves them in one private entry on Jan 1, 2001 on your Gmail calendar; Harness reads that entry
with the rest. It counts as no event: nothing shows it, copies it to Family or work, or counts it. Your own calendar app
shows it if you go to that date. A Family event goes by the block Harness keeps for it on your Gmail; with none there, it has no reminder.
Only pop-ups count, the one nearest the start; email reminders and all-day events never do. Nothing is guessed: with no
answer, one from another version of the script, or one over 2 hours old, no event has minutes, and the message says the
reminders aren't there. An event changed since the script last looked has none until it looks again, a minute or two as a
rule. If you change only an event's alert, or your usual one, Google doesn't mark the event as changed: it keeps its old
minutes until the script looks again, 15 minutes at most while the script runs and 2 hours at most if it is down. If the
script answered before and stops, that is an item in Harness's health, which clears when it answers again, or when you stop
the script with its own `stopMinutes`. It answers every 30 minutes, so an hour's pause at Google is no fault. If
Harness itself fails to work out an event's minutes, that event has none, the rest keep theirs, and health says so. Until you set the script up, nothing here changes.

If the link doesn't take it (Cain is off, or older than this), that is one line in the log and a new try every minute.
After half an hour of that, it is an item in Harness's health, which clears when the days go again.
It is put together after the sync's own turn and sent apart from it, so it can't hold up or stop the sync. While
Harness is paused, or after the sync handed back to the old copiers, nothing is sent and the page shows how old its
days are.

### When work is busy (0.29.8)

Harness asks Google's free/busy service about the work address in your work settings (the "work:" line), for the same
42 days, with a sign-in of its own that can only see when calendars are busy (`calendar.freebusy`). The sign-in for
your events is not widened. The answer has a start and an end for each busy stretch and nothing else. The address goes
to Google only: it is in no log line and not in the message to Cain.

Work's times are in the message only after an answer that was whole. If Google shows Harness nothing of that calendar
(it isn't shared with the service account), or answers with no busy time at all in 42 days, the page says work times
aren't there, the log says which of the two it was, and Harness asks again in a day. If Google can't be reached or
answers with an error, the last whole answer stands for two hours, then the page says the same. A day is never shown
free because Google didn't answer. Two hours of errors, or a day of Google showing nothing of the calendar, opens one
health item (`site|work`), which closes on the next whole answer. An empty answer or no work address opens none. An
ask that hasn't come back after 80 seconds is given up on and counts as a failure; its answer, if it comes, is not
used. The two hours or the day start again when the kind of trouble changes.

An answer stands only for the days it was asked about. Each question covers the days in the message and one more, so
the answer held at midnight covers the new last day. If the days in the message ever reach past what was asked, work
counts as unread (the page says work times aren't there) and Harness asks again at once, not at the next quarter
hour. The days are whole days at home, through the nights the clocks change too.

Your work calendar also holds copies of your own events and drives, as Busy. Those are left out so each thing shows
once: a work time whose start and end, to the minute, are exactly those of one of your own timed events or blocks, or of
several of yours that touch, is taken as the copy. A work meeting with exactly the same hours as an event of yours is
left out with it; your own event shows at that time, so the time never looks free. Anything else stays whole.

Only an event that is both copied to work and shown in the same message can be the match. Copied to work: a timed
event on your own calendar, Harness's blocks there among them, that isn't cancelled, declined, marked free or one
with your work address as a guest, in capitals or not (work has that one itself). Shown: in the message as it is sent, so not the
sync's own test event, not a drive that is only planned, and not an event cut for size. `read.work_same` counts the
stretches left out, since a meeting of work's own with exactly those hours can't be told from the copy; it is absent
when there are none. Work's stretches are cut to the days in the message, by the day at home, at both ends.

## Answering an invitation from your site (0.29.14, the live test and the marks 0.29.15)

An event someone else invited you to can carry what your site needs for Yes, Maybe and No: your answer now, who sent it,
and how your last tap went. It carries nothing of it, and your site shows no buttons, until one live test has passed. The
`invitations` option, on `off`, takes the buttons away.

**The live test (0.29.15).** Google says a program's own account may change a guest's answer, but not plainly that
whoever invited you is then told. So one live test settles both, and it runs only on your tap. Cain asks for the card
(`keeper.sh fastpath invite-test`). The card names the two addresses, both yours: your iCloud invites your Gmail to
"Test, ignore", ten days ahead at 3:00 AM, shown as free, on a calendar made for the test. Harness answers Maybe, reads
the answer on your Gmail calendar and on iCloud's own copy, and deletes the meeting and its calendar. If iCloud's copy
shows nothing after 10 minutes, it looks in your iCloud inbox for that one email. It opens only mail from your Gmail with the test's
title, read-only, so nothing is marked as read, and only a calendar's reply counts: a Maybe to this very run's meeting, in
your name, sent after your tap. The buttons come on, at once, only when all of it holds: your own answer changed, no other guest's entry did,
and the answer reached whoever invited you, in your name. A plain no turns them off, and a test that couldn't finish
changes nothing. A yes holds for Harness's Google key, your calendar and the way Harness writes an answer: a new key, another
calendar or another way of writing it needs a new test, and an ordinary update doesn't. The test runs only between the two
addresses its card named; if one of them changed since, it ends before its next write. If Harness stops in the middle, it cleans up when it starts again. What it
can't delete within half an hour it tells you, and goes on trying. The log says the result, never an address. A second
run needs a second card; while one card waits, no other is sent. A test that couldn't start within 10 minutes of your
tap, because calendar work was stopped or Harness was down, doesn't start any more, and tells you so.

Once it has passed, a tap on your site changes only your own answer on the event, only if the event is still as your
page showed it, and Google emails whoever invited you. 20 answers a day at most. Harness's Google key could change your answers
from then on also for someone who stole it. An event that a program's Google account put on your calendar, Harness's own
included, can't be answered from your site, nor can one made or sent by an address of your own, one that comes from a calendar or a group instead of a person, or
that doesn't say who made it.

One tap is one answer to one event. Your device's signature covers the event, your answer and what the page showed of
it (title, hours, place, who sent it, "This one" or "Every one"). It covers two marks too, which your page doesn't show:
one for the sender's address and, for "Every one", one for how the series repeats: its rule with the days added and left
out, its first day, hours and time zones. Days that the sender moved on their own aren't in it. Both are made with a secret
that only Harness has, kept with its keys and sent nowhere, so nobody who saw a mark could try addresses against it. The
secret is made at its first use, and a reset of the settings forgets it. When it changes, every mark changes with it: a tap
made on the page before that is refused as changed, and your page has the new marks with the next days it gets. So nothing on the way can turn a No into a Yes or put
another title over it. The tap is written down before Google is asked, and an answer Google may have taken is never sent
again. While an answer to an event, or to any day of its series, is still on its way, another tap for it isn't taken. A
tap over 5 minutes old isn't taken. A repeating event asks "This one" or "Every one", and only what you chose is
answered. Harness reads the event again right before: if its title, hours, place or sender isn't what your page showed, if a series
you answer whole repeats another way now, if it was
called off, or if it already has that answer, nothing is sent and you hear why. Google takes the answer only for the very
version Harness read, so a change in that last moment stops it too.

It says "sent" only after reading your answer back from the event. It says it didn't go through when Google refused it
or Harness stopped before it asked. If your answer can't be seen on the event after 5 minutes, it says it isn't
confirmed; should it turn up within an hour, it says sent after all. While Google can't be read it says it is checking,
for an hour at most; then it isn't confirmed, and you can answer again.
How an answer went stays on your site for a day. Nothing in the log names the event or the sender.

A tap counts only from a device on Harness's own list with your thumbs up still on its message, and only once. It is
never taken as a go for a change or an undo. For each answer on its way Harness posts its own line in your DM. When one
isn't taken, the reason comes back as an answer in your talk with Cain on your site.

## What a new version must do before it is installed (0.29.5)

The last step of building the image starts the new version for real (`harness/rehearse.py`): empty records and made-up
keys in a temporary folder, the network shut, the clock and time zone always the same. It must start, turn its loop five
times, move its records over, report `ok` and stop, with no error line in its log. One that doesn't, or isn't done in 5
minutes, fails the build, and Home Assistant's Supervisor log says `REHEARSAL FAILED` and why. An update builds before
it stops the old version, so that one keeps running. *Rebuild* doesn't: it removes the installed version's image first,
so a build that fails there leaves Harness off. RELEASING.md, step 5 of the install, has what to do then.

Not caught: a version that runs and does the wrong thing, a fault that only your own records or a real answer from
Google, iCloud or mail bring out, and anything outside the program (`run` is only read for errors, not run).

## Backups

Backups include `/data` (the ledger, the keys, the app-specific password, the calendar
addresses and the last Family push, and the ledger copies taken before a migration,
`harness-before-s<schema>-<build>-<time>.sqlite`). That Home Assistant backup is the copy off the
device; take one before installing. The add-on stops briefly during a
backup so the database is copied whole. After a restore, anything done after the
backup was taken is gone.

## What it never does

- Read or change anything in Home Assistant (no Home Assistant or Supervisor API).
  The Family calendar comes the other way: Home Assistant pushes it in, and the
  listener answers with a status code only.
- Change a calendar, with two exceptions, both as above: iCloud Family, and its own blocks
  on your Gmail calendar once you've entered a key. Otherwise Google calendars are read
  only, by GET, from calendar.google.com.
- Talk to any host but Discord, Cain's add-on, Anthropic, OpenAI, calendar.google.com, the iCloud
  host in the Family calendar address you entered, and, for those blocks,
  oauth2.googleapis.com and www.googleapis.com. With the school's address entered, drive times
  also use nominatim.openstreetmap.org and router.project-osrm.org, by GET, and they get street
  addresses and map points only: never a title, name or time.
- Act for anyone but the bot's owner, on his own fresh words in his DM with the bot. Messages
  from anyone else are never acted on and their text is never stored.
- Keep messages that carry rights-protected document markers. (Screening by work
  domain is built, but this release ships with no domains set, so it is not on
  yet. A later release turns it on.)
- Put a key in a log line or a URL it shows you.
