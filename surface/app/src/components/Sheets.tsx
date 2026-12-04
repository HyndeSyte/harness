// What the bottom sheet holds: an item's detail (Where it stands, Waiting on, Done when, then Talk to
// Cain about this) or the message to Cain, with the item pinned.
import { BottomSheetTextInput } from "@gorhom/bottom-sheet";
import { forwardRef, useContext, useState } from "react";
import { Platform, StyleSheet, TextInput, View, type HostInstance } from "react-native";
import { whenLine } from "../model";
import type { Item } from "../snapshot";
import { useTheme } from "../theme";
import { Icon } from "./Icon";
import { Chip } from "./Parts";
import { Press } from "./Press";
import { FontScale, T } from "./Text";

export const SHEET_TITLE_ID = "sheet-title";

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
    <View style={[styles.fact, { borderTopColor: theme.line }]}>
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

export function ItemSheet({ item, now, onTalk }: { item: Item; now: Date; onTalk: (item: Item) => void }) {
  const theme = useTheme();
  return (
    <View testID="item-sheet">
      <View style={styles.chipRow}>
        <Chip move={item.move} />
      </View>
      <T variant="title" nativeID={SHEET_TITLE_ID} role="heading" aria-level={2} accessibilityRole="header" style={styles.title}>
        {item.title}
      </T>
      <T variant="subhead" color={theme.muted}>
        {whenLine(item, now)}
      </T>
      <View style={[styles.facts, { backgroundColor: theme.card, borderColor: theme.line }]}>
        <Fact label="Where it stands" note={item.fresh ? null : "It has moved since this was written."}>
          {item.status}
        </Fact>
        <Fact label="Waiting on">{item.waits ?? "Nothing right now"}</Fact>
        <Fact label="Done when">{item.done}</Fact>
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

export function TalkSheet({ item, prefill, onSend }: { item: Item | null; prefill?: string; onSend: (title: string | null, message: string) => void }) {
  const theme = useTheme();
  const scale = useContext(FontScale);
  const [text, setText] = useState(prefill ?? "");
  const Input = Platform.OS === "web" ? TextInput : BottomSheetTextInput;
  const empty = !text.trim();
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
          { color: theme.ink, backgroundColor: theme.card, borderColor: theme.line, fontSize: 17 * (Platform.OS === "web" ? scale : 1) },
        ]}
      />
      <Press
        onPress={() => onSend(item?.title ?? null, text)}
        disabled={empty}
        label="Send"
        hint="Copies your message and opens Cain's Discord to paste it"
        testID="talk-send"
        containerStyle={{ marginTop: 12 }}
        style={[styles.wide, { backgroundColor: theme.ink }]}
      >
        <T variant="subheadStrong" color={theme.app}>
          Send
        </T>
      </Press>
      <T variant="footnote" color={theme.muted} style={{ marginTop: 10 }}>
        Send copies your message and opens Cain's Discord, ready to paste.
      </T>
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
  wide: { borderRadius: 12, paddingVertical: 12, paddingHorizontal: 16, alignItems: "center", justifyContent: "center", width: "100%" },
  btnRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  pin: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, marginVertical: 12 },
  input: { minHeight: 120, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 14, textAlignVertical: "top" },
});
