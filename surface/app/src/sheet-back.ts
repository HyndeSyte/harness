// The phone's own Back while a sheet is up: it closes the sheet, and the page stays. On the web a sheet has one entry of its
// own in the browser's history, a copy of the page's. Back lands on the page's entry, and the sheet goes. Closed any other
// way, that entry is taken off again first, so the next Back leaves the page as it always did. The router never hears of
// either: both entries are the same page.
type Cb = () => void;
let up: Cb | null = null; // closes the sheet that is up, while its entry is on top
let going: Cb[] | null = null; // its entry is on its way out: what waits for that
let wanted: Cb | null = null; // a sheet opened meanwhile
let late: ReturnType<typeof setTimeout> | undefined;
let heard = false;
let own = ""; // names its entry, so one left from before is never taken for it
const WAIT_MS = 300; // a browser that never says it went back holds nothing up for longer

function gone() {
  clearTimeout(late);
  const then = going ?? [];
  going = null;
  for (const f of then) f();
  if (wanted) sheetUp(wanted);
}
function onPop(e: PopStateEvent) {
  const close = up;
  // A change of the address after # is heard here too, with its entry still on top: nobody went back.
  if ((!going && !close) || window.history.state?.sheet === own) return;
  e.stopImmediatePropagation();
  if (going) return gone();
  up = wanted = null;
  close!();
}
const here = () => typeof window !== "undefined" && typeof window.history?.pushState === "function";

export function sheetUp(close: Cb) {
  if (!here()) return;
  wanted = close;
  if (up || going) return void (up &&= close);
  // Ahead of the router's own listener, which is on the same window.
  if (!heard) window.addEventListener("popstate", onPop, true);
  heard = true;
  own = String(Math.random());
  window.history.pushState({ ...window.history.state, sheet: own }, "");
  up = close;
}
/** The sheet is closed, or was. `then`: where he goes from it, once its entry is gone. */
export function sheetDown(then?: Cb) {
  wanted = null;
  if (up) {
    up = null;
    going = then ? [then] : [];
    window.history.back();
    late = setTimeout(gone, WAIT_MS);
  } else if (going) {
    if (then) going.push(then);
  } else then?.();
}
