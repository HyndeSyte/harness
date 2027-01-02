import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useGoThing } from "../go";
import { useLook } from "../look";
import type { Ahead } from "../part";
import { useSheet } from "../sheet";
import { Head, OpenRow } from "./Page";
import { Say } from "./Say";

const FEW = 5;
// Days ahead under one name, the soonest first. note: what may be missing. With neither, nothing is here. A regular job has no page, so its row is only read.
export function Soon({ name, list, note, testID }: { name: string; list: readonly Ahead[]; note?: string | null; testID: string }) {
  const look = useLook();
  const goThing = useGoThing();
  const { openEvent } = useSheet();
  const [all, setAll] = useState(false);
  if (!list.length && !note) return null;
  const some = all || list.length <= FEW + 1 ? list : list.slice(0, FEW);
  const more = list.length - some.length;
  return (
    <View testID={testID}>
      <Head>{name}</Head>
      {note ? (
        <Say as="quiet" color={look.mute} testID={`${testID}-note`}>
          {note}
        </Say>
      ) : null}
      {some.map(({ k, name, under, t, e }, i) => {
        const last = !more && i === some.length - 1;
        if (t || e) return <OpenRow key={k} name={name} under={under} last={last} onPress={() => (t ? goThing(t) : openEvent({ k: e! }))} testID={`${testID}-${i}`} />;
        return (
          <View key={k} style={[styles.row, { borderColor: look.line, borderBottomWidth: last ? 0 : 1 }]} testID={`${testID}-${i}`}>
            <Say as="strong">{name}</Say>
            <Say as="quiet" color={look.mute}>
              {under}
            </Say>
          </View>
        );
      })}
      {more ? <OpenRow name={`${more} more`} last fold={false} onPress={() => setAll(true)} testID={`${testID}-more`} /> : null}
    </View>
  );
}
const styles = StyleSheet.create({ row: { minHeight: 56, paddingVertical: 10, justifyContent: "center" } });
