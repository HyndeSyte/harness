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
