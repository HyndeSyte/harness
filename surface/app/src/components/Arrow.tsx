// The small arrow at the right edge of every row that opens something: to the right for a page or a sheet, down for what opens
// under the row, and up while that is open. A row that is only read has none. Drawn only: the row's own name says what it is.
import { StyleSheet, View } from "react-native";
import { useLook } from "../look";
import { Icon } from "./Icon";

const SIZE = 18;
const GAP = 6; // from the words
const OUT = 6; // its picture is empty at the sides, so it stands a little out and the stroke is at the edge
export const ARROW = SIZE + GAP - OUT; // what it takes from the words beside it

// gap: the row's own space between its parts, which would else be added to this one's.
export function Arrow({ open, gap = 0 }: { open?: boolean; gap?: number }) {
  const turned = open === undefined ? 0 : 2; // turned, it is as much wider on each side
  return (
    <View testID={`arrow-${open === undefined ? "on" : open ? "up" : "down"}`} style={[styles.arrow, { marginLeft: GAP - gap - turned, marginRight: turned - OUT, transform: [{ rotate: open === undefined ? "0deg" : open ? "-90deg" : "90deg" }] }]}>
      <Icon name="chev" size={SIZE} color={useLook().mute} />
    </View>
  );
}

const styles = StyleSheet.create({ arrow: { width: SIZE, height: SIZE, flexShrink: 0, alignSelf: "center" } });
