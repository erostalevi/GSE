import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { connect } from "node:net";

const windows = process.platform === "win32";

/** Package managers are .cmd files on Windows and need a shell there. Arguments are fixed words. */
export function startPm(pm: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  const settings: SpawnOptions = { stdio: "inherit", shell: windows, detached: !windows, ...options };
  return windows ? spawn([pm, ...args].join(" "), settings) : spawn(pm, args, settings);
}

export function runPm(pm: string, args: string[], cwd: string): void {
  const settings = { cwd, stdio: "inherit", shell: windows } as const;
  const result = windows ? spawnSync([pm, ...args].join(" "), settings) : spawnSync(pm, args, settings);
  if (result.error) throw new Error(`cannot run ${pm}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`"${pm} ${args.join(" ")}" failed`);
}

/** Stops a child and everything it started. */
export function stopTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  try {
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

export const isListening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    const done = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

export async function waitForPort(port: number, child: ChildProcess, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`the server for port ${port} stopped before it was ready`);
    if (await isListening(port)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`nothing listened on 127.0.0.1:${port} after ${timeoutMs / 1000}s`);
}
