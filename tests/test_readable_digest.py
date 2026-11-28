"""His calendar digest (0.24.5). Nov 27, 7:47 AM, about the digest that went out on its own at 7:40:
"This digest is not digestible." It now has the shape of the Today section of Cain's morning message,
which he reads every day; the full digest is Cain's alone."""
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from harness import digest
from harness.discord_chat import to_markdown
from harness.ical import Occurrence

NY = ZoneInfo("America/New_York")
TZ = "America/New_York"
GMAIL = "dane.rickett@gmail.com"
NOW = datetime(2026, 11, 27, 7, 0, tzinfo=NY)

# What he should get for Nov 27 (third round, the smallest shape): one line per event as each calendar
# has it, never two joined; Harness's copy on Family of his own event marked "(Family copy)". The AC
# visit runs into the coffee by half an hour: a real clash. The copies never clash with their own event.
CLASH = "8:00 AC, Northwind Air Works and 8:30 Dane + Chris overlap: move one of them."
TARGET = ("**Today, Fri Nov 27**\n"
          "• **8:00** AC \\(Family copy\\)\n"
          "• **8:00** AC, Northwind Air Works\n"
          "• **8:30** Dane + Chris\n"
          "• **8:30** Coffee \\(Family copy\\)\n"
          "• **1:00** Haircut with Robin\n"
          "-# All day: Aunt Cindy birthday, Off work\n"
          "\n" + CLASH)


def at(h, m=0):
    return datetime(2026, 11, 27, h, m, tzinfo=NY)


def ev(h1, m1, h2, m2, title, cal=GMAIL, uid="", transparent=False):
    return Occurrence(at(h1, m1), at(h2, m2), False, title, cal, transparent, uid=uid)


def fam(h1, m1, h2, m2, title, uid=""):
    return ev(h1, m1, h2, m2, title, "Family", uid, transparent=True)   # as family.py reads it


def all_day(title, cal="Family", uid=""):
    return Occurrence(date(2026, 11, 27), date(2026, 11, 28), True, title, cal, True, uid=uid)


def nov27() -> digest.Agenda:
    """Nov 27 as read, in the order the digest had it. "Dane - AC" and "Dane - Coffee" are Harness's
    copies on Family of his own events, by its record (positions 2 and 5)."""
    return digest.Agenda([all_day("Aunt Cindy birthday", uid="f1"),
                          all_day("Dane - Off Work", uid="f2"),
                          fam(8, 0, 9, 0, "Dane - AC", uid="f3"),
                          ev(8, 0, 9, 0, "AC, Northwind Air Works", uid="g1"),
                          ev(8, 30, 10, 0, "Dane + Chris ☕️", uid="g2"),
                          fam(8, 30, 10, 0, "Dane - Coffee", uid="f4"),
                          ev(13, 0, 14, 0, "Haircut with Robin", uid="g3")],
                         0, 2, 2, labels=True, copies=frozenset({2, 5}), name="Dane")


def compose(agenda, **kw):
    base = dict(now=NOW, tz=TZ, inputs=[digest.InputCoverage("Discord", NOW, timedelta(minutes=15))],
                waiting=[], failures=[], low_balance=[], canary_ok=True,
                config_unchanged_since=NOW - timedelta(days=6))
    base.update(kw)
    return digest.compose(agenda=agenda, **base)


def shown(d) -> str:
    """What Discord shows him, as markdown source."""
    return to_markdown(d.owner)


def seen(text: str) -> str:
    """What he reads: the markdown source without its escapes."""
    return re.sub(r"\\(.)", r"\1", text)


def test_the_nov_27_digest_renders_exactly_the_target():
    d = compose(nov27(), extra=["Drive dry run since the last digest: 3 drive blocks would be written.",
                                "New on Gmail from what Family events mean: 19 blocks, each on its own card."])
    assert shown(d) == TARGET
    assert digest.as_markdown(d.owner) == TARGET               # what Cain folds in, the same
    for gone in ("inputs fresh", "need you", "dane rickett", "Family,", "Dane - ", "⚠", "AM", "PM",
                 "Drive dry run", "each on its own card", "Clear"):
        assert gone not in shown(d), gone


HEAD = "**Today, Fri Nov 27**"


def bullets(text: str) -> list[str]:
    return [x for x in text.split("\n") if x.startswith("• ")]


def problem_lines(text: str) -> list[str]:
    return text.split("\n\n", 1)[1].split("\n") if "\n\n" in text else []


# -- change 1: no merging; the Family copy marked ---------------------------------------------------

def test_every_event_is_its_own_line_and_never_joined():
    # The same words at the same time on two calendars, "Dane - AC" beside "AC, ...", "Dane + Sam" beside
    # "Dane - Haircut": with no record, each is its own line, as its calendar has it.
    a = digest.Agenda([fam(8, 0, 9, 0, "Dane - AC", uid="f3"), ev(8, 0, 9, 0, "AC, Northwind Air Works", uid="g1"),
                       ev(10, 0, 11, 0, "Board review"), ev(10, 0, 11, 0, "Board review", "work@example.com"),
                       ev(15, 0, 16, 0, "Dane + Sam ☕️"), fam(15, 0, 16, 0, "Dane - Haircut")],
                      0, 3, 3, labels=True, name="Dane")
    assert bullets(shown(compose(a))) == ["• **8:00** AC", "• **8:00** AC, Northwind Air Works",
                                          "• **10:00** Board review", "• **10:00** Board review",
                                          "• **3:00** Dane + Sam", "• **3:00** Haircut"]
    assert not hasattr(digest, "_groups") and not hasattr(digest, "_collapse")


def test_the_family_copy_of_his_own_event_is_marked_on_its_own_line():
    a = digest.Agenda([ev(9, 0, 10, 0, "Car service at Lee's", uid="g5"), fam(9, 0, 10, 0, "Dane - Garage", uid="f5"),
                       fam(11, 0, 12, 0, "Dane - Bank visit")], 0, 2, 2, labels=True, copies=frozenset({1}), name="Dane")
    text = seen(shown(compose(a)))
    assert bullets(text) == ["• **9:00** Car service at Lee's", "• **9:00** Garage (Family copy)",
                             "• **11:00** Bank visit"]             # by the record only: this one is no copy
    assert "overlap" not in text                                   # a copy never clashes with its event
    # A position that isn't on Family is never marked.
    a = digest.Agenda([ev(9, 0, 10, 0, "Car service", uid="g5")], 0, 1, 1, copies=frozenset({0}), name="Dane")
    assert bullets(shown(compose(a))) == ["• **9:00** Car service"]


# -- change 2: clashes --------------------------------------------------------------------------------

# -- clashes (finding 3) --------------------------------------------------------------------------

def clash_count(*events, name="Dane") -> int:
    return sum("overlap" in x for x in problem_lines(shown(compose(digest.Agenda(list(events), 0, 2, 2, name=name)))))


def test_a_true_clash_of_two_different_events_is_one_problem_line():
    a = digest.Agenda([ev(10, 0, 11, 0, "Haircut"), ev(10, 0, 10, 30, "School call"),
                       ev(13, 0, 14, 0, "Haircut with Robin")], 0, 1, 1, name="Dane")
    lines = shown(compose(a)).split("\n")
    assert lines == [HEAD, "• **10:00** Haircut", "• **10:00** School call",
                     "• **1:00** Haircut with Robin", "",
                     "10:00 Haircut and 10:00 School call overlap: move one of them."]


def test_clash_rule_overlaps_and_run_overs():
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 30, 11, 30, "B")) == 1          # exactly half
    assert clash_count(ev(9, 0, 12, 0, "A"), ev(11, 0, 14, 0, "B")) == 1             # long on long
    assert clash_count(ev(9, 0, 12, 0, "A"), ev(10, 0, 10, 15, "B")) == 1            # one inside the other
    assert clash_count(fam(10, 0, 11, 0, "Dane - Gym"), ev(10, 30, 11, 30, "Haircut")) == 1   # Family's own vs own
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 50, 11, 30, "B")) == 0          # 10-minute run-over
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 49, 11, 30, "B")) == 1          # 11 minutes is a clash
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(11, 0, 12, 0, "B")) == 0            # back to back
    # Family's other events are context, never a clash; a free event of his is none either.
    assert clash_count(ev(10, 0, 11, 0, "Haircut"), fam(10, 0, 11, 0, "Sam - Soccer")) == 0
    assert clash_count(ev(10, 0, 11, 0, "Haircut"), ev(10, 0, 11, 0, "Hold", transparent=True)) == 0


def test_a_run_over_is_ten_minutes_or_less_with_neither_inside_the_other():
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 55, 11, 30, "B")) == 0          # 5 minutes, staggered
    assert clash_count(ev(10, 0, 10, 10, "A"), ev(10, 0, 11, 0, "B")) == 1           # same start: inside
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 52, 11, 0, "B")) == 1           # same end: inside
    assert clash_count(ev(10, 0, 11, 0, "A"), ev(10, 55, 10, 58, "B")) == 1          # 3 minutes, inside
    assert clash_count(ev(10, 50, 11, 30, "B"), ev(10, 0, 11, 0, "A")) == 0          # either order


def test_every_busy_event_he_attends_counts_family_commitments_and_busy_all_day_items():
    # Two "<Name> - X" commitments on Family clash with each other, as with his own.
    assert clash_count(fam(10, 0, 11, 0, "Dane - Gym"), fam(10, 30, 11, 30, "Dane - Bank visit")) == 1
    # A busy all-day item contains every event of the day: a clash. A free one (Family's, as read) isn't.
    trip = Occurrence(date(2026, 11, 27), date(2026, 11, 28), True, "Trip to Boston", GMAIL, False)
    a = digest.Agenda([trip, ev(13, 0, 14, 0, "Haircut with Robin")], 0, 1, 1, name="Dane")
    assert problem_lines(shown(compose(a))) == ["All day Trip to Boston and 1:00 Haircut with Robin overlap: "
                                                "move one of them."]
    assert clash_count(all_day("Dane - Off Work"), ev(13, 0, 14, 0, "Haircut")) == 0
    assert clash_count(all_day("Aunt Cindy birthday", GMAIL), ev(13, 0, 14, 0, "Haircut")) == 0
    # Someone else's Family event, all day or timed, never counts.
    assert clash_count(fam(13, 0, 14, 0, "Sam - Soccer"), fam(13, 0, 14, 0, "Pat - Work")) == 0





def test_two_events_on_one_calendar_are_never_one():
    a = digest.Agenda([ev(10, 0, 11, 0, "(work item, title not kept)"), ev(10, 0, 11, 0, "(work item, title not kept)")],
                      0, 1, 1)
    lines = shown(compose(a)).split("\n")
    assert len(bullets("\n".join(lines))) == 2 and "overlap" in lines[-1]


# -- problems (finding 4) -------------------------------------------------------------------------

FAILED = ("your change to “Lunch” (Thu 3:00 PM) wasn't done: the calendar refused it. Nothing changed.")


def test_up_to_three_problems_all_show():
    d = compose(digest.Agenda([ev(9, 0, 10, 0, "A")], 0, 1, 1), failures=[FAILED])
    assert seen(shown(d)).split("\n")[-1] == "Your change to “Lunch” (Thu 3:00 PM) wasn't done: the calendar refused it. Nothing changed."
    a = digest.Agenda([ev(9, 0, 10, 0, "A"), ev(9, 0, 10, 0, "B"), ev(13, 0, 14, 0, "C")], 0, 1, 2)
    lines = problem_lines(shown(compose(a, failures=[FAILED])))
    assert len(lines) == 3 and "A and 9:00 B overlap" in lines[0]
    assert lines[1].startswith("Your change") and lines[2].startswith("1 of 2 calendars")


def test_more_than_three_problems_fold_only_the_clashes():
    a = digest.Agenda([ev(9, 0, 10, 0, "A"), ev(9, 0, 10, 0, "B"), ev(10, 0, 11, 0, "C"), ev(10, 0, 11, 0, "D"),
                       ev(13, 30, 14, 0, "E"), ev(13, 30, 14, 0, "F"), ev(16, 0, 17, 0, "G"), ev(16, 0, 17, 0, "H")],
                      2, 1, 2)
    lines = problem_lines(shown(compose(a, failures=[FAILED])))
    # Three that are never dropped (the change, the unread calendar, the unread events), and the
    # four clashes in one line.
    assert lines[0] == "4 clashes: 9:00, 10:00, 1:30, 4:00. Move one event of each."
    assert lines[1].startswith("Your change") and lines[2].startswith("1 of 2 calendars")
    assert lines[3] == "2 events couldn't be read, so they are not listed."
    assert len(lines) == 4
    # One problem besides: one clash in full, then the rest in one line.
    lines = problem_lines(seen(shown(compose(digest.Agenda(list(a.occurrences), 0, 2, 2), failures=[FAILED]))))
    assert lines == ["9:00 A and 9:00 B overlap: move one of them.",
                     "3 more clashes: 10:00, 1:30, 4:00. Move one event of each.",
                     "Your change to “Lunch” (Thu 3:00 PM) wasn't done: the calendar refused it. Nothing changed."]
    # Five changes that didn't go through: every one is said.
    lines = problem_lines(shown(compose(digest.Agenda([ev(9, 0, 10, 0, "A")], 0, 1, 1),
                                        failures=[FAILED.replace("Lunch", f"Lunch {k}") for k in range(5)])))
    assert len(lines) == 5 and all(f"Lunch {k}" in lines[k] for k in range(5))


def test_all_day_items_on_one_small_line_at_the_end():
    a = digest.Agenda([all_day("Aunt Cindy birthday"), all_day("Dane - Off Work"),
                       all_day("Azure Standard order cutoff", GMAIL), ev(9, 0, 10, 0, "Car service")], 0, 2, 2,
                      name="Dane")
    lines = shown(compose(a)).split("\n")
    assert lines[-1] == "-# All day: Aunt Cindy birthday, Off work, Azure Standard order cutoff"
    assert sum(line.startswith("-#") for line in lines) == 1 and "All day" not in "\n".join(lines[:-1])


def test_no_em_dash_in_what_he_sees():
    a = digest.Agenda([ev(9, 0, 10, 0, "Lunch — Chris"), all_day("Trip—Boston", GMAIL),
                       ev(11, 0, 12, 0, "Call— Sam")], 0, 1, 1)
    text = shown(compose(a, failures=["your change to “A — B” wasn't done."]))
    assert "—" not in text
    assert "• **9:00** Lunch, Chris" in text and "• **11:00** Call, Sam" in text and "Trip, Boston" in text


def test_the_detail_cain_needs_stays_in_the_full_digest():
    extra = ["Drive dry run since the last digest: 3 drive blocks would be written and 1 appointment "
             "would lose its drive blocks.",
             "Blocks on Gmail from Family: 2 added."]
    d = compose(nov27(), extra=extra, waiting=[digest.Waiting("a change you asked for", NOW - timedelta(hours=1))])
    assert d.state == "decision"
    for kept in ["Decision needed", "1 waiting", "All day · Dane - Off Work · Family",
                 "8:00 AM–9:00 AM AC, Northwind Air Works · dane rickett", *extra]:
        assert kept in d.text, kept
    assert "Decision needed" not in d.owner and "Drive dry run" not in d.owner and "waiting" not in d.owner


# -- length (finding 5) ---------------------------------------------------------------------------

def every_line_once(parts: list[str], expected: list[str]) -> None:
    joined = seen("\n".join(to_markdown(p) for p in parts))
    for e in expected:
        assert joined.count(e) == 1, e


def test_a_day_of_twelve_events_lists_all_twelve_in_one_message():
    long = "Planning {} with the whole extended family about the holiday schedule and who drives "
    a = digest.Agenda([ev(7 + k, 0, 7 + k, 30, long.format(k) * 2) for k in range(12)]
                      + [all_day("A very long all-day item that goes on and on " * 3, GMAIL)], 0, 1, 1)
    d = compose(a)
    assert len(d.owner_parts) == 1
    text = shown(d)
    assert len(d.text) > 1800 and len(text) <= 1800      # it had to shorten titles
    lines = bullets(text)
    assert len(lines) == 12 and all(f"Planning {k} " in lines[k] for k in range(12))
    assert lines[-1].startswith("• **6:00** ") and "more" not in text
    assert lines[0].endswith("\u2026") and text.split("\n")[-1].startswith("-# All day: A very long")
    assert "Haircut with Robin" in shown(compose(nov27()))          # a short day keeps its titles whole


def test_the_worst_case_day_is_two_messages_with_everything_once():
    events = [ev(6 + k // 2, 30 * (k % 2), 6 + k // 2, 30 * (k % 2) + 20,
                 f"Event {k:02d} with a long title about the plans of the whole family ") for k in range(30)]
    days = [all_day(f"All-day item {k} that goes on and on about the trip and the packing list", GMAIL)
            for k in range(6)]
    fails = [f"your change to “Long title {k} {'x' * 400}” (Thu 3:00 PM) wasn't done." for k in range(3)]
    d = compose(digest.Agenda(events + days, 1, 1, 2), failures=fails)
    parts = list(d.owner_parts)
    assert len(parts) == 2
    assert all(len(to_markdown(p)) <= 1800 for p in parts)
    assert to_markdown(parts[0]).startswith(HEAD + " · 1 of 2")
    assert to_markdown(parts[1]).startswith("**Today, continued** · 2 of 2")
    assert to_markdown(parts[0]).endswith("\n*continued below*") and "continued below" not in parts[1]
    every_line_once(parts, [f"Event {k:02d} " for k in range(30)] + [f"All-day item {k} " for k in range(6)]
                    + [f"Long title {k} " for k in range(3)]
                    + ["1 of 2 calendars weren't read", "1 event couldn't be read"])
    # Split only between two lines: the first message's last line before "continued below" is a whole
    # line, the second goes on with the next one, and the all-day line and the problems close the day.
    first, second = (to_markdown(p).split("\n") for p in parts)
    assert first[-2].startswith("• **") and second[1].startswith("• **")
    assert len(bullets(to_markdown(parts[0]))) + len(bullets(to_markdown(parts[1]))) == 30
    # A problem line is bounded, and so is each all-day item.
    lines = [x for p in parts for x in to_markdown(p).split("\n")]
    assert all(len(x) < 300 for x in lines if x.startswith("Your change"))
    small = next(x for x in lines if x.startswith("-# All day: "))
    assert all(len(item) <= 64 for item in seen(small)[len("-# All day: "):].split(", "))


def test_a_two_message_digest_reaches_him_and_cain_in_order(ledger, tmp_path):
    from harness import daily
    from harness.config import Config
    events = [ev(6 + k // 3, 20 * (k % 3), 6 + k // 3, 20 * (k % 3) + 15,
                 f"Event {k:02d} with a long title about the plans of the whole family " * 3) for k in range(40)]
    d = compose(digest.Agenda(events, 0, 1, 1))
    assert len(d.owner_parts) == 2
    ledger.set_meta("last_digest_owner_parts", "")
    with ledger.tx() as db:
        ledger.set_meta("last_digest_owner_parts", __import__("json").dumps(list(d.owner_parts)), db)
        ledger.set_meta("last_digest_owner", d.owner, db)
    assert daily.owner_parts(ledger) == list(d.owner_parts)
    said = digest.said(daily.owner_parts(ledger))
    assert said.startswith("**Today, Fri Nov 27** · 1 of 2\n")
    assert "*continued below*\n\n**Today, continued** · 2 of 2\n" in said


# -- yesterday and the clock (findings 6 and 7) ---------------------------------------------------

def test_an_event_from_yesterday_that_runs_into_today_is_listed():
    night = Occurrence(datetime(2026, 11, 26, 22, 0, tzinfo=NY), at(2, 0), False, "Night shift", GMAIL)
    older = Occurrence(datetime(2026, 11, 25, 9, 0, tzinfo=NY), at(12, 0), False, "Conference", GMAIL)
    text = seen(shown(compose(digest.Agenda([older, night, ev(9, 0, 10, 0, "Groomer")], 0, 1, 1))))
    assert bullets(text) == ["• **9:00 AM** Conference (since Wed Nov 25)",
                             "• **10:00 PM** Night shift (since yesterday)", "• **9:00** Groomer"]
    assert "overlap" in text                                   # the conference runs over the groomer


def test_the_seven_pm_boundary():
    text = shown(compose(digest.Agenda([ev(6, 30, 6, 45, "Early"), ev(18, 59, 19, 30, "Late call"),
                                        ev(19, 30, 20, 0, "Dinner")], 0, 1, 1)))
    assert bullets(text) == ["• **6:30 AM** Early", "• **6:59** Late call", "• **7:30 PM** Dinner"]


def test_an_event_in_another_time_zone_is_shown_in_his():
    la = ZoneInfo("America/Los_Angeles")
    o = Occurrence(datetime(2026, 11, 27, 9, 0, tzinfo=la), datetime(2026, 11, 27, 10, 0, tzinfo=la), False,
                   "Call with Seattle", GMAIL)
    text = shown(compose(digest.Agenda([o, ev(12, 30, 13, 30, "Lunch")], 0, 1, 1)))
    assert bullets(text) == ["• **12:00** Call with Seattle", "• **12:30** Lunch"]
    assert "overlap" in text                                   # 12:00 to 1:00 against 12:30


def test_a_daylight_saving_day_counts_true_minutes():
    now = datetime(2026, 11, 1, 7, 0, tzinfo=NY)               # clocks went back at 2:00 AM
    a = Occurrence(datetime(2026, 11, 1, 0, 30, tzinfo=NY), datetime(2026, 11, 1, 1, 30, tzinfo=NY),
                   False, "Late party", GMAIL)                 # ends 1:30 EDT
    b = Occurrence(datetime(2026, 11, 1, 1, 15, fold=1, tzinfo=NY), datetime(2026, 11, 1, 2, 30, tzinfo=NY),
                   False, "Drive home", GMAIL)                 # starts 1:15 EST, 45 minutes later
    c = Occurrence(datetime(2026, 11, 1, 9, 0, tzinfo=NY), datetime(2026, 11, 1, 10, 0, tzinfo=NY), False,
                   "Church", GMAIL)
    text = shown(compose(digest.Agenda([a, b, c], 0, 1, 1), now=now))
    assert text.startswith("**Today, Sun Nov 1**")
    assert bullets(text) == ["• **12:30 AM** Late party", "• **1:15 AM** Drive home", "• **9:00** Church"]
    assert "overlap" not in text                               # wall clocks overlap; true time doesn't


# -- what can't format or ping ----------------------------------------------------------------------

def test_an_unread_day_is_never_shown_as_empty():
    none = shown(compose(digest.Agenda([], 0, 0, 2)))
    assert "can't say what's on them" in none and "Nothing" not in none
    part = shown(compose(digest.Agenda([ev(9, 0, 10, 0, "Car service")], 0, 1, 2)))
    assert part.endswith("1 of 2 calendars weren't read today, so this list may be missing events.")
    assert shown(compose(digest.Agenda([], 0, 2, 2))) == HEAD + "\nNothing on the calendar."


def test_titles_cant_format_or_ping():
    a = digest.Agenda([ev(9, 0, 10, 0, "**Bold** @everyone [x](y)")], 0, 1, 1)
    text = shown(compose(a))
    assert "\\*\\*Bold\\*\\*" in text and "\\[x\\]" in text and "@⁠everyone" in text


def test_all_day_and_problem_lines_cant_format_or_ping():
    a = digest.Agenda([all_day("-# Big **news** @everyone"), all_day("# Heading [x](https://evil.example/y)", GMAIL),
                       ev(9, 0, 10, 0, "> quote <@123>"), ev(9, 0, 10, 0, "`code` @here")], 0, 2, 2, name="Dane")
    d = compose(a, failures=["your change to “**Lunch** @everyone https://evil.example/z” wasn't done."])
    for text in (shown(d), digest.as_markdown(d.owner)):
        small = [x for x in text.split("\n") if x.startswith("-# ")]
        assert len(small) == 1 and small[0].startswith("-# All day: \\-\\# Big \\*\\*news\\*\\*")
        assert "\\# Heading" in small[0] and "evil\\[.\\]example" in small[0] and "](" not in small[0]
        assert "@everyone" not in text and "@here" not in text and "https://evil" not in text
        assert "**Lunch**" not in text and "\\*\\*Lunch\\*\\*" in text
        assert not any(x.startswith(("#", ">", "-#  ", "`")) for x in text.split("\n") if not x.startswith("-# All day"))


def test_the_copies_record_names_the_family_copies_it_keeps(ledger):
    from harness.family_copy import FamilyCopy, _key
    mine = ev(8, 30, 10, 0, "Dane + Chris ☕️", uid="g2")
    rows = ((_key(mine), "f4", "live", "Dane - Coffee", at(8, 30), at(10)),
            (_key(ev(9, 0, 10, 0, "x", uid="g8")), "f8", "removed", "Dane - Gym", at(9), at(10)))
    with ledger.tx() as db:
        for key, uid, state, title, s, e in rows:
            db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                       " created_at, updated_at) VALUES(?,?,'',0,'','Coffee',?,?,?,?,0,'','')",
                       (key, uid, title, s.isoformat(), e.isoformat(), state))
    copy = FamilyCopy(ledger, type("FamilyAdd", (), {"client": None})(), None, name_fn=lambda: "Dane", tz=TZ)
    # As Family's push has it: no uid. A removed copy is none; another time or title is none; nor his own.
    today = [mine, fam(8, 30, 10, 0, "Dane - Coffee"), fam(9, 0, 10, 0, "Dane - Gym"),
             fam(8, 30, 10, 30, "Dane - Coffee"), ev(8, 30, 10, 0, "Dane - Coffee")]
    assert copy.copies(today) == {1}


# -- change 3: one message, or marked parts -----------------------------------------------------------

def test_one_message_when_it_fits_carries_no_marks():
    text = shown(compose(nov27()))
    assert " of 2" not in text and "continued" not in text


def test_any_single_line_is_capped_so_a_part_always_holds_it():
    huge = [f"your change to “{'word ' * 400}” wasn't done."]
    a = digest.Agenda([ev(9, 0, 10, 0, "A")] + [all_day(f"All-day item {k} " + "x" * 50, GMAIL) for k in range(40)],
                      0, 1, 1)
    parts = list(compose(a, failures=huge).owner_parts)
    lines = [x for p in parts for x in to_markdown(p).split("\n")]
    assert all(len(x) <= digest.LINE_LIMIT for x in lines)
    assert all(len(to_markdown(p)) <= digest.OWNER_LIMIT for p in parts)
    every_line_once(parts, [f"All-day item {k} " for k in range(40)])     # a long all-day line wraps, none lost


def test_a_day_longer_than_two_messages_has_the_same_marks_on_every_part():
    events = [ev(6 + k // 20, 3 * (k % 20), 6 + k // 20, 3 * (k % 20) + 2, f"Event {k:03d} " + "y" * 30)
              for k in range(300)]
    parts = [to_markdown(p) for p in compose(digest.Agenda(events, 0, 1, 1)).owner_parts]
    n = len(parts)
    assert n >= 3
    for k, p in enumerate(parts, 1):
        assert p.split("\n")[0].endswith(f" · {k} of {n}")
        assert p.endswith("\n*continued below*") == (k < n)
        assert len(p) <= digest.OWNER_LIMIT
    assert sum(len(bullets(p)) for p in parts) == 300                 # every event, titles cut short


def long_day() -> digest.Agenda:
    return digest.Agenda([ev(6 + k // 3, 20 * (k % 3), 6 + k // 3, 20 * (k % 3) + 15,
                             f"Event {k:02d} with a long title about the plans of the whole family " * 3)
                          for k in range(40)], 0, 1, 1)


def test_a_send_failure_of_part_two_is_retried_and_named_in_cains_detail(ledger, clock):
    from fakes import FakeBot, chat_error
    from harness import daily
    from harness.config import Config
    from harness.outbox import Outbox
    clock.t = NOW
    cfg = Config(owner_user_id=1, stage="S1")
    d = compose(long_day())
    assert len(d.owner_parts) == 2
    daily.deliver(ledger, cfg, d)
    bot = FakeBot()
    out = Outbox(ledger, bot, sleep=lambda s: None)
    real = bot.send_message
    calls = []

    def send(chat_id, text, *a, **kw):
        calls.append(text)
        if len(calls) == 2:                                             # part 1 goes, part 2 fails
            raise chat_error(503, "Service Unavailable")
        return real(chat_id, text, *a, **kw)
    bot.send_message = send
    out.flush()
    assert len(bot.sent) == 1 and "1 of 2" in bot.sent[0][1]
    # Named to Cain, by its place, in the next digest's full text; never in his own.
    assert daily.unsent(ledger, TZ) == ["digest: message 2 of 2 not sent yet, retrying (1 tries so far): "
                                        "chat 503: Service Unavailable"]
    nxt = daily.gather(ledger, cfg, paused=False)
    assert "digest: message 2 of 2 not sent yet" in nxt.text and "message 2 of 2" not in nxt.owner
    # The outbox tries it again, and once it's through nothing is said.
    clock.advance(minutes=10)
    out.flush()
    assert [t for _, t, _, _ in bot.sent][1].startswith("<b>Today, continued</b> · 2 of 2")
    assert daily.unsent(ledger, TZ) == []
    # One refused for good is said as that.
    daily.deliver(ledger, cfg, d)
    calls.clear()
    bot.send_message = lambda chat_id, text, *a, **kw: (_ for _ in ()).throw(chat_error(403, "Forbidden")) \
        if "2 of 2" in text else real(chat_id, text, *a, **kw)
    out.flush()
    assert daily.unsent(ledger, TZ) == ["digest: message 2 of 2 couldn't be sent: chat 403: Forbidden"]


# -- change 4: early tomorrow, and automatic blocks that need him -------------------------------------

def tomorrow(h, m, title, cal=GMAIL, transparent=False):
    t = datetime(2026, 11, 28, h, m, tzinfo=NY)
    return Occurrence(t, t + timedelta(hours=1), False, title, cal, transparent)


def test_one_early_tomorrow_line_for_anything_before_nine():
    a = digest.Agenda([ev(13, 0, 14, 0, "Haircut with Robin")], 0, 1, 1, name="Dane",
                      early=(tomorrow(6, 30, "Flight to Denver"), tomorrow(8, 0, "Dane - Bank visit", "Family")))
    text = seen(shown(compose(a)))
    assert [x for x in text.split("\n") if x.startswith("Early tomorrow")] == \
        ["Early tomorrow: 6:30 AM Flight to Denver, 8:00 AM Bank visit"]
    assert "Early tomorrow" not in shown(compose(digest.Agenda([ev(13, 0, 14, 0, "Haircut")], 0, 1, 1)))


def test_one_line_for_automatic_blocks_that_need_his_action():
    d = compose(digest.Agenda([ev(13, 0, 14, 0, "Haircut")], 0, 1, 1),
                blocks=["Sam pickup Sat Nov 28", "Kids at home Sun Nov 29"])
    lines = [x for x in seen(shown(d)).split("\n") if x.startswith("Automatic blocks")]
    assert lines == ["Automatic blocks that need you: Sam pickup Sat Nov 28, Kids at home Sun Nov 29. "
                     "Each has its own card; tap a button only if one is wrong."]
    assert "Automatic blocks" not in shown(compose(digest.Agenda([ev(13, 0, 14, 0, "Haircut")], 0, 1, 1)))


class Feeds:
    configured = True

    def __init__(self, today, ahead):
        self.today, self.later = today, ahead

    def coverage(self):
        return []

    def agenda(self, day):
        return list(self.today), 0, 1, 1

    def ahead(self, day):
        return list(self.later), 0, 1, 1


def test_gather_reads_tomorrow_morning_and_the_blocks_that_need_him(ledger, clock):
    from harness import daily
    from harness.config import Config
    clock.t = NOW
    cal = Feeds([ev(13, 0, 14, 0, "Haircut")],
                [ev(13, 0, 14, 0, "Haircut"), tomorrow(7, 0, "Gym"), tomorrow(9, 0, "Nine is not early"),
                 Occurrence(date(2026, 11, 28), date(2026, 11, 29), True, "All day isn't", GMAIL),
                 Occurrence(datetime(2026, 11, 29, 7, 0, tzinfo=NY), datetime(2026, 11, 29, 8, 0, tzinfo=NY), False,
                            "Sunday", GMAIL)])
    d = daily.gather(ledger, Config(owner_user_id=1, stage="S1", family_entity=""), paused=False, calendar=cal,
                     blocks=lambda: ["Sam pickup Sat Nov 28"])
    text = seen(shown(d))
    assert "Early tomorrow: 7:00 AM Gym\n" in text
    assert "Automatic blocks that need you: Sam pickup Sat Nov 28." in text
    # Neither line can cost him the digest.
    broken = Feeds([ev(13, 0, 14, 0, "Haircut")], [])
    broken.ahead = lambda day: 1 / 0
    d = daily.gather(ledger, Config(owner_user_id=1, stage="S1", family_entity=""), paused=False, calendar=broken,
                     blocks=lambda: 1 / 0)
    assert "• **1:00** Haircut" in shown(d) and "Early" not in shown(d)


def test_the_blocks_that_need_him_are_the_ones_written_but_not_confirmed(ledger):
    from harness.meaning_live import MeaningLive
    live = MeaningLive.__new__(MeaningLive)
    live.ledger, live.tz = ledger, TZ
    cols = [r["name"] for r in ledger.db.execute("PRAGMA table_info(meaning_receipts)")]
    for rid, title, state in (("r1", "Sam pickup", "unconfirmed"), ("r2", "Kids at home", "new"),
                              ("r3", "Pat dropoff", "shown")):
        row = {c: "" for c in cols} | {"id": rid, "title": title, "state": state,
                                       "start": datetime(2026, 11, 28, 15, 0, tzinfo=NY).isoformat()}
        row = {c: (0 if c in ("reads",) else v) for c, v in row.items()}
        ledger.db.execute(f"INSERT INTO meaning_receipts({', '.join(row)}) VALUES({', '.join('?' * len(row))})",
                          tuple(row.values()))
    assert live.need_you() == ["Sam pickup Sat Nov 28"]
