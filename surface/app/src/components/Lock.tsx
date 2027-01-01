// What stands in place of anything behind the lock (src/lock.ts): that it is locked, and the one button. It is given nothing
// about what it hides, so nothing of it can be on the page.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useAnswering, type Answering } from "../answering";
import { isComputer } from "../answers";
import { asksLine, inDiscord } from "../asks";
import { cap } from "../calendar";
import { config } from "../config";
import { hold, lockNow, unlock, useLock, watchAway, type State } from "../lock";
import type { One } from "../life";
import { useLook } from "../look";
import type { Row } from "../snapshot";
import { isBlind, type Job } from "../sums";
import { word } from "../time";
import { SetupCard, settable } from "./Answer";
import { useDiscord } from "./Discord";
import { Button, Page } from "./Page";
import { Press } from "./Press";
import { Say, SHEET_TITLE_ID } from "./Say";

export const LOCKED = "This is locked";
// Dev only: a stand-in for the passkey, which only works on the real site.
const pretend = (): Answering["prove"] => (require("../dev/fixture") as typeof import("../dev/fixture")).sampleProve();

// Until it is known whether this device has a lock, nothing says locked.
const useUnread = () => {
  const { phase, slow } = useAnswering();
  return phase === "loading" && !slow;
};
const who = () => (typeof navigator !== "undefined" && isComputer(navigator.userAgent, navigator.maxTouchPoints) ? "Your passkey" : "Face ID");
// many: they stand under a name that says more than one ("Cain has two questions").
export function lockWords(state: State, phase: Answering["phase"], can: boolean, many = false): string | null {
  if (can && many) return state === "failed" ? "They didn't open, so they are still locked." : `${who()} opens them for today.`;
  if (can) return state === "failed" ? "It didn't open, so it is still locked." : `${who()} opens it for today.`;
  if (phase === "loading" || phase === "busy") return null;
  if (phase === "off") return `This browser can't use a passkey here, so ${many ? "they stay" : "it stays"} locked.`;
  return `This device has no passkey for the site, so ${many ? "they stay" : "it stays"} locked here. To add one, tap Set up this device on Cain's page.`;
}
export function useDoor(many = false): { words: string | null; button: ReactNode; start: () => void } {
  const state = useLock();
  const { prove, phase, slow } = useAnswering();
  const ask = config.fixture ? pretend() : prove;
  if (slow) return { words: `This device's keys didn't load, so ${many ? "they stay" : "it stays"} locked.`, start: slow, button: <Button kind="go" name="Try again" onPress={slow} testID="unlock" /> };
  const words = lockWords(state, config.fixture ? "none" : phase, !!ask, many);
  // What a tap on something short does first: ask for the passkey, when there is one and the lock isn't open or asking.
  const start = () => void (ask && (lockNow() === "shut" || lockNow() === "failed") && unlock(ask));
  return { words, start, button: ask ? <Button kind="go" name={state === "failed" ? "Try again" : "Open it"} disabled={state === "asking"} onPress={() => void unlock(ask)} testID="unlock" /> : null };
}

export function LockedPage({ testID }: { testID: string }) {
  const { words, button } = useDoor();
  return (
    <Page finding={useUnread() ? "" : LOCKED} sub={words} testID={testID}>
      <View style={styles.act}>{button}</View>
    </Page>
  );
}
// The same inside a sheet, or beside what stays open on a page (heading: the sheet's own name).
export function LockedBlock({ sheet }: { sheet?: boolean }) {
  const look = useLook();
  const { words, button } = useDoor();
  if (useUnread()) return null;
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

// Under a list or a thing that is short of something (src/sums.ts): that it is locked, and the button. Nothing when all is there.
export const LockedSums = ({ of }: { of: readonly (One | Job)[] }) => (of.some(isBlind) ? <LockedRest /> : null);
// On Today, under rows of which n are locked: the one button there that opens them. acts: on how many no tap is taken until
// it is opened. With nothing more to read on any of them that is all it is for, and it says so.
export const LockedRows = ({ n, acts }: { n: number; acts: number }) => {
  const many = (n || acts) > 1;
  const name = n ? `${cap(word(n))} of these ${many ? "are" : "is"} locked` : `To act on ${many ? "these" : "this"}, open the lock`;
  return n || acts ? <Shut many={many} name={name} testID="locked-rows" /> : null;
};
export const LockedRest = ({ name = "The rest is locked" }: { name?: string }) => <Shut name={name} testID="locked-sums" />;
// In the place of Cain's questions while it is shut (src/asks.ts): how many, and the button. older: how many of them are on
// the older list, more: how many are held only in Discord, which opening shows nothing of. The way there is Discord: the one
// message, or his conversation (dm). It stands where the lock can't be opened, and always while any are only there. told: the
// page's finding has counted them, so the box says only which of them are locked and which are only in Discord.
const DISCORD = "https://discord.com/channels/@me";
export function LockedAsks({ rows, older = 0, more = 0, dm, told, named, part }: { told?: boolean; named?: boolean; part?: boolean; rows: readonly Row[]; older?: number; more?: number; dm?: string | null }) {
  const look = useLook();
  const { button } = useDoor();
  const a = useAnswering();
  const n = rows.length + older + more;
  const many = n > 1;
  const { go, oops } = useDiscord((!many && rows[0]?.link) || dm || DISCORD, "locked-failed");
  if (!n) return null;
  const shut = n - more; // what opening the lock shows
  const there = inDiscord(more, n);
  // named: every one is a question of Cain's, and nothing over it says so. part: the page counts more than these.
  const all = named ? (more ? `${cap(word(shut))} of Cain's questions ${shut > 1 ? "are" : "is"} locked` : n === 1 ? "Cain's question is locked" : `Cain's ${word(n)} questions are locked`) : more || part ? `${cap(word(shut))} ${part ? "of these " : ""}${shut > 1 ? "are" : "is"} locked` : n === 1 ? "It is locked" : n === 2 ? "Both are locked" : `All ${word(n)} are locked`;
  const waits = !!told && a.phase === "waiting" && settable(a); // a set-up's code is in sight whatever else is here
  const quiet = (name: string, onPress: () => void, testID: string, disabled = false) => (
    <Press onPress={onPress} disabled={disabled} testID={testID} style={styles.quiet}>
      <Say as="quiet" color={look.mute} style={{ textDecorationLine: "underline" }}>
        {name}
      </Say>
    </Press>
  );
  // On a device not set up yet the one button is that set-up, and Discord is a quiet line under it.
  if (told && shut && !button && settable(a))
    return (
      <View testID="private-ask" style={styles.setup}>
        <Say as="strong" style={{ marginBottom: 10 }} testID="locked-count">
          {[`${all}.`, there].filter(Boolean).join(" ")}
        </Say>
        <SetupCard rows={rows} force noneLine={`Set this device up once to open ${shut > 1 ? "them" : "it"}.`} />
        {quiet("Or open in Discord", go, "locked-discord")}
        {oops}
      </View>
    );
  const box = (
    <Shut
      many={(told ? shut : n) > 1}
      name={!told ? asksLine(n) : shut ? all : named ? `Cain's ${many ? `${word(n)} questions are` : "question is"} only in Discord.` : there!}
      testID="private-ask"
      there={told && !shut ? null : there}
      only={!shut}
      way={<Button name="Open in Discord" onPress={go} testID="locked-discord" />}
    >
      {oops}
      {told && !shut && !waits && settable(a) ? quiet(a.phase === "busy" ? "Setting up…" : "Or set this device up for later questions", a.setUp, "locked-setup", a.phase === "busy") : null}
      {told && !shut && !waits && a.error ? (
        <Say as="quiet" color={look.mute} role="alert">
          {a.error}
        </Say>
      ) : null}
    </Shut>
  );
  if (!waits) return box;
  return (
    <>
      {box}
      <View style={styles.setup}>
        <SetupCard rows={rows} force />
      </View>
    </>
  );
}
// way: what stands where the button would, on a device that can't open the lock. there: what the lock doesn't hold, in words,
// so the way stands whatever the lock does. only: it holds none of it, so nothing here offers to open it.
function Shut({ name, many, testID, way = null, there = null, only, children }: { name: string; many?: boolean; testID: string; way?: ReactNode; there?: string | null; only?: boolean; children?: ReactNode }) {
  const look = useLook();
  const door = useDoor(many);
  const button = only ? null : door.button;
  const words = [only ? null : door.words, there].filter(Boolean).join(" ") || null;
  if (useUnread()) return null;
  return (
    <View testID={testID} style={[styles.sums, { backgroundColor: look.soft }]}>
      <View style={styles.beside}>
        <View style={styles.told}>
          <Say as="strong">{name}</Say>
          {words ? (
            <Say as="quiet" color={look.mute} role="status">
              {words}
            </Say>
          ) : null}
        </View>
        {button}
        {only || there || (!button && words) ? way : null}
      </View>
      {children}
    </View>
  );
}

// What a sheet says of an item, or the lock in its place from the moment it shuts when the item is held (isHeld). What it hides isn't built until it is open.
export function Behind({ held, children }: { held: boolean; children: () => ReactNode }) {
  const lock = useLock();
  return held && lock !== "open" ? <LockedBlock sheet /> : <>{children()}</>;
}

// Held once by the app: tells the lock whose it is, before anything is drawn with that, and covers the page while it is out of sight.
export function LockWatch() {
  const { bg } = useLook();
  const { lock, phase } = useAnswering();
  // Watched once for as long as the app is up: a phone turns light and dark while it takes its pictures, and starting the
  // watch again then would drop the cover.
  const color = useRef(bg);
  useEffect(() => void (color.current = bg), [bg]);
  useLayoutEffect(() => (typeof document === "undefined" ? undefined : watchAway(() => color.current)), []);
  // Not before the keys are read, however long that takes: until then whose it is isn't known, and it stays as it is.
  const unread = phase === "loading";
  useLayoutEffect(() => (unread ? undefined : hold(lock)), [unread, lock?.device, lock?.passkey, lock?.free]);
  return null;
}

const styles = StyleSheet.create({
  act: { alignSelf: "flex-start", marginTop: 18 },
  sums: { borderRadius: 14, padding: 16, marginTop: 18 },
  beside: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 14 },
  told: { flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  setup: { marginTop: 18 },
  quiet: { alignSelf: "flex-start", justifyContent: "center", minHeight: 44 },
  title: { paddingRight: 48, marginTop: 10 },
});
