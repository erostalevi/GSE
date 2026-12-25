/**
 * The operations Studio performs on a game folder. No HTTP here. Only game data can be
 * changed: never package.json, build settings or source outside `code/`.
 */
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { compile, EVENTS, setTunable, type Emitted, type Problem, type ScriptMeta } from "@gse/compile";
import { buildKey } from "./pack.ts";
import { parseSong, type Song } from "@gse/runtime/song";
import { MAX_RASTER_SIZE, parseDrawing, type RasterArt } from "@gse/runtime/pixels";
import { parseEffects, parseInput, parseLevel, parseObjectType, parseSheet, stringify } from "@gse/runtime/formats";

export const MAX_BYTES = 8 * 1024 * 1024;

const DATA = [
  { folder: "levels", suffix: ".level.json", parse: parseLevel },
  { folder: "objects", suffix: ".object.json", parse: parseObjectType },
  { folder: "input", suffix: ".input.json", parse: parseInput },
  { folder: "sheets", suffix: ".sheet.json", parse: parseSheet },
  { folder: "fx", suffix: ".fx.json", parse: parseEffects },
  { folder: "fx", suffix: ".music.json", parse: parseSong },
  { folder: "art", suffix: ".art.json", parse: parseDrawing },
] as const;
/** Painted cels and atlas pages may be larger than other files. */
export const MAX_ART_BYTES = 32 * 1024 * 1024;
/** Ten minutes of 16 bit stereo. */
export const MAX_WAV_BYTES = 110 * 1024 * 1024;
const LARGE = /^(art\/[^/]+|assets\/atlases)\/[^/]+\.png$/i;
export const limitOf = (path: string) => (LARGE.test(path) ? MAX_ART_BYTES : MAX_BYTES);

/** Refuses a picture whose header promises more pixels than any screen should decode. */
function checkPicture(path: string, data: Buffer) {
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47) throw new StudioError(`${path} is not a PNG`);
  if (data.readUInt32BE(16) > MAX_RASTER_SIZE || data.readUInt32BE(20) > MAX_RASTER_SIZE) throw new StudioError(`${path} is larger than ${MAX_RASTER_SIZE} pixels`, 413);
}

const ASSET = /\.(png|jpg|jpeg|wav|ogg|mp3|xml|txt)$/i;
/** Names start with a letter or digit, so there are no hidden files or `..`. */
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;

/** By folder and ending, so one folder can hold more than one format. */
const formatOf = (path: string) => DATA.find((d) => path.startsWith(`${d.folder}/`) && path.endsWith(d.suffix))!;

export class StudioError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type FileKind = "data" | "code" | "asset";

export function kindOf(path: string): FileKind {
  const parts = path.split("/");
  if (path.length > 200 || parts.length < 2 || !parts.every((part) => SEGMENT.test(part))) {
    throw new StudioError(`not a file Studio can use: ${path}`, 403);
  }
  if (formatOf(path)) return "data";
  if (parts[0] === "code" && path.endsWith(".gse")) return "code";
  if (parts[0] === "assets" && ASSET.test(path)) return "asset";
  if (parts[0] === "art" && parts.length === 3 && path.endsWith(".png")) return "asset";
  throw new StudioError(`not a file Studio can use: ${path}`, 403);
}

/** The values each built in event hands to its function. */
const PARAMETERS: Partial<Record<(typeof EVENTS)[number], string>> = {
  onTouch: "other", onLeft: "other", onUse: "player", onClick: "player", onOverlap: "other, mine, theirs", onBump: "side",
  onAnimationEnd: "clip",
};

/** Which built in events an object can get. */
export function builtInEvents(type: { body: "none" | "sensor" | "dynamic"; sheet?: string }) {
  const never = new Set<string>([
    ...(type.body === "none" ? ["onTouch", "onLeft", "onUse", "onOutOfBounds"] : []),
    ...(type.body === "dynamic" ? [] : ["onLand", "onBump"]),
    ...(type.sheet ? [] : ["onAnimationEnd", "onOverlap"]),
  ]);
  return EVENTS.filter((name) => !never.has(name));
}

/** What an object's Events panel shows: the events it can receive and the ones it sends. */
export function eventsOf(type: Parameters<typeof builtInEvents>[0], scripts: ScriptMeta[], links: readonly string[] = [], frames: readonly string[] = []) {
  const listens = new Map<string, { name: string; label: string; custom: boolean; handled: boolean }>(
    builtInEvents(type).map((name) => [name, { name, label: name, custom: false, handled: false }]),
  );
  // Events its animation frames send.
  for (const name of frames) if (!listens.has(name)) listens.set(name, { name, label: name, custom: true, handled: false });
  for (const item of scripts.flatMap((s) => s.listens)) {
    const known = listens.get(item.name);
    if (known) known.handled = true;
    else if (item.custom) listens.set(item.name, { ...item, handled: true });
  }
  for (const name of links) {
    const known = listens.get(name);
    if (known) known.handled = true;
  }
  const emits = new Map<string, Emitted>();
  for (const item of scripts.flatMap((s) => s.emits)) {
    if (!emits.get(item.name)?.declared) emits.set(item.name, item);
  }
  return { listens: [...listens.values()], emits: [...emits.values()] };
}

/** Wraps every change to a project file. */
export type Around = (path: string, change: () => Promise<void>) => Promise<void>;

export async function openProject(root: string, around: Around = (_, change) => change()) {
  const base = await realpath(root);

  /** The full path, refusing anything that leaves the project through a link. */
  async function locate(path: string): Promise<string> {
    kindOf(path);
    return within(path);
  }

  async function within(path: string): Promise<string> {
    const full = join(base, ...path.split("/"));
    let existing = full;
    for (;;) {
      try {
        const real = await realpath(existing);
        if (real !== base && !real.startsWith(base + sep)) throw new StudioError(`${path} points outside the project`, 403);
        return full;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        existing = dirname(existing);
      }
    }
  }

  const digests = new Map<string, { stamp: string; digest: string }>();
  /** A file's hash, worked out again only when the file has changed. */
  async function digestOf(path: string): Promise<string> {
    const info = await stat(await locate(path), { bigint: true });
    const stamp = `${info.mtimeNs}:${info.size}:${info.ino}`;
    let found = digests.get(path);
    if (found?.stamp !== stamp) digests.set(path, (found = { stamp, digest: createHash("sha256").update(await read(path)).digest("hex") }));
    return found.digest;
  }

  async function read(path: string): Promise<Buffer> {
    const full = await locate(path);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) throw new StudioError(`there is no file ${path}`, 404);
    if (info.size > limitOf(path)) throw new StudioError(`${path} is too large`, 413);
    return readFile(full);
  }

  /** The bytes to store, or an error when the file may not hold this. */
  function check(path: string, content: Buffer | string): Buffer | string {
    let data = content;
    if (Buffer.byteLength(data) > limitOf(path)) throw new StudioError(`${path} is too large`, 413);
    if (LARGE.test(path)) checkPicture(path, Buffer.from(data));
    if (kindOf(path) === "data") {
      const format = formatOf(path);
      try {
        const value = JSON.parse(String(content)) as unknown;
        format.parse(value, path);
        data = stringify(value) + "\n";
      } catch (error) {
        throw new StudioError((error as Error).message);
      }
    }
    return data;
  }

  async function write(path: string, content: Buffer | string): Promise<void> {
    const full = await locate(path);
    const data = check(path, content);
    await around(path, () => store(full, data));
    if (path.endsWith(".art.json")) await revive(path);
  }

  async function store(full: string, data: Buffer | string): Promise<void> {
    await mkdir(dirname(full), { recursive: true });
    // Write beside and rename, so a crash cannot leave half a file. The name cannot be
    // guessed and must be new, so a link planted in a project is never written through.
    const temporary = `${full}.${randomUUID()}.saving`;
    try {
      await writeFile(temporary, data, { flag: "wx" });
      await rename(temporary, full);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function remove(path: string): Promise<void> {
    const full = await locate(path);
    await around(path, () => rm(full, { force: true }));
  }

  async function walk(folder: string, depth = 0): Promise<string[]> {
    const entries = await readdir(join(base, folder), { withFileTypes: true }).catch(() => []);
    const out: string[] = [];
    for (const entry of entries) {
      if (!SEGMENT.test(entry.name)) continue;
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory() && depth < 6) out.push(...(await walk(path, depth + 1)));
      else if (entry.isFile()) out.push(path);
    }
    return out;
  }

  async function files(): Promise<string[]> {
    const all = (await Promise.all([...new Set([...DATA.map((d) => d.folder), "code", "assets"])].map((f) => walk(f)))).flat();
    return all.filter((path) => {
      try {
        return !!kindOf(path);
      } catch {
        return false;
      }
    }).sort();
  }

  /** What scripts declare, and what is wrong anywhere in the project. */
  async function overview() {
    const list = await files();
    const scripts: Record<string, ReturnType<typeof compile>["meta"]> = {};
    const problems: Problem[] = [];
    const note = (file: string, message: string, severity: Problem["severity"] = "error") =>
      problems.push({ file, line: 1, column: 1, message, severity });
    const data = new Map<string, unknown>();
    for (const path of list) {
      try {
        const kind = kindOf(path);
        if (kind === "code") {
          const result = compile((await read(path)).toString("utf8"), path);
          scripts[path] = result.meta;
          problems.push(...result.problems);
        } else if (kind === "data") {
          const format = formatOf(path);
          data.set(path, format.parse(JSON.parse((await read(path)).toString("utf8")), path));
        }
      } catch (error) {
        note(path, (error as Error).message);
      }
    }
    // Links between files.
    for (const [path, value] of data) {
      const linked = value as { code?: string; events?: Record<string, { handler: string }[]>; objects?: typeof value[] };
      for (const item of [linked, ...((linked.objects ?? []) as (typeof linked)[])]) {
        if (item.code && !list.includes(`code/${item.code}.gse`)) note(path, `code/${item.code}.gse is missing`);
        for (const link of Object.values(item.events ?? {}).flat()) {
          const [file, name] = link.handler.split(".");
          if (!scripts[`code/shared/${file}.gse`]?.functions.some((f) => f.name === name)) note(path, `the handler "${link.handler}" does not exist`);
        }
      }
      if (path.startsWith("art/") && (value as RasterArt).kind === "raster") {
        for (const frame of Object.values((value as RasterArt).frames)) {
          for (const { image } of Object.values(frame.cels)) if (!list.includes(image)) note(path, `${image} is missing`);
        }
      }
      if (path.endsWith(".music.json")) {
        for (const { sample } of Object.values((value as Song).instruments)) if (sample && !list.includes(sample)) note(path, `the sample ${sample} is missing`);
      }
      if (path.startsWith("sheets/")) {
        const sheet = value as ReturnType<typeof parseSheet>;
        for (const image of sheet.images) if (!list.includes(image)) note(path, `${image} is missing`);
        if (sheet.atlas) {
          const inputs = sheet.atlas.inputs;
          const missing = inputs.filter((input) => !list.includes(input));
          for (const input of missing) note(path, `the atlas input ${input} is missing`);
          if (!missing.length && inputs.length) {
            const hash = createHash("sha256").update(buildKey(sheet.atlas, await Promise.all(inputs.map(digestOf)))).digest("hex");
            if (hash !== sheet.atlas.hash) note(path, "the atlas is out of date; open it in Sprites, Atlas, and rebuild", "warning");
          }
        }
      }
      if (path.startsWith("levels/")) {
        for (const object of (value as ReturnType<typeof parseLevel>).objects) {
          if (!list.includes(`objects/${object.type}.object.json`)) note(path, `${object.id}: there is no object type "${object.type}"`);
        }
      }
    }
    // Per object type, and per placed object that differs from its type.
    const events: Record<string, ReturnType<typeof eventsOf>> = {};
    const metaOf = (code?: string) => (code && scripts[`code/${code}.gse`] ? [scripts[`code/${code}.gse`]] : []);
    for (const [path, value] of data) {
      if (!path.startsWith("objects/")) continue;
      const type = value as ReturnType<typeof parseObjectType>;
      const name = path.slice("objects/".length, -".object.json".length);
      const sheet = data.get(`sheets/${type.sheet}.sheet.json`) as ReturnType<typeof parseSheet> | undefined;
      const frames = Object.values(sheet?.clips ?? {}).flatMap((c) => Object.values(c.events ?? {}));
      events[name] = eventsOf(type, metaOf(type.code), Object.keys(type.events ?? {}), frames);
      for (const [levelPath, level] of data) {
        if (!levelPath.startsWith("levels/")) continue;
        for (const object of (level as ReturnType<typeof parseLevel>).objects) {
          if (object.type !== name || (!object.code && !object.events)) continue;
          events[`${levelPath.slice("levels/".length, -".level.json".length)}/${object.id}`] = eventsOf(type,
            [...metaOf(type.code), ...metaOf(object.code)], Object.keys({ ...type.events, ...object.events }), frames);
        }
      }
    }
    return { files: list, scripts, problems, events };
  }

  /**
   * "Add object code": a script with a stub for every event, linked to one object of a
   * level or to every object of a type. An existing script is kept and linked again.
   */
  async function addObjectCode(target: { type: string } | { level: string; id: string }): Promise<string> {
    const byType = "type" in target;
    const name = byType ? target.type : target.id;
    if (!SEGMENT.test(name)) throw new StudioError("bad name");
    const holder = byType ? `objects/${target.type}.object.json` : `levels/${target.level}.level.json`;
    const data = JSON.parse((await read(holder)).toString("utf8")) as { code?: string; objects?: { id: string; type: string; code?: string }[] };
    const item = byType ? data : data.objects?.find((o) => o.id === target.id);
    if (!item) throw new StudioError(`there is no object ${name}`, 404);
    const code = item.code ?? `objects/${name.replaceAll(" ", "-")}`;
    const path = `code/${code}.gse`;
    if (!(await stat(await locate(path)).catch(() => null))) {
      const typeName = byType ? target.type : (item as { type: string }).type;
      const type = parseObjectType(JSON.parse((await read(`objects/${typeName}.object.json`)).toString("utf8")));
      const stubs = builtInEvents(type).map((e) => `function ${e}(${PARAMETERS[e] ?? ""}) {}`);
      await write(path, `// What ${name} does. Delete any event you do not need.\n\n${stubs.join("\n\n")}\n`);
    }
    item.code = code;
    await write(holder, JSON.stringify(data));
    return path;
  }

  async function tune(path: string, name: string, value: unknown): Promise<void> {
    if (kindOf(path) !== "code") throw new StudioError("only scripts have tunable values");
    const source = (await read(path)).toString("utf8");
    let next: string;
    try {
      next = setTunable(source, path, name, value);
    } catch (error) {
      throw new StudioError((error as Error).message);
    }
    await write(path, next);
  }

  /**
   * Puts an exported picture or sound in `exports/<name>/`, a folder games and history
   * never read. The path is built here from plain names, so a caller cannot choose it.
   */
  async function exportFile(kind: "sheet" | "song", name: string, file: string, data: Buffer): Promise<string> {
    const source = kind === "sheet" ? `sheets/${name}.sheet.json` : `fx/${name}.music.json`;
    if (!/^[A-Za-z0-9][A-Za-z0-9_ -]*$/.test(name) || !(await stat(join(base, source)).catch(() => null))) throw new StudioError(`there is no such ${kind}`, 404);
    const types = kind === "sheet" ? "png|json" : "mid|wav";
    if (!new RegExp(`^[A-Za-z0-9][A-Za-z0-9_-]*\\.(${types})$`).test(file)) throw new StudioError("not a name for an export");
    if (data.length > (file.endsWith(".wav") ? MAX_WAV_BYTES : MAX_ART_BYTES)) throw new StudioError(`${file} is too large`, 413);
    const path = `exports/${name}/${file}`;
    await store(await within(path), data);
    return path;
  }

  /** Where unused cels wait, outside the project's files and ignored by Git. */
  const trash = (path: string) => join(base, ".gse", "trash", ...path.split("/"));

  /**
   * Sets aside painted cels no frame uses any more. Every stroke writes a new file, so this
   * runs when a project is opened, when no undo can still want one. Nothing is destroyed:
   * writing a drawing that names one of them, as restoring an old version does, brings it back.
   */
  async function prune(): Promise<number> {
    let removed = 0;
    for (const path of await files()) {
      const name = /^art\/([^/]+)\/[^/]+\.png$/.exec(path)?.[1];
      if (name === undefined) continue;
      try {
        const art = parseDrawing(JSON.parse((await read(`art/${name}.art.json`)).toString("utf8")), `art/${name}.art.json`);
        if (art.kind !== "raster" || Object.values(art.frames).some((f) => Object.values(f.cels).some((c) => c.image === path))) continue;
      } catch {
        continue; // Without a readable drawing nothing can be called unused.
      }
      const full = await locate(path);
      await mkdir(dirname(trash(path)), { recursive: true });
      await rename(full, trash(path));
      removed++;
    }
    return removed;
  }

  /** Puts back the cels a drawing names that were set aside. */
  async function revive(path: string) {
    let art: ReturnType<typeof parseDrawing>;
    try {
      art = parseDrawing(JSON.parse((await read(path)).toString("utf8")), path);
    } catch {
      return;
    }
    if (art.kind !== "raster") return;
    for (const { image } of Object.values(art.frames).flatMap((f) => Object.values(f.cels))) {
      const full = await locate(image).catch(() => null);
      if (!full || (await stat(full).catch(() => null))) continue;
      await mkdir(dirname(full), { recursive: true });
      await rename(trash(image), full).catch(() => {});
    }
  }

  return { root: base, check, prune, read, write, remove, files, overview, addObjectCode, tune, exportFile };
}

export type Project = Awaited<ReturnType<typeof openProject>>;
