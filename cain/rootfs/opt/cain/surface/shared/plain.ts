// Text on a sealed page (mail.ts, life.ts): what one plain line is, and what leads somewhere. One rule for every page, so none
// lets through what another refuses.
import { isLine as oneLine } from "./canonical";

// Text from outside reaches the page, which shows it as plain text. Refused in every line: a character that hides,
// reorders or draws nothing, and what leads somewhere, read as a browser reads it (NFKC, and the full stops it takes for
// a dot): a scheme, www., or a site or IPv4 host with a path, a query, a fragment or a port after it. A store's name, a
// file's name and an address lead nowhere, and they are what a line or a subject is about ("Reply to Zebra.example").
export const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u2800\uFFFC]/u;
const START = "(?:^|[^\\p{L}\\p{N}])";
const HOST = "(?:(?:[\\p{L}\\p{N}-]+\\.)+(?:xn--[\\p{L}\\p{N}-]+|\\p{L}{2,})|\\d{1,3}(?:\\.\\d{1,3}){3})";
// A word, a colon and a letter with no space is a scheme, but for "Re:" and "Fwd:"; the ones named act on a number too.
const SCHEME = `:\\/\\/|${START}(?!(?:re|fwd?):)[a-z][a-z0-9+.-]+:(?=[\\p{L}/\\\\?])|${START}(?:facetime|geo|mailto|sips?|sms|tel):(?=\\S)`;
const LEADS = new RegExp(`${SCHEME}|${START}www\\.|${HOST}\\.?(?:[/\\\\]|[?#](?=[\\p{L}\\p{N}_=&%-])|:(?=\\d))`, "iu");
export const read = (v: string) => v.normalize("NFKC").replaceAll("\u3002", ".");
export const isLine = (v: unknown, max: number): v is string => oneLine(v, max) && !HIDDEN.test(v);
// The same line with nothing in it that leads anywhere.
export const isText = (v: unknown, max: number): v is string => isLine(v, max) && !LEADS.test(read(v));
// Breaks, tabs and runs of spaces become one space.
export const spaced = (v: string) => v.replace(/[\t-\r\x85\p{Z}]+/gu, " ").trim();
// The same, and hidden characters go.
export const tidy = (v: string) => spaced(spaced(v).replace(new RegExp(HIDDEN.source, "gu"), ""));
