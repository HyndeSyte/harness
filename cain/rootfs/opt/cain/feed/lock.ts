// Cain 0.27.6: its own module, for the feed and the switch.
import { closeSync, constants, openSync } from "node:fs";
import { dlopen, FFIType, read } from "bun:ffi";

// The kernel lock (design section 8): flock(2) through bun:ffi, let go when its holder dies. Null only when
// another holder has it (EWOULDBLOCK); no flock in any libc named here, or any other failure, throws, and
// the caller stops and alarms (round 1, point 4).
let lib: { flock: (fd: number, op: number) => number; errno: () => number } | null = null;
export const LIBCS = ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1", "libc.musl-armhf.so.1", "libc.musl-armv7.so.1"];
export function takeLock(path: string, names = LIBCS): number | null {
  if (!lib)
    for (const n of names)
      try {
        const s = dlopen(n, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 }, __errno_location: { args: [], returns: FFIType.ptr } }).symbols;
        lib = { flock: s.flock as never, errno: () => read.i32(s.__errno_location() as never, 0) };
        break;
      } catch { /* next */ }
  if (!lib) throw new Error("no flock in this image's C library");
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  if (lib.flock(fd, 2 | 4) === 0) return fd;
  const err = lib.errno();
  closeSync(fd);
  if (err === 11) return null;
  throw new Error(`the lock failed (errno ${err})`);
}
export const resetLockLib = () => { lib = null; };
