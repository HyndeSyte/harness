// Round 2 of pull request 106, item 5: the app reads the owner's snapshot from the Worker's owner route,
// /latest, never from /snapshot or anything under it (the exporter's place, whose Access application
// lets the exporter's service token in).
describe("where the app reads the snapshot", () => {
  const was = process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL;
  afterEach(() => {
    if (was === undefined) delete process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL;
    else process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL = was;
    jest.resetModules();
  });

  test("the deployed build reads /latest, which is not under /snapshot", () => {
    delete process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL;
    jest.resetModules();
    const { config } = require("../src/config");
    expect(config.snapshotUrl).toBe("/latest");
    expect(config.snapshotUrl === "/snapshot" || config.snapshotUrl.startsWith("/snapshot/")).toBe(false);
  });
});
