// The frame round every page: the four places and Cain's corner, which page belongs to which, and the room they leave.
import { createContext, useContext, useState } from "react";
import { useWindowDimensions } from "react-native";
import { AREA_NAMES } from "./life";

export type PlaceId = "today" | "load" | "plan" | "house";
// Where each place opens. One with no new page yet opens the page the site already has.
export const PLACES: { id: PlaceId; name: string; to: string }[] = [
  { id: "today", name: "Today", to: "/" },
  { id: "load", name: "Load", to: "/load" },
  { id: "plan", name: "Plan", to: "/plan" },
  { id: "house", name: "Money, home", to: "/house" },
];
export const CORNER = "/cain";
// The old area pages are gone: each goes to its part of life, Cain's own to his corner, and one with no part to the Roadmap,
// which lists every area's things.
export const areaPage = (id: string) => (Object.hasOwn(AREA_NAMES, id) ? `/part/${id}` : id === "dock" ? CORNER : "/roadmap");

const HOUSE = /^\/(house$|(part|aside)\/(money|home|vehicles)$)/;
const LOAD = ["/load", "/roadmap"];
// The place a page belongs to, marked in the bar. Cain's own pages mark his corner.
export function placeOf(path: string): PlaceId | "cain" {
  if (path === "/plan" || path === "/days") return "plan";
  if (HOUSE.test(path) || path.startsWith("/room/")) return "house";
  if (LOAD.includes(path) || /^\/(decide|part|aside)\//.test(path)) return "load";
  if ([CORNER, "/in-motion", "/overdue"].includes(path)) return "cain";
  return "today";
}
// The page above one that isn't a place, for a page opened cold. A place has none; the old pages carry their own link.
export function parentOf(path: string): string | null {
  if (path === CORNER) return "/";
  if (path === "/days") return "/plan";
  if (path === "/owed") return "/";
  if (path === "/question") return "/needs-you";
  if (path === "/overdue") return CORNER;
  if (path === "/roadmap") return "/load";
  if (path === "/in-motion") return "/roadmap";
  if (path === "/taps") return "/";
  const [, kind, id] = path.split("/");
  if (kind === "room") return "/house";
  if (kind === "aside" && id && id !== "all") return `/part/${id}`;
  if (kind === "decide" || kind === "aside" || kind === "part") return placeOf(path) === "house" ? "/house" : "/load";
  return null;
}
// What a link back to a page says. A private part isn't named: the link shows on a locked page too.
export function nameOf(path: string): string {
  const place = PLACES.find((p) => p.to === path);
  if (place) return place.name;
  const [, kind, id] = path.split("/");
  if (path === CORNER) return "Cain";
  if (path === "/needs-you") return "Needs you";
  if (path === "/roadmap") return "Roadmap";
  if (path === "/in-motion") return "In motion";
  if (path === "/days") return "Calendar";
  if (path === "/taps") return "Your last taps";
  if (kind === "decide") return "The choice";
  if (kind === "room") return "The room";
  if (kind === "aside" && id !== "health") return "Set aside";
  return (kind === "part" && id !== "health" && Object.entries(AREA_NAMES).find(([a]) => a === id)?.[1]) || "Back";
}
// The pages in the new look: the talk bar takes its colours there.
export const isNew = (path: string) => ["/", "/load", "/plan", "/house", "/cain", "/needs-you", "/taps"].includes(path) || /^\/(decide|part|aside|room)\//.test(path);

export const PAGE = 1120; // the widest a new page draws
// From this width the bar stands on the left, and every page has that much less room.
export const RAIL_AT = 860;
export const RAIL = 116;
export const Rail = createContext(0);
// What a scrollbar takes from the page's width, which the window's own width leaves out: none on a phone.
function barWidth(): number {
  if (typeof document === "undefined" || !document.body) return 0;
  const box = document.createElement("div");
  box.style.cssText = "position:absolute;visibility:hidden;width:60px;height:60px;overflow:scroll";
  document.body.appendChild(box);
  const wide = box.offsetWidth - box.clientWidth;
  box.remove();
  return wide;
}
export function usePageWidth(): number {
  const [bar] = useState(barWidth);
  return useWindowDimensions().width - useContext(Rail) - bar;
}
