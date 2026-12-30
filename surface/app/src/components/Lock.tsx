// What stands in place of anything behind the lock (src/lock.ts): that it is locked, and the one button. It is given nothing
// about what it hides, so nothing of it can be on the page.
import { useEffect, useRef, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { Duty } from "../../../shared/life";
import { useAnswering, type Answering } from "../answering";
import { config } from "../config";
import { isLocked, shut, unlock, useLock, watchAway, type State } from "../lock";
import type { One } from "../life";
import { useLook } from "../look";
import { isHidden } from "../sums";
import { Button, Page } from "./Page";
import { Say } from "./Say";
import { SHEET_TITLE_ID } from "./Sheets";

export const LOCKED = "This is locked";
// Dev only: a stand-in for the passkey, which only works on the real site.
const pretend = (): Answering["prove"] => (require("../dev/fixture") as typeof import("../dev/fixture")).sampleProve();

export function lockWords(state: State, phase: Answering["phase"], can: boolean): string | null {
  if (can) return state === "failed" ? "It didn't open, so it is still locked." : "It opens with Face ID or Windows Hello, and shuts when you have been away for two minutes.";
  if (phase === "loading" || phase === "busy") return null;
  if (phase === "off") return "This browser can't use a passkey here, so it stays locked.";
  return "This device has no passkey for the site, so it stays locked here. Answer from here, on Cain's page, sets one up.";
}
function useDoor(): { words: string | null; button: ReactNode } {
  const state = useLock();
  const { prove, phase } = useAnswering();
  const ask = config.fixture ? pretend() : prove;
  const words = lockWords(state, config.fixture ? "none" : phase, !!ask);
  return { words, button: ask ? <Button kind="go" name={state === "failed" ? "Try again" : "Open it"} disabled={state === "asking"} onPress={() => void unlock(ask)} testID="unlock" /> : null };
}

export function LockedPage({ testID }: { testID: string }) {
  const { words, button } = useDoor();
  return (
    <Page finding={LOCKED} sub={words} testID={testID}>
      <View style={styles.act}>{button}</View>
    </Page>
  );
}
// The same inside a sheet, or beside what stays open on a page (heading: the sheet's own name).
export function LockedBlock({ sheet }: { sheet?: boolean }) {
  const look = useLook();
  const { words, button } = useDoor();
  return (
    <View testID="locked">
      <Say as="head" nativeID={sheet ? SHEET_TITLE_ID : undefined} role="heading" aria-level={2} style={sheet ? styles.title : null}>
        {LOCKED}
      </Say>
      {words ? (
        <Say color={look.mute} role="status">
          {words}
        </Say>
      ) : null}
      <View style={styles.act}>{button}</View>
    </View>
  );
}

// Under a list or a thing whose amounts are taken out: that they are locked, and the button. Nothing when none is.
export function LockedSums({ of }: { of: readonly (One | Duty)[] }) {
  const look = useLook();
  const { words, button } = useDoor();
  if (!of.some(isHidden)) return null;
  return (
    <View testID="locked-sums" style={[styles.sums, { backgroundColor: look.soft }]}>
      <Say as="strong">The amounts are locked</Say>
      {words ? (
        <Say as="quiet" color={look.mute} role="status">
          {words}
        </Say>
      ) : null}
      <View style={styles.act}>{button}</View>
    </View>
  );
}

// In place of a question that is shut (useShut in src/asks.ts): that there is one, and the button.
export function PrivateAsk({ name }: { name: string }) {
  const look = useLook();
  const { words, button } = useDoor();
  return (
    <View testID="private-ask" style={[styles.sums, { backgroundColor: look.soft, marginTop: 0 }]}>
      <Say as="strong">{name}</Say>
      {words ? (
        <Say as="quiet" color={look.mute} role="status">
          {words}
        </Say>
      ) : null}
      <View style={styles.act}>{button}</View>
    </View>
  );
}

// A sheet's content, or the lock in its place. What it hides is not even built until the lock is open.
export function Behind({ area, children }: { area: string | null | undefined; children: () => ReactNode }) {
  const lock = useLock();
  return isLocked(area) && lock !== "open" ? <LockedBlock sheet /> : <>{children()}</>;
}

// Held once by the app: shuts the lock after two minutes away or when this device's passkey goes or changes, and covers the page while it is out of sight.
export function LockWatch() {
  const { bg } = useLook();
  const { id, prove } = useAnswering();
  const has = !!prove;
  useEffect(() => shut, [id, has]);
  // Watched once for as long as the app is up: a phone turns light and dark while it takes its pictures, and starting the
  // watch again then would drop the cover and forget when he left.
  const color = useRef(bg);
  useEffect(() => void (color.current = bg), [bg]);
  useEffect(() => (typeof document === "undefined" ? undefined : watchAway(() => color.current)), []);
  return null;
}

const styles = StyleSheet.create({
  act: { alignSelf: "flex-start", marginTop: 18 },
  sums: { borderRadius: 14, padding: 16, marginTop: 18 },
  title: { paddingRight: 48, marginTop: 10 },
});
