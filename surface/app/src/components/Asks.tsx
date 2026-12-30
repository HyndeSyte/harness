// What needs him, as one page: Cain's own page shows the first few with the rest of it under them, and Needs you shows every
// one. The finding counts them, so nothing under it counts them again. While the lock is shut they are one box with the way
// to open it, and nothing of them is drawn.
import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";
import { asksLine } from "../asks";
import { useBoard } from "../data";
import { useLock } from "../lock";
import { askId, liveAsks, moreAsks, needCount, needsYou, notice } from "../model";
import { useSheet } from "../sheet";
import type { Board } from "../snapshot";
import { AlertNotes, useSaw } from "./Alerts";
import { AnswerBlock } from "./Answer";
import { LockedAsks } from "./Lock";
import { Note } from "./NoList";
import { OpenRow, Page, useContent } from "./Page";
import { MoreCard, NeedCard, WaitCard } from "./Parts";
import { reloadPage } from "./Screen";

export const NOTHING = "Nothing for you here.";

// first: how many it shows, with one row to the rest; none given is every one. beside: under them, or to their right on a desktop.
export function AsksPage({ first, beside, testID }: { first?: number; beside?: (board: Board, now: Date) => ReactNode; testID: string }) {
  const { board, condition, reason, now, refresh, refreshing } = useBoard();
  const { openItem, openTalk } = useSheet();
  const router = useRouter();
  const open = useLock() === "open";
  const { two } = useContent();
  const live = board ? liveAsks(board) : [];
  const older = board ? needsYou(board) : [];
  const more = board ? moreAsks(board) : 0;
  const total = board ? needCount(board) : 0;
  const shut = open ? 0 : total - more; // what opening the lock shows; its box sets a new device up, and with none of them the page does
  const rows = open ? live.slice(0, first) : [];
  const todo = open ? older.slice(0, first && first - rows.length) : [];
  const rest = first && open ? total - rows.length - todo.length : 0;
  useSaw(rows.map(askId));
  const trouble = notice(condition, reason, board?.madeAt ?? null, now);
  const signin = trouble?.action === "signin";
  const finding = board ? (total ? `${asksLine(total)}.` : NOTHING) : condition === "loading" ? "Getting what Cain has…" : "Nothing to show yet.";
  const asks = board ? (
    <View testID="asks">
      <AnswerBlock rows={live} results={board.answers} now={now} gapBelow clear={!first} setup={!shut} locked={!open && !shut} />
      {open ? null : <LockedAsks told rows={live} older={older.length} more={more} dm={board.dmLink} />}
      {rows.map((w) => (
        <WaitCard key={w.link} wait={w} now={now} results={board.answers} />
      ))}
      {open && !first && more && board.dmLink ? <MoreCard count={more} link={board.dmLink} /> : null}
      {todo.map((i) => (
        <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={now} onOpen={(it) => openItem(it, board)} onTalk={openTalk} />
      ))}
      {rest > 0 ? <OpenRow name={rest === total ? `${rest} in Discord` : `${rest} more`} under={rest === more && rest < total ? "Only in Discord." : null} label={rest === total ? `${rest} in Discord` : `${rest} more that need you`} last onPress={() => router.push("/needs-you")} testID="show-all" /> : null}
    </View>
  ) : null;
  return (
    <Page finding={finding} testID={testID}>
      {trouble ? <Note text={trouble.text} name={signin ? "Sign in again" : trouble.action ? "Try again" : null} busy={refreshing} onPress={signin ? reloadPage : () => void refresh()} /> : null}
      <AlertNotes />
      {board && beside && two ? (
        <View style={{ flexDirection: "row", gap: 56 }} testID="split">
          <View style={{ flex: 3, minWidth: 0 }}>{asks}</View>
          <View style={{ flex: 2, minWidth: 0 }}>{beside(board, now)}</View>
        </View>
      ) : (
        <>
          {asks}
          {board ? beside?.(board, now) : null}
        </>
      )}
    </Page>
  );
}
