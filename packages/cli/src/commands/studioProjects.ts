/** Creating, finding and remembering the games Studio edits. */
import { cp, mkdir, readdir, readFile, readlink, realpath, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { gseHome, root, version } from "../adapters/install.ts";
import { MANIFEST } from "../adapters/project.ts";

export const projectsHome = join(homedir(), "GSE Games");
export const TEMPLATES = [
  { id: "side", label: "Side view", about: "Gravity, ground and a character that walks and jumps." },
  { id: "top", label: "Top view", about: "No gravity, walls and a character that moves four ways." },
];

const recentFile = join(gseHome, "recent.json");
const trustFile = join(gseHome, "trusted.json");

async function list(file: string): Promise<string[]> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as unknown;
    return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

async function save(file: string, value: string[]) {
  await mkdir(gseHome, { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2));
}

// What runs when a project is installed or played. Game data and pictures cannot run anything.
const CODE = /(\.(gse|[cm]?[jt]sx?|html|node|wasm|gypi?|sh|cmd|bat|ps1|py)|(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig[^/]*\.json|manifest\.gse\.json|\.npmrc|\.yarnrc(\.yml)?))$/i;
// Vite writes these beside its config while it starts.
const TEMPORARY = /\.timestamp-\d+[^/]*\.mjs$/;
/** Installed or built; only the root's own are left out, except packages, which are huge. */
const AT_ROOT = new Set(["dist", "release"]);

const digest = (content: Buffer | string) => createHash("sha256").update(content).digest("hex");

/** The content of one code file, as remembered; null when it is not there. */
async function fingerprint(file: string): Promise<string | null> {
  const link = await readlink(file).catch(() => null);
  const content = await readFile(file).catch(() => null);
  if (link === null) return content && digest(content);
  return digest(`link:${link}:${content ? digest(content) : ""}`);
}

async function codeFiles(folder: string, at = folder, found: Record<string, string> = {}, depth = 0): Promise<Record<string, string>> {
  for (const entry of await readdir(at, { withFileTypes: true }).catch(() => [])) {
    const full = join(at, entry.name);
    const path = relative(folder, full).split(sep).join("/");
    const link = entry.isSymbolicLink();
    const directory = entry.isDirectory() || (link && !!(await stat(full).catch(() => null))?.isDirectory());
    if (link) found[path] = (await fingerprint(full)) ?? "";
    if (directory) {
      const skipped = entry.name === "node_modules" || entry.name === ".git" || (at === folder && AT_ROOT.has(entry.name));
      // Linked folders are followed too; the depth limit ends a link that points back up.
      if (!skipped && depth < 8) await codeFiles(folder, full, found, depth + 1);
    } else if (!link && CODE.test(path) && !TEMPORARY.test(path)) {
      found[path] = (await fingerprint(full)) ?? "";
    }
  }
  return found;
}

type Trusted = Record<string, Record<string, string>>;

async function trusted(): Promise<Trusted> {
  try {
    const value = JSON.parse(await readFile(trustFile, "utf8")) as unknown;
    // The old list of folders did not say what was trusted, so those are asked again.
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Trusted) : {};
  } catch {
    return {};
  }
}

let trustQueue: Promise<unknown> = Promise.resolve();
const changeTrust = (change: (all: Trusted) => void) => {
  const done = trustQueue.then(async () => {
    const all = await trusted();
    change(all);
    await mkdir(gseHome, { recursive: true });
    await writeFile(trustFile, JSON.stringify(all, null, 2));
  });
  trustQueue = done.catch(() => {});
  return done;
};

/** Code files that are new, different or gone since the folder was trusted; null if it never was. */
export async function changedSinceTrust(folder: string): Promise<string[] | null> {
  const path = await realpath(folder);
  const then = (await trusted())[path];
  if (!then) return null;
  const now = await codeFiles(path);
  return [...new Set([...Object.keys(then), ...Object.keys(now)])].filter((file) => then[file] !== now[file]).sort();
}

/** Folders whose code, as it is now, the user agreed to run. */
export const isTrusted = async (folder: string) => (await changedSinceTrust(folder))?.length === 0;

export async function trust(folder: string) {
  const path = await realpath(folder);
  const now = await codeFiles(path);
  await changeTrust((all) => (all[path] = now));
}

/**
 * Runs a change Studio itself makes, to one file or (ending in `/`) a folder. The user's own
 * edits stay trusted; something else had already changed does not become trusted by
 * writing over it.
 */
export async function keepTrust(folder: string, target: string, change: () => Promise<void>) {
  const path = await realpath(folder);
  const record = (await trusted())[path];
  const many = target.endsWith("/");
  const covers = (file: string) => (many ? file.startsWith(target) : file === target);
  const read = async (): Promise<Record<string, string>> => {
    if (many) return codeFiles(path, join(path, target));
    const now = CODE.test(target) ? await fingerprint(join(path, target)) : null;
    return now === null ? {} : { [target]: now };
  };
  const same = (a: Record<string, string>, b: Record<string, string>) =>
    Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([file, hash]) => b[file] === hash);
  const before = record && Object.fromEntries(Object.entries(record).filter(([file]) => covers(file)));
  const clean = !!before && same(before, await read());
  await change();
  if (!clean) return;
  const now = await read();
  await changeTrust((all) => {
    if (!all[path]) return;
    for (const file of Object.keys(all[path])) if (covers(file)) delete all[path][file];
    Object.assign(all[path], now);
  });
}

export async function remember(folder: string) {
  const path = await realpath(folder);
  await save(recentFile, [path, ...(await list(recentFile)).filter((p) => p !== path)].slice(0, 8));
}

export const recent = async () =>
  (await list(recentFile)).filter((p) => existsSync(join(p, MANIFEST))).map((path) => ({ path, name: basename(path) }));

export async function checkProject(path: string): Promise<string> {
  const folder = resolve(path.replace(/^~(?=$|\/|\\)/, homedir()));
  if (!path || !existsSync(join(folder, MANIFEST))) throw new Error("that folder has no GSE project");
  return folder;
}

// The build setup and artwork are shared with a sample; levels, objects and scripts are the template's own.
const SHARED = [
  "assets", "index.html", "manifest.gse.json", "package.json", "vite.config.ts", "tsconfig.json", "src", "shared", "server",
  "sheets/tiles.sheet.json", "fx/main.fx.json",
];

export async function createProject(name: string, template: string, parent = projectsHome): Promise<string> {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw new Error("use lower case letters, numbers and -, starting with a letter");
  if (!TEMPLATES.some((t) => t.id === template)) throw new Error(`there is no template "${template}"`);
  const target = join(parent, name);
  if (existsSync(target) && (await readdir(target)).length) throw new Error(`${target} already exists`);
  const source = join(root, "samples", "brawler");
  await mkdir(target, { recursive: true });
  for (const path of SHARED) await cp(join(source, path), join(target, path), { recursive: true });
  await cp(join(root, "templates", "studio", template), target, { recursive: true });

  const replace = async (file: string, from: string | RegExp, to: string) => {
    const path = join(target, file);
    await writeFile(path, (await readFile(path, "utf8")).replace(from, () => to));
  };
  const rewrite = async (file: string, change: (data: Record<string, unknown>) => void) => {
    const data = JSON.parse(await readFile(join(target, file), "utf8")) as Record<string, unknown>;
    change(data);
    await writeFile(join(target, file), JSON.stringify(data, null, 2) + "\n");
  };
  await rewrite("manifest.gse.json", (m) => Object.assign(m, { name, id: `cl.gse.${name.replaceAll("-", "")}`, title: name, engine: version }));
  await rewrite("package.json", (p) => Object.assign(p, { name, scripts: { serve: "vite", build: "vite build", typecheck: "tsc --noEmit", "serve:master": "gse-master", "serve:server": "node server/main.ts" } }));
  await replace("index.html", /<title>.*<\/title>/, `<title>${name}</title>`);
  await replace("shared/files.ts", 'start: "arena"', 'start: "main"');
  await replace("shared/rules.ts", 'worldRules("brawler"', `worldRules("${name}"`);
  // As many players as the level places.
  await replace("src/main.ts", '|| 2,', '|| undefined,');
  // Pixel art stays at its own size.
  await replace("src/main.ts", /\n  \/\/ Zooms in a little[^\n]*\n  camera: \{[^\n]*/, "");
  await writeFile(join(target, ".gitignore"), "node_modules/\ndist/\nrelease/\n.gse/\n.env\n");
  await trust(target);
  return target;
}
