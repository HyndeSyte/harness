// How a message reaches Cain. There is no send path from the app to Cain yet, so Send copies the message
// (with the item it is about) and opens Cain's Discord DM to paste it into. This is the one module to
// replace when a real send path exists: the compose sheet only calls send() and shows what it returns.
import * as Clipboard from "expo-clipboard";
import { Linking } from "react-native";
import { config } from "./config";
import { talkText } from "./model";

export interface SendResult {
  // Whether the message reached the clipboard; when it didn't, the sheet stays open with his words.
  copied: boolean;
  // The toast's words.
  told: string;
}

export async function send(title: string | null, message: string, open: (url: string) => Promise<unknown> = (u) => Linking.openURL(u)): Promise<SendResult> {
  const text = talkText(title, message);
  // Both start inside the tap, before any await: Safari allows the clipboard write and opening the link
  // only while handling the gesture.
  const copying = Clipboard.setStringAsync(text).then(
    (ok) => ok !== false,
    () => false,
  );
  const opened = open(config.talkUrl).catch(() => undefined);
  const copied = await copying;
  await opened;
  return copied ? { copied, told: "Copied. Paste it to Cain." } : { copied, told: "Couldn't copy it. Your message is still here to copy by hand." };
}
