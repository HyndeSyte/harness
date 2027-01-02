// Alerts on this device, at the end of Cain's page: whether they are on, in words, and the one button that changes it.
// Where they can't be on, it says why and shows no button.
import { usePathname, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { look, news, onAlertTap, sawQuestions, setNotes, sinceNow, turnOff, turnOn, useNotes, type Alerts as State, type Look } from "../alerts";
import { useCalendar } from "../calendar-live";
import { useSheet } from "../sheet";
import { SPACE, useTheme } from "../theme";
import { useLook } from "../look";
import { Button } from "./Page";
import { Say } from "./Say";
import { T } from "./Text";

export const WORDS: Record<State, string> = {
  on: "On for this device. An alert about a question never says what it is, and from 10 PM to 7 AM it waits until morning. Once calendar reminders are on, each one comes on time, at night too, and names its event when this device can read your calendar just then.",
  failing: "On for this device, but alerts aren't getting through: the last one wasn't delivered. New questions still show here and in Discord.",
  back: "Alerts are on for this device again. They had stopped here, so a question may have come with no alert.",
  off: "Off for this device. Turn them on to hear when Cain has a new question.",
  stopped: "Alerts stopped on this device. Turn them on again at the end of Cain's page. Until then no alert comes here, for a question or a calendar reminder.",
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

export const elsewhereLine = (names: string[]) => `Alerts stopped on another of your devices: ${names.join(", ")}. Open Cain there and turn them on again at the end of Cain's page. Until then no alert comes there, for a question or a calendar reminder.`;

const isOn = (s?: State) => s === "on" || s === "back" || s === "failing";

export function Alerts() {
  const ink = useLook();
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
    <View style={[styles.box, { borderColor: ink.line }]} testID="alerts">
      <View style={styles.words}>
        <Say as="strong" role="heading" aria-level={2} testID="sec-alerts">
          Alerts
        </Say>
        <View role="status" aria-live="polite" accessibilityLiveRegion="polite">
          <Say as="quiet" color={ink.mute} testID="alerts-line">
            {busy ? (on ? "Turning alerts off…" : "Turning alerts on…") : problem || (state ? WORDS[state] : "Checking…")}
          </Say>
          {others.length ? (
            <Say as="quiet" style={styles.else} testID="alerts-elsewhere">
              {elsewhereLine(others)}
            </Say>
          ) : null}
        </View>
      </View>
      {ready && state !== "blocked" ? <Button name={on ? "Turn off" : "Turn on"} label={on ? "Turn off alerts" : "Turn on alerts"} disabled={busy} onPress={() => void change()} testID="alerts-change" /> : null}
    </View>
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
  box: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md, borderTopWidth: 1, paddingVertical: 14 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  else: { marginTop: SPACE.sm },
  over: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14, marginTop: 14 },
});
