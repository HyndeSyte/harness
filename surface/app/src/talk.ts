// How a message reaches Cain, both ways (the talk-on-site spec, Cain 0.29.0).
// - The real send path: on a device he added, what he typed is sealed for the Pi (shared/talk.ts sealMessage,
//   to the snapshot's signed inbox key, with this device's box key), signed with the device key and posted to
//   /answers like an answer. The Pi posts it to his DM and hands it to Cain; Cain's answers come back sealed in
//   the snapshot's talk (src/conversation.ts, src/talking.tsx).
// - The fallback, send(): copy the message (with the item it is about) and open Cain's Discord DM to paste it
//   into. Used where the real path can't go: a browser that can't hold the keys, a snapshot from a Pi not yet
//   updated (no talk), and "Open Discord instead" on a device not added yet.
import * as Clipboard from "expo-clipboard";
import { Linking } from "react-native";
import { signWithDevice, type Envelope } from "../../shared/answer";
import { boxBytes, messageBytes, PURPOSE_BOX, rawOf, sealMessage, TALK_V, type BoxNote, type Said } from "../../shared/talk";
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

// What the real path needs of this device: its id, its device key (signs) and its box key (seals).
export interface Sender {
  id: string;
  pair: CryptoKeyPair;
  box: CryptoKeyPair;
}

// His words, sealed for the Pi's inbox key and signed by the device key: the message envelope /answers takes.
export async function messageEnvelope(d: Sender, inbox: string, said: Said, at: Date, nonce: string): Promise<Envelope> {
  const message = await sealMessage(d.box, d.id, inbox, said, at.toISOString(), nonce);
  return { kind: "message", message, sig: await signWithDevice(d.pair.privateKey, messageBytes(message)) };
}

// This device's box key, signed by the device key, so the Pi can seal the conversation for it before it sends
// anything (the box note).
export async function boxEnvelope(d: Sender, at: Date, nonce: string): Promise<Envelope> {
  const box: BoxNote = { v: TALK_V, purpose: PURPOSE_BOX, device: d.id, key: await rawOf(d.box.publicKey), at: at.toISOString(), nonce };
  return { kind: "box", box, sig: await signWithDevice(d.pair.privateKey, boxBytes(box)) };
}
