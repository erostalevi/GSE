import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { bundle, type Target } from "./commands/bundle.ts";
import { bundleWeb } from "./commands/bundleWeb.ts";
import { dev } from "./commands/dev.ts";
import { newProject } from "./commands/new.ts";
import { cliForEngine, gseHome, hostBinary, installVersion, installedVersions, newestAvailable, version } from "./adapters/install.ts";
import { loadManifest, MANIFEST, syncPackages } from "./adapters/project.ts";
import { compareVersions } from "./core/semver.ts";
import { readJson } from "./adapters/fs.ts";

const HELP = `gse ${version}

  gse new [name]     create a project (--yes, --template, --language, --pm, --pace, ...)
  gse dev            run the game in a window with live reload (--players N)
  gse bundle         build the app (--target mac|win|web, repeatable; --arch x64|arm64)
  gse studio [dir]   edit the game in GSE Studio (--no-window prints the address)
  gse sync           put the project's GSE libraries in place
  gse update         install the newest GSE and move this project to it
  gse doctor         check this machine
  gse version
`;

/** Runs project commands with the GSE version the project asks for. */
async function delegate(dir: string): Promise<boolean> {
  if (process.env.GSE_DELEGATED || !existsSync(join(dir, MANIFEST))) return false;
  const manifest = (await readJson(join(dir, MANIFEST))) as { engine?: unknown };
  if (typeof manifest.engine !== "string") return false;
  const entry = await cliForEngine(manifest.engine);
  if (!entry) return false;
  const result = spawnSync(process.execPath, [entry, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, GSE_DELEGATED: "1" },
  });
  process.exitCode = result.status ?? 1;
  return true;
}

async function update(dir: string): Promise<void> {
  const newest = newestAvailable();
  if (newest !== version && !installedVersions().includes(newest)) installVersion(newest);
  console.log(`Newest GSE: ${newest}`);
  const path = join(dir, MANIFEST);
  if (!existsSync(path)) return;
  const manifest = await loadManifest(dir);
  // Never move a project backwards, e.g. when offline or behind the project's version.
  if (compareVersions(newest, manifest.engine) <= 0) return console.log("This project is up to date.");
  const text = await readFile(path, "utf8");
  await writeFile(path, text.replace(/("engine"\s*:\s*")[^"]*(")/, `$1${newest}$2`));
  console.log(`Project moved from ${manifest.engine} to ${newest}. Run "gse sync", reinstall dependencies and test it.`);
}

function doctor(): void {
  const check = (label: string, test: () => string) => {
    try {
      console.log(`ok    ${label}: ${test()}`);
    } catch (error) {
      console.log(`FAIL  ${label}: ${(error as Error).message.split("\n")[0]}`);
      process.exitCode = 1;
    }
  };
  check("Node", () => process.versions.node);
  check("git", () => {
    const out = spawnSync("git", ["--version"], { encoding: "utf8" });
    if (out.status !== 0) throw new Error("not found");
    return out.stdout.trim();
  });
  check("GSE home", () => gseHome);
  check("window host", () => hostBinary());
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      yes: { type: "boolean", short: "y" },
      help: { type: "boolean", short: "h" },
      "no-install": { type: "boolean" },
      "no-git": { type: "boolean" },
      "no-window": { type: "boolean" },
      players: { type: "string" },
      target: { type: "string", multiple: true },
      arch: { type: "string" },
      ...Object.fromEntries(
        ["name", "title", "id", "pm", "node", "language", "template", "pace", "width", "height", "capabilities", "master"]
          .map((flag) => [flag, { type: "string" as const }]),
      ),
    },
  });
  const [command, argument] = positionals;
  const dir = process.cwd();
  if (values.help || !command || command === "help") return console.log(HELP);

  switch (command) {
    case "new":
      return newProject(argument, values as Record<string, string | boolean | undefined>);
    case "dev": {
      if (await delegate(dir)) return;
      const players = Number(values.players ?? 1);
      if (!Number.isInteger(players) || players < 1 || players > 8) throw new Error("--players must be 1 to 8");
      return dev(dir, players);
    }
    case "bundle": {
      if (await delegate(dir)) return;
      const own: Target = process.platform === "win32" ? "win" : "mac";
      const asked = (values.target as string[] | undefined) ?? [own];
      if (!asked.every((t) => t === "mac" || t === "win" || t === "web")) throw new Error("--target must be mac, win or web");
      if (asked.includes("web")) await bundleWeb(dir);
      const targets = asked.filter((t) => t !== "web") as Target[];
      if (!targets.length) return;
      const arch = values.arch as string | undefined;
      return bundle(dir, targets, {
        mac: arch ?? (process.platform === "darwin" ? process.arch : "arm64"),
        win: arch ?? "x64",
      });
    }
    case "studio": {
      // With no folder, a project here is opened; otherwise the start window.
      const folder = argument ? resolve(argument) : existsSync(join(dir, MANIFEST)) ? dir : null;
      if (folder && !existsSync(join(folder, MANIFEST))) throw new Error(`${folder} is not a GSE project`);
      // Loaded only here: the script compiler is large.
      const { studio } = await import("./commands/studio.ts");
      return studio(folder, !values["no-window"]);
    }
    case "sync": {
      if (await delegate(dir)) return;
      await loadManifest(dir);
      const names = await syncPackages(dir);
      return console.log(`Synced: ${names.join(", ") || "nothing to do"}`);
    }
    case "update":
      return update(dir);
    case "doctor":
      return doctor();
    case "version":
      return console.log(version);
    default:
      throw new Error(`unknown command: ${command}\n\n${HELP}`);
  }
}

main().catch((error: Error) => {
  console.error(`gse: ${error.message}`);
  process.exitCode = 1;
});
