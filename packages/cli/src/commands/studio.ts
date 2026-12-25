import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { startGuest, startLauncher, startStudio, type Game } from "@gse/studio";
import { gseHome, hostBinary, root, version } from "../adapters/install.ts";
import { packageManager, syncPackages } from "../adapters/project.ts";
import { runPm, stopTree, waitForPort } from "../adapters/process.ts";
import type { HostConfig } from "../core/hostConfig.ts";
import { changedSinceTrust, checkProject, createProject, isTrusted, keepTrust, projectsHome, recent, remember, TEMPLATES, trust } from "./studioProjects.ts";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

const ui = join(root, "packages", "studio", "ui");

let windows = 0;

/** Opens a Studio window; the returned promise ends when the user closes it. */
async function openWindow(url: string, view: HostConfig["view"], title: string) {
  const config: HostConfig = {
    appId: "cl.gse.studio", title, version, view,
    capabilities: ["clipboard", "storage"], devtools: true, localFrames: true,
  };
  const configPath = join(gseHome, `studio-${++windows}.json`);
  await mkdir(gseHome, { recursive: true });
  await writeFile(configPath, JSON.stringify(config));
  const child = spawn(hostBinary(), ["--config", configPath, "--url-env"], {
    stdio: "inherit",
    env: { ...process.env, GSE_HOST_URL: url },
  });
  return { child, closed: new Promise<void>((resolve) => child.once("exit", () => resolve())) };
}

/** The start window. Returns what was chosen, or null when it was closed. */
async function start(window: boolean) {
  const launcher = await startLauncher({
    ui, home: projectsHome, templates: TEMPLATES, recent, check: checkProject,
    create: (name, template) => createProject(name, template),
  });
  if (!window) {
    console.log(`GSE Studio: ${launcher.url}`);
    const choice = await launcher.chosen;
    await launcher.close();
    return choice;
  }
  const opened = await openWindow(launcher.url, { width: 720, height: 480, resizable: false, fullscreen: false }, "GSE Studio");
  // Do not leave the window behind if Studio is stopped while it is open.
  const stop = () => void opened.child.kill();
  process.once("exit", stop);
  const choice = await Promise.race([launcher.chosen, opened.closed.then(() => null)]);
  stop();
  process.off("exit", stop);
  await launcher.close();
  return choice;
}

export async function studio(dir: string | null, window: boolean): Promise<void> {
  const children: ChildProcess[] = [];
  process.once("exit", () => children.forEach(stopTree));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => process.exit(0));

  const choice = dir ? { folder: dir } : await start(window);
  if (!choice) process.exit(0);
  const folder = "folder" in choice ? choice.folder : null;
  if (folder) await remember(folder);

  // Installing and serving run the project's code, so this waits until Play.
  async function play(project: string): Promise<Game> {
    const vite = join(project, "node_modules", "vite", "bin", "vite.js");
    let install = async () => {
      const changed = await syncPackages(project);
      if (changed.length || !existsSync(vite)) runPm(await packageManager(project), ["install"], project);
    };
    // Installing writes these; that is our doing, so it must not ask for trust again.
    for (const file of [".gse/", "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"]) {
      const inner = install;
      install = () => keepTrust(project, file, inner);
    }
    await install();
    const port = await freePort();
    const child = spawn(process.execPath, [vite, "--port", String(port), "--strictPort", "--host", "127.0.0.1"], {
      cwd: project,
      stdio: "inherit",
      detached: process.platform !== "win32",
    });
    children.push(child);
    await waitForPort(port, child);
    return { url: `http://127.0.0.1:${port}/`, stop: () => stopTree(child) };
  }

  const view = { width: 1440, height: 900, minWidth: 1100, minHeight: 650, resizable: true, fullscreen: false };
  // Studio stops when its last window closes.
  let open = 0;
  let allClosed: () => void;
  const closed = new Promise<void>((resolve) => (allClosed = resolve));
  const show = async (url: string, title: string, size: HostConfig["view"]) => {
    open++;
    const opened = await openWindow(url, size, title);
    children.push(opened.child);
    void opened.closed.then(() => --open === 0 && allClosed());
  };
  const popOut = window ? (url: string, title: string) => void show(url, title, { ...view, width: 1100, height: 760, minWidth: 700, minHeight: 500 }) : undefined;
  const server = "invite" in choice
    ? await startGuest({ ui, invite: choice.invite, openWindow: popOut })
    : await startStudio({ root: folder!, ui, play, trusted: isTrusted, trust, openWindow: popOut,
        changes: changedSinceTrust, edit: keepTrust,
        history: join(gseHome, "history", createHash("sha256").update(await realpath(folder!)).digest("hex").slice(0, 16)),
      });
  if (!window) {
    // The address holds the session token: it is only printed when asked for.
    console.log(`GSE Studio: ${server.url}`);
    return;
  }
  await show(server.url, "GSE Studio", view);
  await closed;
  await server.close();
  process.exit(0);
}
