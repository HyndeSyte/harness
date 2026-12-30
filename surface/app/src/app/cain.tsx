import { useRouter } from "expo-router";
import { useContext } from "react";
import { StyleSheet, View } from "react-native";
import { usePageWidth } from "../frame";
import { useAnswering } from "../answering";
import { cap, homeRow } from "../calendar";
import { useCalendar } from "../calendar-live";
import { AlertNotes, Alerts, useSaw } from "../components/Alerts";
import { AnswerBlock, settable } from "../components/Answer";
import { LockedAsks } from "../components/Lock";
import { QuietRow } from "../components/Owed";
import { Empty, ItemRow, LinkRow, List, NeedCard, Section, Tile, WaitCard } from "../components/Parts";
import { Screen } from "../components/Screen";
import { FontScale } from "../components/Text";
import { useBoard } from "../data";
import { useLock } from "../lock";
import { AWAY, homeRow as mailRow } from "../owed";
import { useOwed } from "../owed-live";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AREA_LIST, CARDS_ON_HOME, SPLIT_GAP, askId, homeLayout, liveAsks, moreAsks, motionAsOf, motionSummary, needCount, needsYou, overdueKnown, overdueLine, overdueOldest, roadmapLine, stateLine, unknownCount, waitsFor, workingOn, WORK_ON_HOME } from "../model";
import { useSheet } from "../sheet";
import { contentWidth } from "../theme";
import { longDate, word } from "../time";

// Cain's corner: what he is working on, and the page the site opened on until Today was made. It reads top to bottom as
// three things: what needs him (the one tinted card), what Cain is doing
// (Working on now, then what waits, then In motion) and his life (the nine areas). Always in that order, each section
// present even when empty. Whether alerts are on for this device comes last.
export default function Cain() {
  const state = useBoard();
  const router = useRouter();
  const { openItem, openTalk } = useSheet();
  const calendar = useCalendar();
  const answering = useAnswering();
  const mail = useOwed();
  const width = usePageWidth();
  // On a desktop, two columns: what needs him and what Cain is doing down the left, his life on the right, so
  // neither column is left empty under one card. With more cards than a phone shows, the left is long enough
  // without what Cain is doing, which then goes under the tiles (they keep their place).
  // Sized from the width Screen gives its content (less its hairlines and the safe-area insets).
  const { twoUp, main, side: sideW, tileW } = homeLayout(width, contentWidth(width, true, useSafeAreaInsets()), useContext(FontScale));
  const cardsShown = twoUp ? CARDS_ON_DESKTOP : CARDS_ON_HOME;
  const open = useLock() === "open";
  useSaw(state.board && open ? liveAsks(state.board).slice(0, cardsShown).map(askId) : []);
  return (
    <Screen state={state} home heading={(b) => stateLine(b, state.now)} sub={() => longDate(state.now)} testID="home">
      {(board) => {
        // Live asks first (what waits on his tap in Discord), then the things to do; one count for both.
        // While the lock is shut they are only counted, in one card with the way to open it.
        const every = liveAsks(board);
        const live = open ? every : [];
        const older = needsYou(board);
        const asks = open ? older : [];
        const more = moreAsks(board);
        const total = needCount(board);
        // Those that are only in Discord are said on the page this leads to.
        const over = Math.max(0, live.length + asks.length - cardsShown) + more;
        // With none of the others shown one by one, what is left is just those.
        const held = over === more && (!open || total === more) ? `${total === more ? (more === 1 ? "It is" : "They are") : `${cap(word(more))} ${more === 1 ? "is" : "are"}`} only in Discord.` : null;
        const liveShown = live.slice(0, cardsShown);
        const { working, waiting } = workingOn(board);
        const at = motionAsOf(board, state.now);
        const motion = motionSummary(board, state.now);
        const lateLine = overdueLine(board, state.now);
        const oldest = overdueOldest(board, state.now);
        const plan = roadmapLine(board, state.now);
        const day = homeRow(calendar, state.now, answering.phase, settable(answering));
        // The mail he owes: one row under what needs him, only on a device that holds the list or once did.
        const owes = mail.body ? mailRow(mail.body, state.now, mail.seen) : mail.lost ? AWAY : null;
        const cainAside = twoUp && total > CARDS_ON_HOME;
        const needs = (
          <>
            <Section title="Needs you" need={total > 0} testID="sec-needs" />
            <AnswerBlock rows={every} results={board.answers} now={state.now} gapBelow locked={!open && total > 0} />
            {total ? (
              <View style={styles.cards}>
                {open ? null : <LockedAsks rows={every} older={older.length} more={more} dm={board.dmLink} />}
                {liveShown.map((w) => (
                  <WaitCard key={w.link} wait={w} now={state.now} results={board.answers} />
                ))}
                {asks.slice(0, cardsShown - liveShown.length).map((i) => (
                  <NeedCard key={i.id} item={i} ask={board.asks?.[i.id]} now={state.now} onOpen={(it) => openItem(it, board)} onTalk={openTalk} />
                ))}
                {over > 0 ? (
                  <LinkRow
                    title={total === 1 ? "Show it" : `Show all ${total}`}
                    line={held ?? `${over} more need you.`}
                    label={total === 1 ? "Show the one that needs you" : `Show all ${total} that need you`}
                    onPress={() => router.push("/needs-you")}
                    testID="show-all"
                  />
                ) : null}
              </View>
            ) : (
              <Empty testID="empty-needs">Nothing needs you right now.</Empty>
            )}
            {day ? (
              <View style={styles.calendar}>
                <LinkRow {...day} label={`Calendar. ${[day.title, day.strong].filter(Boolean).join(". ")}. ${day.line}`} onPress={() => router.push("/days")} testID="calendar-row" />
              </View>
            ) : null}
            {owes ? (
              <View style={styles.mail}>
                {owes.card ? (
                  <LinkRow title={owes.title} line={owes.line} label={`${owes.title}. ${owes.line ?? ""}`} onPress={() => router.push("/owed")} testID="mail-row" />
                ) : owes.link ? (
                  <QuietRow title={owes.title} onPress={() => router.push("/owed")} />
                ) : (
                  <Empty testID="mail-row">{owes.title}</Empty>
                )}
              </View>
            ) : null}
          </>
        );
        // Past the rows shown, the rest are on the In motion page.
        const rest = (n: number, what: string) =>
          n > WORK_ON_HOME ? <LinkRow title={`${n - WORK_ON_HOME} more ${what}`} label={`${n - WORK_ON_HOME} more ${what}`} onPress={() => router.push("/in-motion")} testID={`more-${what.split(" ")[0]}`} /> : null;
        const cain = (
          <>
            <Section title={`Working on ${at ?? "now"}`} testID="sec-working" />
            {working.length ? (
              <List>
                {working.slice(0, WORK_ON_HOME).map((i) => (
                  <ItemRow key={i.id} item={i} board={board} onOpen={openItem} />
                ))}
                {rest(working.length, "being worked on")}
              </List>
            ) : (
              <Empty testID="empty-working">{unknownCount(board) ? "Can't tell what is being worked on." : "Nothing is being worked on."}</Empty>
            )}
            {waiting.length ? (
              <>
                <Section title={`Waiting${at ? ` ${at}` : ""}`} testID="sec-waiting" />
                <List>
                  {waiting.slice(0, WORK_ON_HOME).map((i) => (
                    <ItemRow key={i.id} item={i} board={board} onOpen={openItem} waits={waitsFor(board, i)} />
                  ))}
                  {rest(waiting.length, "waiting")}
                </List>
              </>
            ) : null}

            <Section title="In motion" testID="sec-motion" />
            {motion.line ? (
              <LinkRow title={motion.title} line={motion.line} label={`In motion: ${motion.title}. ${motion.line}`} onPress={() => router.push("/in-motion")} testID="motion-row" />
            ) : (
              <Empty testID="empty-motion">Nothing is moving right now.</Empty>
            )}
            <View style={{ marginTop: 8, gap: 8 }}>
              <LinkRow title="Roadmap" line={plan} label={`Roadmap. ${plan}`} onPress={() => router.push("/roadmap")} testID="roadmap-row" />
              {!overdueKnown(board) ? null : oldest ? (
                <LinkRow title={lateLine} line={oldest} label={`${lateLine}. ${oldest}`} onPress={() => router.push("/overdue")} testID="overdue-row" />
              ) : (
                <Empty testID="overdue-none">{lateLine}</Empty>
              )}
            </View>
          </>
        );
        const life = (
          <>
            <Section title="Your life" testID="sec-areas" />
            <View style={styles.grid} testID="tiles">
              {AREA_LIST.map((a) => (
                <Tile key={a.id} board={board} area={a.id} width={tileW} onOpen={(id) => router.push(`/area/${id}`)} />
              ))}
            </View>
          </>
        );
        const page = twoUp ? (
          <View style={styles.split} testID="split">
            <View style={{ width: main }} testID="split-main">
              {needs}
              {cainAside ? null : cain}
            </View>
            <View style={{ width: sideW }} testID="split-side">
              {life}
              {cainAside ? cain : null}
              <Alerts />
            </View>
          </View>
        ) : (
          <>
            {needs}
            {cain}
            {life}
            <Alerts />
          </>
        );
        return (
          <>
            <AlertNotes />
            {page}
          </>
        );
      }}
    </Screen>
  );
}

// On a desktop Home shows this many Needs you cards before Show all, and this gap between its columns.
const CARDS_ON_DESKTOP = 8;

const styles = StyleSheet.create({
  split: { flexDirection: "row", alignItems: "flex-start", gap: SPLIT_GAP },
  cards: { gap: 12 },
  calendar: { marginTop: 12 },
  mail: { marginTop: 12 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
