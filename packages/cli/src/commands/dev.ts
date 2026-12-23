import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { watch } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toHostConfig } from "../core/hostConfig.ts";
import { hostBinary } from "../adapters/install.ts";
import { loadManifest, MANIFEST, packageManager, refreshPackages } from "../adapters/project.ts";
import { isListening, startPm, stopTree, waitForPort } from "../adapters/process.ts";

const MASTER_PORT = 20090;
const SERVER_PORT = 20100;

export async function dev(dir: string, players: number): Promise<void> {
  let manifest = await loadManifest(dir);
  const pm = await packageManager(dir);
  await refreshPackages(dir);

  const children: ChildProcess[] = [];
  const windows = new Set<ChildProcess>();
  const stopAll = () => {
    for (const child of windows) child.kill();
    for (const child of children) stopTree(child);
  };
  process.once("exit", stopAll);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(0));

  const start = async (script: string, port: number, env: NodeJS.ProcessEnv = {}) => {
    if (await isListening(port)) throw new Error(`port ${port} is already in use`);
    const child = startPm(pm, ["run", script], { cwd: dir, env: { ...process.env, ...env } });
    children.push(child);
    await waitForPort(port, child);
  };

  let master: string | undefined;
  if (manifest.multiplayer) {
    master = `http://127.0.0.1:${MASTER_PORT}`;
    const key = randomBytes(24).toString("hex");
    await start("serve:master", MASTER_PORT, {
      GSE_MASTER_KEY: key, GSE_MASTER_PORT: String(MASTER_PORT), GSE_MASTER_HOST: "127.0.0.1",
    });
    await start("serve:server", SERVER_PORT, {
      GSE_MASTER_KEY: key, GSE_MASTER_URL: master, GSE_SERVER_PORT: String(SERVER_PORT),
      GSE_SERVER_ID: "local", GSE_SERVER_NAME: "Local",
      GSE_SERVER_URLS: `ws://127.0.0.1:${SERVER_PORT}`,
    });
  }
  await start("serve", manifest.app.port);

  const binary = hostBinary();
  const configPath = join(dir, ".gse", "dev.json");
  let restarting = false;
  let done: () => void;
  const closed = new Promise<void>((resolve) => (done = resolve));

  const openWindows = async () => {
    await mkdir(join(dir, ".gse"), { recursive: true });
    for (let player = 1; player <= players; player++) {
      // Each extra window gets its own saved data.
      const config = toHostConfig(manifest, { devtools: true, master });
      if (player > 1) config.appId += `.player${player}`;
      const path = player > 1 ? configPath.replace(".json", `${player}.json`) : configPath;
      await writeFile(path, JSON.stringify(config));
      const url = `http://127.0.0.1:${manifest.app.port}/`;
      const window = spawn(binary, ["--config", path, "--url", url], { stdio: "inherit" });
      windows.add(window);
      window.once("exit", () => {
        windows.delete(window);
        if (windows.size === 0 && !restarting) done();
      });
    }
  };

  let timer: NodeJS.Timeout | undefined;
  const watcher = watch(dir, (_, file) => {
    if (file !== MANIFEST) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const next = await loadManifest(dir);
        if (next.app.port !== manifest.app.port) {
          console.warn('app.port changed: restart "gse dev" to use it');
          return;
        }
        manifest = next;
        restarting = true;
        await Promise.all([...windows].map((w) => new Promise((r) => (w.once("exit", r), w.kill()))));
        restarting = false;
        await openWindows();
        console.log("Manifest changed: window restarted");
      } catch (error) {
        console.error((error as Error).message);
      }
    }, 200);
  });

  await openWindows();
  await closed;
  watcher.close();
  stopAll();
}
