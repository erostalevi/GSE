import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateManifest, type Manifest } from "@gse/schema";
import { PACKAGE_MANAGERS, type PackageManager } from "../core/scaffold.ts";
import { listFiles, readJson } from "./fs.ts";
import { root } from "./install.ts";
import { runPm } from "./process.ts";

export const MANIFEST = "manifest.gse.json";

export async function loadManifest(dir: string): Promise<Manifest> {
  if (!existsSync(join(dir, MANIFEST))) {
    throw new Error(`no ${MANIFEST} here. Run this inside a GSE project, or create one with "gse new".`);
  }
  const result = validateManifest(await readJson(join(dir, MANIFEST)));
  if (!result.ok) throw new Error(`${MANIFEST} is invalid:\n  ${result.errors.join("\n  ")}`);
  return result.manifest;
}

export async function packageManager(dir: string): Promise<PackageManager> {
  const pkg = (await readJson(join(dir, "package.json"))) as { packageManager?: string };
  const declared = PACKAGE_MANAGERS.find((pm) => pkg.packageManager?.startsWith(`${pm}@`));
  if (declared) return declared;
  const locks: [string, PackageManager][] = [
    ["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"],
  ];
  return locks.find(([file]) => existsSync(join(dir, file)))?.[1] ?? "npm";
}

async function fingerprint(source: string): Promise<string> {
  const hash = createHash("sha256");
  for (const file of ["package.json", ...(await listFiles(join(source, "dist"))).map((f) => `dist/${f}`)]) {
    hash.update(file).update(await readFile(join(source, file)));
  }
  return hash.digest("hex");
}

/**
 * Copies this version's libraries into the project, where package.json points.
 * Returns the libraries that changed; unchanged ones are left alone.
 */
export async function syncPackages(dir: string): Promise<string[]> {
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const names = ["runtime", "net", "compile"].filter((n) => pkg.dependencies?.[`@gse/${n}`]?.startsWith("file:"));
  const changed: string[] = [];
  for (const name of names) {
    const source = join(root, "packages", name);
    if (!existsSync(join(source, "dist"))) throw new Error(`GSE is not built: ${source}/dist is missing`);
    const target = join(dir, ".gse", "packages", name);
    const stamp = join(target, ".stamp");
    const wanted = await fingerprint(source);
    if (existsSync(stamp) && (await readFile(stamp, "utf8")) === wanted) continue;
    changed.push(name);
    await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    await cp(join(source, "package.json"), join(target, "package.json"));
    await cp(join(source, "dist"), join(target, "dist"), { recursive: true });
    await writeFile(stamp, wanted);
  }
  return changed;
}

/** Syncs, and reinstalls when a library changed under an existing install. */
export async function refreshPackages(dir: string): Promise<void> {
  const changed = await syncPackages(dir);
  // Some package managers copy file: dependencies, so they only see changes after an install.
  if (changed.length && existsSync(join(dir, "node_modules"))) runPm(await packageManager(dir), ["install"], dir);
}
