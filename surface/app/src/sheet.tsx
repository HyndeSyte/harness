// The one bottom sheet: an item's detail or the message to Cain. It rises with two detents (fitted to
// its content, and nearly full), swipes down to dismiss, and closes on the backdrop. On web it is a
// modal dialog: focus moves into it, Tab stays inside it, Escape closes it, and focus goes back to
// what opened it.
import { BottomSheetBackdrop, BottomSheetModal, BottomSheetScrollView, type BottomSheetBackdropProps } from "@gorhom/bottom-sheet";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, View, useWindowDimensions, type HostInstance } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CloseButton, ItemSheet, SHEET_TITLE_ID, TalkSheet } from "./components/Sheets";
import { tap } from "./haptics";
import type { Item } from "./snapshot";
import { send as sendToCain } from "./talk";
import { GUTTER, columnFor, useTheme } from "./theme";
import { useToast } from "./toast";

export type SheetState = { kind: "item"; item: Item } | { kind: "talk"; item: Item | null; prefill?: string };

interface SheetApi {
  // Whether the sheet is up: the talk bar steps aside while it is.
  open: boolean;
  openItem: (item: Item) => void;
  openTalk: (item: Item | null, prefill?: string) => void;
  close: () => void;
}

const Ctx = createContext<SheetApi>({ open: false, openItem: () => {}, openTalk: () => {}, close: () => {} });
export const useSheet = () => useContext(Ctx);

export function SheetProvider({ children, now }: { children: ReactNode; now: Date }) {
  const [state, setState] = useState<SheetState | null>(null);
  // Bumped on every open, so a new message starts from its own prefill.
  const [key, setKey] = useState(0);
  const ref = useRef<BottomSheetModal>(null);
  const opener = useRef<Element | null>(null);
  const toast = useToast();

  const open = useCallback((s: SheetState) => {
    if (Platform.OS === "web" && typeof document !== "undefined" && !opener.current) opener.current = document.activeElement;
    setState(s);
    setKey((k) => k + 1);
  }, []);
  useEffect(() => {
    if (state) ref.current?.present();
  }, [state, key]);
  const close = useCallback(() => ref.current?.dismiss(), []);
  const dismissed = useCallback(() => {
    setState(null);
    const el = opener.current as HTMLElement | null;
    opener.current = null;
    if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
  }, []);
  const api = useMemo<SheetApi>(
    () => ({ open: state !== null, openItem: (item) => open({ kind: "item", item }), openTalk: (item, prefill) => open({ kind: "talk", item, prefill }), close }),
    [open, close, state],
  );
  const onSend = useCallback(
    async (title: string | null, message: string) => {
      const { copied, told } = await sendToCain(title, message);
      if (copied) {
        close();
        tap("success");
      }
      toast(told);
    },
    [close, toast],
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      <Host sheetRef={ref} onDismiss={dismissed} onClose={close} dialogKey={state ? `${state.kind}-${key}` : "none"}>
        {state?.kind === "item" ? (
          <ItemSheet item={state.item} now={now} onTalk={(item) => open({ kind: "talk", item })} />
        ) : state?.kind === "talk" ? (
          <TalkSheet key={key} item={state.item} prefill={state.prefill} onSend={onSend} />
        ) : null}
      </Host>
    </Ctx.Provider>
  );
}

// dialogKey changes with every open (an item's detail, then the message about it, is two opens), so the
// dialog mounts afresh and focus moves into the new content instead of staying on a button that is gone.
function Host({
  sheetRef,
  onDismiss,
  onClose,
  dialogKey,
  children,
}: {
  sheetRef: React.RefObject<BottomSheetModal | null>;
  onDismiss: () => void;
  onClose: () => void;
  dialogKey: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { width } = useWindowDimensions();
  const snapPoints = useMemo(() => ["90%"], []);
  const backdrop = useCallback(
    (p: BottomSheetBackdropProps) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} pressBehavior="close" opacity={theme.dark ? 0.5 : 0.32} />,
    [theme.dark],
  );
  return (
    <BottomSheetModal
      ref={sheetRef}
      snapPoints={snapPoints}
      enableDynamicSizing
      enablePanDownToClose
      onDismiss={onDismiss}
      backdropComponent={backdrop}
      animateOnMount={!reduced}
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode="adjustResize"
      style={{ marginHorizontal: Math.max(0, (width - columnFor(width)) / 2) }}
      backgroundStyle={{ backgroundColor: theme.app, borderTopLeftRadius: 22, borderTopRightRadius: 22 }}
      handleIndicatorStyle={{ backgroundColor: theme.soft2, width: 40, height: 5 }}
      accessible={false}
    >
      <BottomSheetScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: GUTTER, paddingBottom: 24 + insets.bottom }}>
        <Dialog key={dialogKey} onClose={onClose}>
          {children}
        </Dialog>
      </BottomSheetScrollView>
    </BottomSheetModal>
  );
}

const FOCUSABLE = 'button, [role="button"], [role="link"], textarea, input, a[href], [tabindex]:not([tabindex="-1"])';

// The sheet's content as a modal dialog. Web: focus starts on Close, Tab and Shift-Tab wrap inside,
// Escape closes.
function Dialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const root = useRef<HostInstance>(null);
  const closeRef = useRef<HostInstance>(null);
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    // On web a View is its DOM element.
    const node = root.current instanceof HTMLElement ? root.current : null;
    const first = requestAnimationFrame(() => {
      const close = closeRef.current;
      if (close instanceof HTMLElement) close.focus({ preventScroll: true });
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !node) return;
      const f = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true");
      if (!f.length) return;
      const a = f[0];
      const z = f[f.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !node.contains(active)) {
        e.preventDefault();
        a.focus({ preventScroll: true });
      } else if (e.shiftKey && active === a) {
        e.preventDefault();
        z.focus({ preventScroll: true });
      } else if (!e.shiftKey && active === z) {
        e.preventDefault();
        a.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(first);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);
  return (
    <View ref={root} role="dialog" aria-modal aria-labelledby={SHEET_TITLE_ID} testID="sheet" style={{ paddingTop: 4 }}>
      <CloseButton ref={closeRef} onClose={onClose} />
      {children}
    </View>
  );
}
