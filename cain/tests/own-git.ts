// Loaded before every Bun test (bunfig.toml at the repository's root). A test that starts git means the repository it
// made. A shell (or a git hook) may name another one, and git follows that over the folder it runs in, so those
// variables are gone before any test file loads. The ones for names, dates and settings stay. The Python tests' half is
// tests/conftest.py; tests/test_own_git.py holds both to one list.
export const GIT_POINTS_AT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX", "GIT_NAMESPACE"];
for (const name of GIT_POINTS_AT) delete process.env[name];

// Bun.spawn and Bun.spawnSync given no env use the one bun was started with, whatever was deleted since: give them
// that one without the names.
const started = { ...process.env };
for (const how of ["spawn", "spawnSync"] as const) {
  const real = Bun[how] as (...a: any[]) => any;
  (Bun as any)[how] = (cmd: any, options?: any) => Array.isArray(cmd)
    ? real(cmd, { ...options, env: options?.env ?? started }) : real({ ...cmd, env: cmd.env ?? started });
}
