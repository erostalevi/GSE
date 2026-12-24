/** Creating, finding and remembering the games Studio edits. */
import { cp, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { gseHome, root, version } from "../adapters/install.ts";
import { MANIFEST } from "../adapters/project.ts";

export const projectsHome = join(homedir(), "GSE Games");
export const TEMPLATES = [
  { id: "starter", label: "Starter", about: "One character on flat ground, ready to build on." },
  { id: "arena", label: "Arena", about: "Two characters, platforms and a scripted slime block." },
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

/** Folders whose code the user agreed to run. */
export const isTrusted = async (folder: string) => (await list(trustFile)).includes(await realpath(folder));
export const trust = async (folder: string) => save(trustFile, [...new Set([...(await list(trustFile)), await realpath(folder)])]);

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

const SKIP = new Set([".gse", "node_modules", "dist", "release", "test", "package-lock.json", "README.md"]);

/** A new project from the brawler sample: all of it, or one character on flat ground. */
export async function createProject(name: string, template: string, parent = projectsHome): Promise<string> {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) throw new Error("use lower case letters, numbers and -, starting with a letter");
  if (!TEMPLATES.some((t) => t.id === template)) throw new Error(`there is no template "${template}"`);
  const target = join(parent, name);
  if (existsSync(target) && (await readdir(target)).length) throw new Error(`${target} already exists`);
  const source = join(root, "samples", "brawler");
  await mkdir(parent, { recursive: true });
  await cp(source, target, { recursive: true, filter: (from) => !SKIP.has(basename(from)) });

  const rewrite = async (file: string, change: (data: Record<string, unknown>) => void) => {
    const data = JSON.parse(await readFile(join(target, file), "utf8")) as Record<string, unknown>;
    change(data);
    await writeFile(join(target, file), JSON.stringify(data, null, 2) + "\n");
  };
  await rewrite("manifest.gse.json", (m) => Object.assign(m, { name, id: `cl.gse.${name.replaceAll("-", "")}`, title: name, engine: version }));
  await rewrite("package.json", (p) => Object.assign(p, { name, scripts: { serve: "vite", build: "vite build", typecheck: "tsc --noEmit", "serve:master": "gse-master", "serve:server": "node server/main.ts" } }));
  if (template === "starter") {
    await rewrite("levels/arena.level.json", (level) => {
      const width = level.width as number;
      const layers = level.layers as { name: string; rows: string[] }[];
      const empty = Array(width).fill(0).join(",");
      // Keep the ground, drop the platforms and the slime block.
      layers[1].rows = layers[1].rows.map(() => empty);
      level.objects = [];
    });
    await writeFile(join(target, "src", "main.ts"), (await readFile(join(target, "src", "main.ts"), "utf8")).replace("|| 2,", "|| 1,"));
  }
  await writeFile(join(target, ".gitignore"), "node_modules/\ndist/\nrelease/\n.gse/\n.env\n");
  await trust(target);
  return target;
}
