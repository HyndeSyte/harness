import { readdirSync } from "node:fs";
import { join } from "node:path";

// Every file the app shares with the house and the Worker (surface/shared) loads in the app's own test runner. Their own
// tests run in Bun, which takes forms this runner can't (a whole-module import from that folder, once), so a page built
// on one would stop at its first line with nothing here to say so.
const shared = join(__dirname, "..", "..", "shared");
const files = readdirSync(shared).filter((f) => f.endsWith(".ts") && !f.includes(".test."));

test.each(files)("shared/%s loads here", (file) => {
  expect(Object.keys(require(join(shared, file))).length).toBeGreaterThan(0);
});
test("and they are all here", () => expect(files).toEqual(expect.arrayContaining(["calendar.ts", "sealed.ts", "talk.ts", "canonical.ts"])));
