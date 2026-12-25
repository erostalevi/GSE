// Builds one GSE version from ~/.gse/repo into ~/.gse/versions/<v> and points `gse` at the newest.
// Used by install.sh and `gse update`. macOS only for now. No dependencies: it runs before anything is installed.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const RELEASES = "https://github.com/erostalevi/GSE/releases/download";
const home = process.env.GSE_HOME ?? join(homedir(), ".gse");
const repo = join(home, "repo");
const versions = join(home, "versions");
const hostFile = "gse-host";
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

/** Fetches the published Mac hosts: both processors, so games can be bundled for either. */
async function downloadHost(source, version) {
  const manifest = join(source, "host", "checksums.json");
  if (!existsSync(manifest)) return false;
  let own = false;
  for (const [key, expected] of Object.entries(JSON.parse(readFileSync(manifest, "utf8")))) {
    if (!/^darwin-(arm64|x64)$/.test(key)) continue;
    const response = await fetch(`${RELEASES}/v${version}/gse-host-${key}`);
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
  const path = join(dir, hostFile);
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

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
/** The Node that install.sh downloaded, when the Mac had none that would do. */
const ownNode = () => process.execPath.startsWith(join(home, "node") + "/");

/** `gse` runs the newest installed version; that one hands projects to the version they ask for. */
function writeLauncher() {
  const newest = readdirSync(versions).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compare).at(-1);
  const entry = join(versions, newest, "packages", "cli", "bin", "gse.js");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  // With a private Node, games still need to find its `npm`.
  const start = ownNode() ? `PATH=${quote(dirname(process.execPath))}:$PATH\nexport PATH\nexec ${quote(process.execPath)}` : "exec node";
  writeFileSync(join(bin, "gse"), `#!/bin/sh\n${start} ${quote(entry)} "$@"\n`);
  chmodSync(join(bin, "gse"), 0o755);
  return bin;
}

/**
 * An installer cannot change the PATH of the terminal that ran it, so `gse` is linked into a
 * folder that terminal already searches. Only when there is none is a profile edited.
 */
function addToPath(bin) {
  const launcher = join(bin, "gse");
  const searched = (process.env.GSE_SHELL_PATH ?? process.env.PATH ?? "").split(":");
  if (searched.includes(bin)) return;
  const folders = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), join(homedir(), "bin")]
    .filter((folder) => searched.includes(folder));
  const taken = (path) => {
    try {
      return lstatSync(path).isSymbolicLink() && readlinkSync(path) === launcher ? "ours" : "other";
    } catch {
      return null;
    }
  };
  if (folders.some((folder) => taken(join(folder, "gse")) === "ours")) return;
  for (const folder of folders) {
    const link = join(folder, "gse");
    if (taken(link)) {
      console.log(`Left ${link} alone: something else is called gse there.`);
      continue;
    }
    try {
      symlinkSync(launcher, link);
      return console.log(`Linked gse into ${folder}.`);
    } catch {
      // Not ours to write to, or not there: try the next.
    }
  }
  // A new Mac: only /usr/local/bin is searched, and it belongs to the system.
  if (folders.includes("/usr/local/bin") && !taken("/usr/local/bin/gse") && hasTerminal()) {
    console.log("To put gse on your PATH, macOS asks for your password once (it links /usr/local/bin/gse).");
    const made = spawnSync("sudo", ["/bin/sh", "-c", 'mkdir -p /usr/local/bin && ln -s "$0" /usr/local/bin/gse', launcher], { stdio: "inherit" });
    if (made.status === 0) return;
  }
  const shell = process.env.SHELL ?? "";
  const profile = join(homedir(), shell.endsWith("zsh") ? ".zshrc" : shell.endsWith("bash") ? ".bash_profile" : ".profile");
  const line = `export PATH="${bin}:$PATH"`;
  if (!existsSync(profile) || !readFileSync(profile, "utf8").includes(line)) {
    appendFileSync(profile, `\n# GSE\n${line}\n`);
  }
  console.log(`Could not link gse into a folder on your PATH, so ${profile} was changed. Open a new terminal to use it.`);
}

function hasTerminal() {
  try {
    closeSync(openSync("/dev/tty", "r+"));
    return true;
  } catch {
    return false;
  }
}

/** Adds "GSE Studio" to Applications. */
function addStudioApp(version) {
  const entry = join(versions, version, "packages", "cli", "bin", "gse.js");
  const node = process.execPath;
  const app = join(process.env.GSE_APPS ?? join(homedir(), "Applications"), "GSE Studio.app", "Contents");
  mkdirSync(join(app, "MacOS"), { recursive: true });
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
