// One thing that needs him, with real answers under it when they can be sent from here. What can't be done here has no
// button: it opens where it can.
import type { ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAnswering } from "../answering";
import { rowStatus } from "../answers";
import { bindLine, dangerLine, HELD, needLine, SHORT, type Need, type One } from "../life";
import { lockNow, useLock } from "../lock";
import { useLook } from "../look";
import { waitLine } from "../model";
import type { AnswerResult, Row } from "../snapshot";
import { ActRow } from "./Acts";
import { Button, OpenRow } from "./Page";
import { Say } from "./Say";
import { Track } from "./Track";

export function NeedRow({ need, row, results, now, open, thing, big, today, last }: { need: Need; row?: Row; results?: readonly AnswerResult[]; now: Date; open?: () => void; thing?: One; big?: One; today: string; last: boolean }) {
  const bare = useLock() === "open" ? SHORT : HELD; // for one that has nothing else to say
  if (row) return <AskRow need={need} row={row} results={results} now={now} last={last} />;
  // One of his big projects: its steps stand here, so nowhere else on the page.
  if (open && thing && big) return <ActRow t={thing} today={today} last={last}>{(end) => <Track t={big} today={today} name={big.choice?.q ?? big.t} under={[dangerLine(big), bindLine(big, today)].filter(Boolean).join(". ")} onPress={open} line={end ? null : "bottom"} testID={`need-${need.id}`} />}</ActRow>;
  if (open && thing) return <ActRow t={thing} today={today} last={last}>{(end, step) => <OpenRow name={need.title} under={step ? needLine(thing, today, true) : need.line} onPress={open} last={end} testID={`need-${need.id}`} />}</ActRow>;
  if (open) return <OpenRow name={need.title} under={need.line ?? (need.from === "private" ? bare : null)} onPress={open} last={last} testID={`need-${need.id}`} />;
  return <Plain need={need} last={last} />;
}

function Plain({ need, line, last, children }: { need: Need; line?: string; last: boolean; children?: ReactNode }) {
  const look = useLook();
  const under = line ?? need.line;
  return (
    <View style={[styles.row, { borderColor: look.line, borderBottomWidth: last ? 0 : 1 }]} role="group" aria-label={need.title} testID={`need-${need.id}`}>
      <Say as="ask">{need.title}</Say>
      {under ? (
        <Say as="quiet" color={look.mute}>
          {under}
        </Say>
      ) : null}
      {children}
    </View>
  );
}

// A question of Cain's: the answers it offers, and the message itself for one that has none here.
function AskRow({ need, row, results, now, last }: { need: Need; row: Row; results?: readonly AnswerResult[]; now: Date; last: boolean }) {
  const look = useLook();
  const a = useAnswering();
  if (useLock() !== "open") return null; // Today never hands one over: it has one line for all of them
  const st = row.offer && a.phase !== "off" ? rowStatus(row, a.pending, results, now) : null;
  const choices = row.offer && a.phase === "ready" && (!st || st.status.open) ? row.offer.choices : [];
  return (
    <Plain need={need} line={[need.line, waitLine(row.posted, now)].filter(Boolean).join(". ")} last={last}>
      {st ? (
        <Say as="strong" color={st.status.done ? look.ink : look.mute} role="status" aria-live="polite" accessibilityLiveRegion="polite" style={{ marginTop: 6 }} testID={`need-${need.id}-status`}>
          {`${st.pending.label} · ${st.status.text}`}
        </Say>
      ) : null}
      <View style={styles.acts}>
        {choices.map((c, i) => (
          <Button key={c.label} name={c.label} kind={i === 0 ? "go" : "soft"} onPress={() => void (lockNow() !== "open" || a.choose(row, i))} testID={`need-${need.id}-choice-${i}`} />
        ))}
        {choices.length ? null : <Button name="Open in Discord" label={`Open in Discord: ${need.title}`} onPress={() => void Linking.openURL(row.link).catch(() => undefined)} testID={`need-${need.id}-open`} />}
      </View>
    </Plain>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 16 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 12 },
});
