// The rules every sealed page gets from being in ROADS (src/calendar.ts, shared/sealed.ts): who may read and upload
// one, that no two can pass for each other, and where one is kept. A second, made-up page stands in for the next one.
import { beforeAll, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { makeKeyPair, privateKey } from "../export/lib";
import { CALENDAR, type DaysAhead, sealCalendar } from "../shared/calendar";
import { toBase64 } from "../shared/canonical";
import { type Names, open, parcelProblem, type Road, roads, seal, uploadBytes } from "../shared/sealed";
import { makeBoxPair, rawOf } from "../shared/talk";
import { keptAs, readUpload, ROADS } from "./src/calendar";
import { type DataRoute, type Env, roadRouteProblem, routeAllows, ROUTES, STORE_PATHS } from "./src/worker";

const NOW = Date.parse("2027-01-05T14:00:00Z");
const DEV = "0123456789abcdef";
const OTHER: Road<DaysAhead, "made-up-page"> = { ...CALENDAR, purpose: "made-up-page", info: "made-up-page v1", signedAs: "made-up-page-upload v1\n", path: "/other", name: "other page" };
const made = "2027-01-05T13:59:00Z";
const days: DaysAhead = { v: 1, made, tz: "America/New_York", from: "2027-01-05", to: "2027-02-08", read: { me: made, family: made, work: null }, events: [], work: [] };
const keys = makeKeyPair(), key_id = keys.publicEntry.split(":")[0];
const list = [{ id: key_id, raw: [...Buffer.from(keys.publicEntry.split(":")[1], "base64")], retired: false }];
let pi: CryptoKeyPair, one: CryptoKeyPair, boxes: Record<string, string>;
beforeAll(async () => {
  pi = await makeBoxPair(); one = await makeBoxPair();
  boxes = { [DEV]: await rawOf(one.publicKey) };
});

const env = { OWNER_EMAIL: "owner@example.com", PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", INGEST_HOSTNAME: "ingest.example.com", APP_ORIGIN: "https://surface.example.com" } as Env;
const WHO = { owner: { email: "owner@example.com" }, link: { common_name: "client.access" }, other: { email: "other@example.com" }, nobody: {} };
const allowed = (route: DataRoute, host = "surface.example.com") =>
  Object.entries(WHO).filter(([, who]) => routeAllows(route, new Request(`https://${host}/x`, { headers: { "x-surface-publisher": "publisher" } }), who, env, NOW)).map(([name]) => name).join();

test("a sealed page's GET is the owner's alone and its PUT the link's alone; one not in ROADS, and a route nobody listed, are nobody's", () => {
  for (const road of Object.values(ROADS)) expect([road.path, allowed({ method: "GET", road }), allowed({ method: "PUT", road })]).toEqual([road.path, "owner", "link"]);
  // A page somebody wrote but didn't list, and a copy of a listed one.
  for (const road of [OTHER, { ...CALENDAR }] as Names[]) expect([allowed({ method: "GET", road }), allowed({ method: "PUT", road })]).toEqual(["", ""]);
  for (const route of ["GET /calendar", "PUT /calendar", "GET /mail", "PUT /mail", "GET /life", "PUT /life", "GET /readings", "PUT /readings", "GET /nope", "PUT /nope", ""]) expect([route, allowed(route as DataRoute)]).toEqual([route, ""]);
  // The routes that were there keep who they had.
  expect(["GET /snapshot", "DELETE /snapshot", "POST /answers", "POST /devices", "GET /outages", "GET /alerts", "POST /alerts"].map((r) => allowed(r as DataRoute))).toEqual(Array(7).fill("owner"));
  expect(["PUT /snapshot", "GET /answers", "POST /answers/ack"].map((r) => allowed(r as DataRoute))).toEqual(Array(3).fill("link"));
  expect([allowed("GET /snapshot/digest"), allowed("GET /snapshot/digest", "ingest.example.com")]).toEqual(["owner", "link"]);
});

test("every route in the table is somebody's: each method and path pair that isn't a sealed page's has a rule that lets exactly one side in", () => {
  const walked: string[] = [];
  for (const [role, table] of Object.entries(ROUTES))
    for (const [path, methods] of Object.entries(table))
      for (const method of methods) {
        if (Object.hasOwn(ROADS, path)) continue;
        const who = allowed(`${method} ${path}` as DataRoute, role === "ingest" ? "ingest.example.com" : "surface.example.com");
        walked.push(`${role} ${method} ${path}: ${who}`);
        expect([role, method, path, who]).toEqual([role, method, path, role === "ingest" ? "link" : "owner"]);
      }
  expect(walked.length).toBe(15);
});

test("every route: an upload is only on the link's hostname, only the snapshot's, the reminder minutes' or a sealed page's, and every sealed page has exactly its pair", () => {
  const puts = Object.entries(ROUTES).flatMap(([role, table]) => Object.entries(table).filter(([, methods]) => methods.includes("PUT")).map(([path]) => `${role} ${path}`));
  expect(puts.sort()).toEqual(["ingest /snapshot", "ingest /calendar/moments", ...Object.keys(ROADS).map((p) => `ingest ${p}`)].sort());
  for (const path of Object.keys(ROADS)) expect([path, roadRouteProblem(path), ROUTES.app[path], ROUTES.ingest[path]]).toEqual([path, null, ["GET"], ["PUT"]]);
  const paths = [...new Set(Object.values(ROUTES).flatMap((t) => Object.keys(t)))];
  expect(paths.filter((p) => !roadRouteProblem(p)).sort()).toEqual(Object.keys(ROADS).sort());
  // A page listed on a path another route has, or with no route of its own, stops the Worker from loading.
  for (const p of ["/snapshot", "/snapshot/digest", "/answers", "/answers/ack", "/devices", "/outages", "/alerts", "/calendar/moments", "/other"]) expect(roadRouteProblem(p)).toBe(`${p} is not a sealed page's route`);
  expect(roadRouteProblem("/other", { app: { "/other": ["GET"] }, ingest: { "/other": ["PUT"] } })).toBeNull();
  // Nor a path the store itself is asked on, even with a page's pair of routes.
  for (const p of STORE_PATHS) expect(roadRouteProblem(p, { app: { [p]: ["GET"] }, ingest: { [p]: ["PUT"] } })).toBe(`${p} is not a sealed page's route`);
  expect(STORE_PATHS).toEqual(["/latest", "/answers", "/alerts", "/remind", "/remind/shown"]);
  expect(roadRouteProblem("/other", { app: { "/other": ["GET", "DELETE"] }, ingest: { "/other": ["PUT"] } })).not.toBeNull();
});

test("no two sealed pages may share a purpose, an info, a signature prefix, a path or a name, and a path is one word", () => {
  expect(Object.keys(roads([CALENDAR, OTHER]))).toEqual(["/calendar", "/other"]);
  for (const f of ["purpose", "info", "signedAs", "path", "name"] as const) expect(() => roads([CALENDAR, { ...OTHER, [f]: CALENDAR[f] }])).toThrow(`two sealed pages share a ${f}`);
  expect(() => roads([CALENDAR, CALENDAR])).toThrow();
  for (const path of ["/snapshot/digest", "/answers/ack", "other", "/Other", "/", "/__proto__", "/a b"]) expect(() => roads([{ ...OTHER, path }])).toThrow("one lower-case word");
});

test("each page refuses the other's parcel, the other's upload and the other's signature", async () => {
  const mine = await sealCalendar(pi.privateKey, days, boxes, NOW), theirs = await seal(OTHER, pi.privateKey, days, boxes, NOW);
  const inbox = await rawOf(pi.publicKey);
  const signedBy = (road: Names, parcel: typeof mine | typeof theirs) => ({ parcel, key_id, sig: toBase64(new Uint8Array(sign(null, uploadBytes(road as Names<string>, parcel, key_id), privateKey(keys.privatePem)))) });
  const up = (road: Names, body: unknown) => readUpload(road, body, list, NOW, "refused");
  expect(await up(CALENDAR, signedBy(CALENDAR, mine))).toEqual(mine);
  expect(await up(OTHER, signedBy(OTHER, theirs))).toEqual(theirs);
  // The other's parcel, whole: its purpose isn't this page's.
  expect([parcelProblem(CALENDAR, theirs), parcelProblem(OTHER, mine)]).toEqual(["not a version 1 calendar parcel", "not a version 1 other page parcel"]);
  expect([await up(CALENDAR, signedBy(OTHER, theirs)), await up(OTHER, signedBy(CALENDAR, mine))]).toEqual([{ status: 400, error: "not a version 1 calendar parcel" }, { status: 400, error: "not a version 1 other page parcel" }]);
  // This page's own parcel under the other page's signature.
  expect([await up(CALENDAR, signedBy(OTHER, mine)), await up(OTHER, signedBy(CALENDAR, theirs))]).toEqual([{ status: 403, error: "refused" }, { status: 403, error: "refused" }]);
  // The other's parcel relabelled as this page's: no signature of the other page covers it, and no device opens it.
  const forged = { ...theirs, purpose: CALENDAR.purpose } as typeof mine;
  expect(await up(CALENDAR, signedBy(OTHER, forged))).toEqual({ status: 403, error: "refused" });
  expect(await open(CALENDAR, one.privateKey, inbox, DEV, forged)).toBe("unreadable");
  expect(await open(CALENDAR, one.privateKey, inbox, DEV, mine)).toEqual(days);
  expect(await open(OTHER, one.privateKey, inbox, DEV, { ...mine, purpose: OTHER.purpose } as typeof theirs)).toBe("unreadable");
});

test("each page is kept under a name of its own, and a body with no true moment isn't sealed", async () => {
  expect([keptAs(CALENDAR), keptAs(OTHER)]).toEqual(["calendar", "parcel:other"]);
  // By what the page is, not which object it is: a copy of the calendar's row is kept where the calendar is.
  expect([keptAs({ ...CALENDAR }), keptAs({ path: "/calendar" }), keptAs({ path: "/mail" }), keptAs({ path: "/life" }), keptAs({ path: "/readings" })]).toEqual(["calendar", "calendar", "parcel:mail", "parcel:life", "parcel:readings"]);
  expect(new Set(Object.values(ROADS).map(keptAs)).size).toBe(Object.keys(ROADS).length);
  await expect(seal({ ...OTHER, problem: () => null, made: () => "2027-01-05 13:59" }, pi.privateKey, days, boxes, NOW)).rejects.toThrow("made: not a moment");
});
