// What the bottom sheet holds: an item's detail (Where it stands, Waiting on, Done when, then Talk to
// Cain about this) or the message to Cain, with the item pinned, and the conversation with him where this
// device can talk from the site.
import { BottomSheetTextInput } from "@gorhom/bottom-sheet";
import { forwardRef, useContext, useEffect, useState } from "react";
import { Linking, Platform, StyleSheet, TextInput, View, type HostInstance } from "react-native";
import { useAnswering } from "../answering";
import { TEXT_MAX } from "../../../shared/talk";
import { aged, directions, entries, eventAway, eventDrive, eventWhen, isStreet, late, opens, over } from "../calendar";
import { useCalendar } from "../calendar-live";
import { useBoard, useNow } from "../data";
import { gotLine, textProblem, type Line } from "../conversation";
import { isTold, plain, useLock } from "../lock";
import { movedLine, whenLine } from "../model";
import type { Board, Item } from "../snapshot";
import { TapOffer } from "./TapOffer";
import { useTalking, type BoxState, type TalkMode } from "../talking";
import { TAP_MAIN, elevate, useTheme } from "../theme";
import { clock } from "../time";
import { SetupCard } from "./Answer";
import { Icon } from "./Icon";
import { Chip } from "./Parts";
import { Press } from "./Press";
import { LockedRest } from "./Lock";
import { SHEET_TITLE_ID } from "./Say";
import { FontScale, T } from "./Text";


export const CloseButton = forwardRef<HostInstance, { onClose: () => void }>(function CloseButton({ onClose }, ref) {
  const theme = useTheme();
  return (
    <Press pressRef={ref} onPress={onClose} label="Close" testID="sheet-close" containerStyle={styles.close} style={styles.closeInner} haptic={false}>
      <Icon name="x" size={20} color={theme.muted} />
    </Press>
  );
});

function Fact({ label, children, note }: { label: string; children: string; note?: string | null }) {
  const theme = useTheme();
  return (
    <View style={[styles.fact, { borderTopColor: theme.lineRaised }]}>
      <T variant="caption" color={theme.faint} role="heading" aria-level={3} accessibilityRole="header">
        {label}
      </T>
      <T variant="subhead">{children}</T>
      {note ? (
        <T variant="footnote" color={theme.muted}>
          {note}
        </T>
      ) : null}
    </View>
  );
}

// The map gets the place he taps for and nothing else: on the web, not even the address of this site.
const openMaps = async (place: string) => (Platform.OS === "web" ? void window.open(directions(place), "_blank", "noopener,noreferrer") : void (await Linking.openURL(directions(place))));

// One event, only as the newest copy has it, so nothing here outlasts days the page has hidden (the sheet goes with them). It
// only shows: Cain takes no calendar change from the site, so it offers none.
export function EventSheet({ k }: { k: string }) {
  const theme = useTheme();
  const { days } = useCalendar();
  const now = useNow();
  const [shut, setShut] = useState(false);
  if (!days) return null;
  const e = entries(days).find((x) => x.k === k);
  const old = late(days, now);
  const [away, done] = [e && eventAway(e, days, now), !!e && !old && over(e, now)];
  const drive = e && eventDrive(e, old ? null : now);
  return (
    <View testID="event-sheet">
      <T variant="title" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} accessibilityRole="header" style={styles.title}>
        {e?.title ?? "This event isn't here"}
      </T>
      <T variant="subhead" color={theme.muted} testID="event-when" {...(e ? null : { role: "status" as const })}>
        {e ? eventWhen(e) : "It isn't in the newest update of your calendar."}
      </T>
      {away ? (
        <T variant="subhead" color={theme.muted} testID="event-away">
          {away}
        </T>
      ) : null}
      {e && (old || done) ? (
        <T variant="subhead" testID="event-age">
          {old ? aged(days, now) : "This is over."}
        </T>
      ) : null}
      {e ? (
        <View style={[styles.facts, elevate(theme, 2)]}>
          {drive ? <Fact label="The drive">{drive}</Fact> : null}
          {e.place ? <Fact label="Where">{e.place}</Fact> : null}
          {e.trip || !opens(e) ? null : <Fact label="Calendar">{e.family ? "Family" : "Yours"}</Fact>}
        </View>
      ) : null}
      {/* The place in an old copy may have changed, so it gets no button. */}
      {e && !old && isStreet(e.place) ? (
        <Press role="link" onPress={() => void openMaps(e.place!).then(() => setShut(false), () => setShut(true))} label={`Directions to ${e.place}`} hint="Opens Maps" testID="directions" style={[styles.wide, { backgroundColor: theme.ink }]}>
          <T variant="bodyStrong" color={theme.app}>
            Directions
          </T>
        </Press>
      ) : null}
      {shut ? (
        <T variant="subhead" role="status" testID="maps-shut">
          Maps didn't open.
        </T>
      ) : null}
    </View>
  );
}

const inWords = (words: string | null | undefined, none = "") => plain(words) ?? (words?.trim() ? "No plain words for it yet" : none);
// `board`: the snapshot the item was opened from, so its chip and proof line follow the one proof rule
// (model.ts, isMoving and movedLine), as its row did.
export function ItemSheet({ item, board, now, onTalk }: { item: Item; board: Board; now: Date; onTalk: (item: Item) => void }) {
  const theme = useTheme();
  const his = item.move === "you";
  return (
    <View testID="item-sheet">
      <View style={styles.chipRow}>
        <Chip item={item} board={board} pill />
      </View>
      <T variant="title" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} accessibilityRole="header" style={styles.title}>
        {item.title}
      </T>
      <T variant="subhead" color={theme.muted}>
        {whenLine(item, now, his)}
      </T>
      {his ? null : (
        <T variant="footnote" color={theme.muted} testID="sheet-moved">
          {movedLine(board, item, now)}
        </T>
      )}
      <View style={[styles.facts, elevate(theme, 2)]}>
        <Fact label="Where it stands" note={item.fresh ? null : "It has moved since this was written."}>
          {inWords(item.status)}
        </Fact>
        <Fact label="Waiting on">{inWords(item.waits, "Nothing right now")}</Fact>
        <Fact label="Done when">{inWords(item.done)}</Fact>
      </View>
      <Press onPress={() => onTalk(item)} label="Talk to Cain about this" testID="sheet-talk" style={[styles.wide, { backgroundColor: theme.ink }]}>
        <View style={styles.btnRow}>
          <Icon name="bubble" size={18} color={theme.app} />
          <T variant="subheadStrong" color={theme.app}>
            Talk to Cain about this
          </T>
        </View>
      </Press>
    </View>
  );
}

// The message to Cain. Where this device can talk from the site (src/talking.tsx, mode ready): the conversation,
// then the box; Send seals his words for home and sends them, and each line says where it stands. Send never
// falls back to Discord by itself: on a device not added yet (setup) it offers set-up; while the device is
// loading, has no box key (nobox), or home hasn't confirmed its box key (registering), his words stay in the box,
// the sheet says why, and Open Discord instead is its own tap. Only with no talk at all (copy: a snapshot with no
// talk yet, or a browser that can't hold the keys) does Send copy and open Discord as before (onSend).
export function TalkSheet({ item, prefill, onText, onSend }: { item: Item | null; prefill?: string; onText?: (text: string) => void; onSend: (title: string | null, message: string) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const talking = useTalking();
  const { id } = useAnswering();
  const [lock, { board }] = [useLock(), useBoard()];
  const [text, setText] = useState(prefill ?? "");
  useEffect(() => onText?.(text), [onText, text]);
  const [offer, setOffer] = useState(false);
  const [told, setTold] = useState<string | null>(null);
  const Input = Platform.OS === "web" ? TextInput : BottomSheetTextInput;
  const problem = textProblem(text);
  const mode = talking.mode;
  const watch = talking.watch;
  useEffect(() => watch(), [watch]);
  const blocked = mode === "loading" || mode === "nobox" || mode === "registering";
  // Send again: when its record couldn't be written, nothing went and the sheet says so.
  const again = (nonce: string) => {
    const r = talking.again(nonce);
    setTold(r.ok ? null : r.why === "unsaved" ? r.told : told);
  };
  const go = () => {
    if (mode === "ready") {
      const r = talking.send(item?.title ?? null, text);
      // His words leave the box only once his message's outbox record was written and it went; when the record
      // couldn't be written, nothing was sent and the sheet says so.
      if (r.ok) {
        setText("");
        setTold(null);
      } else if (r.why === "unsaved") setTold(r.told);
    } else if (mode === "setup") setOffer(true);
    else if (mode === "copy") onSend(item?.title ?? null, text);
  };
  const discord = (
    <Press
      onPress={() => onSend(item?.title ?? null, text)}
      label="Open Discord instead"
      hint="Copies your message and opens Cain's Discord to paste it"
      testID="talk-discord"
      style={[styles.wide, { backgroundColor: theme.soft }]}
    >
      <T variant="subheadStrong">Open Discord instead</T>
    </Press>
  );
  return (
    <View testID="talk-sheet">
      <T variant="title" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} accessibilityRole="header" style={styles.title}>
        Talk to Cain
      </T>
      {item ? (
        <View style={[styles.pin, { backgroundColor: theme.soft }]} testID="talk-pin">
          <Icon name="bubble" size={16} color={theme.ink} />
          <T variant="subhead" style={{ flex: 1 }}>
            About: <T variant="subheadStrong">{item.title}</T>
          </T>
        </View>
      ) : (
        <T variant="subhead" color={theme.muted} style={{ marginTop: 8, marginBottom: 12 }}>
          Say anything. Cain files it and keeps it moving.
        </T>
      )}
      {(mode === "ready" || mode === "registering") && talking.lines.length ? (
        <Thread lines={talking.lines} items={lock === "open" ? null : (board?.items ?? [])} onAgain={again} canAgain={mode === "ready" && !talking.busy} />
      ) : null}
      <T variant="subhead" color={theme.muted} nativeID="talk-label" style={{ marginBottom: 6 }}>
        Your message
      </T>
      <Input
        testID="talk-input"
        value={text}
        onChangeText={setText}
        multiline
        placeholder="Type, or use your keyboard's mic"
        placeholderTextColor={theme.faint}
        accessibilityLabel="Your message"
        aria-labelledby="talk-label"
        maxFontSizeMultiplier={1.4}
        style={[
          styles.input,
          { color: theme.ink, backgroundColor: theme.raised, borderColor: theme.edge, fontSize: 17 * (Platform.OS === "web" ? scale : 1) },
        ]}
      />
      {/* The same ID is in the Discord message that asks about a change sent from this device. */}
      {id ? (
        <T variant="footnote" color={theme.muted} testID="talk-device-id" style={{ marginTop: 6 }}>
          {`This device's ID: ${id.match(/.{4}/g)?.join(" ")}`}
        </T>
      ) : null}
      {mode !== "copy" && problem === "long" ? (
        <T variant="footnote" color={theme.muted} role="alert" testID="talk-long" style={{ marginTop: 6 }}>
          {`That's more than one message holds (${TEXT_MAX.toLocaleString("en-US")} characters). Shorten it, or send the rest next.`}
        </T>
      ) : null}
      <Press
        onPress={go}
        disabled={problem === "empty" || (mode !== "copy" && problem === "long") || blocked || talking.busy}
        label="Send"
        hint={
          mode === "ready"
            ? "Sends your message to Cain at home"
            : mode === "setup"
              ? "Shows how to send from this device"
              : blocked
                ? "Sending from here isn't available yet"
                : "Copies your message and opens Cain's Discord to paste it"
        }
        testID="talk-send"
        containerStyle={{ marginTop: 12 }}
        style={[styles.wide, { backgroundColor: theme.ink }]}
      >
        <T variant="subheadStrong" color={theme.app}>
          Send
        </T>
      </Press>
      {told ? (
        <T variant="footnote" color={theme.ink} role="alert" testID="talk-kept" style={{ marginTop: 8 }}>
          {told}
        </T>
      ) : null}
      {mode === "setup" && offer ? (
        <View style={{ marginTop: 12, gap: 10 }} testID="talk-offer">
          <SetupCard rows={[]} force id="talk" noneLine="To send from here, set this device up once. Your messages then go straight to Cain." />
          {discord}
        </View>
      ) : null}
      {blocked ? (
        <View style={{ marginTop: 12, gap: 10 }} testID="talk-unavailable">
          <T variant="callout" role="status" aria-live="polite" accessibilityLiveRegion="polite" testID="talk-unavailable-line">
            {unavailableLine(mode, talking.box)}
          </T>
          {discord}
        </View>
      ) : null}
      <T variant="footnote" color={theme.muted} style={{ marginTop: 10 }} testID="talk-note">
        {mode === "copy"
          ? "Send copies your message and opens Cain's Discord, ready to paste."
          : "Your message goes to Cain at home, sealed so only your devices and home can read it. A copy also shows in your Discord messages with Cain."}
      </T>
    </View>
  );
}

// Why Send can't seal and send from here yet, in plain words.
const BOX_FAILED: Record<string, string> = {
  offline: "you're offline",
  signin: "your sign-in ran out; reload the page",
  busy: "too many at once",
  full: "the queue is full",
};
export function unavailableLine(mode: TalkMode, box: BoxState | null): string {
  if (mode === "loading") return "Getting this device ready to send from here. Your words stay in the box.";
  if (mode === "nobox") return "This device couldn't make or keep its message key, so it can't send sealed messages from here. Your words stay in the box.";
  const wait = "Sending from here starts once home confirms it. Your words stay in the box.";
  if (box?.kind === "failed") {
    const why = BOX_FAILED[box.failure];
    const secs = Math.round(box.retryMs / 1000);
    const mins = Math.round(secs / 60);
    const when = secs < 60 ? `${secs} second${secs === 1 ? "" : "s"}` : `${mins} minute${mins === 1 ? "" : "s"}`;
    if (box.failure === "unconfirmed") return `Home hasn't confirmed this device's message key yet. Trying again in ${when}. ${wait}`;
    return `This device's message key didn't reach home${why ? ` (${why})` : ""}. Trying again in ${when}. ${wait}`;
  }
  if (box?.kind === "refused") return `Home couldn't take this device's message key: ${box.why} It tries again within the hour. ${wait}`;
  if (box?.kind === "queued") return `Home has this device's message key in its queue. ${wait}`;
  return `Sending this device's message key to home. ${wait}`;
}

// The conversation, oldest first: his lines on the right, Cain's on the left, each named for a screen reader;
// a line this device can't open says so; a message on its way says where it stands, with Send again when it
// didn't arrive.
// `items`: the board's, while the lock is shut. A line about anything but what they tell of openly has no name and no words.
function Thread({ lines, items, onAgain, canAgain }: { lines: Line[]; items: readonly Item[] | null; onAgain: (nonce: string) => void; canAgain: boolean }) {
  const kept = lines.map((l) => {
    const about = l.kind === "closed" ? null : l.kind === "sent" ? l.sent.about : l.about;
    return !!items && !!about && !isTold(about, items);
  });
  return (
    <View role="list" aria-label="Your conversation with Cain" testID="talk-thread" style={styles.thread}>
      {lines.map((l, i) => (
        <ThreadLine kept={kept[i]} key={l.kind === "sent" ? `sent-${l.sent.nonce}` : l.id} line={l} onAgain={onAgain} canAgain={canAgain} />
      ))}
      {kept.includes(true) ? <LockedRest /> : null}
    </View>
  );
}

function ThreadLine({ line, kept, onAgain, canAgain }: { line: Line; kept: boolean; onAgain: (nonce: string) => void; canAgain: boolean }) {
  const theme = useTheme();
  if (line.kind === "closed") {
    return (
      <View role="listitem" testID={`talk-line-${line.id}`} style={styles.closed}>
        <T variant="footnote" color={theme.muted} style={{ fontStyle: "italic" }}>
          Sent before this device could read the conversation
        </T>
      </View>
    );
  }
  const yours = line.kind === "sent" || line.from === "you";
  const about = kept ? null : line.kind === "sent" ? line.sent.about : line.about;
  const words = kept ? "About something that is locked." : line.kind === "sent" ? line.sent.text : line.text;
  const at = line.kind === "sent" ? line.sent.sent : line.at;
  const status = line.kind === "sent" ? line.status.text : line.got === null ? null : gotLine(line.got, line.late === true);
  const who = yours ? "You" : "Cain";
  const id = line.kind === "sent" ? `talk-sent-${line.sent.nonce}` : `talk-line-${line.id}`;
  return (
    <View role="listitem" testID={id} style={[styles.lineWrap, yours ? styles.right : styles.left]}>
      <View
        aria-label={`${who}, ${clock(at)}${about ? `, about ${about}` : ""}: ${words}${status ? `. ${status}` : ""}`}
        style={[styles.bubble, yours ? { backgroundColor: theme.accentSoft, borderColor: theme.accentLine } : { backgroundColor: theme.raised, borderColor: theme.lineRaised }]}
      >
        <T variant="caption" color={theme.faint}>{`${who} · ${clock(at)}`}</T>
        {about ? (
          <T variant="footnote" color={theme.muted}>{`About ${about}`}</T>
        ) : null}
        <T variant="callout" selectable testID={`${id}-text`}>
          {words}
        </T>
      </View>
      {status ? (
        <T
          variant="footnote"
          color={line.kind === "sent" && line.status.again ? theme.ink : theme.muted}
          role="status"
          aria-live="polite"
          accessibilityLiveRegion="polite"
          testID={`${id}-status`}
          style={yours ? styles.textRight : undefined}
        >
          {status}
        </T>
      ) : null}
      {line.kind === "entry" && line.offer && !kept ? <TapOffer offer={line.offer} out={line.tapped} disabled={!canAgain} testID={`${id}-offer`} /> : null}
      {line.kind === "sent" && line.status.again && !kept ? (
        <Press onPress={() => onAgain(line.sent.nonce)} disabled={!canAgain} label="Send again" hint="Sends this message to Cain again" testID={`${id}-again`} style={[styles.again, { backgroundColor: theme.soft }]}>
          <T variant="subheadStrong">Send again</T>
        </Press>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  close: { position: "absolute", top: -4, right: -6, zIndex: 2, width: 44, height: 44, borderRadius: 22 },
  closeInner: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  chipRow: { flexDirection: "row", marginTop: 2 },
  title: { marginTop: 6, marginBottom: 4, paddingRight: 44 },
  facts: { marginVertical: 16, borderWidth: 1, borderRadius: 14, overflow: "hidden" },
  fact: { paddingVertical: 12, paddingHorizontal: 14, gap: 2, borderTopWidth: 1, marginTop: -1 },
  wide: { minHeight: TAP_MAIN, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", width: "100%" },
  btnRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  pin: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, marginVertical: 12 },
  input: { minHeight: 120, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14, textAlignVertical: "top" },
  thread: { gap: 12, marginBottom: 16 },
  lineWrap: { gap: 4, maxWidth: "88%" },
  left: { alignSelf: "flex-start", alignItems: "flex-start" },
  right: { alignSelf: "flex-end", alignItems: "flex-end" },
  bubble: { borderWidth: 1, borderRadius: 14, paddingVertical: 8, paddingHorizontal: 12, gap: 2, flexShrink: 1 },
  textRight: { textAlign: "right" },
  closed: { alignSelf: "center", paddingVertical: 2 },
  again: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
});
