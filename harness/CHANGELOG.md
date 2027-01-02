# Changelog

## 0.29.24

- **An email that gives an appointment a new time on the same day now asks you too.** You get the card you know from a new date, with the old and the new time. Before, the new time was dropped without a word.
- Apply moves that one appointment and keeps its length, Leave it changes nothing, and Undo on the message after Apply puts the old time back.

## 0.29.23

- **School mail kept on the Pi that gives a day in words is said.** One that names a child or isn't plainly to all families now gets its usual line also when its own text says "next Friday", "tomorrow", "this weekend" or "on the 12th", a day Harness can't place on the calendar. Before, it was only logged.
- A day gone by, like "last Friday", doesn't count, and neither do words in a signature or a quoted reply under the closing, such as "Office open Monday to Friday".
- Mail already waiting when you update is judged as before.

## 0.29.22

- **Fewer messages about your mail.** You no longer get "I couldn't read this email" and the like for mail that isn't from school or about a child, such as a store card statement, an advertisement or a payment receipt.
- **You still hear about what may change your plans:** a card with buttons, a question that names the days, the line for ordinary class days left off, and a school or child email that is cancelled or moved (with or without a day), has a date in a part that wasn't read, or couldn't be read.
- **A cancellation is heard wherever it is in the email.** A school or child email that says something is cancelled or moved is said also when those words are only under its closing, like "Thanks," with no day code can place. A date there is said even when a card already has that day, since it can be a second thing on it.
- **School mail kept on the Pi that gives a date, or cancels or moves something, is still said.** One that names a child or isn't plainly to all families gets its usual line when it gives a date, like "the recital is Dec 10", or says something is called off or moved; otherwise it's only logged.
- **Honest words for a cancellation in the part that wasn't read.** Its line now says that part of the email says something is called off or moved, with any days after it, instead of saying it gives a day.
- **No second line for a change that already has its card.** When the part of an email that was read says something is cancelled or moved, a signature under its closing no longer makes an extra line; only that unread part saying so does.
- **An email from school with a private word in it is still said,** so a cancellation in it reaches you.
- **An email that stays unread still puts nothing on a calendar.** When only part of an email was read, that part can still get a card or an event as before.
- **Nothing is lost:** each email you're no longer told about gets one line in the App's log, with the reason, the sender's domain and the subject cut short (withheld when the email has a private word or a child's name, and always while no children's names are set). The ones already waiting when you update are sorted once by the same rule: said if the rule says them, else logged.

## 0.29.21

- This readies reminders for your calendar. They stay off until you turn them on, in the settings of Cain's App.
- Your usual reminder minutes now go to Cain's App along with your days. A new event goes by them until its own are read.
- Nothing new is read from your calendars, and nothing on them changes.

## 0.29.20

- **A school email that lists several class days in one sentence no longer asks you about each day.** With "Pottery is on November 5, 12 and 19", the days are left off like any plain class day, and you're told in one line.
- **That takes both readers.** The first has to find every day in the sentence, and the second has to call each one a class.
- **If any of the days is in doubt, you get one card for the sentence,** not one for each day. It names every day in it. Any other word or mark from the first day to the end of the sentence, a time, room or grade that isn't the same for all the days, or a number that could be one more day counts as doubt. *Apply* puts the days it lists on Family, *Leave it* puts them on no calendar.
- **Other events aren't held up.** One with its own sentence still goes on Family by itself.
- **Nothing more of an email leaves the Pi than before.**

## 0.29.19

- **"End the whole series" now ends the series,** even when a single event of the same name sits at the same time on one of its days. Ending a series only ever looks at repeating events, so you aren't asked which of the two you meant, and a single event is never ended in its place.
- **"End the whole series" keeps the change whole even when that sentence doesn't name the event,** but only as a plain request to end one series ("end the whole series", "please end it from now on", "can you end the whole series"). Not when it's a question, a statement like "I need to end the whole series", quoted or forwarded words, holds a number, or another sentence names a different event or says to keep something. Otherwise it's cut to the one day, as before.
- **When the second check of a change against your words errs or runs out of time,** you get a card again, now with the whole series end on it, so one tap does all of it. Nothing changes before the tap.
- **A series end cut to one day takes off the series's day, never the single event beside it,** but only when the sentence that names the event points at the series ("end standup", "the weekly standup"). "Cancel standup Monday" or "No standup Monday" still asks which one, even when another sentence says "weekly" or "from now on" about something else.
- **When Cain names the event by its id, that settles it.** If an id from his note picks one series out of several, the end waits for your tap, and the card says which one ends and which keep going, by day and time ("Ends the Monday 8:00 Standup; the Wednesday 8:00 one keeps going"). Ids that disagree, or one he says not to touch, are asked about and nothing ends; so is an id for a single event or another event.
- **A request Cain sends again without a note no longer uses his earlier note to pick the event,** even after you answer a question about it. A message with no words is still stopped, even with a note from Cain.

## 0.29.18

- **A signed school email stops asking you once Harness knows its signature.** Until now any word under "--" or "Thanks," made each of its dates a card. Now those lines count as known once the same ones came in an earlier, different email from that sender. The first email from a sender still makes a card.
- **This is looser than before:** a school date with lines under a signature can go on Family with no tap, with *Undo*. It's only for senders in `school_senders`, only when Gmail proves who sent it, and both readers still have to be sure.
- **Anything new there still asks:** one new or changed line is a card. Only names, titles, classes, rooms, phone numbers, and addresses of mail or websites are learned. Any other line is a card however often it came, like a sentence, a school's name, a day, a symbol, a private word, or one that says something is off or moved. So is a quoted email or a legal notice.
- **Nothing under a signature is sent anywhere, as before.** Harness keeps a scrambled mark of each line on the Pi, never its words, and forgets it 180 days after it last came.

## 0.29.17

- **Dates in plain sentences from your kids' school or a teacher can go on Family with no tap,** homework, tests and due dates too. Before, only dates in a list could. One model finds the dates. A second, stronger one reads the email afresh and says whether anything leaves the date open. If it does, or it isn't sure, you get a card as before.
- **The second model answers for every sentence it's sent:** does this one leave the date open? One yes, or one sentence it didn't answer for, and you get a card. So does an email with more than 40 sentences. A word like "if" or "tentative" no longer decides by itself, so "If you have questions, email me" holds nothing.
- **The words the second model quotes are read with the whole date they stand in.** "Friday" out of "next Friday", or "Nov 9" out of "Nov 9 or 10", gets a card, and so does a quote that names two days or leaves out part of the date.
- **A class that meets as usual is left off, with no card,** because the school days are already on Family. The day's one message still names the email and the days left off, so none goes by unsaid. One that's moved, cancelled, extra or asks for something still goes on, or you're asked. Only a clean answer about a sender in your list leaves one off. If anything says it may not meet, you get a card. Tell Cain if you want ordinary classes on too.
- **A time goes on only when both models and the email itself give the same start.** The second isn't told what the first one read. It has to stand right beside the thing's day, or after its own "is" or "starts". Any other time, like "ends at" or "doors open at", isn't a start. Without one the event is for the whole day, and the message says its time wasn't clear.
- **The second model stops when this month's Claude budget is used up,** and after three minutes on one email. A date it wasn't asked about gets a card, and so does one that something went wrong with. The email's other dates aren't held up.
- **"Tomorrow", "tonight", "this Friday" or a plain "Friday" can go on with no tap too,** when the Pi reckons the same day as both models, counted from the day the email was sent. "Next Friday" or "on Fridays" could be more than one day, so those get a card. So does any of these in an email sent before 4 AM, when "tomorrow" is often the day it already is.
- **Less of your mail leaves the Pi.** An email goes to a model only when it gives a day that may be still to come, as a date or in words like "tomorrow" or "Monday". Only its subject, the day it was sent and its own words go. Who sent it, email addresses, links, attachments, an older email quoted below and a video call's link or passcode don't, and neither does anything under "--" or a closing line like "Thanks,". A name or phone number at the end of an email with no such line still goes. Before, who sent it, the subject and the first 5,000 characters went, unchecked.
- **Mail from school or about a child stays on the Pi unless it was plainly written to many,** which means it opens with a greeting that names the group, like "Dear Grade 2 families". One that opens "Dear parents" or "Hi all" stays, since a teacher can greet one family that way. "School" inside the sender's address counts, and so do a pediatric word, speech or occupational therapy, an IEP or 504 plan, and a child's evaluation. So most mail from the children's doctor now gives you a line with its day instead of a card.
- **An email that names one of your children stays on the Pi too,** once their first names are in, whoever sent it, and so does mail from school or about a child with a private word like "absent" or "nurse". Your other mail still goes with such a word in it, so your own appointments and bills keep reaching your calendar. The first names come from a new option, `children`. While it's empty, mail with a school word or a private word stays, but a coach's "Rae's game moved to Saturday" can still leave, and you're asked for the names once a week.
- **An email that stays and has a day in it isn't dropped.** You get its subject, its sender and the day. One message a day holds them all, unless the day is, or may be, today or tomorrow. This covers any email whose only day is in a quoted email, a signature or a video call's details. When the rest of an email was read and such a part gives a day too, you're told that as well, whoever sent it. An email that stays, or can't be read, gets a line for the days of such a part too. The cut for length never falls inside a day or a time.
- **Every email from a sender in `school_senders` is looked at,** whatever its subject. Before, one with a subject like "Hats" was passed over without a word.
- **One odd email can't hold up the App.** A very long one with no full stop, or with tags that never close, is read in a moment.
- **A second day in the date's sentence makes a card.** "Rehearsal Nov 9, concert Nov 10" gets you one for each.
- **When an email gives a second day and doesn't say what for, every date in it gets a card,** like "Nov 16: new date", or gives one for something it found on another day, like "The fair is now Nov 16" or "The book fair is Nov 16, and so is the concert". A second day with only other words in its sentence, like "Teachers train on Nov 13" or "We'll hold it on Nov 16 instead", is left to the second model alone. You get a card only if it says the date may change.
- **Harness itself looks for words like "cancelled", "postponed" or "moved".** One anywhere in the email, its subject too, gets every date in it a card. Whether other wording calls something off is up to the two models. When a school email has such a word and none of its dates is a change, a line tells you.
- **A day that a week, a weekend or a month leads to gets a card,** like "the week that starts Nov 9" or "next week on Nov 9".
- **A plain "Friday" under "Next week:" or "Week of Nov 16" gets you a card,** since it may be another week's.
- **A school date gets a card when the email has words that no model was sent:** a quoted email, a legal notice, or anything under "--" or a closing line like "Thanks,", even a name alone. An email that opens with "Thank you for your order" gives you a line with its day, not a card.
- **A school date from a sender Gmail can't prove gets a card,** and no longer goes on your own calendar without one.
- **With `mail_dates` off, no email is read for dates and none is sent.** Before, off only stopped the writing.
- **One email that can't be read no longer holds up the mail after it.** After three tries it's passed over, and you're told once.

## 0.29.16

- **Nothing looks different yet, and no reminder is sent.** This is the calendar half of reminders on your phone. Harness can now tell your site how many minutes before each event your own calendar alerts you, or that you chose no alert.
- **It needs a small script in your Google account,** because Google shows your alert settings to you only. Until that script is there, Harness sends no minutes and says nothing about it.
- **Harness never guesses.** If the script's answer is missing, damaged or over 2 hours old, no event has minutes. An event you just changed has none until the script looks again.
- **A changed alert takes up to 15 minutes to count.** If you change only an event's alert, or your usual one, Google doesn't mark the event as changed, so it keeps its old minutes until the script looks again. That is 15 minutes at most while the script runs, and 2 hours at most if it is down.
- **If the script worked once and stops, Harness's health says so**, and that clears by itself when it answers again. It answers every 30 minutes, so an hour's pause at Google is no fault: its last answer is good for 2 hours. Health also says so if Harness itself fails to work out an event's minutes; the other events keep theirs.
- **The script keeps its answer in one private entry on January 1, 2001 on your Gmail calendar.** Harness never shows, copies or counts that entry.

## 0.29.15

- **One live test can turn on Yes, Maybe and No on your site.** It runs only on your tap. Cain asks for a card that says what is mailed between which two of your own addresses. When you tap Go ahead, Harness makes one meeting, answers it, reads the answer on both sides, deletes the meeting and tells you: it works, or it doesn't. If it works, your site gets its buttons at once; if not, it stays as it is. A second run needs a second card. A new Google key or another calendar needs a new test; an ordinary update doesn't.
- **This is looser than before:** once the test works, a tap on your site has Harness email your answer to whoever invited you. The `invitations` setting, on `off`, stops all of it.
- **"Every one" goes out only while the series repeats as it did on your page.** If whoever invited you turns a weekly event into a daily one, makes it longer or moves its first day or hours, nothing is sent and you hear that it changed. Single days that they moved or took out on their own aren't compared, except the one you tapped.
- **An answer goes only to the sender your page had.** If the address behind the name is another one by then, nothing is sent.

## 0.29.14

- **Nothing looks different yet.** This is how Harness takes a Yes, Maybe or No that you tap on an invitation on your site. Your site shows no buttons until a live test, in the next version, shows that Google lets Harness answer for you and that whoever invited you is told.
- **This will be looser than before:** once that test says yes, a tap on your site has Harness email your answer to whoever invited you. The new `invitations` setting, on `off`, stops all of it.
- **One tap is one answer.** A tap counts for one event only, just as your site showed it. If its title, time, place or sender changed since, no answer goes out and you hear that it changed. Nobody ever gets a second email for it. While one answer is on its way, another to the same invitation isn't taken.
- **Your site says "sent" only once your calendar shows your answer.** If it didn't go through, or can't be confirmed, it says so within about 5 minutes, or after an hour when your calendar can't be read. Then you can answer again.
- **A repeating invitation asks "This one" or "Every one".** Only what you chose is answered.
- **Some can't be answered from your site:** an invitation that a program put on your calendar, or one from a group's or a room's calendar.
- **Harness tells you itself.** Every answer made from your site gets a line in your Discord DM from Harness: which device, which invitation, what you answered.

## 0.29.13

- **A calendar change you type on your site now waits on a card.** Before, Harness did nothing with it. Now the change Cain builds from your words comes as a card with Do it and Not now, and nothing goes to your calendar until you answer.
- **For now you answer that card in Discord.** Your site shows it under your message once the next Cain update is in.
- **The card says exactly what will change,** and your device signs those very lines with your answer.
- **That means every detail of it:** a repeat is said in words ("repeats every 2 weeks on Mon, Wed with no end date"), and times are in your home time. A repeat that has an end date is answered in Discord only, for now. So is any change with a detail your site can't show, and the card there says so.
- **If Cain can't be asked about a tap for a moment,** the tap waits and is asked about again.
- **Only one answer wins,** and a press from your site that your device didn't sign is turned down.
- **If the event changed after the card was made, nothing is written** and a fresh card comes.

## 0.29.12

- **Nothing looks different yet.** This is groundwork for answering from your site: Harness can now check a tap you make there for itself. Nothing uses it until the next updates.
- **A tap counts only for exactly what you saw.** Your device signs which thing it was, your answer and the very words on the screen. If anything was changed on the way, Harness takes nothing and tells you so.
- **A tap counts once.** The same tap arriving again gets the same answer back and does nothing more. If Harness stopped halfway, it finds out what became of that tap before it says anything.
- **Harness tells you in your Discord DM itself** when a tap did something, whatever the link does.
- **A device you take off your site and add again is asked about at once,** and after that once a day at most. If a message can't be sent yet, the tap says when it can.
- **Take your thumbs up off and you are not asked again every 10 minutes.** The next message about that device comes a day later at the soonest. Putting your thumbs up back on the same message counts again at once.

## 0.29.11

- **A change is compared with your own words before it runs.** When you ask Cain for a calendar change in Discord and it would go through with no card, Harness first has a second Claude model read two things cold: your words, and the exact change about to be written. Only a plain yes, with your own words quoted for the action, the event and the time, lets it run.
- **What you sent after it is read too.** If you wrote more before Cain handed the change over, that read also gets those messages (yours only, at most 10) and is asked whether any of them takes the request back or changes it. "what's for dinner" changes nothing; "actually never mind" makes it a card. If one of them can't be read as plain words (a picture, a forward, more than 10), it's a card.
- **If the event changed while this was happening,** nothing is written and the change comes on a fresh card for your tap, with the event as it is now.
- **Anything else comes to you as a card.** If that read says no, quotes something you didn't write, or doesn't answer within 8 seconds, the change waits for your tap, and the card says which it was. It can only add a card, never take one away.
- **What leaves your Pi for this:** your words for that one request, your own messages after it up to the handover, the change, and the event it moves or removes. It goes to Anthropic only. Nothing of Cain's, no mail and no other event.
- **Its cost has its own ceiling** of 5 dollars a month, and the settings page shows this month's count: asked, agreed, sent to a card, no answer.
- Cards you tap, "undo that", dates from your mail and Family adds are not touched.

## 0.29.10

- **Nothing looks different yet.** This is groundwork for answering from your site: Harness now keeps its own list of the devices you added. Nothing uses it until the next updates.
- **Harness keeps its own list of your devices.** A device gets on it only by your thumbs up on a message Harness posts in your Discord DM. That message shows the same characters your site shows under the message box as "This device's ID", in fours, so you can see they match.
- **Your thumbs up is checked again before every change.** Take it off and that device is off the list.
- **The message leads with this device's ID.** The device's name in it is only what your site says, so the ID is what to compare. A device already on the list is never replaced by another key.
- **A made-up device can't hold up one you approved.** Harness asks for a thumbs up at most once every 10 minutes for each device, and devices it has never listed share one turn. A device you gave a thumbs up before is asked again without waiting behind them.
- **A device taken off your site stays off.** Harness can mark it removed. It then counts for nothing until your thumbs up on a new message, asked at most once a day for one device.

## 0.29.9

- **Dates from your mail show on your site's calendar.** A deadline, a last day or an appointment that Harness wrote to your Gmail calendar from an email is yours, and is listed like any other event. Before, these were taken for Harness's own busy blocks and left out. Harness knows them by its record of each one and by the mark it puts on them.
- **The hours you have the kids are on your site's calendar.** When Harness has blocked your calendar because you have the kids during a Family event, the page lists "You have the kids" as a line of yours, with the hours that are blocked. It is listed only while that block is really on your calendar. A block Harness made because it couldn't tell what a Family event means is not listed.
- **A calendar with an event that can't be placed says so at once.** When an event that repeats, runs over several days or names no day can't be read, that calendar counts as not read whole from the moment the event comes until it reads again. Before, the page could go up to 45 minutes without saying some of it may be missing.
- **Work times: smaller fixes.** A health item that is open stays one item when the reason changes, with the new words in it, and closes when an answer comes. A question to Google is not given up early when the clock is set back, and one that never comes back counts as failing from when it was asked. The log says again that a work time couldn't be read if that comes back after a good answer. The hours of a drive, a school run or "You have the kids" are the ones really on your calendar, not a newer plan that isn't written yet, and a work time is taken for your own copy only against those. When the reason work's times can't be read changes, you are told once in the new words; a restart never tells you the same reason again. The log counts events left out only because they carry Harness's mark with no record of them, as a number and never a title.

## 0.29.8

- **When work is busy can show on your site's calendar.** Harness asks Google for the busy times on your work calendar and sends only when each one starts and ends. No title, place or person is in Google's answer, so none can be shown or kept.
- **Your own events aren't shown a second time as work.** Your work calendar holds copies of your own events and drives as Busy. A work time with exactly the hours of one of yours, or of several of yours in a row, is left out, but only when that event of yours is one that gets copied to work and is really on the page. A work meeting that happens to have exactly the same hours as such an event isn't shown either; your own event is there at that time, so the time never looks free, and the message counts how many were left out. Anything else stays.
- **One new permission, read-only.** Harness signs in a second time for "see when calendars are busy" and nothing more. Its sign-in for your own events is as it was. It can change nothing with the new one.
- **If your work calendar isn't shared with Harness, the page says work times aren't there.** It never shows those days as free. Harness asks again once a day. After a day of that, or two hours of Google not answering, it is listed under health until an answer comes.
- **Work times cover the same days as your events.** They are cut to the days on the page by the day at home, at both ends. An answer from Google counts only for the days it was asked about: after midnight, the new last day is never shown as clear at work from an older answer. Harness asks for one day more than the page shows, and asks again at once if that still isn't enough.

## 0.29.7

- **A yearly event that names a day and no month is read now.** Harness takes it as once a year, in the month it starts, on Family and on your Gmail calendar. It was left unread before, so changes to it were missed and your site would have said Family wasn't read whole. The event itself is never changed. On Family this follows what Apple's phones show; another calendar program may show it every month.
- **Only the plain case is read.** The event must start on that day, and the day must exist in that month every year. With anything else in its rule it stays unread, as before.
- **Nothing comes off because of it on your Gmail calendar.** Google may show such an event in other months too. Whenever Harness reads that calendar from its feed, it counts the event as not fully read, today and ahead, so no block is removed for seeming to be gone.
- **On Family, blocks made for such an event in other months come off,** since Apple shows it once a year. The log says so once.
- **Repairs to the days for your site, from its review.** A Family event that can't be read marks its own day, not the whole calendar, also when iCloud's text carries time zone rules or an alarm; one whose day is already past marks nothing. The health item for days that don't arrive is shut while Harness is paused. No day is sent that the sync didn't read. A web address in a title is cut whatever its capitals.

## 0.29.6

- **Your calendar is on its way to your site.** Harness now hands the next six weeks from your Gmail and Family calendars to Cain, which locks them so only your added devices can open them. The page itself comes with a later update of your site, so nothing looks different yet.
- **Each thing is in it once.** The copies and blocks Harness makes are left out. Drives and school runs go with the event they are for, so the page can say when to leave.
- **It carries times, titles, places, and whether something repeats or has other people on it.** Private events keep their real title there. Notes, who else is on an event, links and mail addresses are never sent. Something you declined isn't in it.
- **A day never looks free because something couldn't be read.** An event Harness can't read shows on its day as "Something here couldn't be shown". If its day isn't known, or it repeats, runs over several days or began before today, that calendar counts as not read whole. A yearly event that names no month is one of those for now.
- **It never gets in the way of the calendar sync.** If Cain can't take it yet, Harness keeps trying quietly. After half an hour it shows in Harness's health.

## 0.29.5

- **A new Harness version that can't start is no longer installed.** While Home Assistant prepares an update, the new version now starts once for practice, with no network, none of your keys and none of your records. If it can't start or keep running, the update fails and the version you have goes on working. This catches only a version that can't run, not one that runs and gets something wrong.

## 0.29.4

- **Dates in mail from your kids' school or a teacher now go straight on Family**, with one line to you and an Undo. Only dates in a list of three or more go on this way, like a newsletter's table or bullets, each on a line of its own, with nothing but blank lines between them. A heading or a line of a paragraph between them means it asks. You get one message for the email. A date in a sentence still asks, and so does one that runs over several days, like an exhibit that opens one day and comes down later, or anything unclear.
- **A school's dates go on by themselves once its address is in the list.** The new `school_senders` setting holds exact addresses, or a school's own whole domain. Mail services many people share need the exact address.
- **Any other sender asks every time.** The card covers the whole email and shows the address it was sent from. Apply puts that card's dates on Family and never trusts the sender. Undo takes the dates off and changes nothing else.
- **A later school email that moves or cancels a date changes nothing by itself.** You get a message saying what changed, with the new day, and the old one when the email gives it. Apply on a move puts the new day on Family; an old one that's there stays until you take it off.
- **Two children's times on one day are both kept.** Each goes on, or a card asks. An event asks too when a day by it in the list isn't accounted for, like the last day of a book fair, or when its time has no AM or PM. In "4:00 to 7:00 PM" the end's PM counts for both, and a bare 12:00 to 3:59 counts as afternoon.
- **One email adds at most ten dates and one day at most fifteen.** Past that, you get one card for the whole email.
- **At night it keeps quiet.** From 10 PM to 7 AM the date still goes on Family and only the message to you waits until 7:00, unless it's about the next day.
- **To turn it off,** switch off `school_dates` in Harness's settings (Configuration tab). Each date then asks first, as before.

## 0.29.3

- **An emailed invitation update needs plainer proof of who sent it.** Harness applies one only when Gmail's own check of the sender is there once, where Gmail puts it, plainly written, and says the mail really came from the sender's domain. Anything unusual changes nothing on your calendar, and if that keeps happening you get one line saying so instead of silence.
- **With the mail dates option off, invitation updates in your mail change nothing either.** One already half done when you turn it off is only looked at: you get one line saying what your calendar shows.
- **An invitation update still waiting from before this version isn't applied.** You get one line naming it, so it doesn't vanish unseen.

## 0.29.2

- **An emailed invitation update is applied once, and never over a change made since.** When an organizer's update or cancellation comes by email and Google's answer to it is lost, Harness tries again only if your calendar still shows the event exactly as it was. If anything changed on it since, by you, a guest or Google, Harness leaves it alone and tells you once what the organizer's mail said and what your calendar shows now.
- **A clear no from Google is said at once.** If Google turns an update down, you get one line saying so, the same day, and it isn't tried again.
- **An older update is dropped quietly.** If a newer update for the same event is already on your calendar, the older one changes nothing and isn't announced.
- **A late update says how old it is.** An update that couldn't be applied the day its email came says so, like "from mail 2 days ago".

## 0.29.1

- **Drive blocks fit your day better.** A drive block no longer covers something you have at home, or runs into your next stop. When there isn't time to go home between two stops, the whole time between them shows busy, not just the drive. If you have things at home too close together to make the drive, the driving time between them shows busy too. And when a school pickup falls during something you're at at the school, the drive home shows after that ends, not over it.
- The connection that reads your Gmail now checks that it is really talking to Google.

## 0.29.0

- **Nothing you'll notice.** Harness now says which version and build it is running, with a few counts (messages not sent yet, messages given up on, requests queued, errors), so the Keeper App can read them. Numbers only: no message, name or address is in it. Keeper only reads and logs them for now.
- **What Harness sends is also written down apart from its records.** Each message to you, and each write or delete on a calendar, is noted in a small file of its own before it goes and again when its outcome is known. If Harness's records are ever set back, a message the file shows sent is not sent again, for 400 days after it went, and a new message is never mistaken for an old one. This holds only for versions that read the file, from this one on: 0.28.10 and earlier don't, so putting one of those back relies on Cain's own check for repeats, as today. The file holds no text, only ids, times and outcomes.

## 0.28.10

- **A date from your mail that's already on your calendar gets no card.** Before a card asks whether a date from your mail goes on Family, Harness reads your Gmail calendar and Family. A date with a time counts as there when an event starts within 15 minutes of it with exactly the same name words in its title; a date with no time, when an all-day event that day has them. Anything less, like "Alex piano lesson" beside "Sam piano lesson", still gets its card, and you decide. Words like appt, appointment, session and with don't count, and neither does your own "Dane - " at the front of a title. Harness's own Busy blocks and the date's own note never count.
- **Apply checks again first.** A tap on Apply, or a plain yes in words ("add it", "apply"), reads both calendars again. If it's there by then, nothing is added, the card's buttons come off, and one line says it's already on your calendar, naming the event and the calendar it's on.
- **A card says when it couldn't compare a date with your calendars.** When there's nothing to compare it with (your Gmail isn't set up, or the date's title has no name words), the card goes out anyway with its own line, "I can't compare this one with your calendars.", and Apply adds it as before. When a read keeps failing, the card waits at most an hour, then goes out with that same line.
- **When your calendars can't be read, nothing is added yet.** An Apply then gets one line, "I couldn't check your calendars, so nothing was added yet; the card stays up.", and the card keeps its buttons. An Apply that still can't be checked an hour later comes back to you as a card with Apply and Leave it, with that same line, once.
- **A card goes quiet when you add the event yourself.** If the same event turns up on your calendars while its card is still waiting, the card's buttons come off with that same one line.
- **"It's for me" leaves it off Family.** Replying to the card that it's yours ("it's for me", "that's mine", "mine") works like Leave it: nothing is added to any calendar, the buttons come off, and you get one line, "Left it off Family." Any other reply to the card that isn't a plain yes changes nothing.
- **A reply to an old card changes nothing.** "Mine" or a yes counts only on the date's current card. On a card that's been replaced, answered or has run out, nothing changes and one line says "That card isn't current any more, so nothing changed."
- **No guessing whose it is.** When the email doesn't say whose a date is, the card says just that. It no longer suggests the kids' school or a coach.
- **One answer counts.** If you tap and reply at nearly the same moment, or the card goes quiet as you tap, only the first takes effect, and the other says what already happened.

## 0.28.9

- **A tight gap between two stops is one drive block, with nothing in it showing free.** When there is time to drive home and out again but not for the two drive blocks as your calendar shows them (each rounded up to the quarter hour), the plan now has you go straight on. One drive block fills the whole gap, from the end of one stop to the start of the next, so it can be longer than the drive. Before, it showed the drive home and squeezed the drive out into what was left. If the drive straight on isn't known yet or doesn't fit, it still goes by home. The same holds for two stops at one place, and after a school drop-off.
- **In a tight gap between two stops, something at home is never under a drive block.** When something at home lies wholly inside a gap where you'd go straight on, the plan has you go by home instead: the drive home ends when that event begins, and the drive out starts when it ends. If there isn't time to get home for it, or to get on from it, you're told. Something at home that runs over the gap's edges, like a day working from home, changes nothing there.

## 0.28.8

- **All mail from the USDA farm-program mailing list is skipped, whatever its subject.** That was already so since 0.28.5; this says it plainly. It covers every email that list sends, enrollment deadlines and reminders included, so none of them makes a card or a calendar entry. Mail from a person at a USDA office still comes through. Skipped mail is listed on Harness's status page.
- **Only that exact sender is skipped.** The list's address is now matched whole, so a different sender whose address merely contains it, or who quotes it in their name, is not skipped by mistake.

## 0.28.7

- **A read-only trial of judging your mail from context, part 2 of 2: the setting that turns it on.** With the new `mail_judge` setting on (it is off until you turn it on), Harness reads each new email in your inbox and makes one call: it needs you, it belongs on the calendar, it could be filed, or it should be left alone. It judges from who sent it and its first lines. Nothing is done with a call: no label, star, archive, draft, calendar entry or message.
- **Little leaves the Pi.** For each email: who sent it, the day it was sent and the first 600 characters of its text, to the same pinned Claude model Harness already uses. The subject is not sent, and nothing more of an email is ever sent. Harness keeps a hash, the call and its score, never the sender, subject or text; where an email sits in your mailbox is kept only for the three days until its call is scored, and a call not checked by a few hours after that (the trial off or paused, or the mailbox unreadable) counts as "no sign either way" and that is deleted too.
- **Every call is checked against the signs you left.** Three days later, a reply or star that came after the call, or a date found in the same email, counts for the call or against it. These are hints, not proof: an email with no sign, or one that has left your inbox, counts as "no sign either way". The status page shows the counts. No email is named there or in the log.
- **Spend is capped at $5 a month, and held to it.** Before each read Harness sets aside the most that read could cost and asks the model no more often than that; a read cut short by a restart, or an attempt whose charge can't be known, stays counted as spent.
- **A stopped trial says so.** The status page shows the last good read and check, how many calls are waiting, and why it isn't judging when it isn't. Calls already made are still scored when judging is stopped. A failure that lasts six hours, with every read failing, is told to you like any other input that stops; while mail is sparse, a model that fails each email shows only in the passed-over count. Amounts show in dollars and cents ($5.00), and the page names a kind of mail or a reason only from its own fixed lists, showing anything else as "other".
- **An answer that can't be used is never a call, and one email can't stall it.** Only an answer with exactly the three parts of a call, each of the right sort, is kept as a call. Any other answer is asked again on the next read; after three reads in a row with no usable answer, that email is passed over, counted apart on the status page, and the trial goes on. Each call is checked once, and a failure while the trial is off is only logged.

## 0.28.6

- **Nothing you'll notice yet: the mail trial's judging, part 1 of 2.** The read-only trial of what each email asks of you comes back with its fixes, in two parts so each can be reviewed whole. This part adds the judging and its checks, with nothing calling it yet: no setting turns it on, it reads no mail and asks no model. The second part adds the `mail_judge` setting and its line on the status page.
- **An answer that can't be used is never a call, and one email can't stall it.** Only an answer with exactly the three parts of a call, each of the right sort, is kept as a call. Any other answer is asked again on the next read; after three reads in a row with no usable answer, that email is passed over and the trial goes on. A passed-over email is counted on its own on the status page, apart from the calls, and is not sent to you as a notice; you are told only if every read fails for hours. A read with no error, even one with no new mail, clears the failure, so while mail is sparse a model that fails each email shows only in the unanswered count on the status page. Each call is checked once, and a failure while the trial is off is only logged.
- **A mailbox that can't be opened, a failed save or a lost note can't count a charge twice or stall it.** A sign-in or network failure when opening the mailbox is a mail failure and frees what was set aside. The charges and the freeing of what was set aside are saved together, so a charge is counted once. If that save fails, what was set aside stays held, and that read's calls and its place in the mailbox are lost, so the same emails may be judged, and paid for, again on a later read. Old checks still end on time when their note can't be written, and reading goes on.

## 0.28.5

- USDA farm program bulk mail no longer lands on the calendar.

## 0.28.4

- **The drop-off block covers the drive home too.** It used to end when you reach the school, so the drive home showed as free time. Now it runs until you're home, as the pickup block already does. If you go straight from the school to an appointment, the block ends at the school and that appointment's own drive block starts there, as before. Drop-off blocks already on your calendar get the longer time at the first sync after the update.

## 0.28.3

- **School runs are back on your Gmail calendar.** Since the new calendar sync came on, the school days made no drop-off or pickup blocks. The cause: the sync treated every Family event that you asked Cain to add, the school days among them, as one of its own copies, and made nothing from them. Now an event you asked for is treated like any other event on Family. Only the copies and blocks the sync makes itself are left alone, so a block never makes another block.
- **Both runs, every school day, for this week and next only.** Each school day gets a drop-off and a pickup block with the drive time, as you asked on Dec 10. They go on only for this week and next, as you asked on Nov 28, and each new week's are added when it becomes next week. A week that is over gets no new ones. A run you delete by hand stays off.
- **An appointment in the way means the other parent has that run.** When one of your own appointments, or a Family event you go to, is going on at drop-off or pickup time, or leaves too little time to drive to or from the school, that run gets no block and you aren't told about it. Your appointment's own drive blocks stay as they are, and the other run that day is still yours. If the appointment later moves out of the way, the run comes back; if one is put over a run that is already on, that run comes off. An event with no place counts too, and so does one that began the day before.
- **Two schools too far apart to do both.** If two school runs at different places leave less time between them than the drive, the first stays, the later one gets no block, and you get one message saying which run was left off and why.
- **Other events you asked to add to Family count too.** If one is something you go to, or one where you have the kids, it now gets its block and drive time like any other Family event. An all-day one gets none, as before. One that isn't sorted yet and falls in work hours shows as "Maybe busy" until it is.
- **An event you asked for on both calendars shows as busy twice over the same time.** Nothing marks the two as one event, and guessing could hide a real one, so neither is left out. The drives are not doubled.

## 0.28.2

- **A restart can't leave a stray "Sync test" event behind.** The sync's self-test now notes each test event before it adds it, and marks each one with its own run. If Harness stops right after adding one, the same run picks it up again, or, after an update, it is put on the cleanup list and taken off. Before it takes any test event off, it reads that event and removes it only if it carries its run's mark, so an event of yours that happens to be at the same spot is never touched; that is written to the log once. A test event left from before this update has no mark, so it is never taken off by the sync: it stays on the cleanup list, with its note open, until it reads as gone.
- **The "calendar changes are waiting" note keeps its timing across a restart.** The two hours before that note now count from when the event first couldn't be read, not from the last restart. The clock stops only when that calendar has just been read in full and reads clean, never on a read that failed.
- **Old requests that never reached you can be cleared sooner.** A request whose card was never sent no longer has to wait out that card's full lifetime (often days) before Cain can clear it: an hour of Harness running is enough. Harness now keeps a lasting note whenever a card is queued to send, so a card that was ever queued or sent is still waited out as before, and a request from before this update, whose sending can't be shown, is waited out in full too.

## 0.28.1

- **An event that can't be read no longer loses its blocks.** If the calendar sync can't make sense of an event on Family or on your Gmail calendar, every block it made for that event (a copy, a hold or a drive) now stays exactly where it is until the event reads properly again, instead of being taken off. If such an event can't even be matched to the blocks it made, no block on the other calendar is added, moved or taken off until it reads again, and after two hours of that you get one note that some calendar changes are waiting. The problem is written to the log once when it starts, not every 15 minutes.
- **Safer bookkeeping.** A warning that keeps coming back keeps its first deadline, so it is told on time. A change that landed but wasn't checked yet when Harness stopped is checked when it starts again, never sent a second time. A change from before a switch of the sync's mode is never sent after it. Looking up an invitation's event now reads every page of the answer.
- **Drive blocks never overlap.** When two stops are close together, the drive there now starts when the drive back from the stop before ends, so the two blocks no longer sit on top of each other. Times in the hour that repeats when the clocks go back are now compared correctly.
- **A steadier self-test.** Each run of the sync's self-test uses fresh test events and keeps its dates fixed even if it runs past midnight, checks what is really on your calendars, and cleans up only its own test events. A test copy it can't read counts as still there. A test event it couldn't remove is retried, even after an update, until a direct check of that event shows it gone, and the test block it deleted by hand stays deleted until then.

## 0.28.0

- **One calendar sync replaces the separate copiers.** Copies of your Gmail appointments on Family, and the blocks on Gmail for Family events (kids, school runs, family events you go to, and drive time), now come from one sync that keeps both calendars in step. A change on either calendar is followed within a few minutes: a move moves its copy or block, a cancellation or deletion takes it off, and one cancelled day of a series takes off only that day.
- **It notices changes in a minute or two.** Gmail is asked for changes every minute and Family every two minutes (every ten overnight), instead of everything being read every half hour. Both are read in full every night at 3 AM as a backstop.
- **Blocks follow their source.** A block the sync made that someone edits is put back to match its source. A Gmail block you delete by hand stays off for that day and isn't made again. A Family copy deleted by hand comes back, since your Gmail event still says you're there.
- **Work hours are 8 AM to 6 PM, Monday to Friday** (the new work_hours setting). A Family event that hasn't been sorted yet and falls in work hours gets a block until it is, so your work calendar never shows you free when you may not be.
- **It takes over safely.** After install it first reads and plans without writing, and tests itself on your calendars with events titled "Sync test" that it adds, moves, deletes and cleans up. Once that passes, it keeps the old blocks that already match, takes off the old ones that don't, and tells you in one line that it's on. If several changes fail in its first day it hands back to the old copiers and says so. The sync_mode setting set to off stops it.
- **Nothing is lost or doubled across a restart.** Every write is recorded before it is sent and checked by reading it back, and one whose answer was lost is settled by reading, never sent twice. Many blocks vanishing at once waits for a full read to agree.
- **You hear about a stuck calendar only when it stays stuck**: Family after 15 minutes, Gmail after 45, in one line, and one more when it's working again.
- **A calendar change you ask Cain for just happens.** Cain builds the change from your words and hands it over; Harness checks it against your message, finds the event and makes the change, and Cain tells you "Done" with what changed. No card, no Approve, no Undo button on the receipt.
- **Undo by saying so.** Tell Cain "undo that" and your last change is put back; name an earlier message and the change made from it is put back.
- **A card only when the choice is yours alone.** You get one card, never a chain: when an event like the one you asked for is already at that time (Add anyway or Leave it), or when a change would reach past the day you named and your message didn't say so (Apply or Leave it). Your tap acts at once.
- **"Every week" has to be in your words.** A change that repeats, ends a series or sets a standing rule goes through as asked only when your message says so in words like "every Tuesday", "weekly", "from now on" or "the whole series". Without them, a new series is added for its first day only and ending a series takes off that one day, and Cain says so. "I'm off the hook Tuesday" is that one Tuesday.
- **Harness no longer reads your calendar requests with its own model.** With Cain in front, it never turns your words into a change itself; it still reads your message to check Cain's change against it. Other questions still go to its model, so the Anthropic key is still needed.
- **Mail that would change your plan asks once.** An email saying an appointment was rescheduled no longer moves the note on your calendar by itself: one card shows the move, with Apply and Leave it. The card for a date from the kids' mail has Apply and Leave it too, and Apply puts it on Family at once.
- **Invitation updates from the organizer apply by themselves.** When an invitation update or cancellation comes from the very person who organized an event already on your Gmail calendar, and it's newer than what you have, Harness changes or takes off that event with no card and tells you in a line. Any other sender, an older update, or a repeating event changes nothing. Each email is applied once.
- **You can ask to change any Family event,** whoever put it there. An event on your Gmail calendar with other people invited still stays yours to change in your calendar app.
- Fixed: this part now carries part 7's fixes after review, so an undo always rests on your message asking for it and asking twice undoes one change; its tests were brought up to date.
- Fixed: a day of the week said in the plural, like "soccer Tuesdays until Dec 15", counts as asking for a repeating event again, so it goes through as a series instead of being cut to its first day. "Soccer Tuesday" is still that one Tuesday.

## 0.27.9

- Nothing you'll notice yet: part 7 of 8 of the one calendar sync. Harness can now take a change Cain built, or an undo he asks for, but Cain hands none over yet, so everything works as before.
- Fixed after review: a change Cain hands over still goes the usual way until part 8, an undo needs your message asking for it, and Cain asking twice for the same message undoes one change.

## 0.27.8

- Nothing you'll notice yet: part 6 of 8 of the one calendar sync. It adds the parts of Harness that let a calendar change you ask for just happen, all switched off for now.
- Fixed after review: "from now on" about one event no longer lets a repeating change for another event through; Apply on a moved date from your mail moves only the note its card showed, and tells you if that note changed instead of moving another; and saying "undo that" twice undoes one change.
- Fixed: an invitation update Google didn't answer on is tried again on each mail read instead of being lost, and if it still can't be applied after a day you get one line saying so; only mail Gmail confirms came from the organizer's domain is used.
- Fixed: a repeating event with an end date is now held to your words like one with no end, so "add soccer Tuesday" can't become every Tuesday until March unless you said so.

## 0.27.7

- Nothing you'll notice yet: part 5 of 8 of the one calendar sync. It adds the sync itself, which nothing starts yet, and lets Cain's handover name a change he built or an undo, which nothing reads yet.
- Fixed after review: handing back to the old copiers keeps the record of copies you took off or changed by hand, and waits until its own blocks are off; taking over keeps the copies the old copier made itself, without a second one; a sync that keeps failing tells you once; and a copy already on Family inside a trip stays and follows its event.

## 0.27.6

- Nothing you'll notice yet: part 4 of 8 of the one calendar sync. It adds how the sync writes its changes and checks them, and how an invitation update in your mail is read, not used yet.
- Fixed: an invitation update is taken only from mail Gmail confirms really came from the organizer's domain (a passing DMARC or DKIM check), so a forged sender can't move or cancel your events.

## 0.27.5

- Nothing you'll notice yet: part 3 of 8 of the one calendar sync. It adds how the sync works out what each calendar should hold, and its self-test, not used yet.

## 0.27.4

- Nothing you'll notice yet: part 2 of 8 of the one calendar sync. It adds how the sync reads what changed on your Gmail and Family calendars, not used yet.

## 0.27.3

- Nothing you'll notice yet: part 1 of 8 of the one calendar sync. It adds the sync's own records (what it read from each calendar, what it wrote, and a journal of every write) and how it sorts Family events, none of it used yet.

## 0.27.2

- **A calendar card can be answered from your site.** When Cain's App passes on a tap you made on your site, Harness takes it like a tap in Discord and tells the App whether it went through, so your site can say Done or why not. Stop and Turn back on are never taken from your site. A note Harness would have shown only to you after a tap (that a change still waits, or what it did) goes to you as a quiet line under the card. Approve and Decline of a calendar change, and other plain choices, are marked as ones your site may send with a plain tap; a choice that changes settings or rules, lets changes through without a card, or moves or restores the records still asks for Face ID or Windows Hello, and so does any button Harness can't match to a calendar change or a known plain choice in its records. If Harness is busy when your site's tap arrives, it tells the App how it went once it is done, so your site never says "Not applied" for a change that then happens. Every card with buttons tells the App it can take taps from your site, so a card from an older Harness is never offered there. Nothing changes for a tap in Discord.

## 0.27.1

- **Each card now tells Cain's App what kind of card it is**: a change to approve, a question, a receipt with Undo, a choice already stored, or a notice. Harness works it out from what each button does, not from its words, and says it again whenever a card's buttons change. A choice counts as stored only when its card is changed to show the "Stored:" button for the choice you saved. If working out the kind ever fails, the card or the change to its buttons still goes out exactly as before, just without a kind, and Cain then counts it. Nothing you see on a card changes. Cain's App uses it so the Needs you list on your site shows only the cards that ask you to choose.

## 0.27.0

- **Each waiting line in the morning digest says what it is.** Instead of "a change you asked for at 7:12 AM Mon, waiting for your tap", it names the change (add, move or remove), the event as your calendar has it, its day and time, the calendar (Gmail or Family) and when you asked, for example: Move "PT - Example Clinic" on Gmail, Fri Oct 23 at 11:00 AM, to Fri Oct 23 at 11:30 AM, asked 7:12 AM Wed: card up, waiting for your tap. The change it names is the one on the card it speaks of; a request with two different changes still waiting gets a line for each, and a change still waiting never hides behind an older card of the same request that ran out. A card still on its way for a change that is no longer open, or an older card that ran out, gets its own line under its own change, never under a change still waiting. Each line names the very event its change was read as on the card, never a neighbour on the same calendar; when that can't be told it says the change as you asked it.
- **It says why it still waits:** card up (a card with buttons is there for your tap), card on its way, held until the post-install check, card expired, or no card. Never a job number, card id or machine time. The order and the "(waiting 5d)" age are as before.
- **Old ones say so until cleared.** One whose card expired, or that never got a card, stays in the digest as "card expired, nothing changed" (or "no card, nothing changed") every morning until Cain clears it on purpose. Nothing is ever cleared by a timer or by the digest itself.
- **Cain can list and clear them.** He can now see every request waiting on your tap, with the card it is on, and clear an old one at a time, only one whose card expired or never went out. He can't clear one whose card is up with buttons, on its way to you, or held until the post-install check: those stay yours. Nor while Harness's clock is behind the newest time its records hold or isn't set. How old a card is comes from how long Harness itself has run since the card was made or sent, never from the clock, so a clock that jumps ahead by any amount, or a card still waiting to be posted, can't make a live card clearable: one with a card can be cleared only once Harness has run longer than the card's lifetime, one with no card only after an hour of Harness running, and one from before this version only once Harness has run that long from the first time Cain asks. He clears exactly the request as he last listed it (if anything about it changed since, he must list again), never one whose card is shared with another request. Clearing marks the whole request expired with a receipt that says so and names every change it expired, takes the old card's buttons off, and never writes to a calendar.
- **Cain never sees an event's title.** What he gets names only the change, the calendar, the day and time, why it waits, when you asked and the card's message, in his listing and in the copy of the morning digest he folds into his message alike. The titles are only in what comes to you straight from Harness (the digest posted on its own, and the App's page), and a title from work shows there as "(work item, title not kept)". A request whose records can't be read is one "can't tell" line, never a missing digest.

## 0.26.3

- **A timed event that already ended comes off Family too.** When you ask to take off a Gmail event that ended earlier today, the card and the receipt say "(Gmail and Family)", and the copy Harness made on Family goes with it. "Ended" means its end time has passed in the event's own time zone. All-day events aren't included: their copy stays, as before. This only happens when Harness can see that Gmail event in the same read; otherwise it works as before.
- **The copy goes only on Gmail's own yes.** The Family copy comes off only when Gmail answers that it removed the event, at the version on your card. Any other answer (the event already gone, a refusal, or a lost answer and a later look that just finds it gone) leaves the copy on Family, and the receipt names it and says why.
- **Only that very copy, and Family never undoes Gmail.** Harness takes off the copy it made, matched by its own id and the version it planned, never by title or time. If the copy changed, got invitees or was deleted in between, Family isn't touched, the Gmail event you approved removing stays removed, and the receipt says so. A copy that changed in any way since your card, or that your card didn't name, stays on Family too.
- **Undo puts Gmail back first.** Undo returns the Gmail event, and only then the Family copy this removal took off. If the copy changed since, Undo puts back only the Gmail event and says so. If the copy is still waiting for its Gmail event, Undo stays open and says so.
- **Asking for only the Family copy of an ended event is still refused**, now in plain words: remove the Gmail event, or delete the copy by hand in the calendar app.
- If Harness's records ever lack what it uses to tell one change of a copy's record from the next, `/status` says so and ended events keep their copy.
- Events you made yourself on Family, copies of events still to come, and the copying itself work exactly as before.

## 0.26.2

- **A day you name settles which event you mean.** "PT today is cancelled" now takes off today's PT, even when a PT with a near-identical name was on your calendar last week. For a removal, an event already past never makes it a question.
- **For a removal, the day in your words counts.** If another event like it is on a different day, the one on the day you named is the one taken off. It counts only from your message, your reply or Cain's newest note, only when that names exactly one day, and never in words like "not today". A weekly series by that name on other days is still asked about, and a move still asks as before.
- **"Today" means the day it was said.** In your message, your reply and each note from Cain, a word like "today" or "tomorrow" is read against the day that message was sent, even when it is run again after midnight.
- **A note from Cain answers the open question.** A note naming the event's id picks that event, only when it is the event you named, on the calendar you meant, read fresh from your calendar. Only your reply or Cain's newest note counts, only when it names one event, and never in words like "leave it" or "not". A removal picked this way always comes on a card for your tap.
- **The card and the change agree.** What settled which event is kept with the card, so a note arriving after the card never changes which event your tap takes off.
- **Never the same question twice.** If what was added still doesn't settle which event, Harness says once that it won't ask again, tells Cain it already asked, and keeps the request open for a day: a later note or your reply naming the day or the event still settles it.
- Card and approval rules are otherwise unchanged: a removal still comes on a card whenever it did before.

## 0.26.1

- **Undo after a broken rule puts the broken rule back.** If your school-runs rule couldn't be read and you then approved a new one in your own words, Undo now goes back to that state (no new school runs) instead of to both runs every school day.
- **Clearer words about when the rule applies.** The card, its reply and the approval card now say: the rule applies to every run added from now on; runs already on your calendar stay; ask me to take any off.
- **A school-runs rule goes on its own card.** Asked together with another change in the same message, it is refused and you're asked to send it on its own, so Undo always works for both.
- **A rule stored while the card is being sent** no longer leaves the card with buttons that do nothing: once it's out, it's edited to show the rule stored.
- **A tap on a card that a newer rule replaced** stores nothing, checked by a new test.
- **Asked for the school-runs rule and something else in one message,** Harness now does neither and asks you to send the school-runs rule in a message of its own, instead of quietly doing only one of them.
- **A late note that an older card was sent** can no longer clear the follow-up for a newer card: the check and the edit happen together.
- **Undo after a broken rule** always puts back exactly what was stored before, never "no rule", even if that value happens to read fine by then.
- **Approve checks the card again:** a stored change that mixes the school-runs rule with another change is refused at your tap, and nothing changes.
- **The Undo reply says so** when it puts back a rule that can't be read: no new school runs are added until you set it again.
- **A card sent while a rule is stored** is edited using the id it was just sent with; if that id isn't known yet, it tries again instead of giving up.
- **Tests and notes tidied** for the new wording and the current release.

## 0.26.0

- **Your school-run rule, set once.** You choose which school runs go on your Gmail calendar ahead each week, and Harness adds only those. No more taking the rest off every week.
- **One card asks you, with three buttons:** "Only Friday pickups", "Both runs every school day" or "None". Your tap stores it. Until you tap, it stays as before: both runs every school day.
- **When it applies.** The rule applies to runs added from the next new week. Runs already on your calendar this week and next stay, and you can ask to take any of them off. The card and the reply both say so.
- **One card, one answer.** Once a rule is stored, by your tap or an approved request, the card's buttons are used up and the card shows what's stored. A second tap on it changes nothing.
- **Asked once.** The card counts as asked when it's actually posted. If it runs out untapped, it comes again by itself at most once a week after that. A restart doesn't post it again. It comes whenever school runs are in use, in the hours Harness may message you first, and not while stopped.
- **You can also say it in your own words,** like "only block Friday pickups ahead". That always comes on a card for your Approve, with Undo. Undo puts back the rule from before only if nothing changed the rule since; otherwise it says so and leaves it. Undone back to no rule, the card waits a week before asking again.
- **If the stored rule can't be read,** Harness adds no new school runs, and the status page and digest say to set it again.
- **The status page says which rule is in force,** and the next morning's digest says so once after you set it.

## 0.25.0

- **Take off the school runs in one tap.** Asking to take off every school-run block on your Gmail calendar after a date, keeping some (like the Friday pickups), is now one change on one card, however many dates it covers. It's no longer refused as too many dates, and you never have to split it.
- **The card lists every date it takes off,** by what goes that day ("Drop-off and pickup: Dec 7, 8, 9. Drop-off only: Dec 11, 18"), says what stays and how many, and when the list is too long for the card, gives the count and the first and last date with every block listed in a message just above.
- **One Approve takes them all off,** and each is read back like any removal: Done only for those the calendar shows gone, Not confirmed named for any that didn't, one Undo for all of them. They stay off: the school-run sync won't put them back.
- **Only Harness's own school-run blocks go this way,** and only those the card listed. It always waits for your tap. Everything else, removals of your own events included, keeps the limit of 12 dates a message.

## 0.24.7

- **One card per ask.** When one message asks for the same change on several dates (a whole repeating series, "every Friday", a list of dates), you get one card that lists every date compactly, like "Fri Dec 4, 11, 18; Jan 8, 15". Approve applies to each date, and any that fail are listed; Decline does none.
- **Only true repeats are grouped.** Dates go on one line only when everything else is the same: the event, calendar, title, place, local times and length. A date that was already moved or edited on its own, or is cancelled, gets its own line, and a warning for just some dates names them.
- **One reply and one receipt for the set.** One "Approved. Doing it now" line, then one receipt with one Undo for the whole set, plus a line naming the dates that didn't go, one line for each reason.
- **Undo puts back exactly what went through, and says how each date went:** put back, left as you made it because you changed it since, or not put back and why. A date that didn't go back is never called done, and Undo is offered again for it.
- **A date kept out of the set says "not changed", and nothing is written there.** A cancelled day stays cancelled (no one is invited again), and a day already moved or edited on its own stays as it is.
- **The card says what happens to the rest of the series**, like "The series continues at its old time after Jan 29", or that the listed dates are all that's left. Only the listed days change.
- **Every change is on the card:** the new time, the new dates when it moves to another day, the length when it changes, and an added event's title and place.
- **A time the clocks skip or repeat is never guessed.** 2:30 AM the night the clocks go forward, or 1:30 AM the night they go back, is refused for that date, on a line naming it.
- **At most 12 dates in one message.** Each date counts toward the limit, so 13 dates are refused with a note to send them in two messages.
- **Short cards.** Each change card is the change in one line, a line for each warning that holds for only some dates (naming them), and at most one more warning line for what every date shares; any other shared warnings are only counted. A receipt is one line.
- **The card quotes your whole message, never a shortened one,** so nothing you said, like "only the ones with Bob", can drop out above an Approve. A long message still gets one card per ask: how long it is never changes how dates are grouped. When the card can't hold your whole message, your message comes first as a message of its own (split over several messages if it is itself too long, never cut), and the card with Approve comes as a reply to it, saying your message is just above. There is never an Approve without your words in view.
- **Your request never just vanishes.** If your message, or the card under it, can never be shown, you get one plain line saying the change couldn't be shown with your words, so nothing was changed, naming the change, and that it's kept for Cain to bring back. You get that line once, even across a restart, and not at all if the request was approved, replaced or declined in the meantime.
- **Approve only under your whole message.** The card with Approve goes out only once every part of your message is known to be posted. A part Harness can't be sure went out is posted again, marked "(sent again)", so you may see a part twice but never miss one. If it still can't go, you get the plain line above instead of a card.
- **Your message always reads in order.** A part posted again is followed by every part after it, again in order, so you read your message top to bottom and the card replies to its true last part. Each part of a long message says where it is, like "part 2 of 4", and a part posted again says "(sent again)" right after that.
- **A part posted again always fits.** Every part keeps room for those words and for the Delayed line, so it's never refused as too long.
- **At most 3 rounds of posting again for one message,** a little later each time. A round is a part posted again with the parts after it, counted once however many parts it holds, so a long message with one unsure part still gets its card. After 3 rounds it counts as refused, and you get the plain line instead of a card; if some parts of your message are already posted, that line says your message above is incomplete and no approval card will follow.
- **The plain line goes unless you already acted.** Just before it goes, Harness checks the request wasn't approved, replaced or declined, and marks it as on its way in the same step; if it was, no line goes.
- **Running out never silences it.** A request that ran out before its card could be shown still gets its plain line, even after a long Discord outage, saying it ran out before it could be shown with your words, so nothing was changed, and naming the change. It is the only message about it: no "That offer expired" for a card you never saw.
- **A line already on its way keeps its words.** A plain line Harness already tried to send is never reworded later. If its outcome wasn't heard, it is settled first under its same key, so a line Discord already posted is never posted twice or recorded with other words.
- **A line cut off by a restart still comes.** A line on its way when Harness stopped is sent again at the next start, or after 5 minutes, once, and counts as `owner_unreachable` until it reaches you. Each send to Cain's link gives up within a minute, well inside those 5 minutes, and a late answer from a send that was already taken back can't undo a line that has since reached you.
- **A plain line that couldn't reach you isn't lost.** As soon as a message to you goes through again, or you next write, the lines you're owed come, oldest first, each once, and `owner_unreachable` clears for them.
- **A restart part way through never loses the card.** Parts of your message already out are not posted again, and the card still comes, as a reply to the last part of your message.
- **A late card always says it's late.** A card that waited more than 10 minutes, a long restart included, always starts with "Delayed: written" and the time; every card keeps room for that line, so it still fits.
- **If even that plain line can't reach you, Cain is told.** Harness's status page and health check show `owner_unreachable` with how many, apart from the count of requests kept for Cain. Each line counts once, from when it is known not to have reached you until it does, whatever retries happen in between.
- **No card is ever cut by Discord.** Each card is measured before it goes out; one over Discord's 2000 characters that holds several different changes comes as one card per change, a set of dates staying together on one card. A single change still too long is refused in one plain line.
- **A card for several dates is bound to every one of them.** If any of its dates was edited, cancelled or changed by anyone after the card went out, Approve writes nothing at all, and one fresh card follows with the dates as they are now.
- **A date is on the shared line only if it comes out like the others.** A day of a series already at another length or in another room, also when you take dates off, and one-off events with another room or length, each get a line of their own.
- **A quote never pings anyone.** An @everyone, @here or a mention in your message is shown but can't notify anyone, and links in it don't preview.
- Different changes in one message still come on their own cards, and which requests need a card is unchanged.

## 0.24.6

- **No more *Added to your Gmail* cards** for the blocks Harness makes from what your Family events mean: no card, no buttons, and no line about them in the morning digest. Cards that were still waiting to go out are dropped, never sent.
- **To take one of those blocks off, delete it on your Gmail by hand.** It stays off. A button on an older card now does nothing and says so.
- **Those blocks, and their drives, go on your Gmail only up to the end of next week** (the Sunday that ends it). Each new week's are added as it comes.
- **A block already on your Gmail further out stays exactly as it is** until its day comes inside that window, as long as its Family event doesn't change. School runs and your own appointments' drives are unchanged.
- **If that Family event is cancelled, deleted or moved, the far-out block comes off** (with its drives) instead of sitting there for weeks. A moved one goes back on only once its new day is inside the window. One you deleted by hand stays off.

## 0.24.5

- **School runs go on your Gmail only for this week and next.** Both runs go on every school day from this Monday through next Sunday, and each new week's runs are added as it comes.
- **Runs already on your Gmail further out stay exactly as they are.** Harness doesn't move or remove them; the status page says how many there are, and Cain can take them off for you.
- **School runs no longer get an *Added* card**, since Cain asks you about them each week. Your other blocks still get theirs.

## 0.24.4

- **A tap Harness crosses off stays crossed off**, even when it can't lock its tap journal at that moment, and it never writes the journal without that lock.
- **When reads of its records come and go, the card that taps are waiting still comes once**, and a damaged file beside the tap journal is put aside rather than overwritten, so no tap gets more *Go ahead*s than it should.
- Harness only starts with its tap journal on local storage (ext4 and the like), and its status says whether it can't lock or can't write the journal.
- Event names you wrote stay as written only where Harness itself saved them as yours; any other text gets the full clean-up.

- **The card that taps are waiting comes once for each outage**, even when Harness restarts in the middle of one.
- **A requeued tap always gets a fresh *Go ahead***, even when its count was lost, and a tap stopped for good stays stopped.
- Event names like "Token: pickup" stay as you wrote them when Harness saves a card's words and shows them later.
- Harness won't start with its tap journal on network storage, and never writes a tap down without its lock.

- **When taps wait because Harness can't read part of its records, you get one card saying so**, and that it keeps retrying by itself. Nothing is needed from you.
- **A set-aside tap you put back can get a *Go ahead* again**, and a tap Harness stopped after six listings stays stopped for good.
- A tap of yours that comes in while a set-aside tap is being discarded is never lost.

- **A tap Harness has brought back to you six times stays at six**, however its count is damaged, so it never gets a seventh *Go ahead*.
- **When Harness can't read its list of set-aside taps for a while, it says so** on its status page and in your digest, checks back less often, and finishes the waiting taps as soon as it can read the list again.
- A set-aside tap you discard leaves nothing behind for Harness to act on later.

- **A tap whose calendar couldn't be read during an outage is read again once your calendar answers**, and its card says what Harness found then.
- **A tap Harness can't safely try again says just that**: it was stopped and nothing more is done for it, never that it was brought back several times when it wasn't.
- Your event names show in Harness's cards as you wrote them, even ones like "Token: pickup".
- A tap put aside stays untouched until it's sorted, every tap put off is come back to without a restart, and a tap Harness has listed six times stays at six even if its count is damaged.

- **Every tap Harness put off is come back to without a restart**, even when two wait on different times, and each is finished once.
- **A tap whose listing Harness can't save reads your calendar once**, however many hours it takes to save it, and taps finished one by one after that share one summary card.
- **A tap you discard with the set-aside taps tool is left alone for good.** One you put back that had been started is read on your calendar first and gets a card, never done again by itself.
- A tap's listings are never counted from one again when Harness can't read the count, so its last card still comes. Error details Harness keeps or logs anywhere never hold keys, tokens or passwords.

- **One tap that Harness can't save no longer holds up the others**: the rest are still listed and finished in the same minute, and that tap is tried again on the 1 to 60 minute schedule without reading your calendar again.
- **A tap Harness set aside always gets one card**, and the set-aside taps tool on its command line can now keep a copy of one, discard it for good, or put it back, checked first, so a cleared tap is never acted on twice.
- A tap brought back to you six times gets one last card saying nothing more is done for it, and a copy Harness can't save is set aside with a card instead of being retried forever.
- If Harness can't save anywhere, its status says so. Error details it keeps never hold your keys or web addresses' private parts.

- **A list of taps after a stop comes once**, with one card and one Go ahead per tap, even when Harness can't cross the taps off yet; it only tries crossing them off again, and doesn't read your calendar for them again.
- **A tap listed a second time gets a Go ahead that works**, and after six tries on one card that still can't read your calendar, one last card says nothing more is done for it.
- **The card that asks you to check your calendar is the only one that can**, and what Harness was working on is always kept before the tap is crossed off. A cleanup step it can't read is set aside once and left alone after that.
- If Harness keeps restarting while it can't save, it still keeps its reading schedule and tells you once.

- **When an error inside Harness leaves a change unconfirmed, the card says so plainly**: Harness couldn't confirm whether the change was made, and asks you to check your calendar to see whether it's there. What it was working on is kept in its records so it can be traced.
- **A note that a tap is waiting comes once**, even when Harness can't note that it told you, and even across a restart. A card bringing Go ahead back comes once for each time you use it.
- Harness keeps to its 1, 2, 5, 15, 30 and 60 minute schedule for reading your calendars even when its storage can't be written at all, and a tap's leftover cleanup note that can't be read is finished or reported once, not skipped forever.

- **A tap Harness couldn't finish always gets its card.** The card is saved first and the tap crossed off after, so a stop in between never leaves a tap gone with nothing said. A note that can't be crossed off waits its turn, even across a restart.
- **An error inside Harness on a tap ends after a few tries** with one card saying so, instead of being read every hour. It never says your records couldn't be read when that isn't what happened.
- **A tap Harness can't match to a request says just that**, and that nothing was changed. A part Harness can't tell anything about says it can't tell, never that it may have reached your calendar.
- Harness no longer reads your calendars over and over when it can't note a tap's outcome, and a second card about the same tap (such as a retry card) is never dropped as a repeat.

- **A tap Harness couldn't finish gets its card once, never again and again.** If its note can't be crossed off, the card waits with it and Harness tries again later, after a few minutes and then hourly. Any number of such taps all get their own card.
- **The records and your calendar each get their own tries.** If Harness's records couldn't be read for a while, your calendar still gets its full six reads once they can.
- **A tap Harness can't identify says so once**, with no Go ahead, instead of being read again every hour.
- **A part that was checked and isn't done says just that**, and to ask for it again if you still want it. "May have reached your calendar" is only said when Harness can't tell.
- A card Cain's link turns down now still says what happened (done, not done, or couldn't verify). Setting aside files can accept a lost file that isn't needed, so the rest can finish.

- **A tap is never written off because Harness's own records couldn't be read.** It's kept and read again on the same schedule, and at every start, until the records answer.
- **A tap whose calendar couldn't be read keeps its true card** even if Harness stopped right after deciding that: the next start says again that your calendar couldn't be read, never that Harness didn't get to your tap.
- **A retry card shows what its write will find.** It reads the very events the first card was for, so an event that turned up there in the meantime shows as already there.
- **Nothing asks you to send a request again** after a failure that wasn't yours. A part that isn't done again says why: its write may have reached your calendar, it leaves nothing Harness can read, or your calendar couldn't be read. When a Go ahead can't read your calendar, the same Go ahead comes back on a new card.
- **Why one card has Go ahead and another doesn't:** an add that never showed up in Google across a restore gets none, because an empty spot where Harness writes can't be told apart from an event added and deleted since; a tap whose decision never reached Harness's records gets one, because nothing it leads to ran.
- A card Cain's link turns down twice still reaches you, as a short fixed card with its buttons. Setting aside files names any file left with neither a good copy nor its original, and changes nothing else.

- **A tap whose change is still being carried out is never given up on.** Harness keeps reading it every hour, and at every start, and tells you what came of it once the change has finished. A tap whose calendar can't be read is read after 1, 2, 5, 15, 30 and 60 minutes, then its card says your calendar couldn't be read.
- **A change that didn't all go through says which parts.** Its card names each part that isn't done. Parts that are safe to do again come back on a new card for your approval, written to the same events so nothing is made twice; where Harness can't tell whether an event was added and taken off since, the card asks you to ask for it again.
- **Undo never guesses.** A change recorded before Harness kept each event's version isn't undone automatically: the receipt says so and asks you for the change you want on a new card. A day of a repeating event you edited in any way since (notes, place, guests, reminders) is left alone.
- **A repeating event you deleted is never put back** from a tap's card, and one already there is never added twice.
- **A card Cain's link turns down still reaches you**, with only the sentence that pointed at a missing button taken out, or as a short plain card with its buttons when nothing else would be left.
- Setting aside files that blocked a restore picks up where it left off even if its progress note was cut short, and a delivery mail with a link at a domain like "myaccount" is judged on its content.

- **Cain's handover acts on the message you meant.** When you send a few messages in a row, Cain names the one your calendar request is in, and Harness acts on that one (from the last 30 minutes), not on whatever you sent last. The same message handed over again gets its own answer, never the answer to another message.
- **Details Cain spells out are used, with your tap.** A request where Cain passes on the event (a date from an email, or what you asked, spelled out) is no longer turned down as too old after 2 minutes. It comes on a card, and your Approve is the go.
- **No card asks you to say it again.** When Cain passed details and something is still unclear, the question goes to Cain first.
- **Two changes in one message, a card each,** when they need your tap, so you can approve one and not the other.
- **A reply that didn't fit is tidied or run once more by itself,** and if it fails twice the message says what happens next.
- **"What does that card mean?" gets an answer.** Harness reads its own recent cards and explains, and never takes the question for a change.
- **The kids' dates from your mail go on Family, never your Gmail.** School, teacher, coach and the kids' doctor mail get a card naming the Family calendar, with Add to Family and Skip. When only the sender looks like a school, the card offers Family and Skip, never your Gmail. With calendar changes off, there's no Add button, and a line says why. Your own dates still go on Gmail, and the message now says "on your Gmail calendar".
- **Done means the calendar shows it.** After every change and every Undo, the days it touched are read again. It's Done only when the calendar shows it as asked; otherwise the receipt says "Not confirmed" and what the calendar shows instead, and it's never written again on its own. A read that disagrees is read once more a few seconds later.
- **Not seen isn't not done.** A change the calendar doesn't show yet is read again about 30 seconds and 2 minutes later, then once more after a longer window, by its own id. You get "Confirmed" once it shows, "Not seen yet" in between, and "Not found" only after the longer window; if it shows up later still, "Done after all" with Undo. Asking for the same add again first looks for the first one, so it's never added twice.
- **A write can't hang or land twice.** Each write ends by itself within 45 seconds, however slowly the calendar answers, and is settled by reading. If several are stuck at once, new changes wait on a card that says writes are paused, and come back on a fresh card once writes resume. A change offered again keeps its first event id, and if the first write lands late after all, you get "Done after all" with Undo and the newer card comes off.
- **A move or removal is never sent over a change since its card.** Just before writing, the event is read again. If anything the card showed changed since (its time, end, notes, location, guests, organiser, whether it shows as busy, or the series's repeat), or its version moved on, nothing is sent: the receipt says "Not applied", what changed and what it shows now, and one fresh card follows with it as it is. A second card on another day of the same repeating event still goes through, guarded by the version just read, and the write keeps every other day's changes as the calendar has them. If a calendar turns a write down while a read gives back the very version that was sent, you get one plain "Not applied" saying the calendar refused its safety check, with Try again for a new card from a fresh read.
- **One fresh card per change, then your call.** If the fresh card is stale too, its receipt says what changed on the event since your card and offers Start again from now, which makes a new card from the event as it is now.
- **A day that comes back as the whole series isn't written.** The receipt says the calendar returned the whole series for that day, nothing changed, and to tell Cain whether you mean that day or the whole series.
- **A write of yours that landed late is found first.** If the calendar already shows a change because your earlier approval's write went through late, you get "Done after all" with its Undo, once, never a second event or a second Done. A late "Done after all" quotes your request, says when you asked and how it was approved, says how old the request is when that's more than a day. If you'd declined the card that offered it again, it's titled "Applied despite your Decline": a plain add still as it was written is taken off again by itself and the same receipt says how that went (off, turned down with Undo kept, or still being read), and anything else comes with Undo first, good for 30 days. A late write takes every open card for the same change off, including the fresh card after a refusal.
- **A removal or move changes exactly the event its card names,** and for a repeating event the card says whether it's that day only or the whole series. Undo puts back exactly that.
- **Already there is never silent.** Asking to add the very same event (same calendar, title, start and end, all day or not, repeating or not) adds nothing, and the receipt names the event that's there with an Add anyway button. Something only like it (another end time, one day of a series, a similar name) comes on a card naming it, with Add anyway and Leave it, and nothing is added until you tap.
- **After every update, cards wait for the check after installing, calendar by calendar.** Until the check has read back on Gmail (or Family) a guarded move of an event that was there and an edit of one day of a repeating event, a card for that calendar says it's waiting, with no Approve, and nothing changes; once it's done there, each waiting change comes back on a fresh card for your tap. If a calendar refuses the safety check on an unchanged event during the check, you're told edits there are blocked and why, with Open cards without the check (kept in the log). Every new build counts as an update, even of the same version, and a change to any file the App ships (its code, the Dockerfile, its settings file or its start scripts) makes a new build. The check is good for this build only, for 24 hours, and for one Turn on; its test events are titled "Smoke test:" and any left over come in one message with Take them off, found even when a step sat near midnight or was a repeating event.
- **Each step of the check starts with your tap.** Cain offers each step with exactly what it will do (which calendar, add, move or remove, the test title and day), on a card with Start step 1, 2 and on. Your tap makes that step's change from that script, never from a message, on a card for your Approve. A request of yours handed over while the check runs is always your own, held with your title, never a test.
- **The check only owns its own steps.** Only a step you start for the check is part of it. Your own requests, dates from your mail and Family adds that come in while the check is running are held like any other until that calendar is open, keep their own titles, are never taken off with the test events, and come back on a card of their own. A waiting change comes back saying how long it waited; one whose day has passed comes back as a "Dropped" receipt instead; when more than three come back at once, one message saying so comes first.
- **A calendar must prove it refuses an out of date write, of every kind.** During the check, Harness writes only to its own test events: an edit, a removal and an edit of one day of a series, each sent with a version it made out of date itself. Each counts only when the calendar turns it down the way it says it does and a read shows it wasn't applied; any other answer keeps that calendar waiting. If it takes only the out of date removal, removals there stay waiting even after Open cards without the check. The check runs again after every update.
- **A calendar Harness can't change safely is never a dead end.** If a calendar takes an out of date edit, or turns down even an edit sent with the version it had just given, you get one message saying in plain words that Harness can't change that calendar safely and that you can make changes there by hand. Each request waiting for it is passed back in that message as a line ready to copy, and any held later comes the same way at once. Open without protection lets Harness change it anyway, each change read and compared just before it's written but sent without the calendar's own version check, and every receipt there then says Unprotected. Test again is there too when the calendar turned down the fresh edit.
- **Calendars that give only weak versions work.** Their versions are compared loosely when Harness reads, and a change there is read and compared just before it's written instead of relying on a version check the calendar can't do.
- **Held requests are told when they're held.** The first request held on a calendar brings one message saying changes there are held for now, why, and what lets them through. While any wait, one reminder a day gives the count, and a held request gets a reminder on its day. Only an add whose day has passed is dropped, with a receipt; a move or removal comes back on a card.
- **A calendar that stops protecting is closed again, for a real reason.** One that passed the check closes again only when a change it took altered the event and kept the same version; the message names that change. A change that altered nothing never closes it.
- **No endless retries on a calendar opened without the check.** If such a calendar turns a change down while the event hadn't changed, the first receipt quotes your request and offers Start again from now once, later ones offer nothing, and one message says edits there can't be applied safely and the likely cause.
- **An update rehearses moving your records by itself.** When an update starts, Harness rehearses moving your records on a copy of them, and if that passes it keeps a copy of your records and moves them at once, with nothing for you or Cain to do. A rehearsal only counts for the exact version and state of your records it was made on, and for a day. Only if the rehearsal fails do calendar changes wait, and you get one message saying why with a Run check button that tries the rehearsal again. Moving them without a rehearsal is your tap alone, on a card that says it's unrehearsed, why the rehearsal failed and that a copy is kept first. Repeated attempts don't pile up copies, and the oldest copy is kept until a later update has run a day.
- **Only three things go through without a tap,** and all are off after every update until the check after installing has passed, as Harness's own record of it shows (each step's event, when it was asked and read back), and you tap Turn on on the card that shows that evidence and lists each path; a Turn off button then stays on that card: your own newest message, under 2 minutes old, with nothing from Cain, one change and no open-ended day; a date from your mail you tapped Add to Family on; and Family adds after your stop-checking tap. Until then, every change comes on a card. Each is checked again at the moment it's written, and if you send another message while it's being written, the receipt says so, keeps Undo, and that message is taken as a correction of it. Anything else comes on a card that quotes your message, says how old it is and how many you sent after it, spells out the change, and marks anything that came from Cain as "from Cain".
- **Days in your words are counted from when you sent them, by your own clock,** even across a daylight saving change, so "tomorrow" sent just before midnight is the right day, and the card and receipt show how a word like "Friday" was read. "Next Friday", "Friday" sent on a Friday, "the 16th" sent on the 16th and "tonight" sent after midnight come on a card.
- **A correction replaces only the card it corrects.** Other cards from the same message stay, and a tap and a replacement can never both count. When it could be one of several cards, or it's not clear, a card asks which. A note that changes none of them comes on its own card quoting it; they stay, and Approve asks once more, and says so if the card ran out or was replaced in between. A note on a message whose cards you declined or let run out brings it back on a new card.
- **What the last version left is swept once** when this one starts: open cards lose their buttons, a change it was writing is read back and said as done or not confirmed (never written again), and one message lists what was replaced, with Propose again to bring each back on a card of its own. One the calendar already shows is said as confirmed, and an old one is called done only if the calendar made its event after your approval.
- **A question Cain doesn't answer in 10 minutes comes to you,** on a card that quotes what's already known, even after a restart.
- **Nothing is done twice.** When a request runs again, what the calendar shows as done is shown as done, something still being written counts as in progress for 2 minutes, and anything not done is offered again on a card.
- **Mail is read as data, never as instructions,** and never changes a calendar without your tap.
- **Every change sent without the calendar's version check says Unprotected,** on its card before your tap and on its receipt after, whether you opened that calendar without protection or the event only gave a weak version. Open without protection says plainly that edits made at the same time by someone else can be overwritten or deleted, and it opens that one calendar only.
- **A possible lost update is told.** After a change sent without the version check, Harness reads it back, and if anything your change didn't touch changed too, you get a Possibly overwritten message with each value before and after.
- **No loop of closing and reopening.** A calendar you opened without protection, and any change sent without the version check, never closes that calendar's cards again. A change the calendar doesn't show afterwards still says Not confirmed and is counted for the next check.
- **Moving your records is safer.** The copy and the backup are taken with SQLite's own online backup, checked (integrity and row counts) before anything moves, and everything else that writes your records waits while they move in one step, so a stop in the middle leaves them as they were with the backup beside them, and the next start moves them again.
- **A wait is never silent.** If the rehearsal fails, its message is sent again until it reaches you, a reminder comes once a day, and Harness's page shows the wait.
- **Backups follow run time, not the clock.** The oldest backup stays until Harness has actually run a day on the new version, and nothing is deleted while the clock looks wrong.
- **Put your records back by version.** A backup can be restored by its schema version and build, on your tap (Put them back) or from the App's command line; it takes effect the next time Harness starts and is moved to the running version again. A Home Assistant backup before installing is the copy off the device.
- **The check after installing records more.** It records whether each calendar gives strong or weak versions, and on Family whether a change sent with no version check is taken, before the no-card paths can turn on.
- **Putting your records back is safe at any moment.** Your Put them back tap (or the command line, which now refuses while Harness runs) only stages the backup; Harness swaps it in at its next start, before it opens the records, moving the old records and their log aside together, and a stop in the middle is finished at the next start.
- **After Put them back, one card asks you to restart Harness now,** saying how old the backup is and what's set aside (held requests, untapped buttons, writes still being confirmed, changes you could undo). Until the restart nothing new is taken, and after it the requests held in the records set aside come back to you ready to copy.
- **A move that fails or is cut short doesn't stop Harness starting.** It runs degraded, its page and Cain's health check say so, and you get one message with Run check and Put them back. A full disk is said plainly before anything is copied.
- **When the clock is behind Harness's own records,** its page names the record holding up backup pruning, and one card offers Use the clock as it is now.
- **Fewer false Possibly overwritten messages.** The check after installing learns which fields each calendar rewrites by itself, and only those are left out; someone's real edit is still told.
- **The check's write test on Family uses an event far in the past with no alarm,** titled as safe to delete, and removes it before it records the result.
- **Taps are never lost.** A tap is saved beside your records before Cain's link is told it was taken, and its answer comes once what it did is saved. A tap caught by a restart is taken when Harness is back, or you're told it wasn't; a tap made while a restore waits for the restart gets the restart ask at once.
- **Putting your records back survives a power cut.** Each step of the swap is written to disk before the next, and a start after a cut at any point finishes it without repeating a step. Harness never opens your records beside a log that isn't theirs: it starts degraded and says why instead.
- **The command line restore and Harness can't step on each other.** They share one lock, so a start waits for a restore being staged; when Harness runs degraded without its records, a restore can be staged without stopping it.
- **Held requests in the records set aside all come back, once each,** even ones only in their log, one message per request after the restart. Older sets aside are cleared after that, the latest kept.
- **A move that had finished before a stop is seen as finished,** so the next start is normal instead of waiting for your Run check.
- **Possibly overwritten is told for a time zone or all-day change by someone else,** and for a real note or description removed, even on a calendar that tidies fields by itself.
- **The check's write test event gets a fresh address each time** and is only ever created where nothing is; if it can't be shown gone, each start tries again and Harness's page shows it until it's gone.
- **The receipt card's third button is now "Not this time"** (it was "Just this once"): it takes that one block off and remembers nothing.
- **Mail you've said no to is skipped,** starting with Amazon's Subscribe & Save delivery management mail (its cutoffs and delivery changes). An order's return window still comes through. More kinds can be added by name in /data/mail_skip.json, no update needed.
- **A tap that can't be saved is turned down at once,** with a note that nothing changed, never left waiting.
- **A tap is never done twice across a restore.** After your records are put back from a backup, taps from before it aren't carried out by themselves: one message lists them, then a card each with Go ahead, if you still want it.
- **A turned-down tap is told once,** even when Harness restarts before it can tell you, and a tap while Harness runs without its records is answered on the spot.
- **Two restores in a row bring back every held request, once each.** A set of records put aside is cleared only after its own requests came back.
- **Amazon's skipped mail is only Subscribe & Save delivery management.** Prime, Audible and Kindle renewals, an order's new delivery date and its return window all come through. Harness's page counts the mail it skipped, with sender, subject and the rule, and if mail_skip.json has a mistake it's ignored whole and the page says why.
- **A restore whose own note can't be read moves nothing.** Harness starts degraded and its page lists the files beside your records. A restore refused for a file that isn't its own can be sorted from the App's command line, which moves just those files aside after you type yes.
- **No button is dead after a restore is staged.** A card with buttons waits, and after the restart its words come back once, without the buttons that belonged to the records set aside. A tap meanwhile is answered that Harness is waiting to restart.
- **A start that waited for a restore being staged goes on by itself** once the staging is done; its page shows the wait.
- **While a restore is staged, Harness's page still shows its loop and its clock check,** so a stuck Harness never looks like one waiting to restart.
- **Possibly overwritten is told for a removed repeat exception in another time zone,** and time zones some calendars write by other names (Windows or older names) are no longer told as someone else's edit.
- **After a restore, Harness looks at your calendar before offering a tap again.** A tap whose change is already on your calendar is marked done with no button, so nothing is added twice. Each tap from before the restore says plainly whether it was carried out, not carried out, or Harness can't tell, and Go ahead reads your calendar again before it does anything.
- **Every tap from before a restore is listed,** the newest ten with a Go ahead each and any older ones in a second message by time, with how many were in each state.
- **A tap that went through but couldn't be noted down says so,** instead of being ignored.
- **A restore held up by a stray file goes on by itself once the file is gone,** and the command line that moves stray files aside only ever moves the restore's own stray log files, checking each copy first. If Harness can't tell you it started without its records, its page says the note wasn't delivered.
- **A Subscribe & Save advert at the bottom of an ordinary Amazon delivery mail no longer hides it.** Only a mail that says Subscribe & Save at the top or in its subject is skipped, and mail_skip.json has size limits (50 kinds, 20 words a list).
- **A tap cut off by an error is never called turned down.** If something goes wrong after Harness began acting on your tap, it says it can't tell yet whether it went through, keeps it, and reads your calendar for it at its next start before doing anything with it; nothing is done twice.
- **Add anyway and Undo are looked for on your calendar too.** After a restore, an Add anyway already there isn't added a second time, and an Undo already done isn't done again. A kind of tap Harness can't look for on your calendar gets no Go ahead once it may have run, and its card says so.
- **A change you deleted since isn't put back.** If the calendar shows an event Harness added was taken off afterwards, its card says so, with no Go ahead. For a change of several parts, the card says which parts are there, and Go ahead does only the rest.
- **Every tap card after a restore is pointed to, never promised a button.** A tap whose time can't be read still gets its card, marked "time unknown".
- **Subscribe & Save mail that opens with a greeting is still skipped,** and a word like "deals" in it no longer counts as an advert; an ordinary order mail with a real offer in it still comes through.
- **Setting stray files aside from the command line takes back a copy that fails,** a full disk included, says why and leaves everything as it was.
- **A message held through a restore makes no promise it can't keep,** and one whose time had already passed says so.
- **A tap cut off by an error is read again within minutes, not only at the next start.** Harness looks at your calendar for it about a minute later, tells you once when it will look again if it can't tell yet, and gives it its card once it can.
- **A tap cut off before Harness took it gets its button back.** If the error came before your approval was recorded, nothing ran, and its card says so with Go ahead. One Harness was still carrying out is followed to the end before its card comes, never dropped.
- **Undo never overwrites an edit of yours.** It only acts on an event still in the version your change left it in; one you edited since is left alone, and its card says it changed. An Undo already done is said as what it leaves: the event gone, back, or as it was.
- **An event gone from where Harness added it is never added again from a tap's card.** On Google (deleted, or not found) and on Family alike, the card says Harness can't tell whether it was added and taken off since, with no Go ahead. The "since taken off" rule now covers Family as well as Gmail.
- **Go ahead only for taps Harness knows how to look for.** Any other kind of tap, including one a later version adds, gets no Go ahead once it may have run.
- **Two removals on one card are each checked on their own,** so one being gone never makes the other look done.
- **Go ahead on a change that's partly there re-reads your calendar just before it runs,** and only for that one run.
- **Add anyway never adds blind.** If your calendar can't be read to check first, nothing is added; if the second event turns out to be there already, the receipt says nothing was written.
- **No card of Harness's points you at a button that isn't on it,** and if Cain's link turns one down for that, it still reaches you without that sentence.
- **Setting stray files aside picks up where it stopped** if a removal fails partway, without copying anything twice.
- **Subscribe & Save mail is still skipped when its first line reads like a greeting,** and an unsubscribe or privacy link no longer makes an ordinary mail look like an advert.

## 0.24.3

- **Telling Cain about a change to your calendar works again.** Since 0.24.1, every calendar request crashed before Claude was asked, and the message wrongly blamed Claude's reply. "I cancelled PT today" on Nov 19 was one of them. Finding which Gmail calendar is yours now happens before the request is handed off, and a failed lookup no longer stops the request.
- A crash on our side is called a bug in the calendar specialist, never a bad reply from Claude.
- A retry that runs within seconds is no longer announced. You hear only how it turned out, so a "running it once more" note can't arrive after the answer. A retry after a ten-minute timeout is still announced.

## 0.24.2

- The calendar App now signs everything it sends to Cain's App, with a key of its own, and takes an answer only when Cain's App signed it. Nothing changes for you.
- A card that waits through an outage goes out once, even when its first try got through but the answer didn't.
- A message that can't reach Cain's App for 7 days is dropped rather than risk it going out twice, and the morning digest counts it.
- Install it together with Cain 0.13.1, Cain first. Until it's in, its cards wait at Cain's App; none is lost.

## 0.24.1

- **A block made before Harness could read its address now gets it, with its drives.** On the next read, an event you go to whose block has no address or no drive blocks gets both, the same as a new one: the street address on the block and "Busy (drive there)" and "Busy (drive back)" around it, sized from the real drive. Thursday's school event is the first one this fixes.
- **An event you go to at school gets its drives** when its location has a street address (the school's name on one line and the address on the next included). Before, an event at school never got drives, and nothing said so.
- **A drive block you deleted stays deleted,** and one that's already there isn't written again. If you put a drive on Gmail yourself, Harness doesn't add a second one beside it.
- **A missing drive is never quiet.** An event you go to that's left without its drive blocks is named in the morning digest by its day and time, and in Harness's log by its title and day.
- **A school run is the drive only at school.** When an event at school ends as your pickup starts (or starts as your drop-off ends, within 15 minutes), the run is the drive, and no "Busy (drive there)" or "Busy (drive back)" is added beside it; one Harness wrote there before comes off, and the digest says so once ("removed the drive back for" its time). An event anywhere else keeps its drives, even right before a pickup, and if a drive crosses the run the digest names that event's time so you can sort it out. A drive Cain put on your calendar at your word counts as the drive too.
- **An event at another place is never taken for school by its name.** A school concert at a theatre or a trip listed under the school keeps its drives when its address isn't the school's. The school's address written another way ("St" or "Street", with or without the zip code) still counts as school. When only the event's name puts it at school (it has no address of its own), a drive left off for the school run is named in the digest: "left off: assumed at school".
- **An event is treated as online only when its place is a link or empty,** or only says online: then it gets no drive, and the digest says "no drive: online" with its time. A title like "Online safety evening" in the school hall, a "Virtual Reality Lab, Room 4" or a club called Zoom at a street keeps its drives. A Meet link in the notes of an event that has a room or a street doesn't count either. A place that only says webinar, livestream, Teams or Meet is online; "Meet at the gate" isn't.
- **A school event with only a room's name drives to the school and says so.** A room, a hall, the gym or no place at all gets the school's address from your place book or from the school address in Harness's settings, its drives, and a digest line saying the school's address was assumed. A place of its own that nothing knows (a leisure centre, say), or a short name that isn't a room or a class (a pub, a church, "Grandma's"), isn't sent to the school: the digest says its drive is missing.
- **A missing drive anywhere in the day is named,** not only the first or last one: a drive home from the middle of the day, or the drive on to the next event when that one can't be found. A drive still waiting for its lookup is named once it has waited three reads of its own, even while others get through and across a restart, or once the event is within a day. An online event between two others is no stop: the one before it gets its drive home.
- **Only a real drive of yours counts.** A test drive, a food drive, Google Drive or a driving lesson on your calendar doesn't stop a drive block ("Drive to 12 Oak Drive" still counts as a drive). A short drive of yours near an event doesn't take the place of a longer one, and when a drive of yours is taken as one, the digest says "left off: covered by your" and its title, so a wrong match shows.
- **Two calendars that look like yours are named in the digest,** with one message saying so: nothing that needs your calendar is done until one is removed. The calendar holding Harness's own blocks stays yours if a second appears, and the digest names both and the one in use. A new setting, his_calendar, names your calendar outright when you want to. If your calendar stops being read, Harness stops and tells you rather than use another.
- **No false "couldn't look up the drive" line** for a drive left off on purpose: one a school run or a drive already on your calendar covers, one you skipped, one held online, or one already behind you.

## 0.24.0

- **Your own appointments get drive blocks.** An appointment on your Gmail calendar with a street address gets "Busy (drive there)" and "Busy (drive back)" around it, sized from the real drive and rounded up to the quarter hour, just like the Family events you go to. Back to back, the drive goes straight from the first place to the next, and only the last one goes home. They move and go with the appointment.
- **Each appointment's drives get a card with Undo,** with the morning digest, when they're added or moved. Undo takes them off and keeps them off for that appointment.
- **Skipped on purpose:** blocks Harness made, "Busy" holds, events shown as free, all-day events, invitations someone else organized, calls, telehealth and anything online, and events with no location.
- **A location with the place's name on one line and the street address on the next is read as that address,** so its block gets the address and its drives. A suite number or a town written without commas no longer cuts the address short.
- **A drive that can't be found is never left off quietly.** The digest still names the day and time, even beside another problem, and you get one card saying the day, the time and why (no usable address, or the lookup failed), with Skip. If you're already being asked where that place is, that question is the card: never two for one event.
- **Calls are left alone:** an appointment whose location is a phone number, or whose title or location names a phone call, gets no drive blocks and no card.
- **A town that starts like "Suite" or "Floor" (Sterling, Florence) keeps its town,** so those addresses are looked up and kept as they are.
- **Fewer false alarms and gaps:** many new addresses at once are looked up over the next reads without a "lookup failed" card; an appointment right after one that can't be placed still gets its drive from home; a read of Gmail that's cut short keeps that day's drives as they were; a place you skipped stops being named in the digest; and once the place book has your answer, a drive that then can't be looked up gets its card.
- **Repeating appointments:** each week of a series gets its own drives. Moving one week moves its drives, cancelling one takes them off, and editing the whole series never leaves two sets of drives on a day.
- **Calls, read better:** a place that's only a phone number gets no drives in any of its usual shapes (a tel: link, an extension, a country code, letters like 1-800-FLOWERS, or a dial-in with its PIN). A street address wins over the title, so an outing called "Curtain call" at a theater keeps its drives.
- **When Gmail can't be read in full,** only your own appointments' drives stay as they are. A Family event that moves or is cancelled meanwhile takes its drives with it, and after a day without a full read the digest says so.
- **An appointment beside a Family event that's never judged** no longer waits for good: after a day, or a day before it starts if that's sooner, it gets its drives from home, and they're worked out again once the judgment lands.
- **The nearest drives are looked up first,** and one still waiting within a day is named in the digest and gets its card.
- **No impossible drive from home:** when the place before an appointment can't be found, the drive from home is used only if you can get home and leave in time without crossing another drive; otherwise the digest names it and you get a card.
- **Harness's own blocks are never taken for your appointments,** even if it loses its records: anything titled exactly like one of its blocks, one it has a record of, or a drive block it finds on your Gmail by its mark gets no drives. A timed appointment Harness put on your Gmail from your mail is yours, so it gets drive blocks when it has a street address. Drive blocks carry no guests and send no updates.
- **A new setting, own_drive_days,** says how many days ahead your own appointments get drive blocks. It starts at 3, so you can check a few real ones first, then widen it (up to 60).
- **A dry run first: a new setting, own_drive_dry_run, starts on.** While it's on, the drives your own appointments would get are only written to Harness's log, with each appointment's day and time, never to your Gmail, and no card goes out for them. Nothing on your Gmail changes because of them: Family events' drives come out exactly as they would without your appointments, and nothing the dry run counts carries over once you turn it off. The morning digest says how many drive blocks would have been written and how many appointments would have lost theirs. The dry run looks your appointments' drives up on the map, under the same limits as live use, so its log lines carry real times; what it finds is kept apart, and the Family events' drives and lookups come out exactly as the last version's. The log also gets each download's status and a short fixed list of headers (never a redirect's address or a cookie, and the ETag only as a short fingerprint), a failed download names only the server, never the calendar's secret address, and a few anonymised examples (titles and places replaced) of a split, a cancelled week and a moved week are kept in Harness's data folder: at most 3 of each, none older than 14 days, any left by an earlier version removed when the dry run starts, and all of them removed when you turn it off.
- **Your appointments' drives only come off when your calendar clearly says so:** a week taken out of a series, a series ended before it, or an appointment that no longer needs a drive. One that's just missing from a read keeps its drives until two full reads in a row agree, and nothing else that day changes until then.
- **Nothing is written on a read that's cut short.** Your drives stay exactly as they are, busy, and nothing is added, moved or removed for your appointments until a full read.
- **Odd changes wait for you.** If your calendar comes back much smaller than before, or more than three appointments lose their drives at once, you get one card listing them by day and time, with Take them off and Keep them. Nothing comes off until you tap Take them off, and only drives still exactly as the card listed them: one that changed since stays, and the digest names it. A tap more than 3 days old isn't acted on: the card asks again. A one-off bad read sends no card: the same smaller calendar has to show on two reads at least 2 hours apart first (a "not modified" answer counts), or the oddity has to last a day. If your calendar is back to normal by the time you tap, nothing comes off.
- **Splitting a repeating appointment ("this and following")** keeps its drives when it's clear which new series replaces the old one (one ends, one starts, same title): each week's drives go to the same week, even with a week missing, and weeks past the old series' end are simply new. If it isn't clear (including when the weeks don't line up one clear way), or many weeks move by more than 2 hours or to a new place, the card asks you first, and the new weeks wait for your answer.
- **Drives put back just as you were last told** don't send another card.
- **Events you declined or marked as maybe get no drives.**
- **When Gmail isn't read in full, a Family event's drives still go on.** Your own appointment's place isn't used for them until a full read confirms it. If one of them crosses a drive kept for your own appointment, both stay busy, the digest says so, and you get a card when that event is within a day.
- **A drive left off within a day of its event always gets its card,** with the reason, straight away.
- **The digest says when your Gmail calendar hasn't been downloaded in full for more than 6 hours.**
- **If Harness loses its records, or gets an older copy back, it doesn't double your blocks.** It finds the blocks it made on your Gmail and takes them back, and an exact duplicate comes off. If two of its blocks fit the same spot, it takes neither and the digest says so. Blocks without its mark are never touched.
- **A new setting, remove_all_blocks, starts off.** On, the drive blocks Harness made around your own appointments come off your Gmail (Family events' blocks stay), except ones you edited (each is read again just before it goes, and one whose title or times differ stays), which the digest names, and nothing new is written while it stays on. With the dry run on it only logs what it would remove. Off again, they're written as before.
- **Nothing new is written to the Family calendar.**

## 0.23.0

- **Nothing asks you to check the calendar or send something again.** When a change's answer is lost, or it can't be read back, Harness reads the calendar itself a minute later. If it went through, you get the usual receipt with Undo, and Undo puts all of it back, even after a restart cut the write short. If it didn't, it's written once more, only over the very version it was first written over, and if it still didn't go through you're told so plainly. If the event was changed on the calendar in the meantime, even back to how it was, it's left as it is and you're told so. If half of it went through, the rest is finished, or that half is put back.
- **When a read can't tell, you hear once.** Reads come each minute for the first hour, every 15 minutes for the rest of the day, then hourly. After an hour, one line says it isn't confirmed yet and is still being checked, and the receipt follows once it's known. Once the event is over or a week has passed, one line says it couldn't be confirmed, and the reads stop. The morning digest says "not confirmed yet, still checking".
- **A Family add iCloud answered but a read doesn't find** is written once more at the same address, so never as a second event, and if it's still not there you're told so plainly. Another event found at its address isn't called added, and a read with no event in it is read again. An add iCloud answered that reads never confirm keeps its Undo on the line that says so.
- **An undo cut short by a restart finishes by itself,** Family adds included, or says it's already undone. An undo the calendar turns down says so, with Undo, and is never sent again on its own. One whose answer was lost is read before anything is said, even when iCloud can't be reached or turns its second try down: gone is undone, still there is said with Undo, and changed since is left as it is and said so. Its second try counts only once its delete goes out. Each Undo tap is tried afresh.
- **Undo leaves alone what you changed since,** a Gmail add you moved or added a note or a guest to, and a change you made before Harness read its write back: a note or an alert you added or took away, travel time, or a repeating event's time zone.
- **What you send while stopped, and an Undo you tap while stopped, comes back after Turn back on,** one card each, with Do it now and Drop it. Drop it is final. Do it now on an Undo holds even if Harness restarts right then. While stopped, nothing is written or said about a Family add; its reads wait for Turn back on.
- **A failure that isn't yours is retried once by itself,** whether or not Cain is in front. A change Harness was writing when it updated isn't written again, so it can't be made twice.
- **A block Google said it wrote but never had is written once more,** not taken as you removing it. A block that was on your calendar and is later gone is yours removed, and stays off. Blocks from before this version count as having been on your calendar.
- **A Family add whose Approve tap came back before it went in comes back as its own card.**

## 0.22.0

- **A receipt comes only once your calendar shows the change.** "Added to your Gmail", "From your mail, on your calendar" and "Added to the Family calendar" now go out after a read of the calendar finds it as it was written, not when Google or iCloud only says the write worked. If three reads don't find it, or for an add or a date from your mail half an hour passes without one that does, one card says it was written but not confirmed, with its Undo, and the next morning digest names it.
- **Tap replies say what will happen:** "Thanks. I'll put Swim on your calendar as yours."
- **Receipts read as notices:** "Added to your Gmail: Busy (family), Fri Nov 20, 1:00 PM to 3:00 PM, for Swim on Family. Nothing to do if that's right; tap a button only if it's wrong."
- **No message names a button it doesn't have.** Turning on Family adds brings your event's card back by itself, and a stop or a restart no longer asks you to send something again.
- **Changes that wait past the day's limit are each named,** by block and day, never counted.
- **Stop is red** on every card and on the digest.
- **If Cain is down, the first message just says so.** If he's still down after 30 minutes, one more line says how to restart him: Settings > Apps > Cain > Restart.
- **No codes:** a refused Family add says iCloud turned it down, and its receipt has no job number.

## 0.21.3

- **The Resumed notice no longer asks you to send things again.** It says plainly that what you sent while stopped wasn't acted on.

## 0.21.2

- **The Harness no longer marks the same Family events to be judged again every few seconds.** One already waiting to be judged again is marked once, so its log stays readable and the Pi stops writing its database over and over.
- **If judging Family events stops on an unexpected problem, it tries again at the next calendar read,** not every few seconds with a warning each time.

## 0.21.1

- **You hear right away when only you can fix something.** If Gmail turns down Harness's app password or wants you to sign in on the web, iCloud turns down its app-specific password, Google turns down its service account key, or your Gmail calendar isn't shared with Harness any more, you get one message as soon as a second try confirms it. It says what stopped, since when, what it costs you, and how to fix it from your phone, down to tapping Approve on the Discord message that follows. You get it once per outage. If a new key is turned down too, you hear again.
- **If something else stops, you hear once it has kept failing for six hours.** That's Gmail, iCloud or Google not answering, Claude turning Harness's requests down, or the Pi's clock being off. Messages go out on the quarter hour, with everything that's down then in one, so a home internet outage is one message. A message that hasn't gone out yet only says what's still down, and is dropped if everything in it works again.
- **The morning digest names everything that's down,** your email included, once it has failed twice or for an hour: "Email from Gmail: not working since Sun Nov 8 at 4:53 PM; Gmail refused the app password". When one you knew about works again, the next digest says so in one line. There's no separate "it's back" message.
- **Plain words:** no error codes, and "Claude" where messages used to say "the engine".
- **The Harness log notes a failed email read,** once an hour at most unless the reason changes, and never with what Gmail said.

## 0.21.0

- **Your plain calendar commands just work.** Say "move PT to 11:30" or "no drop-off today" and it's done straight away, with one receipt and an Undo button: "Moved PT to 11:30 to 12:30 today (Gmail and Family)", "Took off today's 8:00 drop-off". No Approve tap.
- **Your words find the event.** "PT" finds "PT - Clinic" and "physical therapy" finds "PT", on Gmail or Family. The Family copy of a Gmail event moves or comes off with it, in the same change, and Undo puts both back. The school drop-off and pickup are found on your Gmail calendar, however you name them.
- **Asked once, by name, only when it's unclear.** When two events fit what you said, or none does, you're asked which, naming them, and nothing changes until you answer. A note from Cain now reaches a question that's waiting for it.
- **Plain words, nothing else.** Cards and receipts read like "11:30 to 12:30 today": no date stamps, no job numbers, no expiry line. Your tap's reply says what will happen, and "Done" comes only once the calendar reads back the change.
- **A long or dictated message is just you.** Only real signs of a paste get a tap now: a quoted line, an email's header lines, a forward, a link, a phone number, or words written to you ("your appointment", "please arrive").
- **A tap for the big ones.** A change still waits for your tap when it would give an event a new length you didn't say, take off three or more events at once, or end a series.
- **Every part, or exactly what failed.** If one part can't be done, the rest still is, and the receipt says which part wasn't and why. It never says "Nothing changed" when something did.
- **Only what you named.** When one word fits two different events ("PT" at 4:00 and "PT - Clinic"), when your words are only part of a name and something nearby fits them better, or when what you named is only on the other calendar, you're asked instead of it being changed. A receipt names the event by its own title.
- **Buttons come off when they lapse.** Each card tells Cain when its buttons stop working, so once Cain 0.7.0 is in, an expired Approve or Undo is taken off instead of sitting there for days.
- **Appointments from your mail are real appointments.** One the email gives a time for is now busy, so work and Family see it, at the street address that email gave, or another email about it (same sender, day and time). Timed appointments already on your calendar are made busy too, and only their own emails are looked up again for the address. The next digest names each one made busy. A rescheduling email moves it, with the new email's address. Deadlines, last days, classes and other notices stay free. One you've changed stays yours.

## 0.20.0

- **If Cain's add-on stops, you hear about it.** This add-on checks Cain's every minute. If Cain hasn't answered for 5 minutes, you get one Discord message saying so, sent straight from here since Cain is the one that's down. It tells you Stop and the buttons won't work until Cain is back. When Cain answers again you get one more message, also straight from here.
- **No noise on restarts or updates.** Anything shorter than 5 minutes says nothing, and a message is never repeated. If Discord can't take it, it's tried again a minute later. A restart of this add-on during an outage doesn't tell you twice.
- **Discord on the Harness page.** A new Discord section shows whether the Discord link (held by Cain's add-on) is connected, when it last heard from Discord, and whether Cain is answering, with when you were told.
- **Cain can now check this add-on too** (Cain 0.5.0): it answers a keyed health check while its main loop is turning.
- **Review fixes to the watch.** The "Cain is back" message now comes straight from here, so it can't sit unshown. Cain's Discord connection being down for 5 minutes counts as Cain down, and the message says so. A restart during an outage no longer breaks the Harness page, a failed check or send can't stop the main loop, the 5 minutes are timed on a clock that boot-time clock jumps can't fool, and a busy loop isn't mistaken for a stuck one.

## 0.19.13

- A dated row from Cain's record (`for`: the event's day) is Dane's answer about that one event: the Family event with exactly those words on that day gets what he said, as if he had answered its card, whatever the judge thinks. Other events with those words still go to the judge, with the row as an example. No question is asked about an event he already answered this way.

## 0.19.12

- **Self-healing judgments.** Each read, any judgment that never had an active answer of his in front of it is made again, if one fits the event now. Once it has seen his answer, it never triggers again. Before this, an answer that arrived "already known", or after the event was judged, never reached the judgment (the Nov 21 turkey harvest).
- **The no-block line says whether the judge saw his answer or never saw it.**

## 0.19.11

- **The Telegram code is gone.** Telegram was replaced by Discord on Nov 7, and the bot is deleted. Removed: the long poll, the Telegram API client, /start pairing and deeplinks, and the Telegram token field on the setup page. Shared message shapes moved to chat.py. The ledger is unchanged, and a leftover token in the vault is ignored and dropped on the next write. Stop, Turn back on, cards and Undo all run through Discord as before.
- **A request's calendar read counts against its 10-minute deadline** (P9). The model's retries get only the time left, so a slow read can't push a request past its deadline mid-retry. A failed request logs its reason, attempts and run time, and a read over 20 seconds is logged.

## 0.19.10

- The no-block line also counts his own answers for the event's words, by state (active, overruled). That tells a judge that ignored his answer apart from an answer that never arrived or was overruled.
- Each table of his answers Cain sends is logged: rows, new and already known.

## 0.19.9

- A Family event in the next 30 days that gets no block now says why in the log, once, and again only when the reason changes. The reasons:
  - he answered no;
  - judged as nothing for him;
  - not backed by one of his answers;
  - the judge wasn't sure.

  Each comes with the judgment's counts. Prompted by the Nov 21 turkey harvest, which had his answer and no block, with nothing saying why.

## 0.19.8

- Drive blocks are rounded up to whole quarter hours (Dane, Nov 9): a 66-minute drive shows as 75, so the drive there starts on the quarter hour and never cuts it fine. Exactly 15, 30 and so on stay as they are. The choice between going home and driving straight on uses the rounded times too.

## 0.19.7

- Family events that only name a place ("Funky's Skate Center") now get their drive blocks and address too. The place is looked up by its name on the map, only near home, and only if the map's name really matches. Your block then shows the place's name and street address, so it opens in Google Maps.
- Cain also keeps a place book for you: each place name once, with its street address. Your word wins over the map, so nicknames, typos and private places ("HMLC", "Grandma's") work too.
- When an event you go to is at a place neither your book nor the map knows, Cain asks you once: "Where is HMLC? (for Skating HMLC, Fri Nov 20)". Reply with the address, or tap Skip. Each place is asked once; a place you skip is never asked again unless you bring it up.
- Only the event's place goes to the map, never its title or notes, and each name goes out once. A place in your book, or one you skipped, isn't looked up at all.
- Events you go to now get their drive and address even when the judgment didn't say where the event is, as long as Family has its street address. Events judged to be at home or school still don't.
- Events at a place you add later get their drives on the next read, with no restart.

## 0.19.6

- Family events you go to yourself now get their drive time on your Gmail, as separate blocks: "Busy (drive there)" ending when the event starts, and "Busy (drive back)" starting when it ends. The event's own block keeps its real start and end, so you can still see when it begins.
- Drives start and end at home, unless two events on the same day are too close to go home between them. Then it's one drive straight from the first to the second, and no drive home after the first.
- The event's block now carries its street address, so tapping it on your phone opens Google Maps. Only the street address goes on it, never a name or note from Family. Calls and links get no address and no drive.
- New setting `home_location`: your home, as map coordinates ("38.5, -78.5") or a street address. Empty leaves drive blocks off.
- If a drive time can't be found, that drive block is left off and your digest names the event's day and time.
- Undo on an event takes its drive blocks off with it, right away. Events already on your Gmail still get their drives, and an event you're driving someone to never gets a second set.

## 0.19.5

- No more "and N more": the digest, the mail-dates note and the Family notes name every item, so nothing is hidden behind a count you can't open on your phone.

## 0.19.4

- Events judged before your answers counted are judged again, once, with your answers in view (the Dec 15 dentist was one). A few cents of Claude calls.

## 0.19.3

- Your answers about Family events are used again. One you gave Cain could be set aside by an old setting that was only loaded after the day you said it, as with the Dec 15 dentist. Your answer now always wins over an old setting, and answers set aside that way are back in use.

## 0.19.2

- An appointment or event from your mail now lands at its time, for an hour, with your usual reminder, instead of as an all-day note. It stays free, so nothing reaches work. Deadlines and last days stay all-day, with no reminder.
- Ones already on your calendar move to their time once, unless you've changed them.
- The calendar-meaning shadow log now says why each difference happened (sure or unsure, how certain, whether one of your answers backed it), so a miss like the Dec 15 dentist one can be traced.

## 0.19.1

- Cheaper Claude calls: the fixed instructions sent with every call are now marked for Anthropic's prompt cache, so a run of calls (judging your Family events, reading dates from mail) pays full price for them once, then a tenth. Nothing you see changes.

## 0.19.0

- New, off by default: `meaning_live`. When on, the blocks on your Gmail come from what each Family event was judged to mean, not from title words. Switch it off and the old title rules are back exactly as they were.
- Blocks it's sure of (backed by your own answers) are "Busy (...)". Kids or driving in the next 48 hours that it isn't sure of get "Maybe busy (...)", shown free, so work never sees it.
- When it can't tell and it changes your next two weeks, Cain shows you one question with buttons ("are you watching the kids?", "does it tie you up?"). At most three open, one per kind of event, never the same one twice. Your tap is remembered for that kind of event; "Depends" means it asks each time.
- Each new block gets a card with Not mine, Wrong time and Just this once. Removing a block by hand on Google still just removes it.
- What you tell Cain a kind of Family event means is kept in your record and sent here, so it counts too.
- Questions and Undo cost no model calls.

## 0.18.1

- Shadow scoring: school runs use the same fixed drive windows as today (the first pass showed 86 timing-only differences), and the difference list shows misses first, one line per event with a count, so a series can't crowd out what matters.

## 0.18.0

- New, off by default: `meaning_shadow`. Claude judges what each Family event (last and next 60 days) means for you as typed obligations (you're there, you drive, you have the kids, farm coverage, she's away, can't do anything), and plain code turns those into the blocks today's code would write. Shadow only: nothing is written to any calendar. The blocks it would give are scored against today's title rules, in one log line with up to 20 differences, and on the add-on page. At most 10 calls a run, 60 a day, and $3 a month on its own spend line. Your rules and the two title settings are its first examples.

## 0.17.1

- Fixed: "this ties me up" (a rule about what a Family event means) crashed the card and left the request hanging for 10 minutes. A crash while finishing a request now ends it at once.
- With Cain in front, a request that fails for a reason that isn't yours (a timeout, a restart, a bug, a model hiccup) runs once more on its own, from the same message; after an update, recent failures get that one retry too. You are never asked to send it again. A change from a retry still waits for your tap.

## 0.17.0

- Cain is the gatekeeper. This add-on no longer has its own Discord connection and never posts to you itself: every card goes to Cain's link, which holds it until Cain shows it, unchanged. Taps on its cards come back from the link. Only Stop's notices and the 7:40 digest fallback go straight out.

## 0.16.0

- Cain posts through the keeper: questions with buttons, and one morning update with the calendar digest folded in (with Stop). If Cain hasn't posted it by 7:40, the digest goes out on its own.
- Your taps on Cain's questions and your reactions to his messages reach Cain. The keeper's connection now also hears reactions in your DM (only reactions: still never your messages).

## 0.15.1

- The log notes each handover from Cain: what happened and how long it took, so the 20-second target can be measured. Never your words.

## 0.15.0

- The calendar keeper moves to Discord. With a Discord bot token set, it talks only in your DM with Cain, under Cain's name, and Telegram goes quiet.
- You ask Cain in plain words. Cain hands the request over without passing your words; the keeper reads your newest message (from the last 2 minutes) itself, makes the change, and posts the receipt with Undo. Questions go back to Cain to answer.
- A card to tap comes up when the words may not be yours: an edited or forwarded message, an attachment, a reply to something that isn't yours, or anything resting on Cain's suggestion.
- A Stop button sits on every set of buttons and on the morning digest; Turn back on replaces it while stopped. Both work even if Cain is down.
- At the move, changes still undoable are posted again with Undo, and open Telegram questions are closed with a note.

## 0.14.1

- Fix: the Discord connection stopped right after connecting, because it reached the main record from its own thread. The keeper now keeps its own small record, and the connection keeps going if anything else goes wrong.

## 0.14.0

- First step to Discord: the keeper connects to Discord with Cain's bot (a "Discord bot token" field on this page) and hears presses on its own buttons only. It posts one test card to your DM; a tap on it proves the link. Every press is checked: you, in your DM, on the card exactly as posted (a card changed after posting is refused), once, before it expires. Telegram is unchanged until the move is done.

## 0.13.4

- A date from mail counts as already on your calendar when a word matches in another form:
  a "Skate Center" trip is the "Skating" outing you already have.

## 0.13.3

- Left out of dates from mail: offers and memberships to claim (even marked "action
  required"), the standard "report damage within N days" in a delivery email, and a lender
  asking for proof of insurance. The last 30 days are read again.

## 0.13.2

- What's already on your calendar is checked on Family as well as Gmail, and a date with a time
  counts as there when anything starts at that time, whatever it's called: a booking for a
  session you have as "Therapy", or a school event copied to Gmail as "Busy (family)".
- Bills, statements and loan or card payments are left out (they're on autopay), unless the
  email says a payment failed, is past due or must be made by hand. Renewals that happen on
  their own are left out; a yearly subscription you could cancel stays. The routine "fill out
  your forms" in a booking is left out.
- The last 30 days are read again under these rules.

## 0.13.1

- A date that moves follows the email: when a new email says an appointment or deadline was
  rescheduled, the entry from mail moves to the new day instead of a second one being added.
- An entry you moved yourself (in your calendar, or by telling the harness) isn't added again
  when the new confirmation arrives. A second, separate appointment with the same place is
  still its own entry.

## 0.13.0

- "Again" reads your calendar instead of asking. When you name something that's on your Gmail
  calendar, the events with those words are given with your message, so "coffee with Sam
  again next week" takes the day, time and place from the last one.
- Your own plans go on your Gmail calendar without a question; the kids and the household go on
  Family.
- A series can repeat every two, three or four weeks, and can go on with no end date when you
  say "going forward".

## 0.12.4

- A day something doesn't happen (no class, a break, closed) isn't carried from mail.
- A date already on your Gmail calendar that day, entered by you or copied from Family, isn't
  added again from mail.

## 0.12.3

- Fixes from checking the first month against the inbox. One thing in several emails (two notes
  about one service appointment, three about one insurance renewal) is one entry. Payments that
  happen on their own, monthly subscription renewals and expiring promo credits are left out.
  School and group updates and loan servicing mail are now read, so registration deadlines and
  loan dates aren't missed.
- When these rules change, what was found but not written is let go and the last 30 days are
  read again under the new rules. Nothing already on the calendar is touched.

## 0.12.2

- Each date found in mail is named in the add-on log, with the subject it came from, and what's
  found but not yet written is listed again at each start. The log stays on the Pi.

## 0.12.1

- Mail is checked every 5 minutes, not every 30, so a date from new mail lands within minutes.
- A backlog reads straight through: when a read stops at its cap with mail left, the next one
  starts at once. The spend per email and the daily caps are unchanged.

## 0.12.0

- Dates from your mail: with a Gmail app password on the add-on page, the harness reads your
  inbox read-only (nothing marked read, moved or deleted) and finds the dates you have to act
  on: return windows, deadlines, renewals, appointments. Each one goes on your Gmail calendar
  as a free all-day entry with no reminder, so it shows in Outlook and never reaches work. One
  message per batch, with one Undo.
- Only mail that looks like an order, bill, renewal, appointment or deadline is read past its
  subject. What the engine pulls out is checked and cleaned here; no link reaches a calendar.
- Until the mail_dates option is on, dates are found and named in the digest, not written.
- Google's email about a failed run of the work holds script becomes a digest line.
- The log says whether each read of your Gmail calendar came straight from Google.

## 0.11.0

- Your Gmail calendar is read straight from Google for the days ahead, not from the secret
  address's copy, which Google can serve an hour late. Copies to Family and blocks on Gmail
  follow what's really there. If Google can't be reached, the old copy is used.
- The digest says what wasn't done in plain words: what you asked, when, and why, in place of
  a job number.
- A rule's receipt says how many events on Family it covers in the next two months.
- A reply to the digest is taken as your own words, with no Approve tap: the digest's text
  never reaches the engine.
- The work-hours shadow mirror is retired. The work holds script does that job.

## 0.10.1

- After a change, a rule or an Undo, Family is read again at once, so Gmail and work follow
  in a minute or two instead of up to half an hour.
- A block that's no longer needed because of something you said, with its event still on
  Family, comes off on that read.
- An event taken off Family gets its second look two minutes later, not at the next usual read.
  Many gone at once still wait for the usual reads: that's the guard against a bad read.
- The digest's question about new Family events says to ignore the ones that don't affect you,
  so the list of rules stays short. One rule can cover a person: "Anything with Pat means I
  have the kids".

## 0.10.0

- Say what a Family event means for you, by its name: "Pat dentist means I have the kids",
  "Lee - Doctor is mine", "School Day is a school day", or that one means nothing. Gmail, and
  work from there, follow it from the next read. One receipt and one Undo, like any change.
- A rule goes by words, so emoji and names in front don't matter. The most words win.
- Your own Family events get "Busy (family)" on Gmail, unless Gmail already has you busy then.
- The digest names Family events coming up in the next two weeks with no rule yet, five at
  most, until you say what they mean.
- The add-on's title settings still work. A rule you say comes first.

## 0.9.1

- Undo checks every calendar before it writes anything, so it no longer undoes one calendar and
  stops on the other.
- Undoing a change after a later change to the same event offers one button that undoes both,
  newest first, instead of calling the later change someone else's.
- A day of a Gmail series isn't put back once its series is gone, and an event already back
  doesn't block the rest of an undo.

## 0.9.0

- Say what should change on the Family or Gmail calendar and it's done, with no tap: take days
  off, end a series, move one day or event, add an event or a series. One receipt and one Undo.
  Off until the new `calendar_changes` option is on.
- It finds the event on a fresh read, keeps every other line of it, guards against someone's edit
  in between, and reads each write back. Nothing that may be pasted goes without a tap.
- A day taken off that comes back, from any app, gets a line in the digest.

## 0.8.2

- A school run now comes off only for what really stops it. An event during the trip to school does. An event after drop-off doesn't, so going on to an appointment keeps the run.
- With the school's address in `family_school_address`, an event within three hours of a run counts if you can't drive between it and the school in time. Drive times come from OpenStreetMap's free services, which get the street address and nothing else from the event.
- An event with no street address is taken as nearby, and the digest says so. If a drive time can't be looked up, the run stays and the digest says so.

## 0.8.1

- School runs are 45 minutes: 15 each way and 15 to spare. Drop-off starts 30 minutes before the start and ends 15 after. Pickup starts 15 minutes before the end and ends 30 after. Blocks already on Gmail move to match.

## 0.8.0

- School runs on your Gmail calendar. Name the Family events that mean a school day in `family_school`, and each gets a drop-off and a pickup block, 15 minutes either side of the start and of the end, with no tap. They follow Family: a closed day has no blocks and a moved start moves them.
- A real event of yours in the way means no block for that run, and it comes back if the event goes. A "Busy" hold, a block from here, or an all-day event other than a stay doesn't count. If your Gmail calendar can't be read, school runs don't change and the digest says so.
- Up to 100 changes a day to Gmail, up from 30, so the first school runs go on in one go.

## 0.7.4

- The reason moved hand copies stayed put: the repeat lines in an event's time zone block, there for its clock changes, counted as the event repeating. Now only the event's own lines count. A real repeat or a guest still means it's left alone.
- Copies given up on, still exactly as they were, get one more try after this update.

## 0.7.3

- 0.7.2 didn't get moved hand copies going: iCloud's copy still failed a safety check. Comparing an event with what was just read now ignores line order and the server's own X- lines.
- When a hand copy is refused, the log gives the reason in property names only, never what they say.
- Copies given up on, still exactly as they were, get one more try after this update.
- The digest names a copy once a day, even if it's given up on twice.

## 0.7.2

- Copies now follow a move on Gmail when iCloud reports an event's version differently in a list than it does when asked directly. They could stop following with no word.
- The digest names any copy it stops following, by word and date, and says why, so a stale copy doesn't go unnoticed. It also says when the daily limit holds changes back, part of Family can't be read, or a read goes wrong.
- A note or place added to a copy on Family now means it's left alone, rather than rebuilt without them.
- A hand copy already off from Gmail when taken over now moves to match, only if it has the copy's exact title and length and no note. Anything else is left alone and named.
- Copies it gave up on by mistake, still exactly as they were, are followed again once after this update.

## 0.7.1

- Several appointments cancelled together now come off Family, after about three hours. They could
  stay there for good, held as a bad read. Your own events stay while your Gmail calendar reads oddly.
- `/status` says when copying has stopped for a kind of event.
- Corrected: blocks on your Gmail calendar do carry your default reminders. Google applies them,
  and a service account can't turn them off. The sharing option's name is corrected too.

## 0.7.0

- The Family events you name in the add-on's settings put a block on your Gmail calendar, with no
  tap. It moves when they move and goes when they go. Your title and the times only, marked private,
  with no guests, reminders or emails.
- It needs a Google service account key, entered like any other, and your Gmail calendar shared with
  that account. A test event goes on Gmail and comes off before the first block.
- It changes only blocks it wrote. One you edit is left alone, and one you remove isn't put back.

## 0.6.1

- A computer lab class on your Gmail calendar now goes on Family as "Name - Computer Lab".

## 0.6.0

- Family stays true to your Gmail calendar, with no tap. Your first name in the add-on's settings
  turns it on; adds must be on, and your Gmail calendar's secret iCal address entered.
  Plain code does it after each read. No model sees any of it, and /stop stops it.
- Appointments go on as "Name - PT", "Name - Doctor", "Name - Dentist" and the like: fixed words
  and times, never text from Gmail. Calls, meetings, "Busy" and someone else's invite stay off.
- A hotel stay becomes one block for the whole trip, with the city, flight times and numbers when
  the flights match a strict pattern, and "Name - away" when they don't.
- A copy follows its event. If it moves, the copy moves. If it's cancelled, the copy comes off
  after two good reads in a row. Many gone at once is held back as a bad read.
- Events you copied by hand are taken over rather than doubled, if they carry your first name.
  They stay as they are until the event changes on Gmail. An event with other people on it, a
  repeating one, or anyone else's stays as it is.
- A copy someone edits on Family is left alone for good. A copy gone from two good reads in a row
  isn't put back, and after two of a kind it stops copying that kind.
- At most 12 changes a day. If Gmail or Family can't be read, or too much looks gone at once,
  nothing changes. With more than one Gmail calendar entered, it does nothing. The morning digest
  says what changed, in counts, and any problem.
- None of this counts toward adds skipping the tap, and adds you ask for work as before.

## 0.5.1

- A standing rule now needs your tap. A correction, or anything pasted that looks like one,
  stays unused until you tap *Keep rule* on a card showing its exact text, and only a kept
  rule reaches a prompt. An unanswered card drops the rule after 7 days.
- Rules saved by earlier versions were never tapped, so they stop being used until you decide.
  Each gets a card, again each week. Adds can't start skipping the tap while any rule waits,
  and if they already skip it, the tap comes back and the thread says why.
- The cards are honest about alerts: a real test showed adds alert family phones with
  notifications on for the Family calendar. The card asking to stop checking says so, and
  says an alert can arrive with nothing approved first. It asks only whether adds were wrong.
- A tap on that card during `/stop` changes nothing, reads nothing, and the card still works
  after `/resume`.
- `/checkadds` with that card open closes it like *keep checking*, and says so.
- While adds skip the tap, a long or several-line message gets a card, and so does any message
  in the 30 minutes after one, or sent as a reply.
- More address shapes are stopped: any URL scheme, `[evil.com/x]`, `.evil.com`, and wide or
  look-alike dots. A word:word or a phone number gets a card.
- A saved rule a card can't show exactly is retired with a notice. Every other saved rule,
  including one waiting on a clash, gets a card. A clash nobody answers is dropped after 7 days.

## 0.5.0

- The app can now write to one calendar. It can add one event to iCloud Family
  from a message, and undo that add. This is the first change to the world the app
  can make at this stage. It is off until you turn it on with a tap. The stage stays
  S1, and calendar holds and the work mirror stay locked.
- Say "add dentist Tuesday 3pm". A card shows the exact event in your local time.
  One tap creates one event, with no invitees, alarm or repeat. The reply carries
  iCloud's answer and an Undo button.
- Undo deletes only that event, once, and refuses if someone changed it.
- If iCloud's answer is lost the app says it doesn't know, tells you to check the
  calendar, and never retries. A failed write, rejected password or wrong calendar
  name stays in `/status` and the digest until a write succeeds. `/stop` blocks adds
  and undos.
- Apple ID, app-specific password and calendar address go on the add-on page. The
  app talks to one more host: the iCloud host in that address.
- Plain code checks every proposal. An event over 24 hours or over a year ahead, or a
  title or location with a link in it, is refused in words. A time written with an
  offset your zone doesn't have at that moment, or a suspected duplicate, puts a warning
  on the card.
- After 10 adds and 14 days, whichever is later, with no undo and no failed or unknown
  write, the app asks you, with the whole record, whether to stop checking each add. The
  card lasts 3 days and asks again at most once a week. Your tap re-reads the record first,
  and nothing changes if it moved. Only your tap changes that. Any warning, more than 5 such
  adds in a day, another add at the same start, or a long or several-line message still gets
  a card.
- `/checkadds` brings the Approve tap back at once. So does an undo, a failed or unknown
  write, an add with no Undo, or a change to the credentials, the policy or the model. The app says why, and
  only a fresh full count can ask again. `/status` and the digest say when adds skip the tap.

## 0.4.0

- Work-hours mirror, shadow only. When mirror settings are entered on the add-on
  page, plain code works out which personal blocks would be copied to the work
  calendar, records that in its own table, and adds one line to the morning
  digest. It writes nothing to any calendar. With no mirror settings, nothing
  changes: no table rows, no digest line.
- The planner behind it (work days, hours, look-ahead, quiet hours, which
  calendars count, titles to skip, Family rules, "Busy" titles) ships with it.
  The calendar write it would feed is registered for S2 only and nothing calls
  it in this release.

## 0.3.0

- The iCloud Family calendar in the morning digest. Home Assistant pushes a
  minimized copy (title, start, end) every 30 minutes to a listener on the add-on's
  internal network; the harness stores it and lists it as Family context. It never
  counts a Family event as an overlap or acts on it.
- The digest is never Clear while the Family calendar is missing: nothing received
  yet, not updated for two hours, not about today, or Home Assistant can't read it,
  each said plainly. A refused push is named; wrong-key pushes are counted in the
  next digest even when good pushes keep arriving.
- The listener takes a key only in a 30-minute window (at first start, or from a
  button on the add-on page), checks the sender's address before starting a
  thread, and handles at most two connections at once.
- Several calendars are listed in time order.
- A calendar named by its address shows the name with spaces, not "first[.]last".

## 0.2.0

- Today's calendar in the morning digest, read-only, from your calendars' secret
  iCal addresses (entered on the add-on page like the keys). Overlaps are marked;
  a calendar that couldn't be read, or an event it couldn't place, is named.
- The add-on page shows each calendar's last read and the last digest, including
  the ones recorded but not sent before the start date.
- Links from instrument cards open the chat with the card's title.

## 0.1.0

- First release for stage S1: a private Telegram thread, answers and drafts,
  typed rules with undo, a daily digest and canary, receipts for every job.
  Zero effects: it cannot change anything outside itself.
