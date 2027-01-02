// What needs him, as one page: Cain's own page shows the first few with the rest of it under them, and Needs you shows every
// one. The finding counts them, so nothing under it counts them again. Cain's questions are first. While the lock is shut they
// are one box with the way to open it, and nothing of them is drawn. Under them is what needs him from his own list and his
// mail (src/needs-live.ts): with that list here an older row is shown only where no thing there stands for it, so nothing of his
// is there twice, or left out.
import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";
import { needLine } from "../asks";
import { useGoNeed, useGoThing } from "../go";
import { canWait, counted, DANGER, firstFew, lanes } from "../life";
import { useLook } from "../look";
import { askId, needsYou, notice, shareLine } from "../model";
import { useNeeds } from "../needs-live";
import { useSheet } from "../sheet";
import type { Board, Item, Row } from "../snapshot";
import { AlertNotes, useSaw } from "./Alerts";
import { AnswerBlock } from "./Answer";
import { LockedAsks, LockedRows } from "./Lock";
import { NeedRow } from "./Need";
import { Note } from "./NoList";
import { OpenRow, Page, useContent } from "./Page";
import { MoreCard, NeedCard, WaitCard } from "./Parts";
import { isShut } from "../sums";
import { Say } from "./Say";
import { reloadPage } from "./Screen";

export const NOTHING = "Nothing for you here.";
const NO_ASKS = "Cain has no questions.";

// first: how many it shows, with one row to the rest; none given is every one. beside: under them, or to their right on a desktop.
export function AsksPage({ first, beside, testID }: { first?: number; beside?: (board: Board | null, now: Date) => ReactNode; testID: string }) {
  const look = useLook();
  const { state, things, today, unlocked: open, rows: live, more, old, joined, listed, count, unchecked, about, under, finding: needed } = useNeeds();
  const { board, condition, reason, now, refresh, refreshing } = state;
  const goThing = useGoThing();
  const goNeed = useGoNeed(things);
  const { openItem, openTalk } = useSheet();
  const router = useRouter();
  const { two } = useContent();
  const all = board ? needsYou(board) : [];
  // Without a question of Cain's it is a thing to do. Cain's page only counts those, in a row that leads to Needs you, which
  // names them all.
  const asked = all.filter((i) => board?.asks?.[i.id]);
  const older = things ? old : first ? asked : all;
  const kept = things ? 0 : all.length - older.length;
  const total = live.length + more + older.length;
  const shut = open ? 0 : total - more; // what opening the lock shows; its box sets a new device up, and with none of them the page does
  const hurts = (on: (string | null | undefined)[]) => under(on)?.startsWith(DANGER);
  const held = open ? null : under([...live.map((w) => w.item), ...older.map((i) => i.id)], total);
  const rows = open ? firstFew(live, first ?? live.length, (w) => hurts([w.item])) : [];
  const todo = open ? firstFew(older, first ? Math.max(0, first - rows.length) : older.length, (i) => hurts([i.id])) : [];
  const mine = things ? listed.filter((n) => n.from !== "ask") : [];
  const few = first ? firstFew(mine, Math.max(0, first - (open ? rows.length + todo.length : total ? 1 : 0)), (n) => n.hurts?.length) : mine;
  // What isn't shown: how much of it Needs you has, and with none of that, what is only in Discord.
  const afar = first && open ? more : 0;
  const rest = (first && open ? total - rows.length - todo.length : 0) + counted(mine) - counted(few);
  const restLine = rest === afar ? shareLine(more, things ? count : total) : `${rest} more`;
  useSaw(rows.map(askId));
  const trouble = notice(condition, reason, board?.madeAt ?? null, now);
  const signin = trouble?.action === "signin";
  const finding = things ? needed : board ? (total ? `${needLine(live.length + more + asked.length, older.length - asked.length)}.` : kept ? NO_ASKS : NOTHING) : condition === "loading" ? "Getting what Cain has…" : "Nothing to show yet.";
  // One that says someone could get hurt is on top, whichever of the two it is.
  const [bad, worst] = [(w: Row) => !!hurts([w.item]), (i: Item) => !!hurts([i.id])];
  const waits = (w: Row) => <WaitCard key={w.link} under={under([w.item])} wait={w} now={now} results={board?.answers} />;
  const todos = (i: Item) => <NeedCard key={i.id} under={under([i.id])} item={i} ask={board?.asks?.[i.id]} now={now} onOpen={(it) => (about(it.id) ? goThing(about(it.id)!) : board && openItem(it, board))} onTalk={openTalk} />;
  const asks = board ? (
    <View testID="asks">
      <AnswerBlock rows={live} results={board.answers} now={now} gapBelow clear={!first} setup={open || !total} locked={!open && !total} to="Set this device up once to answer here." />
      {shut && held ? <Say testID="locked-under">{held}</Say> : null}
      {open ? null : <LockedAsks told part={!!mine.length} named={older.every((i) => board.asks?.[i.id]) && (!!things || !!first)} rows={live} older={older.length} more={more} dm={board.dmLink} />}
      {rows.filter(bad).map(waits)}
      {todo.filter(worst).map(todos)}
      {rows.filter((w) => !bad(w)).map(waits)}
      {open && !first && more && board.dmLink ? <MoreCard count={more} all={things ? count : total} link={board.dmLink} /> : null}
      {todo.filter((i) => !worst(i)).map(todos)}
    </View>
  ) : null;
  const wait = things && !first ? canWait(lanes(things, [], today), today, joined) : null;
  const his = (
    <View testID="his">
      {things && unchecked && condition !== "loading" ? (
        <Say as="quiet" color={look.mute} style={{ marginTop: 14 }} testID="unchecked">
          {unchecked}
        </Say>
      ) : null}
      {few.map((n, i) => (
        <NeedRow key={n.id} need={n} now={now} open={goNeed(n)} thing={things?.find((t) => n.from === "thing" && t.k === n.ref)} today={today} last={i === few.length - 1 && !rest && !wait} />
      ))}
      {open || shut ? null : <LockedRows n={few.filter((n) => n.from === "private" || things?.some((t) => t.k === n.ref && isShut(t))).length} />}
      {wait ? <OpenRow name={wait} last onPress={() => router.push("/load")} testID="can-wait" /> : null}
      {rest > 0 ? <OpenRow name={restLine} label={rest === afar ? restLine : `${restLine} that need you`} last onPress={() => router.push("/needs-you")} testID="show-all" /> : null}
    </View>
  );
  const keeps = kept ? <OpenRow name="Your to-dos with Cain" line={`${kept}`} label={`Your to-dos with Cain, ${kept}`} last onPress={() => router.push("/needs-you")} testID="todos-row" /> : null;
  return (
    <Page finding={finding} testID={testID}>
      {trouble ? <Note text={trouble.text} name={signin ? "Sign in again" : trouble.action ? "Try again" : null} busy={refreshing} onPress={signin ? reloadPage : () => void refresh()} /> : null}
      <AlertNotes />
      {(board || things) && beside && two ? (
        <View style={{ flexDirection: "row", gap: 56 }} testID="split">
          <View style={{ flex: 3, minWidth: 0 }}>
            {asks}
            {his}
            {keeps}
          </View>
          <View style={{ flex: 2, minWidth: 0 }}>{beside(board, now)}</View>
        </View>
      ) : (
        <>
          {asks}
          {his}
          {keeps}
          {board || things ? beside?.(board, now) : null}
        </>
      )}
    </Page>
  );
}
