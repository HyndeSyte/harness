// A run-time clock a test moves by hand (link/clock.ts): pass() is time running, reboot() a new boot
// whose uptime starts again. The wall clock is the test's own, apart: a step of it moves nothing here.
export function fakeClock(mono = 60_000, boot = "boot-a") {
  return {
    boot: () => boot,
    mono: () => mono,
    pass(ms: number) { mono += ms; },
    reboot(id: string, up = 0) { boot = id; mono = up; },
  };
}
