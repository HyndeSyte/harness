import { act, renderHook } from "@testing-library/react";
import { useAloud } from "../src/aloud";

// Reading out: only ever by a voice kept on the device, and no button where there is none.
const kept = { name: "Kept", lang: "en-GB", localService: true, default: false };
const sent = { name: "Sent", lang: "en-US", localService: false, default: true };
const other = { name: "Autre", lang: "fr-FR", localService: true, default: true };
let voices: object[];
let named: (() => void) | undefined;
const speak = jest.fn();
class Said {
  voice: unknown = null;
  lang = "";
  onend?: () => void;
  constructor(readonly text: string) {}
}
beforeEach(() => {
  jest.useFakeTimers();
  speak.mockClear();
  named = undefined;
  Object.assign(window, {
    SpeechSynthesisUtterance: Said,
    speechSynthesis: { getVoices: () => voices, speak, cancel: jest.fn(), addEventListener: (_: string, f: () => void) => void (named = f), removeEventListener: jest.fn() },
  });
});
afterEach(() => {
  jest.useRealTimers();
  delete (window as { speechSynthesis?: unknown }).speechSynthesis;
});
const say = () => renderHook(() => useAloud());

test("the kept voice is named, also when the browser's own pick would send the words out", () => {
  voices = [sent, other, kept];
  const { result } = say();
  act(() => result.current!.toggle("Leave by 10:00 AM."));
  expect(speak).toHaveBeenCalledTimes(1);
  expect(speak.mock.calls[0][0]).toMatchObject({ text: "Leave by 10:00 AM.", voice: kept, lang: "en-GB" });
  expect(result.current!.on).toBe(true);
  act(() => speak.mock.calls[0][0].onend());
  expect(result.current!.on).toBe(false);
});
test("with only a voice that sends the words out, or none that says what it is, there is no button", () => {
  for (const v of [[sent], [{ ...sent, localService: undefined }], [other], []]) {
    voices = v;
    expect(say().result.current).toBeNull();
  }
});
test("a kept voice that goes away before the tap says nothing", () => {
  voices = [kept];
  const { result } = say();
  const { toggle } = result.current!;
  voices = [sent];
  act(() => toggle("Leave by 10:00 AM."));
  expect(speak).not.toHaveBeenCalled();
  expect(result.current).toBeNull();
});
test("voices named late, by the browser's word or by a second look", () => {
  voices = [];
  const one = say();
  const two = say();
  voices = [kept];
  act(() => jest.advanceTimersByTime(1000));
  expect(one.result.current).not.toBeNull();
  expect(two.result.current).not.toBeNull();
  voices = [];
  const three = say();
  voices = [kept];
  act(() => named!());
  expect(three.result.current).not.toBeNull();
});
