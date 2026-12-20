// A command the link runs (git, ssh), bounded: at its time limit it's killed outright,
// and the call returns then, even when a child of it (ssh, under git) still holds its
// output open. A timeout answers code 124, as timeout(1) does.
export interface Ran { code: number; out: string; err: string }

// signal (Cain 0.32.0, review round 1, point 8): a caller that gives up stops it too. It's asked to stop (under
// timeout(1), which passes it on to git and its ssh), killed outright 5 seconds later, and the call returns at once.
export async function runBounded(args: string[], env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<Ran> {
  if (signal?.aborted) return { code: 124, out: "", err: "stopped: its caller gave up" };
  const p = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<Ran>((done) => {
    onAbort = () => {
      try { p.kill(15); } catch { /* already gone */ }
      setTimeout(() => { try { p.kill(9); } catch { /* already gone */ } }, 5_000).unref?.();
      done({ code: 124, out: "", err: "stopped: its caller gave up" });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  const late = new Promise<Ran>((done) => {
    timer = setTimeout(() => {
      try { p.kill(9); } catch { /* already gone */ }
      done({ code: 124, out: "", err: `timed out after ${Math.round(timeoutMs / 1000)}s` });
    }, timeoutMs);
  });
  const finished = (async (): Promise<Ran> => {
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code: await p.exited, out, err };
  })();
  try { return await Promise.race([finished, late, stopped]); }
  finally { clearTimeout(timer); if (onAbort) signal?.removeEventListener("abort", onAbort); }
}
