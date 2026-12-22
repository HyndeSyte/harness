// Alerts on this device, at the end of Home: whether they are on, in words, and the one button that changes it.
// Where they can't be on, it says why and shows no button.
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { look, onAlertTap, setOver, turnOff, turnOn, useOver, type Alerts as State, type Look } from "../alerts";
import { RADII, SPACE, elevate, useTheme } from "../theme";
import { Section } from "./Parts";
import { Press } from "./Press";
import { T } from "./Text";

export const WORDS: Record<State, string> = {
  on: "On for this device. An alert says only that Cain has a question, never what it is. From 10 PM to 7 AM alerts wait until morning.",
  failing: "On for this device, but alerts aren't getting through: the last one wasn't delivered. New questions still show here and in Discord.",
  off: "Off for this device. Turn them on to hear when Cain has a new question.",
  stopped: "Alerts stopped on this device. Turn them on again to hear when Cain has a new question.",
  notsetup: "Alerts aren't set up yet.",
  homescreen: "On iPhone and iPad, alerts only work in the Home Screen app. In Safari, tap Share, then Add to Home Screen, and open Cain from there.",
  unsupported: "This browser can't show alerts.",
  notready: "Alerts aren't ready on this device yet. Close the site and open it again.",
  blocked: "Alerts are blocked in this device's settings. Allow notifications for Cain there, then come back.",
  unknown: "Can't check alerts right now.",
};
const FAILED = "That didn't go through. Try again in a moment.";
export const OVER = "That question is already answered or no longer waiting, so there's nothing to do for it.";

const isOn = (s?: State) => s === "on" || s === "failing";

export function Alerts() {
  const theme = useTheme();
  const [now, setNow] = useState<Look | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const check = useCallback(() => void look().catch((): Look => ({ state: "unknown" })).then(setNow), []);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    check();
    // Back from the device's settings, say.
    const back = () => void (document.visibilityState === "visible" && check());
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [check]);
  if (Platform.OS !== "web") return null;
  const { state, ready } = now ?? {};
  const on = isOn(state);
  const change = async () => {
    if (!ready) return;
    setBusy(true);
    setFailed(false);
    const to = await (on ? turnOff(ready) : turnOn(ready));
    if (to === "failed") {
      const is = await look().catch((): Look => ({ state: "unknown" }));
      setNow(is);
      setFailed(isOn(is.state) === on);
    } else setNow({ state: to, ready });
    setBusy(false);
  };
  return (
    <>
      <Section title="Alerts" testID="sec-alerts" />
      <View style={[styles.box, elevate(theme, 0)]} testID="alerts">
        <View role="status" aria-live="polite" accessibilityLiveRegion="polite" style={styles.words}>
          <T variant="subhead" color={theme.muted} testID="alerts-line">
            {busy ? (on ? "Turning alerts off…" : "Turning alerts on…") : failed ? FAILED : state ? WORDS[state] : "Checking…"}
          </T>
        </View>
        {ready && state !== "blocked" ? (
          <Press onPress={() => void change()} label={on ? "Turn off alerts" : "Turn on alerts"} disabled={busy} testID="alerts-change" style={[styles.btn, { backgroundColor: theme.card, borderColor: theme.edge }]}>
            <T variant="subheadStrong">{on ? "Turn off" : "Turn on"}</T>
          </Press>
        ) : null}
      </View>
    </>
  );
}

// On Home, after a tap on an alert whose question is over.
export function AlertOver() {
  const theme = useTheme();
  const over = useOver();
  useEffect(() => {
    if (!over) return;
    const left = () => void (document.visibilityState === "hidden" && setOver(false));
    document.addEventListener("visibilitychange", left);
    return () => document.removeEventListener("visibilitychange", left);
  }, [over]);
  return (
    <View role="status" aria-live="polite" accessibilityLiveRegion="polite">
      {over ? (
        <T variant="subhead" style={[styles.over, { backgroundColor: theme.soft }]} testID="alert-over">
          {OVER}
        </T>
      ) : null}
    </View>
  );
}

// In the root: a tapped alert opens its question over whatever screen is open.
export function AlertTaps() {
  const router = useRouter();
  const path = usePathname();
  useEffect(() => onAlertTap(() => (path === "/question" ? router.setParams({ at: String(Date.now()) }) : router.push("/question"))), [path, router]);
  return null;
}

const styles = StyleSheet.create({
  box: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md, borderWidth: 1, borderRadius: RADII.row, paddingVertical: 14, paddingHorizontal: SPACE.lg },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  over: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, marginTop: 14 },
  btn: { borderWidth: 1, borderRadius: RADII.control, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
});
