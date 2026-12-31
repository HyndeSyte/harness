// What a page that opens a sealed list says when it has none, or when a newer one could not be had.
import { FAILED } from "./calendar";
import type { Live } from "./sealed-live";

// Why there is no list on this device, in one line each. The page's own title says the rest.
export const WHY: Record<Live<unknown>["state"], string | null> = {
  off: "This browser can't open it. It shows on devices you've added.",
  open: null,
  add: "It shows on devices you've added.",
  removed: "This device was removed, so the list was cleared from it.",
  nokey: "This device couldn't finish setting up for it. It tries again each time the site opens.",
  nohome: "Home hasn't sent what this device needs to open the list. It's checked again by itself.",
  noboard: "It shows here once the site has loaded.",
  opening: "Opening the list…",
  none: "It shows here as soon as it comes.",
  waiting: "Nothing has been sent for this device yet. It shows here by itself once it is.",
  joining: "This device was just added. The list shows here by itself once home sends it.",
  clock: "This device's date or time is wrong, so the list can't show here. Set both to automatic in its settings (on an iPhone: General, Date & Time, Set Automatically), and it shows here by itself.",
  old: "The copy on this device was over 3 days old, so it was removed. The list comes back with the next update.",
  stopped: "This device can't get the list right now. It's being checked whether it's still one of your devices.",
};
export const MISSED = { ...FAILED, fault: "Something went wrong getting the list." };

// The same two for a page: what it says while it has nothing. The readings of the house have their own words.
export interface Words {
  none: string; // the title
  late: string; // it hasn't come yet
  why: typeof WHY;
  missed: typeof MISSED;
}
export const LIST: Words = { none: "Your list isn't here yet", late: "The list hasn't come yet.", why: WHY, missed: MISSED };
export const READINGS: Words = {
  none: "The house readings aren't here yet",
  late: "The readings haven't come yet.",
  why: {
    ...WHY,
    off: "This browser can't open them. They show on devices you've added.",
    add: "They show on devices you've added.",
    removed: "This device was removed, so the readings were cleared from it.",
    nohome: "Home hasn't sent what this device needs to open the readings. It's checked again by itself.",
    noboard: "They show here once the site has loaded.",
    opening: "Opening the readings…",
    none: "They show here as soon as they come.",
    joining: "This device was just added. The readings show here by themselves once home sends them.",
    clock: WHY.clock!.replace("the list can't", "the readings can't"),
    old: "The copy on this device was over 3 days old, so it was removed. The readings come back with the next update.",
    stopped: "This device can't get the readings right now. It's being checked whether it's still one of your devices.",
  },
  missed: { ...FAILED, fault: "Something went wrong getting the readings." },
};
