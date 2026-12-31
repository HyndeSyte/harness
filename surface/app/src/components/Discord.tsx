import { useState } from "react";
import { Linking } from "react-native";
import { useLook } from "../look";
import { Say } from "./Say";

// The way to Discord, and what is said when it didn't open: the address, to copy.
export function useDiscord(link: string, testID: string, open: (url: string) => Promise<unknown> = (u) => Linking.openURL(u)) {
  const look = useLook();
  const [failed, setFailed] = useState(false);
  const go = () => void open(link).then(() => setFailed(false), () => setFailed(true));
  const oops = failed ? (
    <Say as="quiet" color={look.mute} role="status" selectable testID={testID}>
      {`Discord didn't open from here. You can copy the way there: ${link}`}
    </Say>
  ) : null;
  return { go, oops };
}
