// The pieces every screen is built from: section headers (always present), the quiet one-line empty
// state, the move chip, item rows, the Needs you card and the area tiles.
import type { ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import type { Area } from "../../../shared/v4";
import { useBoard } from "../data";
import { MOVE_LABEL, NOT_MOVING, UNKNOWN, areaName, isMoving, isUnchecked, moreLine, movedLine, tile, tileLabel, toDoLine, waitLine } from "../model";
import type { AnswerResult, Ask, Board, Item, Move, Row } from "../snapshot";
import { RADIUS, useTheme, type Theme } from "../theme";
import { RowAnswer, useAnswerable } from "./Answer";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { T } from "./Text";

export function Section({ title, right, need, testID }: { title: string; right?: string; need?: boolean; testID?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.section}>
      <T variant="section" role="heading" aria-level={2} accessibilityRole="header" color={need ? theme.accent : theme.muted} testID={testID}>
        {title}
      </T>
      {right ? (
        <T variant="footnote" color={theme.muted} style={{ fontVariant: ["tabular-nums"] }}>
          {right}
        </T>
      ) : null}
    </View>
  );
}

export function Empty({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <T variant="subhead" color={theme.muted} style={styles.empty} testID={testID}>
      {children}
    </T>
  );
}

const chipColors = (theme: Theme, move: Move) =>
  move === "you"
    ? { color: theme.accent, backgroundColor: theme.accentSoft, borderColor: theme.accentSoft }
    : move === "cain"
      ? { color: theme.ok, backgroundColor: theme.okSoft, borderColor: theme.okSoft }
      : move === "queued"
        ? { color: theme.queue, backgroundColor: theme.soft, borderColor: theme.line }
        : { color: theme.faint, backgroundColor: theme.soft, borderColor: theme.soft };

// An item's chip word, by the one proof rule (model.ts, isMoving): his move says "Your move"; an item
// with a recorded step in three days before the snapshot says its Move ("Cain's on it", "Queued",
// "Parked"); one without says "Not moving", or "Parked" for a parked one (meant to sit, claiming no
// motion). So an idle item never says "Cain's on it", on any screen or in the sheet.
export function chipWord(board: Board, item: Item): { word: string; tone: Move } {
  if (item.move === "you" || isMoving(board, item)) return { word: MOVE_LABEL[item.move], tone: item.move };
  if (item.move === "parked") return { word: MOVE_LABEL.parked, tone: "parked" };
  return { word: isUnchecked(board, item) ? UNKNOWN : NOT_MOVING, tone: "parked" };
}

export function Chip({ item, board }: { item: Item; board: Board }) {
  const theme = useTheme();
  const { word, tone } = chipWord(board, item);
  const c = chipColors(theme, tone);
  return (
    <View style={[styles.chip, { backgroundColor: c.backgroundColor, borderColor: c.borderColor }]} testID={`chip-${item.id}`}>
      <T variant="footnote" color={c.color} style={{ fontWeight: "600" }} numberOfLines={1}>
        {word}
      </T>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: object }) {
  const theme = useTheme();
  return <View style={[styles.card, shadow(theme), { backgroundColor: theme.card, borderColor: theme.line }, style]}>{children}</View>;
}

export const shadow = (theme: Theme) => ({
  shadowColor: "#000",
  shadowOpacity: theme.dark ? 0.3 : 0.06,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 3 },
  elevation: 1,
});

// One item: its title, where it stands, its proof line when it isn't his move ("Last moved 12 days ago",
// against the snapshot's made_at, model.ts movedLine), and its chip (Chip). One tap opens its sheet.
// The clock a row words an old snapshot against is the board's own (useBoard, the app's one clock), the
// same the titles and the sheet read, inside a sheet's provider or not.
export function ItemRow({ item, board, onOpen }: { item: Item; board: Board; onOpen: (item: Item, board: Board) => void }) {
  const theme = useTheme();
  const { now } = useBoard();
  const moved = item.move === "you" ? null : movedLine(board, item, now);
  return (
    <Press
      onPress={() => onOpen(item, board)}
      label={`${item.title}. ${chipWord(board, item).word}. ${item.status}${moved ? `. ${moved}` : ""}`}
      hint="Opens where it stands"
      testID={`row-${item.id}`}
      style={[styles.row, { backgroundColor: theme.card, borderColor: theme.line }]}
    >
      <View style={styles.rowText}>
        <T variant="bodyStrong">{item.title}</T>
        <T variant="subhead" color={theme.muted} numberOfLines={3}>
          {item.status}
        </T>
        {moved ? (
          <T variant="footnote" color={theme.muted} testID={`moved-${item.id}`}>
            {moved}
          </T>
        ) : null}
      </View>
      <Chip item={item} board={board} />
    </Press>
  );
}

// A row that goes somewhere: a title, one line, and a chevron.
export function LinkRow({ title, line, onPress, label, testID }: { title: string; line?: string; onPress: () => void; label: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Press onPress={onPress} role="link" label={label} testID={testID} style={[styles.row, { backgroundColor: theme.card, borderColor: theme.line }]}>
      <View style={styles.rowText}>
        <T variant="bodyStrong">{title}</T>
        {line ? (
          <T variant="subhead" color={theme.muted}>
            {line}
          </T>
        ) : null}
      </View>
      <Icon name="chev" size={18} color={theme.faint} />
    </Press>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <View style={styles.list}>{children}</View>;
}

// Lines read as one label, each ending once with its own stop.
const sentences = (...lines: (string | null)[]) =>
  lines
    .filter((l): l is string => !!l)
    .map((l) => (/[.?!]$/.test(l.trim()) ? l.trim() : `${l.trim()}.`))
    .join(" ");

// A thing that needs him: where it is from, its title (or Cain's question), what Cain needs from him,
// where it stands, and two answers. The card opens the item's sheet; the buttons open the message to Cain.
export function NeedCard({
  item,
  ask,
  now,
  onOpen,
  onTalk,
}: {
  item: Item;
  ask?: Ask;
  now: Date;
  onOpen: (item: Item) => void;
  onTalk: (item: Item, prefill?: string) => void;
}) {
  const theme = useTheme();
  const heading = ask?.question ?? item.title;
  // What Cain needs from him, in the item's own words (its waits line); nothing is said that the
  // snapshot doesn't carry.
  const question = item.waits?.trim() || null;
  return (
    <View
      role="group"
      aria-label={`Needs you: ${heading}`}
      testID={`need-${item.id}`}
      style={[styles.card, shadow(theme), { backgroundColor: theme.card, borderColor: theme.accent + "61" }]}
    >
      <Press onPress={() => onOpen(item)} label={sentences(heading, question, item.status)} hint="Opens where it stands" testID={`need-${item.id}-open`} style={styles.cardBody}>
        <T variant="footnote" color={theme.muted} testID={`need-${item.id}-line`}>
          {toDoLine(item, now)}
        </T>
        <T variant="headline">{heading}</T>
        {question ? (
          <T variant="callout" testID={`need-${item.id}-question`}>
            {question}
          </T>
        ) : null}
        <T variant="callout" color={theme.muted} numberOfLines={4}>
          {item.status}
        </T>
      </Press>
      <View style={styles.acts}>
        <Press
          onPress={() => onTalk(item, ask?.replyText)}
          label={ask ? ask.reply : `Answer Cain about ${item.title}`}
          testID={`need-${item.id}-answer`}
          style={[styles.btn, { backgroundColor: theme.accent }]}
        >
          <T variant="subheadStrong" color={theme.onAccent}>
            {ask?.reply ?? "Answer Cain"}
          </T>
        </Press>
        <Press onPress={() => onTalk(item)} label={`Ask Cain about ${item.title}`} testID={`need-${item.id}-ask`} style={[styles.btn, { backgroundColor: theme.soft }]}>
          <T variant="subheadStrong">Ask Cain</T>
        </Press>
      </View>
    </View>
  );
}

// What waits on his tap in Discord now (Cain 0.27.0): the question as he was shown it, how long ago it was
// asked, and one button that opens that very message in Discord, where he taps his answer. Version 6: a row
// with an offer, on a device set up to answer here, also shows its choices as buttons and its answer's line
// (components/Answer.tsx); Open in Discord then steps back to a quiet button.
export function WaitCard({
  wait,
  now,
  results,
  open = (u) => Linking.openURL(u),
}: {
  wait: Row;
  now: Date;
  results?: readonly AnswerResult[];
  open?: (url: string) => Promise<unknown>;
}) {
  const theme = useTheme();
  const id = wait.link.split("/").pop();
  const answerable = useAnswerable(wait, results, now);
  return (
    <View
      role="group"
      aria-label={`Waiting on your tap: ${wait.text}`}
      testID={`wait-${id}`}
      style={[styles.card, shadow(theme), { backgroundColor: theme.card, borderColor: theme.accent + "61" }]}
    >
      <T variant="footnote" color={theme.muted} testID={`wait-${id}-line`}>
        {waitLine(wait.posted, now)}
      </T>
      <T variant="headline">{wait.text}</T>
      <RowAnswer row={wait} results={results} now={now} />
      <View style={styles.acts}>
        <Press
          onPress={() => void open(wait.link).catch(() => undefined)}
          label={`Open in Discord: ${wait.text}`}
          hint="Opens the message in Discord, where you tap your answer"
          testID={`wait-${id}-open`}
          style={[styles.btn, { backgroundColor: answerable ? theme.soft : theme.accent }]}
        >
          <T variant="subheadStrong" color={answerable ? theme.ink : theme.onAccent}>
            Open in Discord
          </T>
        </Press>
      </View>
    </View>
  );
}

// More waiting than the site was sent (round 1 of review): how many, and one button that opens his DM in
// Discord, where they are.
export function MoreCard({ count, link, open = (u) => Linking.openURL(u) }: { count: number; link: string; open?: (url: string) => Promise<unknown> }) {
  const theme = useTheme();
  return (
    <View role="group" aria-label={moreLine(count)} testID="wait-more" style={[styles.card, shadow(theme), { backgroundColor: theme.card, borderColor: theme.accent + "61" }]}>
      <T variant="headline">{moreLine(count)}</T>
      <View style={styles.acts}>
        <Press
          onPress={() => void open(link).catch(() => undefined)}
          label={`Open in Discord: ${moreLine(count)}`}
          hint="Opens your conversation in Discord"
          testID="wait-more-open"
          style={[styles.btn, { backgroundColor: theme.accent }]}
        >
          <T variant="subheadStrong" color={theme.onAccent}>
            Open in Discord
          </T>
        </Press>
      </View>
    </View>
  );
}

// An area tile: its icon, name and one line; a dot when something in it needs him; quiet when empty.
export function Tile({ board, area, width, onOpen }: { board: Board; area: Area; width: number; onOpen: (area: Area) => void }) {
  const theme = useTheme();
  const t = tile(board, area);
  return (
    <Press
      onPress={() => onOpen(area)}
      role="link"
      label={tileLabel(board, area)}
      testID={`tile-${area}`}
      containerStyle={{ width }}
      style={[
        styles.tile,
        t.quiet ? { backgroundColor: theme.soft, borderColor: theme.line } : [shadow(theme), { backgroundColor: theme.card, borderColor: theme.line }],
      ]}
    >
      {t.needsYou ? <View style={[styles.dot, { backgroundColor: theme.accent }]} testID={`dot-${area}`} /> : null}
      <Icon name={area} size={24} color={theme.ink} />
      <T variant="subheadStrong" style={{ marginTop: 6 }}>
        {areaName(area)}
      </T>
      <T variant="footnote" color={theme.muted} numberOfLines={3}>
        {t.line}
      </T>
    </Press>
  );
}

export const styles = StyleSheet.create({
  section: { marginTop: 28, marginBottom: 10, flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 8 },
  empty: { paddingVertical: 4 },
  chip: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, borderWidth: 1, flexShrink: 0, alignSelf: "center" },
  card: { borderWidth: 1, borderRadius: RADIUS, padding: 16, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 14, paddingVertical: 13, paddingHorizontal: 14, minHeight: 60 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  list: { gap: 8 },
  cardBody: { gap: 10 },
  acts: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  btn: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  tile: { borderWidth: 1, borderRadius: 14, paddingTop: 12, paddingHorizontal: 10, paddingBottom: 10, minHeight: 104, gap: 3 },
  dot: { position: "absolute", top: 11, right: 11, width: 9, height: 9, borderRadius: 5 },
});
