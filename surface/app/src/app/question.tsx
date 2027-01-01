import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { alerted, clearAlert, setNotes } from "../alerts";
import { useSaw } from "../components/Alerts";
import { AnswerBlock } from "../components/Answer";
import { LockedAsks } from "../components/Lock";
import { Empty, LinkRow, WaitCard } from "../components/Parts";
import { Say } from "../components/Say";
import { Screen } from "../components/Screen";
import { useBoard } from "../data";
import { useLock } from "../lock";
import { askId, liveAsks, needCount } from "../model";
import { useNeeds } from "../needs-live";

// Where a tapped alert lands: the question it was about, alone. The alert itself names none, so the Worker is asked
// which, beside a fresh view. One no longer waiting goes to Home, which says so; when that can't be known (no view
// from the site since the tap, or an old one), everything that needs him opens instead, with its own line saying what
// is wrong. It counts as opened only once it is on screen.
export default function Question() {
  const state = useBoard();
  const router = useRouter();
  // Each tap has its own mark, so a second alert looks again.
  const { at } = useLocalSearchParams<{ at?: string }>();
  const [ids, setIds] = useState<string[] | null | undefined>(undefined);
  const [tapped, setTapped] = useState(0);
  const { board, condition, loadedAt = 0, refresh } = state;
  useEffect(() => {
    let here = true;
    setIds(undefined);
    setTapped(Date.now());
    setNotes({ over: false }); // that was about an alert before this one
    void Promise.all([alerted(), refresh()]).then(([last]) => here && setIds(last));
    return () => {
      here = false;
    };
  }, [at]);
  const open = board && ids ? liveAsks(board).filter((w) => ids.includes(askId(w))) : [];
  const plain = useLock() === "open" ? open : [];
  useSaw(plain.map(askId), at);
  // The danger and the day of his thing a question is about, as Needs you says them: over the locked box, or on its card.
  const { under } = useNeeds();
  const held = plain.length ? null : under(open.map((w) => w.item), open.length);
  // A view that came since the tap, whole and not old. Any other may be from before the question.
  const known = !!ids && loadedAt >= tapped && condition === "ready" && !board?.waitingMore;
  const [found, setFound] = useState(false);
  useEffect(() => {
    if (ids === undefined) return setFound(false);
    if (open.length) return setFound(true);
    // Answered here just now: its card has done its work, and the line about it stays.
    if (found) return;
    // A moment for the fresh view to be drawn before it is judged.
    const t = setTimeout(() => {
      if (!known) return router.replace("/needs-you");
      void clearAlert(ids, ids);
      setNotes({ over: !!ids.length });
      router.dismissTo("/");
    }, 300);
    return () => clearTimeout(t);
  }, [ids, open.length, known, found]);
  return (
    <Screen state={state} barTitle="Cain's question" heading={() => (open.length > 1 ? "Cain's questions" : "Cain's question")} testID="question">
      {(b) =>
        open.length || found ? (
          <View style={styles.cards}>
            <AnswerBlock rows={liveAsks(b)} results={b.answers} now={state.now} locked={open.length > plain.length} />
            {held ? <Say testID="locked-under">{held}</Say> : null}
            <LockedAsks rows={plain.length ? [] : open} dm={b.dmLink} />
            {plain.map((w) => (
              <WaitCard key={w.link} under={under([w.item])} wait={w} now={state.now} results={b.answers} />
            ))}
            {open.length ? null : <Empty testID="question-over">Nothing more is needed here.</Empty>}
            {needCount(b) > open.length ? <LinkRow title="Everything that needs you" label="Everything that needs you" onPress={() => router.push("/needs-you")} testID="question-all" /> : null}
          </View>
        ) : (
          <Empty testID="question-looking">Finding the question…</Empty>
        )
      }
    </Screen>
  );
}

const styles = StyleSheet.create({ cards: { gap: 12, marginTop: 18 } });
