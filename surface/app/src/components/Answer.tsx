// Answering from the site, as drawn: the one-time set-up ("Set up this device"), a row's choice buttons and
// its answer's line, "Clear these" for a choice several rows offer, and the lines of answers whose rows have
// left. Plain words only; every control is at least 44 points tall (Press).
import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { batchGroups, gone, rowStatus, statusOf, type Enrollment, type Group } from "../answers";
import { useAnswering, type Answering, type Move } from "../answering";
import type { AnswerResult, Row } from "../snapshot";
import { lockNow, useLock } from "../lock";
import { RADIUS, TAP_MAIN, elevate, useTheme } from "../theme";
import { Press } from "./Press";
import { T } from "./Text";

const offered = (rows: readonly Row[]) => rows.some((r) => !!r.offer);

// What set-up says while it waits on Discord, by whose enrollment the signed snapshot shows waiting (answers.ts
// enrollmentOf). The code shows only for "yours".
const WAITING_LINES: Record<Exclude<Enrollment, "yours">, string> = {
  home: "Your code shows here within a minute or two, to check against the card in Discord. This page catches up by itself, so there's no need to start over.",
  another: "Another device is waiting for your OK in Discord. Tap No on that card, then start over here.",
  ended: "This set-up ended without your OK in Discord. Start over to try again.",
  unsure: "Not confirmed yet: this set-up may not have reached home. It's sent again by itself, so there's no need to start over.",
  lost: "No word from home about this set-up, so it may never have got there. Start over to try again.",
};

// Shown above the rows while this device isn't set up to answer and some row could be answered here. The Talk
// sheet shows it too (force, its own test id prefix and words), when he taps Send on a device not added yet, and the
// calendar's page (`to`: what adding is for there). The steps and the OK they wait for are the same everywhere.
// Whether the card has anything to show: it has nothing on a device that is added, or while that is still being read.
export const settable = (a: Pick<Answering, "phase" | "enrollment">) => a.phase === "none" || a.phase === "busy" || (a.phase === "waiting" && !!a.enrollment);

export function SetupCard({ rows, force = false, id = "answer", noneLine, go = "Set up this device", to }: { rows: readonly Row[]; force?: boolean; id?: string; noneLine?: string; go?: string; to?: string }) {
  const theme = useTheme();
  const a = useAnswering();
  if (a.phase === "waiting" && a.enrollment) {
    const yours = a.enrollment === "yours" && !!a.code;
    return (
      <View role="group" aria-label="Finish setting up this device" testID={`${id}-setup`} style={[styles.card, elevate(theme, 2), { borderColor: theme.accentLine }]}>
        {yours ? (
          <>
            <T variant="headline">Check Discord: tap Add it on the card showing this same code.</T>
            <T variant="title" style={styles.code} testID={`${id}-code`}>
              {a.code}
            </T>
            <T variant="subhead" color={theme.muted}>
              {`Once you tap Add it, you can ${to ?? "answer here"}.`}
            </T>
          </>
        ) : (
          <T variant="callout" role="status" aria-live="polite" accessibilityLiveRegion="polite" testID={`${id}-setup-line`}>
            {WAITING_LINES[a.enrollment === "yours" ? "home" : a.enrollment]}
          </T>
        )}
        {a.vague ? <Vague id={id} /> : null}
        {a.error ? (
          <T variant="subhead" color={theme.muted} role="alert" testID={`${id}-setup-error`}>
            {a.error}
          </T>
        ) : null}
        {a.homeTip ? <HomeTip id={id} /> : null}
        <View style={styles.acts}>
          <Press onPress={a.startOver} label="Start set-up over" testID={`${id}-start-over`} style={[styles.btn, { backgroundColor: theme.soft }]}>
            <T variant="subheadStrong">Start over</T>
          </Press>
        </View>
      </View>
    );
  }
  if (!(a.phase === "none" || a.phase === "busy") || !(force || offered(rows))) return null;
  const line =
    a.note && to
      ? `Set this device up again to ${to}.`
      : a.note === "lost"
      ? "This device's answer key is gone. Set it up again to answer here."
      : a.note === "removed"
        ? "This device can't answer here any more. Set it up again to answer here."
        : (noneLine ?? "Answer these here instead of in Discord. Set this device up once.");
  return (
    <View role="group" aria-label={go} testID={`${id}-setup`} style={[styles.card, elevate(theme, 2), { borderColor: theme.accentLine }]}>
      <T variant="callout" testID={`${id}-setup-line`}>
        {line}
      </T>
      {a.homeTip ? <HomeTip id={id} /> : null}
      {a.error ? (
        <T variant="subhead" color={theme.muted} role="alert" testID={`${id}-setup-error`}>
          {a.error}
        </T>
      ) : null}
      <View style={styles.acts}>
        <Press
          onPress={a.setUp}
          disabled={a.phase === "busy"}
          label={go}
          hint="Sets this device up with Face ID or Windows Hello"
          testID={`${id}-setup-go`}
          style={[styles.btn, { backgroundColor: theme.accent }]}
        >
          <T variant="subheadStrong" color={theme.onAccent}>
            {a.phase === "busy" ? "Setting up…" : go}
          </T>
        </Press>
      </View>
    </View>
  );
}

// His key is on his phone, so each approval asks for a scan: a quiet way to make one here.
export function MoveCard({ move: m, vague, id = "answer" }: { move: Move; vague?: boolean; id?: string }) {
  const theme = useTheme();
  const busy = m.step === "busy";
  // How it ended is said until he leaves this page: another over it, or this one gone.
  const path = usePathname();
  const here = useRef(path).current === path;
  const told = !!m.told;
  const left = m.left;
  useEffect(() => (told && here ? left : undefined), [told, here, left]);
  return (
    <View role="group" aria-label="Make a key on this computer" testID={`${id}-move`} style={[styles.card, elevate(theme, 0)]}>
      <T variant="subhead" role="status" aria-live="polite" accessibilityLiveRegion="polite" testID={`${id}-move-line`}>
        {m.told
          ? m.told.line
          : m.step !== "waiting"
            ? `This computer asks for your phone to approve. Make a key here, and ${m.key ?? "this computer"} is enough.`
            : `${m.code ? "Check Discord: tap Add it on the card showing this same code." : "Your code shows here in a minute or two, to check against the card in Discord."} Everything works as before until you tap Add it.`}
      </T>
      {m.code ? (
        <T variant="title" style={styles.code} testID={`${id}-move-code`}>
          {m.code}
        </T>
      ) : null}
      {vague && m.step === "waiting" ? <Vague id={id} /> : null}
      {m.error ? (
        <T variant="subhead" color={theme.muted} role="alert" testID={`${id}-move-error`}>
          {m.error}
        </T>
      ) : null}
      {m.step === "waiting" ? null : m.told && !m.told.again ? (
        <View style={styles.acts}>
          <Press onPress={m.no} label="Keep both" testID={`${id}-move-keep`} style={[styles.btn, { backgroundColor: theme.soft }]}>
            <T variant="subheadStrong">Keep both</T>
          </Press>
        </View>
      ) : (
        <View style={styles.acts}>
          <Press onPress={m.go} disabled={busy} label={m.told ? "Try again" : "Make a key here"} testID={`${id}-move-go`} style={[styles.btn, { backgroundColor: theme.soft }]}>
            <T variant="subheadStrong">{busy ? "Setting up…" : m.told ? "Try again" : "Make a key here"}</T>
          </Press>
          {m.told ? null : (
            <Press onPress={m.no} disabled={busy} label="Keep using my phone" testID={`${id}-move-no`} style={styles.btn}>
              <T variant="subhead" color={theme.muted}>Keep using my phone</T>
            </Press>
          )}
        </View>
      )}
    </View>
  );
}

function Vague({ id }: { id: string }) {
  const theme = useTheme();
  return (
    <T variant="subhead" color={theme.muted} testID={`${id}-vague`}>
      Your browser didn't say where it saved this key. If it's on your phone, you'll need your phone to approve.
    </T>
  );
}

function HomeTip({ id }: { id: string }) {
  const theme = useTheme();
  return (
    <T variant="subhead" color={theme.muted} testID={`${id}-home-tip`}>
      Tip: add this site to your Home Screen (Share, then Add to Home Screen) so this device keeps its key.
    </T>
  );
}

// A row's buttons and its answer's line. Nothing at all for a row with no offer, while the lock is shut
// (asked again at the tap), or on a device that can't answer here.
export function RowAnswer({ row, results, now }: { row: Row; results?: readonly AnswerResult[]; now: Date }) {
  const theme = useTheme();
  const a = useAnswering();
  const open = useLock() === "open";
  const offer = row.offer;
  if (!offer || !open || a.phase === "off") return null;
  const id = offer.card;
  const st = rowStatus(row, a.pending, results, now);
  const buttons = a.phase === "ready" && (!st || st.status.open);
  return (
    <>
      {buttons ? (
        <View style={styles.acts} testID={`wait-${id}-choices`}>
          {offer.choices.map((c, i) => (
            <Press
              key={c.label}
              onPress={() => void (lockNow() !== "open" || a.choose(row, i))}
              label={c.label}
              hint={c.strong ? "Asks for Face ID or Windows Hello, then answers" : "Answers this"}
              testID={`wait-${id}-choice-${i}`}
              containerStyle={styles.wide}
              style={[styles.btn, { backgroundColor: theme.accent }]}
            >
              <T variant="subheadStrong" color={theme.onAccent} style={styles.center}>
                {c.label}
              </T>
            </Press>
          ))}
        </View>
      ) : null}
      {st ? (
        <T
          variant="subheadStrong"
          color={st.status.done ? theme.ok : theme.muted}
          role="status"
          aria-live="polite"
          accessibilityLiveRegion="polite"
          testID={`wait-${id}-status`}
        >
          {`${st.pending.label} · ${st.status.text}`}
        </T>
      ) : null}
    </>
  );
}

// Whether a row shows its buttons (so its message link steps back).
export function useAnswerable(row: Row, results: readonly AnswerResult[] | undefined, now: Date): boolean {
  const a = useAnswering();
  if (!row.offer || a.phase !== "ready") return false;
  const st = rowStatus(row, a.pending, results, now);
  return !st || st.status.open;
}

// The groups "Clear these" offers: only rows whose buttons show are counted.
function clearGroups(rows: readonly Row[], pending: Answering["pending"], results: readonly AnswerResult[] | undefined, now: Date): Group[] {
  return batchGroups(
    rows.filter((r) => {
      if (!r.offer) return false;
      const st = rowStatus(r, pending, results, now);
      return !st || st.status.open;
    }),
  );
}

// "Clear these": a choice two or more rows offer (an ordinary one, never one that needs Face ID), sent for
// all of them with one tap. Only rows whose buttons show are counted, and none while the lock is shut.
function ClearCard({ rows, results, now }: { rows: readonly Row[]; results?: readonly AnswerResult[]; now: Date }) {
  const theme = useTheme();
  const a = useAnswering();
  const groups = clearGroups(rows, a.pending, results, now);
  return (
    <View role="group" aria-label="Clear these" testID="answer-clear" style={[styles.card, elevate(theme, 2)]}>
      <T variant="lede">Clear these</T>
      <View style={styles.acts}>
        {groups.map((g, i) => (
          <Press
            key={g.label}
            onPress={() => void (lockNow() !== "open" || a.clear(g))}
            label={`${g.label} on all ${g.members.length}`}
            hint={`Answers ${g.label} on ${g.members.length} cards at once`}
            testID={`answer-clear-${i}`}
            containerStyle={styles.wide}
            style={[styles.btn, { backgroundColor: theme.soft }]}
          >
            <T variant="subheadStrong" style={styles.center}>{`${g.label} on all ${g.members.length}`}</T>
          </Press>
        ))}
      </View>
    </View>
  );
}

// Answers sent from here whose rows have left (answered, or gone), each with its line, for a little while. While the
// lock is shut each says only how it went, in words of this page's own: a refusal's can hold an amount.
export function AnsweredCard({ rows, results, now }: { rows: readonly Row[]; results?: readonly AnswerResult[]; now: Date }) {
  const theme = useTheme();
  const a = useAnswering();
  const open = useLock() === "open";
  if (a.phase === "off") return null;
  const list = gone(rows, a.pending, now);
  if (!list.length) return null;
  return (
    <View role="group" aria-label="Answered here" testID="answered-here" style={[styles.card, elevate(theme, 0)]}>
      <T variant="footnote" color={theme.muted}>
        Answered here
      </T>
      {list.map((p) => {
        const s = statusOf(p, results, now, !open);
        return (
          <View key={p.nonce} style={styles.note} testID={`answered-${p.card}`}>
            <T variant="subhead">
              {open ? p.text : "An answer of yours"}
            </T>
            <T variant="subheadStrong" color={s.done ? theme.ok : theme.muted} role="status">{open ? `${p.label} · ${s.text}` : s.text}</T>
          </View>
        );
      })}
    </View>
  );
}

// What comes before the rows: set-up, Clear these (only where every row it covers shows: the Needs you
// screen) and the lines of answers whose rows have left. Nothing when none of them has anything to say.
export function AnswerBlock({
  rows,
  results,
  now,
  clear,
  gapBelow,
  locked,
  setup: asks = true,
  to = "Set this device up once to open what is locked.",
}: {
  rows: readonly Row[];
  results?: readonly AnswerResult[];
  now: Date;
  clear?: boolean;
  gapBelow?: boolean;
  locked?: boolean; // the page holds some back, and what opens them is this set-up
  setup?: boolean; // false: the box of what is locked asks for it instead
  to?: string; // what locked says it is for
}) {
  const a = useAnswering();
  const open = useLock() === "open";
  if (a.phase === "off" || a.phase === "loading") return null;
  const setup = asks && ((a.phase === "waiting" && !!a.enrollment) || ((a.phase === "none" || a.phase === "busy") && (locked || offered(rows))));
  const notes = gone(rows, a.pending, now).length > 0;
  const clearable = !!clear && open && a.phase === "ready" && clearGroups(rows, a.pending, results, now).length > 0;
  if (!setup && !notes && !clearable && !a.move) return null;
  return (
    <View style={[styles.block, gapBelow ? { marginTop: 18, marginBottom: 10 } : null]} testID="answer-block">
      {setup ? <SetupCard rows={rows} force={locked} noneLine={locked ? to : undefined} /> : null}
      {a.move ? <MoveCard move={a.move} vague={a.vague} /> : null}
      {clearable ? <ClearCard rows={rows} results={results} now={now} /> : null}
      <AnsweredCard rows={rows} results={results} now={now} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: RADIUS, padding: 16, gap: 10 },
  acts: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  // An answer is as tall as a card's own, and takes the row's width (two short ones share it).
  btn: { borderRadius: 14, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", minHeight: TAP_MAIN },
  wide: { maxWidth: "100%", flexGrow: 1 },
  center: { textAlign: "center" },
  code: { fontVariant: ["tabular-nums"], letterSpacing: 2 },
  note: { gap: 2 },
  block: { gap: 10 },
});
