// His calendar's bytes, pinned: one parcel, sealed and signed by the calendar's own code before it became a road
// (shared/__tests__/calendar-at-425.json, made-up values and throwaway keys). Today's code must open it, and make the
// same padded body and the same signed bytes, to the byte. A later edit of sealed.ts that moves any of them fails here.
import { expect, test } from "bun:test";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CALENDAR, type DaysAhead, openCalendar, padded, type Parcel, parcelBytes, parcelProblem } from "./calendar";
import { fromBase64 } from "./canonical";
import { open, uploadBytes } from "./sealed";

const at = JSON.parse(readFileSync(join(import.meta.dir, "__tests__", "calendar-at-425.json"), "utf8")) as {
  days: DaysAhead; device: string; inbox: string; box: JsonWebKey; parcel: Parcel; key_id: string; signer: JsonWebKey; upload: string; uploadBytes: number; sig: string; padded: string; paddedBytes: number;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("a parcel the calendar made before the road opens as it did, and its signature still covers the bytes made today", async () => {
  expect(parcelProblem(at.parcel)).toBeNull();
  const box = await crypto.subtle.importKey("jwk", at.box, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  expect(await openCalendar(box, at.inbox, at.device, at.parcel)).toEqual(at.days);
  expect(await open(CALENDAR, box, at.inbox, at.device, at.parcel)).toEqual(at.days);
  for (const bytes of [parcelBytes(at.parcel, at.key_id), uploadBytes(CALENDAR, at.parcel, at.key_id)]) {
    expect([bytes.length, sha(bytes)]).toEqual([at.uploadBytes, at.upload]);
    expect(verify(null, bytes, createPublicKey({ key: at.signer, format: "jwk" }), new Uint8Array(fromBase64(at.sig)))).toBe(true);
  }
  expect(new TextDecoder().decode(parcelBytes(at.parcel, at.key_id).slice(0, 27))).toBe("heycain-calendar-upload v1\n");
});

test("the padded body is the same bytes, and the road's names are the calendar's own", () => {
  const body = padded(at.days);
  expect([body.length, sha(body)]).toEqual([at.paddedBytes, at.padded]);
  expect([CALENDAR.purpose, CALENDAR.info, CALENDAR.signedAs, CALENDAR.path, at.parcel.purpose]).toEqual(["heycain-calendar", "heycain-calendar v1", "heycain-calendar-upload v1\n", "/calendar", "heycain-calendar"]);
});
