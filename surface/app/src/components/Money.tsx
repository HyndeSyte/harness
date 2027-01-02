// His money page: one bar for an ordinary month, what leaves by kind, the next 45 days, and what he owes. It shows and never
// pays, moves or changes anything. What is tapped opens in place, so no name or amount is ever in an address. It is drawn only
// from what the lock lets through (src/life-now.ts).
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { Money, Point } from "../../../shared/money";
import { AHEAD, type Charge, comingOf, dayless, type Group, groupsOf, type Owe, owedLine, oweOf, round, type Row, short, topOf, type Top, weeksOf } from "../money";
import { longDay, plusDays, weekday } from "../calendar";
import { thin, useLook, type Look } from "../look";
import { LockedRest } from "./Lock";
import { Arrow } from "./Arrow";
import { Head, OpenRow, useContent } from "./Page";
import { Press } from "./Press";
import { Say } from "./Say";

const quiet = Platform.OS === "web" ? { "aria-hidden": true } : { accessibilityElementsHidden: true };
// Seen is full colour; a guess is thin with a broken edge; what no paper shows is empty.
const guessed = (look: Look, color: string) => ({ backgroundColor: thin(color, look.bg, 0.3), borderWidth: 1.5, borderStyle: "dashed" as const, borderColor: color });
const fill = (look: Look, id: Top["parts"][number]["id"]) => {
  const color = id.startsWith("farm") ? look.area.farm : look.area.money;
  return id === "rest" ? { ...guessed(look, look.edge), backgroundColor: "transparent" } : id.endsWith("guess") ? guessed(look, color) : { backgroundColor: color };
};

// said: false on a page where no amount stands even while it is open.
export function MonthBar({ top, said }: { top: Top; said?: boolean }) {
  const look = useLook();
  return top.parts.length ? (
    <View role="img" aria-label={said ? top.said : top.pay === null ? "Bills in an ordinary month" : "How much of your pay goes to bills"} style={styles.month} testID="month-bar">
      {top.parts.map((p) => (
        <View key={p.id} style={[styles.part, { flexGrow: p.share }, fill(look, p.id)]} testID={`part-${p.id}`} />
      ))}
    </View>
  ) : null;
}

// One row open at a time under a list, its words in place under it.
function useOne(): [string | null, (id: string) => () => void] {
  const [on, setOn] = useState<string | null>(null);
  return [on, (id) => () => setOn(on === id ? null : id)];
}
const Facts = ({ list, testID }: { list: readonly string[]; testID: string }) => (
  <View style={styles.facts} testID={testID}>
    {list.map((f) => (
      <Say key={f} as="quiet">
        {f}
      </Say>
    ))}
  </View>
);

function Month({ m, today }: { m: Money; today: string }) {
  const look = useLook();
  const top = topOf(m, today);
  return (
    <View testID="month">
      <Head>An ordinary month</Head>
      <Say as="ask" testID="month-said">
        {top.said}
      </Say>
      <MonthBar top={top} said />
      {top.parts.map((p) => (
        <View key={p.id} style={styles.key}>
          <View style={[styles.swatch, fill(look, p.id)]} />
          <Say as="quiet" style={styles.grow}>
            {p.name}
          </Say>
          <Say as="quiet">{p.line}</Say>
        </View>
      ))}
      <View style={styles.under}>
        {[top.parts.some((p) => p.id === "rest") ? "No paper shows where the rest goes. It isn't money left over." : null, top.old, ...top.notes].map((s) =>
          s ? (
            <Say key={s} as="quiet" color={look.mute}>
              {s}
            </Say>
          ) : null,
        )}
      </View>
    </View>
  );
}

function Bills({ rows, id }: { rows: readonly Row[]; id: string }) {
  const [on, tap] = useOne();
  // By its name, not its place: a newer list may have another bill there.
  return rows.map((r, i) => (
    <View key={r.name}>
      <OpenRow name={r.name} line={r.line} expanded={on === r.name} last={i === rows.length - 1 || on === r.name} onPress={tap(r.name)} testID={`bill-${id}-${i}`} />
      {on === r.name ? <Facts list={r.facts} testID={`facts-${id}-${i}`} /> : null}
    </View>
  ));
}
function Kind({ g, on, onPress }: { g: Group; on: boolean; onPress: () => void }) {
  const look = useLook();
  const [small, setSmall] = useState(false);
  const color = g.id === "farm" ? look.area.farm : look.area.money, line = g.v ? `${g.guess ? "about " : ""}${round(g.v)}` : `Counted in the bills paid on ${g.rows.length > 1 ? "them" : "it"}`, seen = (g.v - g.guess) / (g.v || 1);
  return (
    <View testID={`kind-${g.id}`}>
      <Press onPress={onPress} label={`${g.name}, ${line}${g.v ? " a month" : ""}${g.guess ? ", some of it a guess" : ""}`} expanded={on} testID={`open-${g.id}`} style={styles.kind}>
        <View style={styles.key}>
          <Say as="strong" style={styles.grow}>
            {g.name}
          </Say>
          <Say as="quiet" style={g.v ? null : styles.words}>{line}</Say>
          <Arrow open={on} gap={10} />
        </View>
        <View {...quiet} style={[styles.bar, { width: `${Math.max(2, g.share * 100)}%` }]}>
          {seen ? <View style={[styles.part, { flexGrow: seen, backgroundColor: color }]} /> : null}
          {g.guess ? <View style={[styles.part, { flexGrow: 1 - seen }, guessed(look, color)]} testID={`guess-${g.id}`} /> : null}
        </View>
      </Press>
      {on ? (
        <View style={styles.inner}>
          <Bills rows={g.rows} id={g.id} />
          {g.small ? (
            <>
              <OpenRow name={g.small.name} line={g.small.line} expanded={small} last onPress={() => setSmall(!small)} testID="small" />
              {small ? <View style={styles.inner}><Bills rows={g.small.rows} id="small" /></View> : null}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
function Leaves({ m, today }: { m: Money; today: string }) {
  const look = useLook();
  const [on, tap] = useOne();
  const all = groupsOf(m, today), kinds = all.filter((g) => g.id !== "farm"), farm = all.find((g) => g.id === "farm");
  return all.length ? (
    <View testID="leaves">
      <Head>Leaves every month</Head>
      {m.bills.some((b) => b.per !== "month") ? (
        <Say as="quiet" color={look.mute}>
          A bill that comes less often is spread over its months here.
        </Say>
      ) : null}
      {kinds.map((g) => (
        <Kind key={g.id} g={g} on={on === g.id} onPress={tap(g.id)} />
      ))}
      {farm ? (
        <View style={[styles.apart, { borderColor: look.line }]}>
          <Kind g={farm} on={on === "farm"} onPress={tap("farm")} />
        </View>
      ) : null}
    </View>
  ) : null;
}

const TALL = 72;
function Ahead({ m, today }: { m: Money; today: string }) {
  const look = useLook();
  const [shown, setShown] = useState<readonly string[]>(["0"]);
  const list = comingOf(m, today), none = dayless(m, today), last = plusDays(today, AHEAD - 1);
  // A card that bills are paid on is in the list alone: those bills are in the bars on their own days.
  const sums = list.filter((c) => c.as !== "holds"), days = Array.from({ length: AHEAD }, (_, i) => sums.filter((c) => c.day === plusDays(today, i)));
  const most = Math.max(...days.map((d) => d.reduce((s, c) => s + c.v, 0)), 1), big = sums.reduce<Charge | null>((x, c) => (x && x.v >= c.v ? x : c), null);
  return (
    <View testID="coming">
      <Head>Coming</Head>
      {list.length ? (
        <>
          {big ? <Say testID="coming-said">{`The biggest in the next ${AHEAD} days is ${big.name}, ${big.line}, on ${longDay(big.day)}.`}</Say> : null}
          {big ? <View {...quiet}>
            <View style={[styles.days, { borderColor: look.edge }]}>
              {days.map((d, i) => (
                <View key={i} style={styles.day}>
                  {d.map((c, n) => (
                    <View key={n} style={{ height: Math.max(3, (c.v / most) * (TALL - 4)), marginTop: n ? 1 : 0, ...(c.as === "guess" ? { ...guessed(look, look.area.money), borderWidth: 1 } : { backgroundColor: look.area.money }) }} testID={`day-${i}-${c.as}`} />
                  ))}
                </View>
              ))}
            </View>
            <View style={styles.key}>
              <Say as="small" color={look.mute} style={styles.grow}>
                Today
              </Say>
              <Say as="small" color={look.mute}>
                {short(last, today)}
              </Say>
            </View>
          </View> : null}
          {weeksOf(list, today).map((w) => {
            const on = shown.includes(w.id), n = `${w.rows.length} ${w.rows.length === 1 ? "charge" : "charges"}`;
            return (
              <View key={w.id}>
                <OpenRow name={w.name} line={n} expanded={on} last={on} onPress={() => setShown(on ? shown.filter((x) => x !== w.id) : [...shown, w.id])} testID={`week-${w.id}`} />
                {on ? (
                  <View role="list" style={styles.inner} testID={`charges-${w.id}`}>
                    {w.rows.map((c, i) => (
                      <View key={i} role="listitem" style={styles.charge}>
                        <Say as="quiet" color={look.mute} style={styles.when}>
                          {c.day === today ? "Today" : `${weekday(c.day, "short")} ${short(c.day, today)}`}
                        </Say>
                        <View style={styles.grow}>
                          <Say>{c.name}</Say>
                          {c.under ? (
                            <Say as="quiet" color={look.mute}>
                              {c.under}
                            </Say>
                          ) : null}
                        </View>
                        <Say>{c.line}</Say>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </>
      ) : (
        <Say color={look.mute}>{`No paper here names a charge in the next ${AHEAD} days.`}</Say>
      )}
      {none ? (
        <Say as="quiet" color={look.mute} style={styles.under} testID="dayless">
          {none === 1 ? "One bill isn't in this, since no paper shows when it is next due." : `${none} bills aren't in this, since no paper shows when they are next due.`}
        </Say>
      ) : null}
      {m.unplaced ? (
        <Say as="quiet" color={look.mute} style={styles.under} testID="unplaced">
          {m.unplaced === 1 ? "One charge can't be placed, so it isn't in this. If it paid a bill, that bill may still show here as due." : `${m.unplaced} charges can't be placed, so they aren't in this. A bill one of them paid may still show here as due.`}
        </Say>
      ) : null}
    </View>
  );
}

// His balance over its days, from its lowest to its highest, and flat when those are less than a dollar apart: the words beside it say by how much.
function Going({ history, width }: { history: readonly Point[]; width: number }) {
  const look = useLook(), points = [...history].sort((x, y) => x.on.localeCompare(y.on));
  const H = 34, t = points.map((p) => Date.parse(p.on)), v = points.map((p) => p.balance), low = Math.min(...v), span = Math.max(...v) - low;
  const xy = points.map((_, i) => [4 + ((t[i]! - t[0]!) / (t.at(-1)! - t[0]! || 1)) * (width - 8), span > 0.995 ? 4 + (1 - (v[i]! - low) / span) * (H - 8) : H / 2] as const);
  return (
    <View {...quiet} style={styles.trace} testID="trace">
      <Svg width={width} height={H}>
        <Path d={xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")} fill="none" stroke={look.area.money} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" />
        {xy.map(([x, y], i) => (
          <Circle key={i} cx={x} cy={y} r={3} fill={look.area.money} />
        ))}
      </Svg>
    </View>
  );
}
function Debt({ o, width, top }: { o: Owe; width: number; top: boolean }) {
  const look = useLook();
  return (
    <View role="listitem" style={[styles.debt, { width, borderColor: look.line, borderTopWidth: top ? 1 : 0 }]}>
      <View style={styles.key}>
        <Say as="strong" style={styles.grow}>
          {o.name}
        </Say>
        <Say as="strong">{o.line}</Say>
      </View>
      <Say as="small" color={look.mute}>
        {o.when}
      </Say>
      {o.trend ? <Going history={o.d.history!} width={width} /> : null}
      {[o.trend, ...o.facts].filter((s): s is string => !!s).length ? <Say as="quiet">{[o.trend, ...o.facts].filter(Boolean).join(" ")}</Say> : null}
      {o.d.note ? (
        <Say as="quiet" color={look.mute}>
          {o.d.note}
        </Say>
      ) : null}
    </View>
  );
}
function Owed({ m, today }: { m: Money; today: string }) {
  const { width, two } = useContent();
  return m.owed.length ? (
    <View testID="owed">
      <Head>What you owe</Head>
      <Say testID="owed-said">{owedLine(m, today)}</Say>
      <View role="list" style={styles.debts}>
        {oweOf(m, today).map((o, i) => (
          <Debt key={i} o={o} width={two ? Math.floor((width - GAP) / 2) : width} top={two || i > 0} />
        ))}
      </View>
    </View>
  ) : null;
}

const Off = () => <Say testID="money-off">What your papers say about your money couldn't be used, so it isn't here.</Say>;
type Body = { money?: Money; moneyOff?: true; moneyShut?: true };
// What the page has before what he must decide, which `todo` leads in. Nothing at all when home has no money.
export function MoneyTop({ body, today, todo }: { body: Body; today: string; todo: string }) {
  const { two } = useContent();
  const look = useLook();
  const m = body.money;
  if (!m) return body.moneyShut ? <LockedRest name="What your papers say about your money is locked" /> : body.moneyOff ? <Off /> : null;
  return (
    <View testID="money">
      <View style={two ? styles.split : null} testID="money-two">
        <View style={two ? styles.col : null}>
          <Month m={m} today={today} />
          <Leaves m={m} today={today} />
        </View>
        <View style={two ? styles.col : null}>
          <Ahead m={m} today={today} />
        </View>
      </View>
      <Owed m={m} today={today} />
      <Head>Choices and days</Head>
      <Say as="quiet" color={look.mute} testID="todo">
        {todo}
      </Say>
    </View>
  );
}
// Money first on "Money, home": the month's bar while it is open, and never an amount.
export function MoneyFirst({ body, today, onPress }: { body?: Body | null; today: string; onPress: () => void }) {
  const top = body?.money && topOf(body.money, today);
  return (
    <View testID="money-first">
      <Head>Money</Head>
      {top ? <MonthBar top={top} /> : body?.moneyOff ? <Off /> : null}
      <OpenRow name="All of money" under={top ? (!top.known ? "No bills to add up yet" : `An ordinary month${top.parts.some((p) => p.id === "rest") ? ": bills, then the rest of your pay" : " of bills"}`) : body?.moneyShut ? "What your papers say about your money" : "Bills, days and choices"} last onPress={onPress} testID="has-money" />
    </View>
  );
}
export function MoneyMissing({ m }: { m?: Money }) {
  const [on, setOn] = useState(false);
  return m?.missing.length ? (
    <View style={styles.missing} testID="not-seen">
      <OpenRow name="What is still missing" under="What no paper shows yet" line={on ? "Hide" : "Show"} label="What is still missing, what no paper shows yet" expanded={on} last onPress={() => setOn(!on)} testID="open-missing" />
      {on ? <Facts list={m.missing} testID="missing-list" /> : null}
    </View>
  ) : null;
}

const GAP = 40;
const styles = StyleSheet.create({
  month: { flexDirection: "row", gap: 2, height: 30, marginTop: 14, marginBottom: 8 },
  part: { flexBasis: 0, minWidth: 3, borderRadius: 4 },
  key: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 2 },
  swatch: { width: 14, height: 14, borderRadius: 4 },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  words: { flexShrink: 1, maxWidth: "60%", textAlign: "right" },
  under: { marginTop: 8, gap: 6 },
  kind: { minHeight: 52, paddingVertical: 8, justifyContent: "center", gap: 4 },
  bar: { flexDirection: "row", gap: 2, height: 12 },
  inner: { paddingLeft: 14, marginBottom: 8 },
  facts: { gap: 4, paddingBottom: 12 },
  apart: { borderTopWidth: 1, marginTop: 8, paddingTop: 4 },
  days: { flexDirection: "row", alignItems: "flex-end", gap: 1, height: TALL, marginTop: 12, borderBottomWidth: 1 },
  day: { flex: 1, minWidth: 0 },
  charge: { flexDirection: "row", gap: 12, paddingVertical: 7 },
  when: { width: 84 },
  trace: { height: 34, marginVertical: 6 },
  debt: { paddingVertical: 12, gap: 2 },
  debts: { flexDirection: "row", flexWrap: "wrap", columnGap: GAP, marginTop: 8 },
  missing: { marginTop: 18 },
  split: { flexDirection: "row", gap: GAP },
  col: { flex: 1, minWidth: 0 },
});
