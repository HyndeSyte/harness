// One thing that needs him, with real answers under it when they can be sent from here. What can't be done here has no
// button: it opens where it can.
import type { ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { useAnswering } from "../answering";
import { rowStatus } from "../answers";
import type { Need, One } from "../life";
import { useLook } from "../look";
import { waitLine } from "../model";
import type { AnswerResult, Row } from "../snapshot";
import { ActRow } from "./Acts";
import { Button, OpenRow } from "./Page";
import { Say } from "./Say";

export interface Act {
  name: string;
  label?: string;
  onPress: () => void;
}

export function NeedRow({ need, row, results, now, open, acts, thing, today, last }: { need: Need; row?: Row; results?: readonly AnswerResult[]; now: Date; open?: () => void; acts?: readonly Act[]; thing?: One; today: string; last: boolean }) {
  if (row) return <AskRow need={need} row={row} results={results} now={now} last={last} />;
  if (acts?.length)
    return (
      <Plain need={need} last={last}>
        <View style={styles.acts}>
          {acts.map((a, i) => (
            <Button key={a.name} name={a.name} label={a.label} kind={i === 0 ? "go" : "soft"} onPress={a.onPress} testID={`need-${need.id}-act-${i}`} />
          ))}
        </View>
      </Plain>
    );
  if (open && thing) return <ActRow t={thing} today={today} last={last}>{(end) => <OpenRow name={need.title} under={need.line} onPress={open} last={end} testID={`need-${need.id}`} />}</ActRow>;
  if (open) return <OpenRow name={need.title} under={need.line} onPress={open} last={last} testID={`need-${need.id}`} />;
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
          <Button key={c.label} name={c.label} kind={i === 0 ? "go" : "soft"} onPress={() => a.choose(row, i)} testID={`need-${need.id}-choice-${i}`} />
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
