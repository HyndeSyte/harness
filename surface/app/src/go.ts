// Where a tap on a thing leads: one with a question open goes to its decision page, any other to its own sheet.
import { useRouter } from "expo-router";
import type { One } from "./life";
import { useSheet } from "./sheet";

export function useGoThing(): (t: One) => void {
  const router = useRouter();
  const { openThing } = useSheet();
  return (t) => (t.choice && !t.end ? router.push(`/decide/${t.k}`) : openThing(t));
}
