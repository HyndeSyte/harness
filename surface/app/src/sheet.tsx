// The one bottom sheet: an item's detail or the message to Cain. It rises with two detents (fitted to
// its content, and nearly full), swipes down to dismiss, and closes on the backdrop. On web it is a
// modal dialog: focus moves into it, Tab stays inside it, Escape closes it, and focus goes back to
// what opened it.
import BottomSheet, { BottomSheetBackdrop, BottomSheetScrollView, type BottomSheetBackdropProps } from "@gorhom/bottom-sheet";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Platform, StyleSheet, View, useWindowDimensions, type HostInstance } from "react-native";
import { usePathname } from "expo-router";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Behind } from "./components/Lock";
import { ThingSheet } from "./components/Thing";
import { CloseButton, EventSheet, ItemSheet, TalkSheet } from "./components/Sheets";
import { SHEET_TITLE_ID } from "./components/Say";
import { useCalendar } from "./calendar-live";
import { useBoard } from "./data";
import { tap } from "./haptics";
import { isHeld } from "./lock";
import { useLook } from "./look";
import { sheetDown, sheetUp } from "./sheet-back";
import type { Board, Item } from "./snapshot";
import { send as sendToCain } from "./talk";
import { GUTTER, RADII, isWide, sideOf, useTheme } from "./theme";
import { useToast } from "./toast";

// An item opens with the board it was drawn from; once a board is loaded the sheet shows the item as the
// current board has it, so a refresh under an open sheet never leaves it disagreeing with its row.
export type SheetState = { kind: "item"; item: Item; board: Board } | { kind: "talk"; item: Item | null; prefill?: string } | { kind: "event"; k: string } | { kind: "thing"; k: string };

interface SheetApi {
  // Whether the sheet is up: the talk bar steps aside while it is.
  open: boolean;
  openItem: (item: Item, board: Board) => void;
  openTalk: (item: Item | null, prefill?: string) => void;
  openEvent: (event: { k: string }) => void;
  openThing: (thing: { k: string }) => void;
  close: (then?: () => void) => void; // then: where he goes from it
}

const Ctx = createContext<SheetApi>({ open: false, openItem: () => {}, openTalk: () => {}, openEvent: () => {}, openThing: () => {}, close: () => {} });
export const useSheet = () => useContext(Ctx);

// The sheet reads the board and the clock as every screen does (useBoard), so its words and the rows behind
// it are measured against one now.
export function SheetProvider({ children }: { children: ReactNode }) {
  // The sheet that is up, under the number of its own opening. Each opening has its own Host, and a close names
  // the opening it is for: one for a sheet that is no longer up is ignored, however late it comes. A closed
  // sheet is no longer open at once (`leaving`) and slides out; clearing the state then takes it off the screen,
  // whatever the library does or never says, since it is drawn here and not in the library's portal (its modal
  // keeps its own copy there, and closed in its first frame that copy stays for good).
  const [up, setUp] = useState<{ id: number; sheet: SheetState; leaving?: boolean } | null>(null);
  const opened = useRef(0);
  const upId = useRef<number | null>(null);
  // What he has typed in the sheet that is up, so the lock shutting over it loses none of it.
  const typed = useRef<string | undefined>(undefined);
  const onText = useCallback((text: string) => void (typed.current = text), []);
  const opener = useRef<Element | null>(null);
  const toast = useToast();
  const { board: live, now } = useBoard();
  const state = up?.sheet ?? null;
  // With no board loaded (a failed first load), the sheet shows the item as it was opened.
  const item = state?.kind === "item" ? (live ? live.items.find((i) => i.id === state.item.id) : state.item) : undefined;
  // A message draws the item it was opened on, so it is locked when that one is, or the same item as the board has it now. Once
  // locked it stays so for as long as that sheet is up: the item leaving the board, or changing again, opens nothing.
  const about = state?.kind === "talk" ? state.item : null;
  const nowHeld = !!about && [about, ...(live?.items.filter((i) => i.id === about.id) ?? [])].some(isHeld);
  const [heldId, setHeldId] = useState<number | null>(null);
  if (up && nowHeld && heldId !== up.id) setHeldId(up.id);
  const talkHeld = nowHeld || (!!about && heldId === up?.id);
  // An event's sheet goes with the days, whatever hides them.
  const { days } = useCalendar();
  const gone = (state?.kind === "item" && !item) || (state?.kind === "event" && !days);

  const open = useCallback((sheet: SheetState) => {
    if (Platform.OS === "web" && typeof document !== "undefined" && !document.activeElement?.closest('[role="dialog"]')) opener.current = document.activeElement;
    upId.current = ++opened.current;
    typed.current = undefined;
    setUp({ id: upId.current, sheet });
  }, []);
  // It is off the screen: swiped away, slid out, or what it shows is gone.
  const closed = useCallback((id: number) => {
    if (id === upId.current) upId.current = null;
    setUp((u) => (u?.id === id ? null : u));
  }, []);
  // Focus goes back to what opened the sheet once none is open.
  const isOpen = up !== null && !up.leaving;
  useEffect(() => {
    if (isOpen) return;
    const el = opener.current as HTMLElement | null;
    opener.current = null;
    if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
  }, [isOpen]);
  const close = useCallback((then?: () => void) => {
    upId.current = null;
    setUp((u) => u && { ...u, leaving: true });
    sheetDown(then);
  }, []);
  const shut = useCallback(() => close(), [close]);
  // Back closes it. However else it went, its entry in the history goes too.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (isOpen) sheetUp(shut);
    else sheetDown();
  }, [isOpen, shut]);
  useEffect(() => (Platform.OS === "web" ? () => sheetDown() : undefined), []);
  // From an item's detail to the message about it: new words in the sheet that is already up.
  const talkAbout = useCallback((item: Item) => setUp((u) => u && { ...u, sheet: { kind: "talk", item } }), []);
  // The item left the board, or the days went: nothing is left to show, so the sheet goes at once.
  useEffect(() => {
    if (gone && up) closed(up.id);
  }, [gone, up, closed]);
  const api = useMemo<SheetApi>(
    () => ({ open: isOpen, openItem: (item, board) => open({ kind: "item", item, board }), openTalk: (item, prefill) => open({ kind: "talk", item, prefill }), openEvent: ({ k }) => open({ kind: "event", k }), openThing: ({ k }) => open({ kind: "thing", k }), close }),
    [open, close, isOpen],
  );
  const onSend = useCallback(
    async (title: string | null, message: string) => {
      const id = upId.current;
      const { copied, told } = await sendToCain(title, message);
      if (copied) {
        if (id === upId.current) close();
        tap("success");
      }
      toast(told);
    },
    [close, toast],
  );

  return (
    <Ctx.Provider value={api}>
      {children}
      {up && state && !gone ? (
        <Host key={up.id} id={up.id} leaving={!!up.leaving} onGone={closed} onClose={shut} dialogKey={state.kind} fresh={state.kind === "thing"}>
          {state.kind === "talk" ? (
            <Behind held={talkHeld}>{() => <TalkSheet item={state.item} prefill={typed.current ?? state.prefill} onText={onText} onSend={onSend} />}</Behind>
          ) : state.kind === "event" ? (
            <EventSheet k={state.k} />
          ) : state.kind === "thing" ? (
            <ThingSheet k={state.k} />
          ) : item ? (
            <Behind held={isHeld(item)}>{() => <ItemSheet item={item} board={live ?? state.board} now={now} onTalk={talkAbout} />}</Behind>
          ) : null}
        </Host>
      ) : null}
    </Ctx.Provider>
  );
}

// How long a closed sheet has to slide out before it is taken away: just past the library's own slide.
export const OUT_MS = 400;

// One opening's sheet: up as soon as it mounts. dialogKey changes from an item's detail to the message about it,
// so the dialog mounts afresh and focus moves into the new content instead of staying on a button that is gone.
function Host({
  id,
  leaving,
  onGone,
  onClose,
  dialogKey,
  fresh,
  children,
}: {
  id: number;
  leaving: boolean;
  onGone: (id: number) => void;
  onClose: () => void;
  dialogKey: string;
  fresh: boolean; // drawn in the new look (src/look.ts)
  children: ReactNode;
}) {
  const theme = useTheme();
  const look = useLook();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const sheetRef = useRef<BottomSheet>(null);
  const slidOut = useCallback(() => onGone(id), [onGone, id]);
  useEffect(() => {
    if (!leaving) return;
    sheetRef.current?.close();
    const t = setTimeout(slidOut, reduced ? 0 : OUT_MS);
    return () => clearTimeout(t);
  }, [leaving, slidOut, reduced]);
  const { width } = useWindowDimensions();
  // The sheet follows the column of the screen under it: Home's and the calendar's are wider on a desktop.
  const wide = isWide(usePathname());
  const snapPoints = useMemo(() => ["90%"], []);
  const backdrop = useCallback(
    (p: BottomSheetBackdropProps) => <BottomSheetBackdrop {...p} appearsOnIndex={0} disappearsOnIndex={-1} pressBehavior="close" opacity={theme.dark ? 0.5 : 0.32} />,
    [theme.dark],
  );
  return (
    <View style={[StyleSheet.absoluteFill, { pointerEvents: "box-none" }]}>
      <BottomSheet
        ref={sheetRef}
        snapPoints={snapPoints}
        enableDynamicSizing
        enablePanDownToClose
        onClose={slidOut}
        backdropComponent={backdrop}
        animateOnMount={!reduced}
        keyboardBehavior="interactive"
        keyboardBlurBehavior="restore"
        android_keyboardInputMode="adjustResize"
        style={{ marginHorizontal: sideOf(width, wide) }}
        backgroundStyle={{ backgroundColor: fresh ? look.bg : theme.sheet, borderTopLeftRadius: RADII.need, borderTopRightRadius: RADII.need }}
        handleIndicatorStyle={{ backgroundColor: theme.soft2, width: 40, height: 5 }}
        accessible={false}
      >
        <BottomSheetScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: GUTTER, paddingBottom: 24 + insets.bottom }}>
          <Dialog key={dialogKey} onClose={onClose}>
            {/* Nothing is over what is in it, until it slides out. */}
            <Ctx.Provider value={{ ...useContext(Ctx), open: leaving }}>{children}</Ctx.Provider>
          </Dialog>
        </BottomSheetScrollView>
      </BottomSheet>
    </View>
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
