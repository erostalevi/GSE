// Builds one GSE version from ~/.gse/repo into ~/.gse/versions/<v> and points `gse` at the newest.
// Used by install.sh, install.ps1 and `gse update`. No dependencies: it runs before anything is installed.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const RELEASES = "https://github.com/erostalevi/GSE/releases/download";
const home = process.env.GSE_HOME ?? join(homedir(), ".gse");
const repo = join(home, "repo");
const versions = join(home, "versions");
const windows = process.platform === "win32";
const hostFile = windows ? "gse-host.exe" : "gse-host";
const platform = `${process.platform}-${process.arch}`;

const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const run = (command, cwd) => {
  const result = spawnSync(command, { cwd, stdio: "inherit", shell: true });
  if (result.status !== 0) throw new Error(`"${command}" failed`);
};
const compare = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
const releaseTags = () =>
  git("tag", "--list", "v*").split("\n").filter((t) => /^v\d+\.\d+\.\d+$/.test(t)).map((t) => t.slice(1)).sort(compare);

/** Fetches every published host, so this machine can also bundle for the others. */
async function downloadHost(source, version) {
  const manifest = join(source, "host", "checksums.json");
  if (!existsSync(manifest)) return false;
  let own = false;
  for (const [key, expected] of Object.entries(JSON.parse(readFileSync(manifest, "utf8")))) {
    if (!/^(darwin|win32)-(arm64|x64)$/.test(key)) continue;
    const response = await fetch(`${RELEASES}/v${version}/gse-host-${key}${key.startsWith("win32") ? ".exe" : ""}`);
    if (!response.ok) continue;
    const data = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(data).digest("hex") !== expected) {
      throw new Error("a downloaded window host does not match its checksum; nothing was installed");
    }
    writeHost(source, key, data);
    own ||= key === platform;
  }
  return own;
}

function writeHost(source, key, data) {
  const dir = join(source, "hosts", key);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, key.startsWith("win32") ? "gse-host.exe" : "gse-host");
  writeFileSync(path, data);
  chmodSync(path, 0o755);
}

/** Rust is often installed without `cargo` on the PATH (Homebrew's rustup, for one). */
function findCargo() {
  const works = () => spawnSync("cargo --version", { shell: true, stdio: "ignore" }).status === 0;
  if (works()) return true;
  process.env.PATH = `${process.env.PATH}${delimiter}${join(homedir(), ".cargo", "bin")}`;
  if (works()) return true;
  const found = spawnSync("rustup which cargo", { shell: true, encoding: "utf8" });
  if (found.status !== 0) return false;
  // The toolchain's own folder also has the `rustc` that cargo calls.
  process.env.PATH = `${dirname(found.stdout.trim())}${delimiter}${process.env.PATH}`;
  return works();
}

/** Without a published binary, compile it when Rust is available. */
function buildHost(source) {
  if (!findCargo()) return false;
  console.log("Compiling the window host (first time only takes a few minutes)...");
  run("cargo build --release --locked", join(source, "host"));
  writeHost(source, platform, readFileSync(join(source, "host", "target", "release", hostFile)));
  rmSync(join(source, "host", "target"), { recursive: true, force: true });
  return true;
}

async function install(wanted) {
  const tags = releaseTags();
  // Without a tag only main could be built, and it must not be passed off as the version asked for.
  if (wanted !== undefined && !tags.includes(wanted)) throw new Error(`there is no release ${wanted}; nothing was installed`);
  const version = wanted ?? tags.at(-1) ?? JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`not a version: ${version}`);
  const target = join(versions, version);
  const staging = `${target}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(versions, { recursive: true });

  console.log(`Installing GSE ${version}...`);
  const clone = ["clone", "--quiet", "-c", "advice.detachedHead=false"];
  if (tags.includes(version)) clone.push("--branch", `v${version}`);
  execFileSync("git", [...clone, repo, staging], { stdio: "inherit" });

  run("npm ci --no-audit --no-fund", staging);
  run("npm run build", staging);
  if (!(await downloadHost(staging, version)) && !buildHost(staging)) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error(
      `no window host is published for ${platform} in version ${version}, and Rust is not installed to compile it (https://rustup.rs)`,
    );
  }
  // Swap by renaming, so a version that is in use is never left half deleted.
  const old = `${target}.old`;
  rmSync(old, { recursive: true, force: true });
  if (existsSync(target)) {
    try {
      renameSync(target, old);
    } catch {
      rmSync(staging, { recursive: true, force: true });
      throw new Error(`GSE ${version} is in use. Close running games and "gse dev", then try again.`);
    }
  }
  renameSync(staging, target);
  try {
    rmSync(old, { recursive: true, force: true });
  } catch {
    // Removed on the next install.
  }
  return version;
}

/** `gse` runs the newest installed version; that one hands projects to the version they ask for. */
function writeLauncher() {
  const newest = readdirSync(versions).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compare).at(-1);
  const entry = join(versions, newest, "packages", "cli", "bin", "gse.js");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  if (windows) {
    // Relative to the script, so user names outside cmd's code page do not break it.
    writeFileSync(join(bin, "gse.cmd"), `@echo off\r\nnode "%~dp0..\\versions\\${newest}\\packages\\cli\\bin\\gse.js" %*\r\n`);
  } else {
    const quoted = `'${entry.replaceAll("'", "'\\''")}'`;
    writeFileSync(join(bin, "gse"), `#!/bin/sh\nexec node ${quoted} "$@"\n`);
    chmodSync(join(bin, "gse"), 0o755);
  }
  return bin;
}

function addToPath(bin) {
  if (windows || (process.env.PATH ?? "").split(":").includes(bin)) return;
  const shell = process.env.SHELL ?? "";
  const profile = join(homedir(), shell.endsWith("zsh") ? ".zshrc" : shell.endsWith("bash") ? ".bash_profile" : ".profile");
  const line = `export PATH="${bin}:$PATH"`;
  if (!existsSync(profile) || !readFileSync(profile, "utf8").includes(line)) {
    appendFileSync(profile, `\n# GSE\n${line}\n`);
  }
  console.log(`Added gse to your PATH in ${profile}. Open a new terminal, or run:\n  ${line}`);
}

/** Adds "GSE Studio" to Applications (macOS) or the Start menu (Windows). */
function addStudioApp(version) {
  const entry = join(versions, version, "packages", "cli", "bin", "gse.js");
  const node = process.execPath;
  if (windows) {
    const script = join(home, "bin", "gse-studio.vbs");
    const quote = (value) => value.replaceAll('"', '""');
    // Started through a script so no console window stays open.
    writeFileSync(script, `CreateObject("WScript.Shell").Run """${quote(node)}"" ""${quote(entry)}"" studio", 0, False\r\n`);
    const menu = join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs");
    const result = spawnSync("powershell", ["-NoProfile", "-Command",
      "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:GSE_LINK);$s.TargetPath=$env:GSE_SCRIPT;$s.Save()"],
      { env: { ...process.env, GSE_LINK: join(menu, "GSE Studio.lnk"), GSE_SCRIPT: script } });
    return result.status === 0;
  }
  if (process.platform !== "darwin") return false;
  const app = join(process.env.GSE_APPS ?? join(homedir(), "Applications"), "GSE Studio.app", "Contents");
  mkdirSync(join(app, "MacOS"), { recursive: true });
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  // Apps started from Finder get a short PATH, and playing needs npm.
  writeFileSync(join(app, "MacOS", "studio"), `#!/bin/sh\nPATH=${quote(dirname(node))}:$PATH exec ${quote(node)} ${quote(entry)} studio\n`);
  chmodSync(join(app, "MacOS", "studio"), 0o755);
  writeFileSync(join(app, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>GSE Studio</string>
<key>CFBundleIdentifier</key><string>cl.gse.studio.launcher</string>
<key>CFBundleExecutable</key><string>studio</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${version}</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
  return true;
}

const args = process.argv.slice(2);
const option = args.indexOf("--version");
try {
  const version = await install(option >= 0 ? (args[option + 1] ?? "") : undefined);
  const bin = writeLauncher();
  if (!args.includes("--no-path") && !process.env.GSE_NO_PATH) addToPath(bin);
  const newest = readdirSync(versions).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compare).at(-1);
  if (!process.env.GSE_NO_APP && addStudioApp(newest)) console.log("Added GSE Studio to your applications.");
  console.log(`GSE ${version} is installed. Try: gse new my-game, or gse studio`);
} catch (error) {
  console.error(`gse install: ${error.message}`);
  process.exitCode = 1;
}
