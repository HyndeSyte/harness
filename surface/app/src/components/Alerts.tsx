// Alerts on this device, at the end of Home: whether they are on, in words, and the one button that changes it.
// Where they can't be on, it says why and shows no button.
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { look, news, onAlertTap, sawQuestions, setNotes, sinceNow, turnOff, turnOn, useNotes, type Alerts as State, type Look } from "../alerts";
import { useCalendar } from "../calendar-live";
import { useSheet } from "../sheet";
import { RADII, SPACE, elevate, useTheme } from "../theme";
import { Section } from "./Parts";
import { Press } from "./Press";
import { T } from "./Text";

export const WORDS: Record<State, string> = {
  on: "On for this device. An alert says only that Cain has a question, never what it is. From 10 PM to 7 AM alerts wait until morning.",
  failing: "On for this device, but alerts aren't getting through: the last one wasn't delivered. New questions still show here and in Discord.",
  back: "Alerts are on for this device again. They had stopped here, so a question may have come with no alert.",
  off: "Off for this device. Turn them on to hear when Cain has a new question.",
  stopped: "Alerts stopped on this device. Turn them on again to hear when Cain has a new question.",
  ended: "Alerts stopped on this device, and can't be turned on again right now. New questions still show here and in Discord.",
  notsetup: "Alerts aren't set up yet.",
  homescreen: "On iPhone and iPad, alerts only work in the Home Screen app. In Safari, tap Share, then Add to Home Screen, and open Cain from there.",
  unsupported: "This browser can't show alerts.",
  notready: "Alerts aren't ready on this device yet. Close the site and open it again.",
  blocked: "Alerts are blocked in this device's settings. Allow notifications for Cain there, then come back.",
  unknown: "Can't check alerts right now.",
};
const FAILED = "That didn't go through. Try again in a moment.";
export const FULL = "Too many devices have alerts on. Turn one off on another device first, then turn them on here.";
export const OVER = "That question is already answered or no longer waiting, so there's nothing to do for it.";

export const elsewhereLine = (names: string[]) => `Alerts stopped on another of your devices: ${names.join(", ")}. Open Cain there to turn them on again.`;

const isOn = (s?: State) => s === "on" || s === "back" || s === "failing";

export function Alerts() {
  const theme = useTheme();
  const [now, setNow] = useState<Look | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const check = useCallback(async () => {
    const still = sinceNow();
    const is = await look().catch((): Look => ({ state: "unknown" }));
    // He tapped meanwhile: what that did is what shows.
    if (!still()) return;
    setNow(is);
    setProblem("");
    // Told only while he is there to read it.
    if (document.visibilityState !== "visible") return;
    const fresh = await news(is);
    const lines = [fresh.here && is.state !== "on" ? WORDS[is.state] : "", fresh.elsewhere.length ? elsewhereLine(fresh.elsewhere) : ""].filter(Boolean);
    if (lines.length && still()) setNotes({ stopped: lines.join(" ") });
  }, []);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    void check();
    // Back from the device's settings, say.
    const back = () => void (document.visibilityState === "visible" && void check());
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [check]);
  if (Platform.OS !== "web") return null;
  const { state, ready, elsewhere } = now ?? {};
  const others = Object.keys(elsewhere ?? {});
  const on = isOn(state);
  const change = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem("");
    const to = await (on ? turnOff(ready) : turnOn(ready));
    if (to === "failed" || to === "full") {
      const is = await look().catch((): Look => ({ state: "unknown" }));
      setNow(is);
      setProblem(isOn(is.state) !== on ? "" : to === "full" ? FULL : FAILED);
    } else {
      setNow({ state: to, ready, elsewhere });
      setNotes({ stopped: null });
    }
    setBusy(false);
  };
  return (
    <>
      <Section title="Alerts" testID="sec-alerts" />
      <View style={[styles.box, elevate(theme, 0)]} testID="alerts">
        <View role="status" aria-live="polite" accessibilityLiveRegion="polite" style={styles.words}>
          <T variant="subhead" color={theme.muted} testID="alerts-line">
            {busy ? (on ? "Turning alerts off…" : "Turning alerts on…") : problem || (state ? WORDS[state] : "Checking…")}
          </T>
          {others.length ? (
            <T variant="subhead" style={styles.else} testID="alerts-elsewhere">
              {elsewhereLine(others)}
            </T>
          ) : null}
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

// At the top of Home: after a tap on an alert whose question is over, and once when alerts stopped somewhere.
export function AlertNotes() {
  const theme = useTheme();
  const { over, stopped } = useNotes();
  useEffect(() => {
    if (!over && !stopped) return;
    const left = () => void (document.visibilityState === "hidden" && setNotes(null));
    document.addEventListener("visibilitychange", left);
    return () => document.removeEventListener("visibilitychange", left);
  }, [over, stopped]);
  return (
    <View role="status" aria-live="polite" accessibilityLiveRegion="polite">
      {over ? (
        <T variant="subhead" style={[styles.over, { backgroundColor: theme.soft }]} testID="alert-over">
          {OVER}
        </T>
      ) : null}
      {stopped ? (
        <T variant="subhead" style={[styles.over, { backgroundColor: theme.soft }]} testID="alert-stopped">
          {stopped}
        </T>
      ) : null}
    </View>
  );
}

// In the root: a tapped alert opens its question over whatever screen is open. A reminder's opens its event's sheet there;
// with no days here to show it from, or another sheet up, which may hold words he hasn't sent, his days open behind it.
export function AlertTaps() {
  const router = useRouter();
  const path = usePathname();
  const { open, openEvent } = useSheet(), here = !!useCalendar().days;
  useEffect(
    () =>
      onAlertTap(
        () => (path === "/question" ? router.setParams({ at: String(Date.now()) }) : router.push("/question")),
        (k) => (k && here && !open ? openEvent({ k }) : path === "/days" ? undefined : router.push("/days")),
      ),
    [path, router, here, open, openEvent],
  );
  return null;
}

// The questions a screen shows, once he has looked: on screen within a minute of a sign of him (opening it, coming
// back, a touch or a key, or an alert's tap: `tap` is its mark), never one that came to a page left open. Said once for
// each.
const LOOKING_MS = 60_000;
// After one that couldn't be said, the next try waits this long, twice as long each time.
const AGAIN_MS = 30_000;
const SIGNS = ["visibilitychange", "pointerdown", "keydown"];
export function useSaw(ids: string[], tap?: string) {
  const path = usePathname();
  const own = useRef(path).current;
  const sign = useRef(Date.now());
  const told = useRef(new Set<string>()).current;
  const wait = useRef({ until: 0, tries: 0 }).current;
  const all = ids.join();
  useEffect(() => void (sign.current = Date.now()), [tap]);
  useEffect(() => {
    // A screen under another one is still there, but not looked at.
    if (Platform.OS !== "web" || path !== own || !all) return;
    const now = all.split(",");
    const tell = () => {
      if (document.visibilityState !== "visible" || Date.now() - sign.current > LOOKING_MS || Date.now() < wait.until || now.every((id) => told.has(id))) return;
      for (const id of now) told.add(id);
      void sawQuestions(now).then((ok) => {
        Object.assign(wait, ok ? { until: 0, tries: 0 } : { until: Date.now() + AGAIN_MS * 2 ** Math.min(wait.tries, 6), tries: wait.tries + 1 });
        if (!ok) for (const id of now) told.delete(id);
      });
    };
    const seen = () => {
      if (document.visibilityState === "visible") sign.current = Date.now();
      tell();
    };
    tell();
    for (const s of SIGNS) document.addEventListener(s, seen);
    return () => SIGNS.forEach((s) => document.removeEventListener(s, seen));
  }, [all, own, path, told, wait]);
}

const styles = StyleSheet.create({
  box: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md, borderWidth: 1, borderRadius: RADII.row, paddingVertical: 14, paddingHorizontal: SPACE.lg },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  else: { marginTop: SPACE.sm },
  over: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, marginTop: 14 },
  btn: { borderWidth: 1, borderRadius: RADII.control, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
});
