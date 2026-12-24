import { CALENDAR, sealCalendar } from "../../shared/calendar";
import { MAIL, openMail, sealMail, type MailOwed } from "../../shared/mail";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { fetchSealed, floorOf, forgetFloors } from "../src/sealed-live";

// Each sealed page keeps its own lowest number on a device: one page's parcel never holds back another's.
const ID = "0123456789abcdef";
const OTHER = "fedcba9876543210";
const N = Date.parse("2027-01-07T14:00:00Z");
// A parcel past its time by the device's clock is never opened, so the clock stands at theirs.
beforeEach(() => void jest.spyOn(Date, "now").mockReturnValue(N));
afterEach(() => jest.restoreAllMocks());
const list: MailOwed = { v: 1, made: "2027-01-07T13:59:00Z", tz: "UTC", read: null, stop: null, more: 0, items: [] };
const days = { v: 1 as const, made: "2027-01-07T13:59:00Z", tz: "UTC", from: "2027-01-07", to: "2027-02-08", read: { me: null, family: null, work: null }, events: [], work: [] };

test("a newer calendar doesn't refuse a good mail list, an older mail list is still refused, and starting over forgets every page's floor", async () => {
  const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
  const boxes = { [ID]: await rawOf(box.publicKey) };
  const inbox = await rawOf(pi.publicKey);
  const ls = window.localStorage;
  ls.clear();
  const answer = (body: unknown) => (async () => ({ ok: true, status: 200, type: "basic", redirected: false, json: async () => body })) as never;
  const mail = (body: unknown) => fetchSealed(MAIL, ID, floorOf(ls, MAIL, ID), undefined, (p) => openMail(box.privateKey, inbox, ID, p), answer(body));
  await fetchSealed(CALENDAR, ID, floorOf(ls, CALENDAR, ID), undefined, async () => days, answer(await sealCalendar(pi.privateKey, days, boxes, N + 99)));
  const good = await sealMail(pi.privateKey, list, boxes, N);
  expect((await mail(good)).parcel).toEqual(good);
  expect([ls.getItem(`cain-calendar-floor:${ID}`), ls.getItem(`cain-mail-floor:${ID}`)]).toEqual([String(N + 99), String(N)]);
  expect((await mail(await sealMail(pi.privateKey, list, boxes, N - 1)).catch(() => null))?.parcel ?? null).toBeNull();
  floorOf(ls, MAIL, OTHER).raise(5);
  ls.setItem("cain-answers-device", "kept");
  forgetFloors(ls, ID);
  expect(Object.keys(ls).sort()).toEqual(["cain-answers-device", `cain-mail-floor:${OTHER}`]);
});

test("a store that is missing or throws holds nothing back and stops nothing", () => {
  const no = () => { throw new Error("no"); };
  for (const ls of [null, { length: 1, key: no, getItem: no, setItem: no, removeItem: no, clear: no } as Storage]) {
    const f = floorOf(ls, MAIL, ID);
    f.raise(5);
    expect(f.get()).toBe(0);
    forgetFloors(ls, ID);
  }
});
