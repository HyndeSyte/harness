// The phone's own Back while a sheet is up: it closes the sheet, and the page stays. On the web a sheet has one entry of its
// own in the browser's history, a copy of the page's. Back lands on the page's entry, and the sheet goes. Closed any other
// way, that entry is taken off again first, so the next Back leaves the page as it always did. The router never hears of
// either: both entries are the same page. A sheet takes back its own entry only, and only from the top: with a page opened
// over it, going back would take that page from him, so the entry stays under it, and costs one Back that changes nothing.
type Cb = () => void;
let up: Cb | null = null; // closes the sheet that is up, while its entry is on top
let going: Cb[] | null = null; // its entry is on its way out: what waits for that
let wanted: Cb | null = null; // a sheet opened meanwhile
let late: ReturnType<typeof setTimeout> | undefined;
let heard = false;
let own = ""; // names its entry, so one left from before is never taken for it
let page: unknown; // the router's name for the page it is on
const WAIT_MS = 300; // a browser that went back and never says so holds nothing up for longer
const MOST_MS = 5000; // nor one that never went. Until then he waits: gone ahead, a Back still to come would take the next page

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
  // More than one entry back is another page, which the router has to draw.
  if (window.history.state?.id === page) e.stopImmediatePropagation();
  if (going) return gone();
  up = wanted = null;
  close!();
}
// A page that names its entry anew, as it does for a word in its address, drops the sheet's name and keeps its own.
const onTop = () => {
  const s = window.history.state;
  return s?.sheet === own || (!s?.sheet && s?.id === page);
};
const here = () => typeof window !== "undefined" && typeof window.history?.pushState === "function";

export function sheetUp(close: Cb) {
  if (!here()) return;
  wanted = close;
  if ((up && onTop()) || going) return void (up &&= close);
  // Ahead of the router's own listener, which is on the same window.
  if (!heard) window.addEventListener("popstate", onPop, true);
  heard = true;
  own = String(Math.random());
  page = window.history.state?.id;
  window.history.pushState({ ...window.history.state, sheet: own }, "");
  up = close;
}
/** The sheet is closed, or was. `then`: where he goes from it, once its entry is gone. */
export function sheetDown(then?: Cb) {
  wanted = null;
  const back = !!up && onTop();
  up = null;
  if (back) {
    going = then ? [then] : [];
    window.history.back();
    const at = Date.now();
    const look = () => (window.history.state?.sheet === own && Date.now() - at < MOST_MS ? (late = setTimeout(look, WAIT_MS)) : gone());
    late = setTimeout(look, WAIT_MS);
  } else if (going) {
    if (then) going.push(then);
  } else then?.();
}
