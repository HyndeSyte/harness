import { sheetDown, sheetUp } from "../src/sheet-back";

// The browser's own history is the other half here, and a listener after ours stands in for the router.
const router = jest.fn();
beforeAll(() => {
  sheetUp(() => {});
  sheetDown();
  window.addEventListener("popstate", router);
});
const quiet = () => new Promise((r) => setTimeout(r, 400));
beforeEach(async () => {
  await quiet();
  window.history.pushState({ id: "page" }, "", "/load");
  router.mockClear();
});

test("Back closes the sheet and stays on the page, and the next Back leaves it", async () => {
  const close = jest.fn(() => sheetDown());
  const before = window.history.length;
  sheetUp(close);
  expect([window.history.length, window.history.state, window.location.pathname]).toEqual([before + 1, { id: "page", sheet: expect.any(String) }, "/load"]);
  window.history.back();
  await quiet();
  expect([close.mock.calls.length, window.history.state, window.location.pathname, router.mock.calls.length]).toEqual([1, { id: "page" }, "/load", 0]);
  window.history.back();
  await quiet();
  expect([close.mock.calls.length, router.mock.calls.length]).toEqual([1, 1]);
});

test("closed by its button it leaves no entry behind, and where he goes from it waits for that", async () => {
  const close = jest.fn();
  sheetUp(close);
  const went = jest.fn(() => window.history.pushState({ id: "next" }, "", "/part/home"));
  sheetDown(went);
  sheetDown();
  expect(went).not.toHaveBeenCalled();
  await quiet();
  expect([went.mock.calls.length, close.mock.calls.length, router.mock.calls.length, window.location.pathname]).toEqual([1, 0, 0, "/part/home"]);
  window.history.back();
  await quiet();
  expect([window.location.pathname, window.history.state, router.mock.calls.length]).toEqual(["/load", { id: "page" }, 1]);
});

test("a Back the browser is slow with never takes the next page with it", async () => {
  sheetUp(() => {});
  const back = window.history.back.bind(window.history), slow = jest.spyOn(window.history, "back").mockImplementation(() => void setTimeout(back, 900));
  const went = jest.fn(() => window.history.pushState({ id: "next" }, "", "/part/home"));
  sheetDown(went);
  await quiet();
  expect(went).not.toHaveBeenCalled();
  await new Promise((r) => setTimeout(r, 1100));
  slow.mockRestore();
  expect([went.mock.calls.length, window.location.pathname]).toEqual([1, "/part/home"]);
  // One that never comes holds nothing up for good.
  const never = jest.spyOn(window.history, "back").mockImplementation(() => {});
  sheetUp(() => {});
  const on = jest.fn();
  sheetDown(on);
  await new Promise((r) => setTimeout(r, 5400));
  never.mockRestore();
  expect(on).toHaveBeenCalledTimes(1);
}, 20_000);

test("a word from the browser with the sheet's own entry still on top closes nothing; an older sheet's entry under it is not it", async () => {
  const [a, b] = [jest.fn(), jest.fn()];
  sheetUp(a);
  window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  expect(a).not.toHaveBeenCalled();
  window.history.back();
  await quiet();
  window.history.forward();
  await quiet();
  sheetUp(b);
  window.history.back();
  await quiet();
  expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
});

test("one opened while the last is still going has an entry of its own, and with none up he just goes", async () => {
  const [a, b, went] = [jest.fn(), jest.fn(), jest.fn()];
  sheetUp(a);
  sheetDown();
  sheetUp(b);
  await quiet();
  expect(window.history.state).toEqual({ id: "page", sheet: expect.any(String) });
  window.history.back();
  await quiet();
  expect([a.mock.calls.length, b.mock.calls.length, router.mock.calls.length]).toEqual([0, 1, 0]);
  sheetDown(went);
  expect(went).toHaveBeenCalledTimes(1);
});

test("a page opened over the sheet stays when the sheet is closed under it, and Back from it is the page he came from", async () => {
  const [close, went] = [jest.fn(), jest.fn()];
  sheetUp(close);
  window.history.pushState({ id: "asked" }, "", "/question");
  sheetDown(went);
  expect(went).toHaveBeenCalledTimes(1);
  await quiet();
  expect([window.location.pathname, window.history.state, router.mock.calls.length]).toEqual(["/question", { id: "asked" }, 0]);
  const over = jest.fn();
  sheetUp(over);
  window.history.back();
  await quiet();
  expect([over.mock.calls.length, window.location.pathname, router.mock.calls.length]).toEqual([1, "/question", 0]);
  window.history.back();
  await quiet();
  expect([close.mock.calls.length, window.location.pathname, router.mock.calls.length]).toEqual([0, "/load", 1]);
});

test("a sheet on a page opened over another sheet has an entry of its own", async () => {
  const [under, over] = [jest.fn(), jest.fn()];
  sheetUp(under);
  window.history.pushState({ id: "asked" }, "", "/question");
  sheetUp(over);
  window.history.back();
  await quiet();
  expect([under.mock.calls.length, over.mock.calls.length, window.location.pathname]).toEqual([0, 1, "/question"]);
});

test("Back by more than one closes the sheet, and the router hears which page it is now", async () => {
  window.history.pushState({ id: "two" }, "", "/part/home");
  const close = jest.fn(() => sheetDown());
  sheetUp(close);
  window.history.go(-2);
  await quiet();
  expect([close.mock.calls.length, window.location.pathname, router.mock.calls.length]).toEqual([1, "/load", 1]);
});

test("a page that names its entry anew under an open sheet still has the sheet's entry taken off", async () => {
  sheetUp(jest.fn());
  window.history.replaceState({ id: "page" }, "", "/load?by=part");
  const before = window.history.length;
  sheetDown();
  await quiet();
  expect([window.location.pathname + window.location.search, window.history.length, router.mock.calls.length]).toEqual(["/load", before, 0]);
});
