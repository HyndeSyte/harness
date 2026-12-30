// The pieces every screen is built from: section headers (always present), the quiet one-line empty
// state, the state mark, item rows, the Needs you card and the area tiles. One rule orders every one of
// them: what it is first, where it stands next, its state and proof on the last line.
import { useContext, type ReactNode } from "react";
import { Linking, StyleSheet, View } from "react-native";
import { usePageWidth } from "../frame";
import type { Area } from "../../../shared/v4";
import { useNow } from "../data";
import { MOVE_LABEL, NOT_MOVING, UNKNOWN, ageLine, areaName, askedLine, isMoving, isUnchecked, lateNote, moreLine, movedLine, tile, tileLabel, toDoLine, waitKnown, waitLine } from "../model";
import type { AnswerResult, Ask, Board, Item, LaterRow, Move, Row } from "../snapshot";
import { useLock, useTold } from "../lock";
import { BIG_TEXT, RADII, READ_AT, SPACE, TAP_MAIN, elevate, tone, useTheme, type Theme, type Tone } from "../theme";
import { RowAnswer, useAnswerable } from "./Answer";
import { Icon } from "./Icon";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

// A section's name, with a hairline running on from it to the edge: the page reads as a
// few named bands, not a stack of boxes. Needs you's is in the accent, behind its mark.
export function Section({ title, right, need, testID }: { title: string; right?: string; need?: boolean; testID?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.section}>
      {need ? <Mark tone="you" /> : null}
      <T variant="section" role="heading" aria-level={2} accessibilityRole="header" color={need ? theme.accent : theme.ink} style={styles.sectionName} testID={testID}>
        {title}
      </T>
      <View aria-hidden style={[styles.rule, { backgroundColor: need ? theme.accentLine : theme.line }]} />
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

// A state's mark: a diamond (his move), a filled dot (moving), a ring (queued) or a short bar (not moving,
// parked). Decorative: the word beside it says the state.
export function Mark({ tone: t, testID }: { tone: Tone; testID?: string }) {
  const c = tone(useTheme(), t);
  const shape =
    c.mark === "bar"
      ? { height: 3, borderRadius: 2, backgroundColor: c.color }
      : c.mark === "ring"
        ? { borderWidth: 2, borderColor: c.color }
        : c.mark === "diamond"
          ? { width: 9, height: 9, borderRadius: 2, backgroundColor: c.color, transform: [{ rotate: "45deg" }] }
          : { backgroundColor: c.color };
  return (
    <View aria-hidden style={styles.markBox} testID={testID}>
      <View style={[styles.mark, shape]} />
    </View>
  );
}

// An item's chip word, by the one proof rule (model.ts, isMoving): his move says "Your move"; an item
// with a recorded step in three days before the snapshot says its Move ("Cain's on it", "Queued",
// "Parked"); one without says "Not moving", or "Parked" for a parked one (meant to sit, claiming no
// motion). So an idle item never says "Cain's on it", on any screen or in the sheet.
export function chipWord(board: Board, item: Item): { word: string; tone: Move } {
  if (item.move === "you" || isMoving(board, item)) return { word: MOVE_LABEL[item.move], tone: item.move };
  if (item.move === "parked") return { word: MOVE_LABEL.parked, tone: "parked" };
  return { word: isUnchecked(board, item) ? UNKNOWN : NOT_MOVING, tone: "parked" };
}

// The state, as its mark and its word. `pill` (the sheet's top) puts it on its tone's soft fill.
export function Chip({ item, board, pill }: { item: Item; board: Board; pill?: boolean }) {
  const theme = useTheme();
  const { word, tone: t } = chipWord(board, item);
  const c = tone(theme, t);
  return (
    <View style={[styles.chip, pill ? { backgroundColor: c.fill, paddingHorizontal: 10, paddingVertical: 4 } : null]}>
      <Mark tone={t} />
      <T variant="footnote" color={c.color} style={{ fontWeight: "600" }} numberOfLines={1} testID={`chip-${item.id}`}>
        {word}
      </T>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: object }) {
  const theme = useTheme();
  return <View style={[styles.card, elevate(theme, 1), style]}>{children}</View>;
}

// A row's or a tile's look by whether anything is happening in it: live sits raised (theme.ts, elevate),
// quiet lies flat on the page with only its hairline, so what moves stands out and what doesn't recedes.
export const surface = (theme: Theme, live: boolean) => elevate(theme, live ? 2 : 0);

// One item: its title, where it stands, then one last line with its state (Chip) and, when it isn't his
// move, its proof ("Last moved 12 days ago", against the snapshot's made_at, model.ts movedLine). The text
// has the row's whole width. A row that is his move or moving is raised; the rest lie flat. One tap opens
// its sheet. The clock a row words an old snapshot against is the app's one clock (useNow, the root's Clock),
// the same the titles and the sheet read, inside a sheet's provider or not. A row reads only the clock, never
// useBoard, so a list of rows doesn't open a board query each.
// `waiting`: a row under Waiting says what it waits for in place of where it stands, or nothing when that
// isn't known. Its words, name and all, are only what lock.ts lets it say.
export function ItemRow({ item, board, onOpen, late, waiting }: { item: Item; board: Board; onOpen: (item: Item, board: Board) => void; late?: boolean; waiting?: boolean }) {
  const theme = useTheme();
  const now = useNow();
  const moved = (late && lateNote(board, item, now)) || (item.move === "you" ? null : movedLine(board, item, now));
  const live = item.move === "you" || isMoving(board, item);
  const { title, status, waits } = useTold(item);
  const line = !waiting ? status : waits && waitKnown(board, item) ? `Waiting on: ${waits}` : null;
  return (
    <Press
      onPress={() => onOpen(item, board)}
      label={`${title}. ${chipWord(board, item).word}${line ? `. ${line}` : ""}${moved ? `. ${moved}` : ""}`}
      hint="Opens where it stands"
      testID={`row-${item.id}`}
      style={[styles.row, surface(theme, live)]}
    >
      <View style={styles.rowText}>
        <T variant="bodyStrong">{title}</T>
        {line ? (
          <T variant="subhead" color={theme.muted} numberOfLines={3}>
            {line}
          </T>
        ) : null}
        <View style={styles.foot}>
          <Chip item={item} board={board} />
          {moved ? (
            <T variant="footnote" color={theme.muted} testID={`moved-${item.id}`}>
              {moved}
            </T>
          ) : null}
        </View>
      </View>
    </Press>
  );
}

// An item as the Roadmap lists it.
export function NextRow({ item, onOpen }: { item: Item; onOpen: () => void }) {
  const now = useNow();
  const { title, waits } = useTold(item);
  return <PlanRow title={title} waits={waits ? `Waiting on: ${waits}` : item.waits?.trim() ? null : "Waiting on: Nothing right now"} age={ageLine(item, now)} onOpen={onOpen} testID={`row-${item.id}`} />;
}
// One thing not moving yet: what it waits on and its age. A saved idea has no more to open, so it is no button.
export function PlanRow({ title, waits = null, age, onOpen, testID }: { title: string; waits?: string | null; age: string | null; onOpen?: () => void; testID: string }) {
  const theme = useTheme();
  const style = [styles.row, surface(theme, false)];
  const text = (
    <View style={styles.rowText}>
      <T variant="bodyStrong">{title}</T>
      {waits ? <T variant="subhead" color={theme.muted}>{waits}</T> : null}
      {age ? <T variant="footnote" color={theme.muted}>{age}</T> : null}
    </View>
  );
  if (!onOpen) return <View style={style} testID={testID}>{text}</View>;
  return <Press onPress={onOpen} label={sentences(title, waits, age)} hint="Opens where it stands" testID={testID} style={style}>{text}</Press>;
}
export function IdeaRow({ row }: { row: LaterRow }) {
  const now = useNow();
  return <PlanRow title={useTold({ ...row, move: "parked" }).title} age={askedLine(row.asked, now)} testID="idea" />;
}

// A row that goes somewhere: a title, one line, and a chevron.
// `strong`: the one line with a deadline, a drive's.
export function LinkRow({ title, strong, line, onPress, label, testID }: { title: string; strong?: string | null; line?: string; onPress: () => void; label: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Press onPress={onPress} role="link" label={label} testID={testID} style={[styles.row, surface(theme, true)]}>
      <View style={styles.rowText}>
        <T variant="lede">{title}</T>
        {strong ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="vehicles" size={18} color={theme.muted} />
            <T variant="subheadStrong" style={{ flexShrink: 1 }}>
              {strong}
            </T>
          </View>
        ) : null}
        {line ? (
          <T variant="subhead" color={theme.muted}>
            {line}
          </T>
        ) : null}
      </View>
      <Icon name="chev" size={20} color={theme.muted} />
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

// A card's question is large; one longer than QUESTION_LONG characters steps down to the
// lede size, so a long question doesn't push its answer off the first screen.
export const QUESTION_LONG = 60;
export const questionSize = (q: string) => (q.length > QUESTION_LONG ? "lede" : "title");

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
  // On a phone the answers stack, the answer first, each the card's width; from the reading width up they
  // share a row, unless his text is large: then the two no longer fit beside each other on every width.
  const big = useContext(FontScale) >= BIG_TEXT;
  const stack = usePageWidth() < READ_AT || big;
  return (
    <View
      role="group"
      aria-label={`Needs you: ${heading}`}
      testID={`need-${item.id}`}
      style={needCard(theme)}
    >
      <Press onPress={() => onOpen(item)} label={sentences(heading, question, item.status)} hint="Opens where it stands" testID={`need-${item.id}-open`} style={styles.cardBody}>
        <T variant={questionSize(heading)} testID={`need-${item.id}-heading`}>
          {heading}
        </T>
        {question ? (
          <T variant="callout" testID={`need-${item.id}-question`}>
            {question}
          </T>
        ) : null}
        <T variant="callout" color={theme.muted} numberOfLines={4}>
          {item.status}
        </T>
        <T variant="footnote" color={theme.muted} testID={`need-${item.id}-line`}>
          {toDoLine(item, now)}
        </T>
      </Press>
      <View style={[styles.acts, stack ? styles.stack : null]} testID={`need-${item.id}-acts`}>
        <Press
          onPress={() => onTalk(item, ask?.replyText)}
          label={ask ? ask.reply : `Answer Cain about ${item.title}`}
          testID={`need-${item.id}-answer`}
          containerStyle={stack ? undefined : styles.first}
          style={[styles.btn, { backgroundColor: theme.accent }]}
        >
          <T variant="bodyStrong" color={theme.onAccent}>
            {ask?.reply ?? "Answer Cain"}
          </T>
        </Press>
        <Press onPress={() => onTalk(item)} label={`Ask Cain about ${item.title}`} testID={`need-${item.id}-ask`} containerStyle={stack ? undefined : styles.other} style={[styles.btn, styles.second, { borderColor: theme.accent }]}>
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
      style={needCard(theme)}
    >
      <T variant={questionSize(wait.text)}>{wait.text}</T>
      <T variant="footnote" color={theme.muted} testID={`wait-${id}-line`}>
        {waitLine(wait.posted, now)}
      </T>
      <RowAnswer row={wait} results={results} now={now} />
      <View style={styles.acts}>
        <Press
          onPress={() => void open(wait.link).catch(() => undefined)}
          label={`Open in Discord: ${wait.text}`}
          hint="Opens the message in Discord, where you tap your answer"
          testID={`wait-${id}-open`}
          containerStyle={styles.first}
          style={answerable ? [styles.btn, styles.second, { borderColor: theme.accent }] : [styles.btn, { backgroundColor: theme.accent }]}
        >
          <T variant="subheadStrong" color={answerable ? theme.ink : theme.onAccent}>
            Open in Discord
          </T>
        </Press>
      </View>
    </View>
  );
}

// A card that needs him: the one tinted surface on any screen (the accent's soft fill and its thinned
// hairline), the question large, and its answer a full-width button under it.
export const needCard = (theme: Theme) => [styles.card, styles.need, { backgroundColor: theme.accentSoft, borderColor: theme.accentLine }];

// More waiting than the site was sent (round 1 of review): how many, and one button that opens his DM in
// Discord, where they are.
export function MoreCard({ count, link, open = (u) => Linking.openURL(u) }: { count: number; link: string; open?: (url: string) => Promise<unknown> }) {
  const theme = useTheme();
  return (
    <View role="group" aria-label={moreLine(count)} testID="wait-more" style={needCard(theme)}>
      <T variant="lede">{moreLine(count)}</T>
      <View style={styles.acts}>
        <Press
          onPress={() => void open(link).catch(() => undefined)}
          label={`Open in Discord: ${moreLine(count)}`}
          hint="Opens your conversation in Discord"
          testID="wait-more-open"
          containerStyle={styles.first}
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

// An area tile: its icon and name on one line, then one line of what is in it; the "his move" mark when
// something in it needs him. A quiet one lies flat in the muted grey, in the same place and at the same size, so the tiles
// never move and the ones with something in them are the ones he sees.
export function Tile({ board, area, width, onOpen }: { board: Board; area: Area; width: number; onOpen: (area: Area) => void }) {
  const theme = useTheme();
  const open = useLock() === "open";
  const t = tile(board, area, open);
  return (
    <Press onPress={() => onOpen(area)} role="link" label={tileLabel(board, area, open)} testID={`tile-${area}`} containerStyle={{ width }} style={[styles.tile, surface(theme, !t.quiet)]}>
      <View style={styles.tileTop}>
        <Icon name={area} size={22} color={t.quiet ? theme.muted : theme.ink} />
        <T variant="subheadStrong" color={t.quiet ? theme.muted : theme.ink} style={{ flex: 1 }}>
          {areaName(area)}
        </T>
        {t.needsYou ? <Mark tone="you" testID={`dot-${area}`} /> : null}
      </View>
      <T variant="footnote" color={theme.muted} numberOfLines={3}>
        {t.line}
      </T>
    </Press>
  );
}

export const styles = StyleSheet.create({
  section: { marginTop: SPACE.xxl + SPACE.xs, marginBottom: SPACE.md, flexDirection: "row", alignItems: "center", gap: SPACE.md },
  sectionName: { flexShrink: 1 },
  rule: { flex: 1, minWidth: SPACE.lg, height: 1 },
  empty: { paddingVertical: SPACE.xs },
  markBox: { width: 12, height: 12, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  mark: { width: 10, height: 10, borderRadius: 5 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: RADII.pill, flexShrink: 0, alignSelf: "flex-start" },
  card: { borderWidth: 1, borderRadius: RADII.card, padding: SPACE.lg, gap: SPACE.md },
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md, borderWidth: 1, borderRadius: RADII.row, paddingVertical: 14, paddingHorizontal: SPACE.lg, minHeight: 60 },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  foot: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: SPACE.md, rowGap: 2, marginTop: SPACE.xs },
  list: { gap: SPACE.sm },
  cardBody: { gap: SPACE.sm },
  need: { borderRadius: RADII.need, padding: SPACE.lg + SPACE.xs, gap: SPACE.lg },
  // A card's answers fill its width: the answer itself (filled) and a quiet outline, whose edge is the
  // accent at full strength (a control's boundary reads at 3:1 or better against the card's tint).
  acts: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  stack: { flexDirection: "column", flexWrap: "nowrap" },
  first: { flexGrow: 1, flexBasis: 240, maxWidth: "100%" },
  other: { flexGrow: 1, flexBasis: 140 },
  btn: { borderRadius: RADII.row, paddingVertical: 10, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center", width: "100%", minHeight: TAP_MAIN },
  second: { borderWidth: 1.5, backgroundColor: "transparent" },
  tile: { borderWidth: 1, borderRadius: RADII.row, paddingVertical: SPACE.md, paddingHorizontal: SPACE.md, minHeight: 76, gap: SPACE.xs, flexGrow: 1 },
  tileTop: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
});
