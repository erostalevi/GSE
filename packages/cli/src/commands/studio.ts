import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { startStudio, type Game } from "@gse/studio";
import { gseHome, hostBinary, root, version } from "../adapters/install.ts";
import { packageManager, syncPackages } from "../adapters/project.ts";
import { runPm, stopTree, waitForPort } from "../adapters/process.ts";
import type { HostConfig } from "../core/hostConfig.ts";

const trustFile = join(gseHome, "trusted.json");

/** Folders whose code the user agreed to run. */
async function trustedFolders(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(trustFile, "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

export async function studio(dir: string, openWindow: boolean): Promise<void> {
  const children: ChildProcess[] = [];
  process.once("exit", () => children.forEach(stopTree));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit(0));

  // Installing and serving run the project's code, so this waits until Play.
  async function play(folder: string): Promise<Game> {
    const changed = await syncPackages(folder);
    const vite = join(folder, "node_modules", "vite", "bin", "vite.js");
    if (changed.length || !existsSync(vite)) runPm(await packageManager(folder), ["install"], folder);
    const port = await freePort();
    const child = spawn(process.execPath, [vite, "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
      cwd: folder,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    children.push(child);
    await waitForPort(port, child);
    return { url: `http://127.0.0.1:${port}/`, stop: () => stopTree(child) };
  }

  const server = await startStudio({
    root: dir,
    ui: join(root, "packages", "studio", "ui"),
    play,
    trusted: async (folder) => (await trustedFolders()).includes(await realpath(folder)),
    async trust(folder) {
      const list = new Set([...(await trustedFolders()), await realpath(folder)]);
      await mkdir(gseHome, { recursive: true });
      await writeFile(trustFile, JSON.stringify([...list], null, 2));
    },
  });

  if (!openWindow) {
    // The address holds the session token: it is only printed when asked for.
    console.log(`GSE Studio: ${server.url}`);
    return;
  }
  const config: HostConfig = {
    appId: "cl.gse.studio",
    title: "GSE Studio",
    version,
    view: { width: 1280, height: 800, minWidth: 900, minHeight: 600, resizable: true, fullscreen: false },
    capabilities: ["clipboard", "storage"],
    devtools: true,
    localFrames: true,
  };
  const configPath = join(gseHome, "studio.json");
  await mkdir(gseHome, { recursive: true });
  await writeFile(configPath, JSON.stringify(config));
  const window = spawn(hostBinary(), ["--config", configPath, "--url", server.url], { stdio: "inherit" });
  await new Promise((resolve) => window.once("exit", resolve));
  await server.close();
  process.exit(0);
}
