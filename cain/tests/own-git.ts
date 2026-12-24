// Imported first by every Bun test file that can start git (own-git.test.ts holds them to it). A test that starts git
// means the repository it made, but a shell (or a git hook) may name another one, and git follows that over the folder
// it runs in. With one of these names set the run stops here, before any of the file's tests; with none set this does
// nothing. Not a preload in a bunfig.toml: the PC worker and its hooks refuse to start where they find one. The Python
// tests' half is tests/conftest.py; tests/test_own_git.py holds both to one list.
export const GIT_POINTS_AT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX", "GIT_NAMESPACE"];

// Windows reads a name in any case.
const set = Object.keys(process.env).filter((name) => GIT_POINTS_AT.includes(process.platform === "win32" ? name.toUpperCase() : name));
if (set.length) {
  console.error(`No test ran: ${set.join(" and ")} ${set.length > 1 ? "are" : "is"} set here and would point the tests' git at another repository. `
    + `Start again without: env ${set.map((name) => `-u ${name}`).join(" ")} bun test ...`);
  process.exit(1);
}
