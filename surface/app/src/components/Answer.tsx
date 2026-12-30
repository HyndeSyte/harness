// Answering from the site, as drawn: the one-time set-up ("Answer from here"), a row's choice buttons and
// its answer's line, "Clear these" for a choice several rows offer, and the lines of answers whose rows have
// left. Plain words only; every control is at least 44 points tall (Press).
import { StyleSheet, View } from "react-native";
import { batchGroups, gone, rowStatus, statusOf, type Enrollment, type Group } from "../answers";
import { useAnswering, type Answering } from "../answering";
import { useAsks } from "../asks";
import type { AnswerResult, Row } from "../snapshot";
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

export function SetupCard({ rows, force = false, id = "answer", noneLine, go = "Answer from here", to }: { rows: readonly Row[]; force?: boolean; id?: string; noneLine?: string; go?: string; to?: string }) {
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

function HomeTip({ id }: { id: string }) {
  const theme = useTheme();
  return (
    <T variant="subhead" color={theme.muted} testID={`${id}-home-tip`}>
      Tip: add this site to your Home Screen (Share, then Add to Home Screen) so this device keeps its key.
    </T>
  );
}

// A row's buttons and its answer's line. Nothing at all for a row with no offer, one that can't be read yet
// (src/asks.ts, asked again at the tap), or on a device that can't answer here.
export function RowAnswer({ row, results, now }: { row: Row; results?: readonly AnswerResult[]; now: Date }) {
  const theme = useTheme();
  const a = useAnswering();
  const asks = useAsks();
  const offer = row.offer;
  if (!offer || asks.shut(row) || a.phase === "off") return null;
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
              onPress={() => void (asks.now(row) || a.choose(row, i))}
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
// all of them with one tap. Only rows whose buttons show are counted, so none that can't be read yet.
export function ClearCard({ rows, results, now }: { rows: readonly Row[]; results?: readonly AnswerResult[]; now: Date }) {
  const theme = useTheme();
  const a = useAnswering();
  const asks = useAsks();
  if (a.phase !== "ready") return null;
  const groups = clearGroups(rows.filter((r) => !asks.shut(r)), a.pending, results, now);
  if (!groups.length) return null;
  return (
    <View role="group" aria-label="Clear these" testID="answer-clear" style={[styles.card, elevate(theme, 2)]}>
      <T variant="lede">Clear these</T>
      <View style={styles.acts}>
        {groups.map((g, i) => (
          <Press
            key={g.label}
            onPress={() => void (g.members.some((m) => asks.now(m.row)) || a.clear(g))}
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

// Answers sent from here whose rows have left (answered, or gone), each with its line, for a little while. One that can't
// be read (src/asks.ts; `all` as there) says only how it went, in this app's own words.
export function AnsweredCard({ rows, results, now, all }: { rows: readonly Row[]; results?: readonly AnswerResult[]; now: Date; all?: boolean }) {
  const theme = useTheme();
  const a = useAnswering();
  const asks = useAsks(all);
  if (a.phase === "off") return null;
  const list = gone(rows, a.pending, now);
  if (!list.length) return null;
  return (
    <View role="group" aria-label="Answered here" testID="answered-here" style={[styles.card, elevate(theme, 0)]}>
      <T variant="footnote" color={theme.muted}>
        Answered here
      </T>
      {list.map((p) => {
        const shut = asks.shut(p);
        const s = statusOf(p, results, now, shut);
        return (
          <View key={p.nonce} style={styles.note} testID={`answered-${p.card}`}>
            <T variant="subhead" numberOfLines={2}>
              {shut ? "An answer of yours" : p.text}
            </T>
            <T variant="subheadStrong" color={s.done ? theme.ok : theme.muted} role="status">{shut ? s.text : `${p.label} · ${s.text}`}</T>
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
  all,
  locked,
}: {
  rows: readonly Row[];
  results?: readonly AnswerResult[];
  now: Date;
  clear?: boolean;
  gapBelow?: boolean;
  all?: boolean; // as in useAsks: false where what is said may be read aloud
  locked?: boolean; // the page holds back some that are locked, and what opens them is this set-up
}) {
  const a = useAnswering();
  const asks = useAsks();
  if (a.phase === "off" || a.phase === "loading") return null;
  const setup = (a.phase === "waiting" && !!a.enrollment) || ((a.phase === "none" || a.phase === "busy") && (locked || offered(rows)));
  const notes = gone(rows, a.pending, now).length > 0;
  const clearable = !!clear && a.phase === "ready" && clearGroups(rows.filter((r) => !asks.shut(r)), a.pending, results, now).length > 0;
  if (!setup && !notes && !clearable) return null;
  return (
    <View style={[styles.block, gapBelow ? { marginBottom: 10 } : null]} testID="answer-block">
      <SetupCard rows={rows} force={locked} noneLine={offered(rows) ? undefined : "Set this device up once to open what is locked here."} />
      {clear ? <ClearCard rows={rows} results={results} now={now} /> : null}
      <AnsweredCard rows={rows} results={results} now={now} all={all} />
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
