import * as Clipboard from "expo-clipboard";
import { config } from "../src/config";
import { send } from "../src/talk";

// Until there is a send path to Cain: Send copies "About <title>: <message>" and opens his Discord link.
test("Send copies the message with its item and opens the talk link", async () => {
  const open = jest.fn(async () => true);
  expect(await send("Deer season", "Yes, find me a sight-in slot this week.", open)).toEqual({ copied: true, told: "Copied. Paste it to Cain." });
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith("About Deer season: Yes, find me a sight-in slot this week.");
  expect(open).toHaveBeenCalledWith(config.talkUrl);
});

test("a copy that fails is said plainly, and the link still opens", async () => {
  (Clipboard.setStringAsync as jest.Mock).mockRejectedValueOnce(new Error("denied"));
  const open = jest.fn(async () => true);
  const r = await send(null, "Hi", open);
  expect(r.copied).toBe(false);
  expect(open).toHaveBeenCalled();
});
