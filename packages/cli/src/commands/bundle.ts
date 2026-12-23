import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Manifest } from "@gse/schema";
import { toHostConfig } from "../core/hostConfig.ts";
import { buildPak, type PakFile } from "../core/pak.ts";
import { infoPlist, safeFileName } from "../core/plist.ts";
import { listFiles } from "../adapters/fs.ts";
import { hostBinary } from "../adapters/install.ts";
import { loadManifest, packageManager, refreshPackages } from "../adapters/project.ts";
import { runPm } from "../adapters/process.ts";
import { brandExecutable } from "../adapters/windowsResources.ts";

export type Target = "mac" | "win";

const HOW_TO_OPEN: Record<Target, string> = {
  mac: "This game is not signed. The first time, open it, then go to System Settings >\nPrivacy & Security and choose \"Open Anyway\".\n",
  win: "This game is not signed. If Windows shows a warning, choose \"More info\",\nthen \"Run anyway\".\n",
};

export async function bundle(dir: string, targets: Target[], archs: Record<Target, string>): Promise<void> {
  const manifest = await loadManifest(dir);
  const icon = join(dir, manifest.icon);
  if (!existsSync(icon)) throw new Error(`icon not found: ${manifest.icon}`);
  // Fail before the build if a host binary is missing.
  const hosts = targets.map((t) => [t, hostBinary(t === "mac" ? "darwin" : "win32", archs[t])] as const);

  await refreshPackages(dir);
  runPm(await packageManager(dir), ["run", "build"], dir);

  const outDir = join(dir, manifest.build?.outDir ?? "dist");
  if (!existsSync(outDir)) throw new Error(`the build script did not create ${outDir}`);
  const files: PakFile[] = [];
  for (const name of await listFiles(outDir)) files.push({ name, data: await readFile(join(outDir, name)) });
  const pak = buildPak(toHostConfig(manifest), files);

  const icons = join(dir, ".gse", "icons");
  execFileSync(hostBinary(), ["icons", icon, icons], { stdio: "inherit" });

  for (const [target, host] of hosts) {
    const release = join(dir, "release", `${target}-${archs[target]}`);
    await rm(release, { recursive: true, force: true });
    await mkdir(release, { recursive: true });
    const output = target === "mac"
      ? await macApp(release, manifest, host, pak, icons)
      : await windowsExe(release, manifest, host, pak, icons);
    await writeFile(join(release, "HOW TO OPEN.txt"), HOW_TO_OPEN[target]);
    console.log(`Built ${output}`);
  }
}

async function macApp(release: string, manifest: Manifest, host: string, pak: Buffer, icons: string) {
  const app = join(release, `${safeFileName(manifest.title)}.app`);
  const contents = join(app, "Contents");
  const executable = manifest.name;
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await mkdir(join(contents, "Resources"), { recursive: true });
  await copyFile(host, join(contents, "MacOS", executable));
  await chmod(join(contents, "MacOS", executable), 0o755);
  await writeFile(join(contents, "Resources", "game.pak"), pak);
  await copyFile(join(icons, "icon.icns"), join(contents, "Resources", "icon.icns"));
  await writeFile(join(contents, "Info.plist"), infoPlist(manifest, executable));

  if (process.platform !== "darwin") {
    console.warn("Warning: a macOS app built on another system is not signed and lacks file permissions. Build it on a Mac.");
    return app;
  }
  execFileSync("codesign", ["--force", "--sign", "-", app], { stdio: "inherit" });
  const zip = join(release, `${manifest.name}-${manifest.version}-mac.zip`);
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, zip]);
  return app;
}

async function windowsExe(release: string, manifest: Manifest, host: string, pak: Buffer, icons: string) {
  const exe = join(release, `${safeFileName(manifest.title)}.exe`);
  const branded = brandExecutable(await readFile(host), await readFile(join(icons, "icon.ico")), manifest);
  await writeFile(exe, Buffer.concat([branded, pak]));
  return exe;
}
