/** Where GSE itself lives on this machine: the running version and its siblings. */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { bestCompatible, compareVersions, latestVersion, parseVersion } from "../core/semver.ts";

/** Root of the checkout this code runs from (packages/cli/{src,dist}/adapters → root). */
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
export const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const gseHome = process.env.GSE_HOME ?? join(homedir(), ".gse");

export const platformKey = (platform: string = process.platform, arch: string = process.arch) =>
  `${platform}-${arch}`;

export function hostBinary(platform: string = process.platform, arch: string = process.arch): string {
  const file = platform === "win32" ? "gse-host.exe" : "gse-host";
  const candidates = [join(root, "hosts", platformKey(platform, arch), file)];
  if (platform === process.platform && arch === process.arch) {
    candidates.unshift(process.env.GSE_HOST ?? "");
    candidates.push(join(root, "host", "target", "release", file));
  }
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) {
    if (platform === "win32") throw new Error("Windows is not supported for now: no window host is published for it");
    throw new Error(
      `no host binary for ${platformKey(platform, arch)}. Run the GSE installer again, or build it with "cargo build --release" in ${join(root, "host")}`,
    );
  }
  return found;
}

export function installedVersions(): string[] {
  const dir = join(gseHome, "versions");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((v) => parseVersion(v) && existsSync(cliEntry(join(dir, v))));
}

const cliEntry = (versionRoot: string) => join(versionRoot, "packages/cli/dist/main.js");

const repo = () => join(gseHome, "repo");

/** Release tags of the GSE repository. Refreshed at most once a day unless forced. */
export function releasedVersions(force = false): string[] {
  if (!existsSync(join(repo(), ".git"))) return [];
  const stamp = join(gseHome, "last-check");
  const stale = !existsSync(stamp) || Date.now() - statSync(stamp).mtimeMs > 86_400_000;
  if (force || stale) {
    try {
      execFileSync("git", ["-C", repo(), "fetch", "--tags", "--quiet"], { stdio: "ignore", timeout: 8000 });
    } catch {
      // Offline: keep using what is already here.
    }
    writeFileSync(stamp, "");
  }
  return execFileSync("git", ["-C", repo(), "tag", "--list", "v*"], { encoding: "utf8" })
    .split("\n")
    .map((tag) => tag.trim().replace(/^v/, ""))
    .filter((v) => parseVersion(v));
}

export function installVersion(wanted: string): void {
  console.log(`Installing GSE ${wanted}...`);
  // Use that release's installer: the clone's copy is as old as the first install.
  let script = join(repo(), "install.mjs");
  try {
    const source = execFileSync("git", ["-C", repo(), "show", `v${wanted}:install.mjs`], { encoding: "utf8" });
    script = join(gseHome, "install-next.mjs");
    writeFileSync(script, source);
  } catch {
    // No such tag: fall back to the installer at hand.
  }
  execFileSync(process.execPath, [script, "--version", wanted], { stdio: "inherit" });
}

/**
 * A new release runs its own build scripts here, so it is never installed without a yes.
 * With nobody to ask (no terminal), the answer is no.
 */
export async function confirmInstall(wanted: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.log(`GSE ${wanted} is available. Run "gse update" to install it.`);
    return false;
  }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`GSE ${wanted} is available. Download, build and install it now? [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}

/** What `cliForEngine` looks at and does; replaced in tests. */
export const releases = { installed: installedVersions, released: releasedVersions, install: installVersion };

/**
 * The CLI that should serve a project: the newest version with the same major and minor as
 * the manifest's `engine`. Installed ones are used as they are; a newer release is offered
 * first. Returns null when the answer is this one.
 */
export async function cliForEngine(
  engine: string,
  approve: (version: string) => Promise<boolean> = confirmInstall,
  source = releases,
): Promise<string | null> {
  const installed = source.installed();
  let best = bestCompatible(engine, [...installed, version]);
  const newest = bestCompatible(engine, [...installed, ...source.released(), version]);
  if (newest && newest !== best && (await approve(newest))) {
    try {
      source.install(newest);
      best = newest;
    } catch (error) {
      console.error(`Could not install GSE ${newest}: ${(error as Error).message.split("\n")[0]}`);
    }
  }
  if (!best) {
    throw new Error(`this project needs GSE ${engine}, and this is ${version}. Run "gse update".`);
  }
  if (best === version) return null;
  if (compareVersions(best, version) !== 0) console.log(`Using GSE ${best}`);
  return cliEntry(join(gseHome, "versions", best));
}

export const newestAvailable = (): string =>
  latestVersion([version, ...installedVersions(), ...releasedVersions(true)])!;
