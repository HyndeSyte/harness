// Snapshot version 5 (Cain 0.27.0): version 4 plus what waits on the owner's tap in Discord, live.
//
// Needs you used to come only from hand-kept lines (state/surface.md rows whose Move is "you"), so it
// drifted and nothing on the site could act. Version 5 adds the open asks and open cards with buttons
// the Cain App's link tracks: each one a row with the question or card title he was shown in Discord,
// when it was posted, and a link that opens that very message. The exporter builds version 5 only when
// it is handed those rows (--waiting, the Cain App's feed); without them it builds version 4 as before.
//
// - text: the question as shown in Discord, at most LINE_MAX characters; a text the privacy filter would
//   hold is never sent: the row then says WAITING_GENERIC, with its link, and nothing else.
// - link: https://discord.com/channels/@me/<his DM's id>/<the message's id>, nothing else.
// - posted: the ISO time the message went to him (its age).
// - item: the record code of the snapshot's own item the ask is about, or null. Only a code already in
//   the snapshot's items is ever sent, so it adds nothing; the app shows such an item once, as this row.
// - live: a number that grows each time the rows change at the same record revision. The Worker keeps one
//   snapshot per revision; a higher live at the same revision and policy replaces it (worker.ts order),
//   and a version 5 replaces a version 3 or 4 at the same revision and policy (never the reverse).
// - waiting_more: how many more rows wait past WAITING_MAX (round 1 of review: the newest WAITING_MAX are
//   sent and the rest only counted; the site says so with a link to his DM). Never a reason to refuse.
import { LINE_MAX, SIGNED_FIELDS_V4, type SignedV4 } from "./v4";

export const SNAPSHOT_VERSION_5 = 5;
export const WAITING_FIELDS = ["text", "link", "posted", "item"] as const;
export const SIGNED_FIELDS_V5 = [...SIGNED_FIELDS_V4, "waiting", "waiting_more", "live"] as const;
export const WAITING_MAX = 50; // rows at most: past it the newest 50 are sent and the rest counted in waiting_more
export const WAITING_GENERIC = "A question waits in Discord";
// Cain 0.27.6: the line each of the link's own notices shows in place of the generic one, by the notice kind the link
// recorded (its question's prefix). A Map, so only these four kinds have a line ("constructor" is no kind). The link writes
// these cards' words itself, in code. Fix round 2 of 0.27.6: the exporter reads the kinds only from the link's records at
// their fixed path (export/link-records.ts), through its reader (export/lib.ts linkNotices), inside its own signing path
// (buildSnapshotForSigning); nothing a caller passes, the waiting file included, can name a kind. The lines are reserved,
// so a text that merely reads the same is generic at export and refused at signing.
export type NoticeKind = "rotation" | "drill" | "drill-page" | "retry";
export const NOTICE_LINES: ReadonlyMap<string, string> = new Map<NoticeKind, string>([
  ["rotation", "An old alert key needs revoking before backups can arm"],
  ["drill", "Arm a practice failure for the next install"],
  ["drill-page", "Clear the practice failure page"],
  ["retry", "An install did not start: tap to see the Ship card again"],
]);
export const noticeLine = (kind: unknown): string | null => (typeof kind === "string" && NOTICE_LINES.has(kind) ? NOTICE_LINES.get(kind)! : null);
// Cain 0.28.2: the line a row shows when the filter holds its own words, by the kind of card the link recorded for it:
// a specialist's calendar card, one of Cain's questions, or a Ship card. Only for a held row (a row whose words pass
// shows them), and only from the link's records, read inside the signing path the same way as the notice kinds; the
// lines are reserved like the notice lines, so a text that merely reads the same is generic at export and refused at
// signing. They name no one and nothing of his: what the card is, and that it waits on his tap in Discord.
// Fix round 1: "calendar" only for a card the link's records mark as the calendar specialist's (a card it posted for the
// specialist, by its card number); any other card kind gives no kind, so its held row keeps the generic line.
export type HeldKind = "calendar" | "ask" | "ship";
export const HELD_LINES: ReadonlyMap<string, string> = new Map<HeldKind, string>([
  ["calendar", "A calendar card waits for your tap"],
  ["ask", "Cain asks you something: answer in Discord"],
  ["ship", "A change is ready: its Ship card waits for your tap"],
]);
export const heldLine = (kind: unknown): string | null => (typeof kind === "string" && HELD_LINES.has(kind) ? HELD_LINES.get(kind)! : null);
// The line a recorded kind gives a row: a notice's always, a held kind's only for a row the filter held.
export const recordedLine = (kind: unknown): string | null => noticeLine(kind) ?? heldLine(kind);
export const FIXED_LINES: ReadonlySet<string> = new Set([...NOTICE_LINES.values(), ...HELD_LINES.values()]);
// Fix round 1 of 0.28.2: root's copy of the link's records for the signing path (feed/core.ts recordsCopy, read by
// export/lib.ts linkNotices) is a closed projection: {format, run, dm, messages}, each message exactly {kind, open}, the
// kind one of COPY_KINDS and open a boolean. No question, no label, no free-form field of any record. `run` binds it to
// the one waiting file root wrote with it (its own `run`): 32 lower-case hex digits.
export const RECORDS_COPY_FORMAT = 1;
export const COPY_KINDS: ReadonlySet<string> = new Set([...NOTICE_LINES.keys(), ...HELD_LINES.keys()]);
export const isRunId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
// Cain 0.27.6: the notice kind the link recorded, by the row's link. It never travels inside the snapshot (a signed
// waiting row keeps exactly WAITING_FIELDS, which the Worker and the app check as an exact set), and never through the
// public API: the exporter makes it from its reader inside its signing path, keeps it against the snapshot object it
// built, and only its own gate and signer read it (export/lib.ts gateBuiltForSigning). Without it the signing gate
// refuses every fixed line.
export type RecordedNotices = ReadonlyMap<string, string>;
// Fix round of 0.27.6: what Needs you lists, one test for every reader: the feed (Cain's feed/core.ts waitingOf), the
// link's sweep when a newer notice replaces an older one (link/core.ts noticeOver), and the exporter's reader of the
// link's records (export/lib.ts linkNotices): a record of some kind, with buttons, no outcome, not gone, not past its own
// expiry, and not due to be forgotten (the link's own rule: a day before its until).
const DAY_MS = 24 * 60 * 60_000;
export function listedInNeedsYou(m: unknown, now: number): boolean {
  if (!m || typeof m !== "object" || Array.isArray(m)) return false;
  const r = m as { kind?: unknown; buttons?: unknown; outcome?: unknown; gone?: unknown; expires?: unknown; until?: unknown };
  return typeof r.kind === "string" && r.kind !== "" && r.buttons === true && !r.outcome && r.gone !== true
    && !(typeof r.expires === "number" && r.expires <= now) && !(typeof r.until === "number" && r.until - DAY_MS <= now);
}
export const WAITING_TEXT_MAX = LINE_MAX;
// The Worker's refusal of an older snapshot version at the stored version 5 snapshot's own record revision
// (worker.ts order), word for word in its 409 body. Round 2 of review: here, so the exporter can name it.
export const DOWNGRADE =
  "an older snapshot version at the stored version 5 snapshot's record revision: a rollback uploads under a new revision (commit a record change; after a rewritten history, the exporter's --history-reset)";
// The fixed lines the exporter prints on stderr for a 409 refusal (index.ts upload), which the Cain App's
// feed reads to name the refusal in its alarm: DOWNGRADE's own, and any other's with the Worker's words.
export const REFUSED_DOWNGRADE = "upload: refused 409 DOWNGRADE";
export const REFUSED_409 = "upload: refused 409: ";

export interface Waiting {
  text: string;
  link: string;
  posted: string;
  item: string | null;
}

// A Discord id (a snowflake): digits only, 15 to 22 of them.
export const isSnowflake = (v: unknown): v is string => typeof v === "string" && /^[1-9]\d{14,21}$/.test(v);
const LINK = /^https:\/\/discord\.com\/channels\/@me\/([1-9]\d{14,21})\/([1-9]\d{14,21})$/;
export const isDiscordLink = (v: unknown): v is string => typeof v === "string" && LINK.test(v);
export const discordLink = (dm: string, message: string) => `https://discord.com/channels/@me/${dm}/${message}`;
// The DM conversation itself (the site's "and more in Discord" link), from any row's link.
export const dmLinkOf = (link: string): string | null => {
  const m = LINK.exec(link);
  return m ? `https://discord.com/channels/@me/${m[1]}` : null;
};

export interface SignedV5 extends Omit<SignedV4, "version"> {
  version: typeof SNAPSHOT_VERSION_5;
  waiting: Waiting[]; // newest posted first
  waiting_more: number; // rows past WAITING_MAX, counted only
  live: number;
}
export interface SnapshotV5 extends SignedV5 {
  sig: string;
}
