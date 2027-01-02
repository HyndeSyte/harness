// His taps on a screen: the buttons on a thing's sheet and page, a row's one button, and the line under the page that says
// how the last one stands. What each button does and says comes from src/act-say.ts, and the sending from src/acts.tsx.
// No button is drawn for a thing that isn't whole on the page: its sheet has the way to open it, and then they are there.
import { usePathname, useRouter } from "expo-router";
import { createElement, useContext, useRef, useState, type ComponentProps, type ReactNode, type Ref } from "react";
import { Platform, StyleSheet, View, type HostInstance, type StyleProp, type ViewStyle } from "react-native";
import { ACT_WHY, type ActOn } from "../../../shared/act";
import { canUndo, isUnseen, type Kept, undone, UNSEEN_MAX } from "../act-keep";
import { afterPick, ALL_DONE, can, dayNo, DID, FAILED, hasStep, isFresh, later, named, noLater, NO_UNDO, OFFER, type Offer, offered, rowOffer, soon, tapLine, underLine, wentLine } from "../act-say";
import { type Acts, type Fail, useActs, useSeen } from "../acts";
import { plusDays } from "../calendar";
import { holder, onDay, type One, stepTurn, turnOf } from "../life";
import { useThings } from "../life-now";
import { isLocked, useLock, type State } from "../lock";
import { useLook } from "../look";
import { useSheet } from "../sheet";
import { hidden, isBlind, NO_NAME } from "../sums";
import { LockedSums } from "./Lock";
import { ARROW } from "./Arrow";
import { Button, OpenRow } from "./Page";
import { Say } from "./Say";
import { Turn } from "./Track";
import { FontScale } from "./Text";

const DAY = 86_400_000;
/** The taps that may be on a screen now: while the lock isn't open, none on a thing that is held back, not even that there is one. */
export const inSight = (acts: Acts, lock: State): readonly Kept[] => (lock === "open" ? acts.all : acts.all.filter((r) => !acts.shut(r.thing)));
// But for the last one, for two minutes, when it was made on a whole thing that is held back since, as a pick takes the mark
// off: the thing goes dark under his finger, so how the tap stands is said, unnamed, in the same words whatever he tapped. A no
// stays until it was seen by name, with the lock open.
const wentDark = (acts: Acts, lock: State, k?: string, old = false): Kept | null => {
  const of = lock === "open" ? [] : acts.all.filter((r) => (!k || r.thing.k === k) && (!old || r.state === "refused"));
  return (old ? of : of.slice(0, 1)).find((r) => acts.now - (r.state === "refused" ? r.shown ?? acts.now : r.heard ?? r.at) < 2 * 60_000 && acts.went(r)) ?? null;
};

/** The words for how a tap stands. `of`: the one they are about: then a refusal is seen here (useSeen). Its name has to be in this box
 *  with them: over them, as `name`, or in the words. */
export const Told = ({ of, name, style, ...rest }: Omit<ComponentProps<typeof Say>, "style"> & { of?: Kept | null; name?: string; style?: StyleProp<ViewStyle> }) => (
  <View ref={useSeen(of)} style={[styles.told, style]}>
    {name ? <Say as="ask">{name}</Say> : null}
    <Say role="status" aria-live="polite" accessibilityLiveRegion="polite" {...rest} />
  </View>
);
// Kept on the page from the start, so a screen reader hears each change of it, and takes the focus of a button that went.
// A no is said with the name over it here too, as the page's title may have scrolled away.
function Line({ children, of, name, under, boxRef, testID }: { children?: string | null; of?: Kept | null; name?: string; under?: ReactNode; boxRef?: Ref<HostInstance>; testID: string }) {
  return (
    <View ref={boxRef} tabIndex={-1} style={children ? styles.line : null}>
      <Told of={of} name={of?.state === "refused" ? name : undefined} as="strong" style={children ? styles.words : null} testID={testID}>
        {children ?? ""}
      </Told>
      {under}
    </View>
  );
}
const undoOf = (acts: Acts, r: Kept, name: string, testID: string, then?: () => void) =>
  acts.on && canUndo(r, acts.all, acts.now) ? (
    <Button
      name="Undo"
      label={`Undo: ${name}`}
      onPress={() => {
        void acts.undo(r);
        then?.();
      }}
      testID={testID}
    />
  ) : null;

// The whole set, with how the last tap on it stands. Of a thing that isn't whole here: only the way to open it. `choose` is the question's own page: it draws the options, each with the button
// it is given for it and, under the one that asks for a day, the days. How his tap stands is over them, and what else he may say to it follows them. `led`: the pick that page leads with, so it isn't said again here: only that Cain has it.
// `under`: they stand under the step that is on, in the list of its steps, and it says the same as the next step, which isn't said again.
// `around`: puts them in that list, and what ends the whole thing under it.
// The button in the colour for pressing is on what is his to do, and on nothing that Cain or someone else has.
export function ThingActs({ t, today, choose, led, under, around = (all, whole) => <>{all}{whole}</> }: { t: One; today: string; choose?: (pick: (i: number) => ReactNode, days: { of: number; list: ReactNode } | null) => ReactNode; led?: Kept; under?: boolean; around?: (acts: ReactNode, whole: ReactNode) => ReactNode }) {
  const acts = useActs();
  const look = useLook();
  const line = useRef<HostInstance>(null);
  // Which one a day is being picked for: putting it off, or an option that asks for one.
  // It closes where the thing or its choice changes: another option may stand in that place.
  const [asked, setAsked] = useState<{ on: "later" | number; of: string } | null>(null);
  const of = JSON.stringify([t.k, t.choice]), days = asked?.of === of ? asked.on : null;
  const setDays = (on: "later" | number | null) => setAsked(on === null ? null : { on, of });
  if (asked && asked.of !== of) setAsked(null);
  const lock = useLock(), open = lock === "open";
  const blind = isBlind(t), dark = blind ? (wentDark(acts, lock, t.k) ?? wentDark(acts, lock, t.k, true)) : null;
  const last = acts.all.find((r) => r.thing.k === t.k);
  const show = last && (isFresh(last, acts.now) || (last.state === "applied" && acts.now - last.at < DAY && canUndo(last, acts.all, acts.now))) ? last : (led ?? null);
  // An older no he hasn't seen is said too, whatever came after it.
  const older = acts.all.filter((r) => r.thing.k === t.k && r !== show && r.state === "refused" && isFresh(r, acts.now));
  const fail = acts.fail?.find((f) => f.thing.k === t.k);
  const putOff = days === "later" && !blind && offered(t, today).first.includes("later");
  if (days === "later" && !putOff) setDays(null);
  // With nothing to press, the options are there to read.
  const bare = choose?.(() => null, null);
  if (blind) {
    if (!dark && !fail) return <>{bare}<LockedSums of={[t]} /></>;
    return (
      <View>
        {bare}
        <Line boxRef={line} testID="tap-line">
          {fail ? FAILED[fail.kind] : wentLine(dark!, acts.all, acts.now, today)}
        </Line>
        <LockedSums of={[t]} />
      </View>
    );
  }
  if (!acts.on && !show && !fail && !older.length) return <>{bare}{around(null, null)}</>;
  const settle = () => {
    setDays(null);
    if (Platform.OS === "web") line.current?.focus();
  };
  const go = (on: ActOn) => {
    settle();
    void acts.tap(on, t.k);
  };
  const held = !acts.on || acts.held(t.k);
  const said = (r: Kept) => underLine(tapLine(r, acts.all, acts.now, today, t, open), t, today);
  const name = t.t;
  const first = holder(t) === "me" ? "go" : "soft";
  // Two that read the same are told apart by their place in the row of them.
  const called = (i: number) => (picks.some((o, j) => j !== i && o.t === picks[i].t) ? `Choice ${i + 1}: ${picks[i].t}` : picks[i].t);
  // Once he said none of these, they are Cain's to change: they stay to read, and Undo brings their buttons back.
  const picks = choose && !t.end && !t.told ? (t.choice?.opts ?? []) : [];
  const set = offered(t, today);
  const [rest, apart] = [set.first, set.apart].map((some) => some.filter((o) => !picks.length || o !== "done"));
  // The words "I did this" is about, right over it. They stay while a tap waits, so nothing moves.
  const step = acts.on && hasStep(t, today) ? t.next : null;
  // Of what is set aside, its first button is another day, and the colour is on the one that brings it back.
  const lead = rest[0] === "later" && rest[1] === "back" ? "back" : rest[0];
  const choices = !held && holder(t) !== "wait" ? picks : [], asks = typeof days === "number" && choices[days]?.day ? days : null;
  // By all of it too: a finger on one as a new list comes must not come up on another, and two may have one name. It reads Pick under its option's name, and is called by that name.
  const pick = (i: number) => {
    const o = choices[i];
    return o ? <Button key={`${i} ${JSON.stringify(o)}`} name="Pick" label={`Pick: ${called(i)}`} kind={i === t.choice!.pick ? first : "soft"} expanded={o.day && days === i} onPress={() => (o.day ? setDays(days === i ? null : i) : go({ act: "pick", pick: String(i) }))} testID={`pick-${i}`} /> : null;
  };
  const list = asks === null ? null : { of: asks, list: <Days key={asks} ask={`${called(asks)}: which day?`} t={t} today={today} on={(day) => ({ act: "pick", pick: String(asks), day })} go={go} /> };
  const button = (o: Exclude<Offer, "later">, kind: "go" | "soft" | "quiet") => {
    const says = o === "done" && apart.length ? ALL_DONE : OFFER[o];
    return <Button key={`${o} ${o === "step" ? t.next : name}`} name={says} label={`${says}: ${o === "step" ? t.next : name}`} kind={kind} onPress={() => go({ act: o })} testID={`act-${o}`} />;
  };
  return around(
    <View testID="thing-acts">
      <Line boxRef={line} of={fail ? null : show} name={name} testID="tap-line" under={show ? undoOf(acts, show, name, "tap-undo", settle) : null}>
        {fail ? FAILED[fail.kind] : show && show === led && show.state === "applied" && !undone(show, acts.all) ? afterPick(show, today, t) : show ? said(show) : null}
      </Line>
      {older.map((r) => (
        <Line key={r.id} of={r} name={name} testID="tap-older">
          {`An earlier tap: ${said(r)}`}
        </Line>
      ))}
      {choose?.(pick, list)}
      {step && !under ? (
        <View style={styles.step} testID="step">
          {stepTurn(t, today) === turnOf(t, today) ? <Say as="small" color={look.mute}>Next step</Say> : <View style={styles.acts}><Turn t={t} today={today} /></View>}
          <Say as="strong">{step}</Say>
        </View>
      ) : null}
      {held ? null : (
        <>
          {picks.length && holder(t) === "wait" ? <Say as="quiet" style={styles.can} testID="picks-wait">{ACT_WHY.waits}</Say> : null}
          <View style={styles.acts}>
            {picks.length ? <Button key={`none ${JSON.stringify(t.choice)}`} name="None of these" label="None of these: Cain looks again" onPress={() => go({ act: "pick", pick: "none" })} testID="pick-none" /> : null}
            {rest.map((o) =>
              o === "later" ? (
                <Button key={o} name={picks.length ? "Ask me on a day" : OFFER.later} label={`${picks.length ? "Ask me on a day" : OFFER.later}: ${name}`} expanded={days === "later"} onPress={() => setDays(days === "later" ? null : "later")} testID="act-later" />
              ) : (
                button(o, o === lead && !picks.length && o !== "take" ? first : "soft")
              ),
            )}
          </View>
          {noLater(t, today, !!choose) ? (
            <Say as="quiet" color={look.mute} style={styles.can} testID="no-later">
              {noLater(t, today, !!choose)}
            </Say>
          ) : null}
          {rest.includes("take") && t.can ? (
            <Say as="quiet" color={look.mute} style={styles.can} testID="cain-can">
              {`What Cain can do: ${t.can}`}
            </Say>
          ) : null}
          {putOff ? <Days t={t} today={today} on={later} go={go} /> : null}
        </>
      )}
    </View>,
    held || !apart.length ? null : (
      <View style={styles.apart} testID="apart">
        <Say as="small" color={look.mute}>
          The whole thing
        </Say>
        <View style={styles.acts}>{apart.map((o) => (o === "later" ? null : button(o, "quiet")))}</View>
      </View>
    ),
  );
}

function Days({ t, today, on, go, ask }: { ask?: string; t: One; today: string; on: (day: string) => ActOn; go: (on: ActOn) => void }) {
  const off = on === later, put = (day: string) => go(on(day));
  const look = useLook();
  const [day, setDay] = useState("");
  const [no, setNo] = useState<string | null>(null);
  const field = (e: { target: { value: string } }) => {
    setDay(e.target.value);
    setNo(null);
  };
  return (
    <View style={[styles.days, { borderColor: look.line }]} testID="days">
      <Say as="strong">{ask ?? "When should it come back?"}</Say>
      <View style={styles.acts}>
        {soon(t, today, on).map((d) => (
          <Button key={d.day} name={d.name} label={`${d.name}, ${onDay(d.day, today)}`} onPress={() => put(d.day)} testID={`day-${d.day}`} />
        ))}
      </View>
      {Platform.OS === "web" ? (
        <View style={styles.other}>
          {createElement("label", { htmlFor: "back-on", style: { color: look.ink } }, <Say as="quiet">Another day</Say>)}
          <View style={styles.acts}>
            {createElement("input", {
              id: "back-on", type: "date", value: day, min: off ? plusDays(today, 1) : today, onChange: field, "data-testid": "day-field", "aria-describedby": no ? "day-no" : undefined,
              style: { minHeight: 46, minWidth: 160, fontSize: 17, padding: "0 12px", borderRadius: 12, border: `1px solid ${look.mute}`, color: look.ink, backgroundColor: look.bg, colorScheme: look.dark ? "dark" : "light", boxSizing: "border-box" },
            })}
            <Button
              name={off ? "Put it off" : "Pick this day"}
              onPress={() => {
                const why = day ? dayNo(t, day, today, on) : "Pick a day first.";
                if (why) setNo(why);
                else put(day);
              }}
              testID="day-put"
            />
          </View>
          {no ? (
            <Say as="quiet" role="alert" nativeID="day-no" testID="day-no">
              {no}
            </Say>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

type RowAct = "step" | "done" | "back" | "gone";
// The least its words and their arrow are left with beside a button, at the page's own text size. With less, the button goes under them.
export const WORDS = 150 + ARROW;
// A row with its one button at its right, level with its name, and none when it is short: the row opens the sheet. While its tap is on the way, the word for that stands there instead.
// gone: the page of what is set aside, where a row has its other way out as well. children: the row, told whether it is the last,
// and whether its button is for its next step: it has to say that step then.
export function ActRow({ t, today, last, gone = false, children }: { t: One; today: string; last: boolean; gone?: boolean; children: (last: boolean, step: boolean) => ReactNode }) {
  const acts = useActs();
  const look = useLook();
  const scale = useContext(FontScale);
  const spot = useRef<HostInstance>(null);
  const waiting = t.cut === "shut" ? undefined : acts.all.find((r) => r.thing.k === t.k && r.state === "waiting");
  const fits = acts.on && !isBlind(t) ? rowOffer(t, today) : null;
  const o = waiting || acts.held(t.k) ? null : fits;
  const go = (act: RowAct) => {
    void acts.tap({ act }, t.k);
    if (Platform.OS === "web") spot.current?.focus();
  };
  const button = (act: RowAct, id: string) => <Button key={`${act} ${act === "step" ? t.next : t.t}`} name={act === "step" ? DID : OFFER[act]} label={act === "step" ? `${DID}: ${t.next}, ${t.t}` : `${OFFER[act]}: ${t.t}`} onPress={() => go(act)} testID={`${id}-${t.k}`} />;
  const under = !!waiting || !!o;
  return (
    <View style={under ? [styles.row, { borderColor: look.line, borderBottomWidth: last ? 0 : 1 }] : null} testID={under ? `acted-${t.k}` : undefined}>
      <View style={under ? { flexGrow: 1, flexShrink: 1, flexBasis: WORDS * scale } : null}>{children(last || under, fits === "step")}</View>
      <View ref={spot} tabIndex={-1} style={under ? [styles.side, gone ? styles.both : null] : null}>
        {waiting ? (
          <Say as="quiet" color={look.mute} style={{ flexShrink: 1 }} testID={`act-${t.k}-line`}>
            {tapLine(waiting, acts.all, acts.now, today, t)}
          </Say>
        ) : null}
        {o ? button(o, "act") : null}
        {gone && o === "back" && can(t, { act: "gone" }, today) ? button("gone", "gone") : null}
      </View>
    </View>
  );
}

// How his last tap stands, under the page wherever he is, with Undo beside it. It takes its own room and covers nothing,
// and with nothing to say takes none: only the empty line a screen reader listens to stays.
export function TapBar() {
  const acts = useActs();
  const look = useLook();
  const lock = useLock();
  const path = usePathname();
  const router = useRouter();
  const { open } = useSheet();
  const { things } = useThings();
  const fresh = inSight(acts, lock).find((r) => isFresh(r, acts.now));
  // An older no on one that went dark is only counted behind a newer tap, but said on the list of taps, which leaves it out.
  const dark = wentDark(acts, lock) ?? (fresh && path !== "/taps" ? null : wentDark(acts, lock, "", true));
  const last = dark ?? fresh;
  // A sheet lies over it. The question's own page says what is of its own thing.
  const mine = (k: string) => open || (path === `/decide/${k}` && !!things?.some((t) => t.k === k && (lock === "open" || !isLocked(t.a))));
  // The last tap's line is the last, with its Undo beside it, or what failed on its thing. What failed on another is over that, by its name.
  // Past the two newest it is counted, and the list of taps says each.
  const failed = acts.fail?.filter((f) => !mine(f.thing.k)) ?? [], fails = path === "/taps" ? failed : failed.slice(0, 2), own = fails.find((f) => f.thing.k === last?.thing.k);
  const said = ({ kind, thing: { k } }: Fail) => {
    const its = inSight(acts, lock).find((r) => r.thing.k === k), it = things?.find((t) => t.k === k) ?? (its && hidden(its.thing, lock === "open" ? "open" : "shut"));
    const whose = it && it.t !== NO_NAME[it.a] && (lock === "open" || !isLocked(it.a)) ? it.t : "On something else";
    return `${fails.length > 1 || (last && !own) ? `${whose}: ` : ""}${FAILED[kind]}`;
  };
  const line = last && !own && !mine(last.thing.k) && (path !== "/taps" || dark) ? last : null, here = things?.find((t) => t.k === last?.thing.k);
  const name = last ? named(last, lock === "open" ? "open" : "shut") : "";
  const says = own ? said(own) : !line ? "" : dark ? wentLine(dark, acts.all, acts.now, acts.today) : `${name}: ${tapLine(line, acts.all, acts.now, acts.today, here, false, lock !== "open" && !here)}`;
  const lines = [...fails.filter((f) => f !== own).map(said), says].filter((s) => s || !fails.length), end = lines.length - 1;
  const back = line ?? (own && own.kind !== "tap" && (own.kind !== "missed" || last?.state === "waiting") ? last : null);
  const more = acts.all.filter((r) => r !== line && isUnseen(r, acts.now) && (lock === "open" || !acts.shut(r.thing) || acts.went(r))).length + failed.length - fails.length, count = `${more}${more < UNSEEN_MAX - 1 ? "" : "+"} more to see`;
  const undo = back && !acts.short(back) ? undoOf(acts, back, name, "tap-bar-undo") : null, shut = !!back && acts.short(back) && acts.on && canUndo(back, acts.all, acts.now);
  // The way to the list takes room from the words, so it stands here only where the list says more than they do: others he hasn't seen, or, with no Undo here, why not, or the way to open it.
  const way = more || (!undo && (line ? dark || (shut && here) || line.state === "refused" : fails.some((f) => f.kind !== "tap")));
  return (
    <View style={lines[0] ? [styles.bar, { backgroundColor: look.bg, borderColor: look.line }, fails.length > 2 ? styles.many : null] : null} testID={lines[0] ? "tap-bar" : undefined}>
      {lines.map((s, i) => (
        <Told key={i} of={i < end || dark ? null : line} as="quiet" style={s ? [styles.brief, i < end ? styles.over : null] : null} testID={!i ? "tap-bar-line" : i < end ? "tap-bar-also" : "tap-bar-kept"}>
          {s}
        </Told>
      ))}
      {undo}
      {shut && !here ? <Say as="quiet" testID="tap-bar-no-undo">{NO_UNDO}</Say> : null}
      {lines[0] && way ? <Button name={more ? count : "Last taps"} label={`Your last taps${more ? `, ${count}` : ""}`} onPress={() => router.push("/taps")} testID="tap-bar-all" /> : null}
    </View>
  );
}

/** The way to the list of them, at the foot of a page. Only when there is one he may see there. */
export function TapsRow() {
  const acts = useActs();
  const lock = useLock();
  const router = useRouter();
  if (!inSight(acts, lock).length) return null;
  return <OpenRow name="Your last taps" last onPress={() => router.push("/taps")} testID="taps" />;
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12, marginTop: 14 },
  words: { flexGrow: 1, flexShrink: 1, flexBasis: 160 },
  told: { gap: 2 },
  brief: { flexGrow: 1, flexShrink: 1, flexBasis: 110 },
  over: { flexBasis: "100%" },
  many: { maxHeight: 240, overflow: "scroll" },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 12 },
  can: { marginTop: 10 },
  step: { marginTop: 14 },
  apart: { marginTop: 26 },
  days: { marginTop: 16, paddingTop: 14, borderTopWidth: 1 },
  other: { marginTop: 14 },
  row: { flexDirection: "row", flexWrap: "wrap", columnGap: 10, minHeight: 56 },
  side: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, alignSelf: "center", maxWidth: "100%", paddingVertical: 5 },
  both: { paddingVertical: 10 }, // two buttons go under the words on a phone: as far from them as from the line
  bar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, paddingHorizontal: 18, paddingVertical: 8, borderTopWidth: 1 },
});
