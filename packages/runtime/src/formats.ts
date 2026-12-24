/**
 * The files Studio edits and games load: sheets, levels, object types, fighters and
 * effects. All are JSON with "format": 1. Parsing treats them as untrusted.
 */
export type BoxTuple = [number, number, number, number];

export interface SheetFrame {
  /** Index into `images`. */
  i: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Boxes relative to the anchor, facing right. */
  hurt?: BoxTuple[];
  hit?: BoxTuple[];
}

export interface SheetClip {
  frames: number[];
  fps: number;
  mode: "loop" | "once" | "pingpong";
  /** Position in the clip to event name. */
  events?: Record<string, string>;
}

export interface Sheet {
  format: 1;
  images: string[];
  frames: SheetFrame[];
  clips: Record<string, SheetClip>;
  /** Point of a frame that sits at the object's feet, from 0 to 1. */
  anchor: [number, number];
}

export interface PlacedObject {
  id: string;
  type: string;
  x: number;
  y: number;
  props?: Record<string, unknown>;
  groups?: string[];
  /** Script file under code/, without extension, e.g. "objects/door-2". */
  code?: string;
  /** Handlers from code/shared by event: "doors.open". */
  events?: Record<string, { handler: string; params?: Record<string, unknown> }[]>;
}

export interface Layer {
  name: string;
  kind: "background" | "solid" | "oneway" | "decor";
  /** One line per row, comma separated. 0 is empty, otherwise a tileset frame plus one. */
  rows: string[];
}

export interface Level {
  format: 1;
  width: number;
  height: number;
  tileSize: number;
  color: string;
  backgrounds: { image: string; speed: number }[];
  tileset: string;
  layers: Layer[];
  objects: PlacedObject[];
  spawns: { x: number; y: number }[];
  blast?: { x: number; y: number; w: number; h: number };
  music?: string;
  code?: string;
}

export interface ObjectType {
  format: 1;
  sheet?: string;
  clip?: string;
  w: number;
  h: number;
  /** none: drawn only. sensor: reports touches. dynamic: falls and collides. */
  body: "none" | "sensor" | "dynamic";
  props: Record<string, unknown>;
  groups?: string[];
  code?: string;
  events?: PlacedObject["events"];
  /** File under fighters/, without extension. A fighter is controlled by a player. */
  fighter?: string;
  placeable?: boolean;
}

export interface Move {
  clip: string;
  startup: number;
  active: number;
  recovery: number;
  damage: number;
  knockback: { base: number; growth: number; angle: number };
  hitstop: number;
  /** Used when the current frame has no hit boxes. */
  box: BoxTuple;
  /** Speed given to the attacker when the move starts, forward and up. */
  lunge?: [number, number];
  sound?: string;
  effect?: string;
  /** Shared handlers that run on whatever this action hits. */
  onHit?: { handler: string; params?: Record<string, unknown> }[];
}

/** How an action throws a target that ends up at `percent` damage. Angles go up from forward. */
export function launch(move: Pick<Move, "knockback">, weight: number, percent: number) {
  const speed = (move.knockback.base + move.knockback.growth * percent) / weight;
  const angle = (move.knockback.angle * Math.PI) / 180;
  return { speed, vx: Math.cos(angle) * speed, vy: -Math.sin(angle) * speed, stun: Math.min(90, Math.round(speed / 12)) };
}

export const MOVES = ["jab", "side", "up", "down", "air"] as const;

export interface Fighter {
  format: 1;
  speed: number;
  jump: number;
  gravity: number;
  fall: number;
  weight: number;
  airJumps: number;
  dash: { speed: number; ticks: number };
  clips: Record<"idle" | "run" | "jump" | "fall" | "dash" | "hurt", string>;
  moves: Partial<Record<(typeof MOVES)[number], Move>>;
}

export interface Effects {
  format: 1;
  sounds: Record<string, { file: string; volume: number; vary: number }>;
  effects: Record<string, { count: number; color: string[]; speed: [number, number]; life: [number, number]; size: [number, number]; gravity: number }>;
}

export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormatError";
  }
}

const fail = (where: string, what: string): never => {
  throw new FormatError(`${where}: ${what}`);
};

type Json = Record<string, unknown>;
const object = (v: unknown, where: string): Json =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : fail(where, "must be an object");
const list = (v: unknown, where: string, max = 10_000): unknown[] =>
  Array.isArray(v) && v.length <= max ? v : fail(where, `must be a list of at most ${max}`);
const num = (v: unknown, where: string, min = -1e6, max = 1e6): number =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fail(where, `must be a number from ${min} to ${max}`);
const int = (v: unknown, where: string, min = 0, max = 1e6) => (Number.isInteger(v) ? num(v, where, min, max) : fail(where, "must be a whole number"));
const text = (v: unknown, where: string, max = 200): string =>
  typeof v === "string" && v.length <= max ? v : fail(where, "must be text");
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.\/-]*$/;
/** A path or name inside the game: no parent folders, no absolute paths. */
export const safePath = (v: unknown, where: string): string => {
  const value = text(v, where);
  return NAME.test(value) && !value.split("/").includes("..") ? value : fail(where, `not a valid name: ${value}`);
};
const key = (v: string, where: string) => (/^[A-Za-z0-9_ .-]+$/.test(v) && v !== "__proto__" ? v : fail(where, `bad name: ${v}`));
const entries = (v: unknown, where: string) => Object.entries(object(v ?? {}, where)).map(([k, value]) => [key(k, where), value] as const);
const rect = (v: unknown, where: string): BoxTuple => {
  const r = list(v, where, 4).map((n) => num(n, where));
  return r.length === 4 ? (r as BoxTuple) : fail(where, "a box is [x, y, width, height]");
};
const pair = (v: unknown, where: string): [number, number] => {
  const r = list(v, where, 2).map((n) => num(n, where));
  return r.length === 2 ? (r as [number, number]) : fail(where, "needs two numbers");
};

function header(v: unknown, where: string): Json {
  const data = object(v, where);
  return data.format === 1 ? data : fail(where, `unsupported format: ${String(data.format)}`);
}

export function parseSheet(v: unknown, where = "sheet"): Sheet {
  const d = header(v, where);
  const images = list(d.images, `${where}.images`, 500).map((p) => safePath(p, `${where}.images`));
  const frames = list(d.frames, `${where}.frames`, 4000).map((f, n) => {
    const at = `${where}.frames[${n}]`;
    const frame = object(f, at);
    const out: SheetFrame = {
      i: int(frame.i, `${at}.i`, 0, images.length - 1),
      x: int(frame.x, `${at}.x`), y: int(frame.y, `${at}.y`),
      w: int(frame.w, `${at}.w`, 1, 4096), h: int(frame.h, `${at}.h`, 1, 4096),
    };
    if (frame.hurt) out.hurt = list(frame.hurt, at, 16).map((b) => rect(b, at));
    if (frame.hit) out.hit = list(frame.hit, at, 16).map((b) => rect(b, at));
    return out;
  });
  const clips: Record<string, SheetClip> = {};
  for (const [name, value] of entries(d.clips, `${where}.clips`)) {
    const at = `${where}.clips.${name}`;
    const clip = object(value, at);
    const indices = list(clip.frames, at, 1000).map((i) => int(i, at, 0, frames.length - 1));
    if (indices.length === 0) fail(at, "a clip needs at least one frame");
    const mode = clip.mode ?? "loop";
    if (mode !== "loop" && mode !== "once" && mode !== "pingpong") fail(at, "mode is loop, once or pingpong");
    clips[name] = { frames: indices, fps: num(clip.fps ?? 10, `${at}.fps`, 0.1, 120), mode: mode as SheetClip["mode"] };
    if (clip.events) clips[name].events = Object.fromEntries(entries(clip.events, at).map(([k, e]) => [k, text(e, at)]));
  }
  return { format: 1, images, frames, clips, anchor: d.anchor ? pair(d.anchor, `${where}.anchor`) : [0.5, 1] };
}

function events(v: unknown, where: string): PlacedObject["events"] {
  if (v === undefined) return undefined;
  return Object.fromEntries(
    entries(v, where).map(([name, links]) => [
      name,
      list(links, `${where}.${name}`, 20).map((link) => {
        const l = object(link, where);
        const handler = text(l.handler, where);
        if (!/^[A-Za-z0-9_-]+\.[A-Za-z_$][\w$]*$/.test(handler)) fail(where, `not a handler name: ${handler}`);
        return { handler, ...(l.params !== undefined && { params: Object.fromEntries(entries(l.params, where)) }) };
      }),
    ]),
  );
}

export const MAX_CELLS = 250_000;

export function parseRows(rows: readonly string[], width: number, height: number, where: string): Uint16Array {
  if (rows.length !== height) fail(where, `expected ${height} rows`);
  const cells = new Uint16Array(width * height);
  rows.forEach((row, r) => {
    const values = text(row, where, width * 7).split(",");
    if (values.length !== width) fail(where, `row ${r} needs ${width} tiles`);
    values.forEach((value, c) => (cells[r * width + c] = int(Number(value), where, 0, 0xffff)));
  });
  return cells;
}

export function parseLevel(v: unknown, where = "level"): Level {
  const d = header(v, where);
  const width = int(d.width, `${where}.width`, 1, 2000);
  const height = int(d.height, `${where}.height`, 1, 2000);
  if (width * height > MAX_CELLS) fail(where, "the level is too large");
  const layers = list(d.layers, `${where}.layers`, 16).map((l, n) => {
    const at = `${where}.layers[${n}]`;
    const layer = object(l, at);
    const kind = layer.kind;
    if (kind !== "background" && kind !== "solid" && kind !== "oneway" && kind !== "decor") fail(at, "unknown layer kind");
    const rows = list(layer.rows, at, height) as string[];
    parseRows(rows, width, height, at);
    return { name: text(layer.name, at), kind: kind as Layer["kind"], rows };
  });
  const ids = new Set<string>();
  const objects = list(d.objects ?? [], `${where}.objects`, 2000).map((o, n) => {
    const at = `${where}.objects[${n}]`;
    const item = object(o, at);
    const id = key(text(item.id, at), at);
    if (ids.has(id)) fail(at, `two objects are called ${id}`);
    ids.add(id);
    const placed: PlacedObject = { id, type: safePath(item.type, at), x: num(item.x, at), y: num(item.y, at) };
    if (item.props) placed.props = Object.fromEntries(entries(item.props, at));
    if (item.groups) placed.groups = list(item.groups, at, 20).map((g) => key(text(g, at), at));
    if (item.code) placed.code = safePath(item.code, at);
    if (item.events) placed.events = events(item.events, at);
    return placed;
  });
  const color = text(d.color ?? "#171a2b", `${where}.color`, 9);
  const level: Level = {
    format: 1, width, height,
    tileSize: int(d.tileSize, `${where}.tileSize`, 4, 256),
    color: /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : fail(where, "color must look like #223344"),
    backgrounds: list(d.backgrounds ?? [], where, 8).map((b) => {
      const layer = object(b, where);
      return { image: safePath(layer.image, where), speed: num(layer.speed ?? 0, where, 0, 2) };
    }),
    tileset: safePath(d.tileset, `${where}.tileset`),
    layers, objects,
    spawns: list(d.spawns ?? [], where, 64).map((s) => ({ x: num(object(s, where).x, where), y: num(object(s, where).y, where) })),
  };
  if (d.blast) {
    const b = object(d.blast, `${where}.blast`);
    level.blast = { x: num(b.x, where), y: num(b.y, where), w: num(b.w, where, 1), h: num(b.h, where, 1) };
  }
  if (d.music) level.music = safePath(d.music, `${where}.music`);
  if (d.code) level.code = safePath(d.code, `${where}.code`);
  return level;
}

export function parseObjectType(v: unknown, where = "object"): ObjectType {
  const d = header(v, where);
  const body = d.body ?? "sensor";
  if (body !== "none" && body !== "sensor" && body !== "dynamic") fail(where, "body is none, sensor or dynamic");
  const type: ObjectType = {
    format: 1,
    w: num(d.w, `${where}.w`, 1, 4096), h: num(d.h, `${where}.h`, 1, 4096),
    body: body as ObjectType["body"],
    props: Object.fromEntries(entries(d.props, `${where}.props`)),
  };
  if (d.sheet) type.sheet = safePath(d.sheet, where);
  if (d.clip) type.clip = key(text(d.clip, where), where);
  if (d.groups) type.groups = list(d.groups, where, 20).map((g) => key(text(g, where), where));
  if (d.code) type.code = safePath(d.code, where);
  if (d.events) type.events = events(d.events, `${where}.events`);
  if (d.fighter) type.fighter = safePath(d.fighter, where);
  if (d.placeable) type.placeable = true;
  return type;
}

export function parseFighter(v: unknown, where = "fighter"): Fighter {
  const d = header(v, where);
  const dash = object(d.dash, `${where}.dash`);
  const clips = object(d.clips, `${where}.clips`);
  const moves: Fighter["moves"] = {};
  for (const [name, value] of entries(d.moves, `${where}.moves`)) {
    const at = `${where}.moves.${name}`;
    if (!(MOVES as readonly string[]).includes(name)) fail(at, `moves are ${MOVES.join(", ")}`);
    const m = object(value, at);
    const k = object(m.knockback, at);
    moves[name as (typeof MOVES)[number]] = {
      clip: key(text(m.clip, at), at),
      startup: int(m.startup, `${at}.startup`, 0, 600),
      active: int(m.active, `${at}.active`, 1, 600),
      recovery: int(m.recovery, `${at}.recovery`, 0, 600),
      damage: num(m.damage, `${at}.damage`, 0, 999),
      knockback: { base: num(k.base, at, 0, 5000), growth: num(k.growth, at, 0, 100), angle: num(k.angle, at, -360, 360) },
      hitstop: int(m.hitstop ?? 4, `${at}.hitstop`, 0, 60),
      box: rect(m.box, `${at}.box`),
      ...(m.lunge !== undefined && { lunge: pair(m.lunge, at) }),
      ...(m.sound !== undefined && { sound: text(m.sound, at) }),
      ...(m.effect !== undefined && { effect: text(m.effect, at) }),
      ...(m.onHit !== undefined && { onHit: events({ onHit: m.onHit }, `${at}.onHit`)!.onHit }),
    };
  }
  const clip = (name: string) => key(text(clips[name], `${where}.clips.${name}`), where);
  return {
    format: 1,
    speed: num(d.speed, `${where}.speed`, 0, 2000),
    jump: num(d.jump, `${where}.jump`, 0, 3000),
    gravity: num(d.gravity, `${where}.gravity`, 0, 10_000),
    fall: num(d.fall, `${where}.fall`, 1, 3000),
    weight: num(d.weight, `${where}.weight`, 0.1, 100),
    airJumps: int(d.airJumps, `${where}.airJumps`, 0, 10),
    dash: { speed: num(dash.speed, where, 0, 3000), ticks: int(dash.ticks, where, 0, 120) },
    clips: { idle: clip("idle"), run: clip("run"), jump: clip("jump"), fall: clip("fall"), dash: clip("dash"), hurt: clip("hurt") },
    moves,
  };
}

export function parseEffects(v: unknown, where = "effects"): Effects {
  const d = header(v, where);
  return {
    format: 1,
    sounds: Object.fromEntries(entries(d.sounds, `${where}.sounds`).map(([name, value]) => {
      const s = object(value, where);
      return [name, { file: safePath(s.file, where), volume: num(s.volume ?? 1, where, 0, 1), vary: num(s.vary ?? 0, where, 0, 1) }];
    })),
    effects: Object.fromEntries(entries(d.effects, `${where}.effects`).map(([name, value]) => {
      const e = object(value, where);
      return [name, {
        count: int(e.count ?? 10, where, 1, 500),
        color: list(e.color ?? ["#ffffff"], where, 16).map((c) => text(c, where, 9)),
        speed: pair(e.speed ?? [30, 120], where),
        life: pair(e.life ?? [0.2, 0.5], where),
        size: pair(e.size ?? [1, 3], where),
        gravity: num(e.gravity ?? 0, where, -5000, 5000),
      }];
    })),
  };
}

// ---- importers ----

export function gridSheet(image: string, width: number, height: number, w: number, h: number, margin = 0, spacing = 0): Sheet {
  if (![w, h].every((n) => Number.isInteger(n) && n > 0)) throw new FormatError("cell size must be above zero");
  const frames: SheetFrame[] = [];
  for (let y = margin; y + h <= height; y += h + spacing) {
    for (let x = margin; x + w <= width; x += w + spacing) frames.push({ i: 0, x, y, w, h });
  }
  return { format: 1, images: [image], frames, clips: {}, anchor: [0.5, 1] };
}

/** Clips from names: walk_a, walk_b or run1, run2 belong together. */
function clipsFromNames(names: string[]): Record<string, SheetClip> {
  const groups = new Map<string, { name: string; index: number }[]>();
  names.forEach((name, index) => {
    const base = name.replace(/\.[a-z]+$/i, "").replace(/([_-][a-z]|[_-]?\d+)$/i, "") || name;
    groups.set(base, [...(groups.get(base) ?? []), { name, index }]);
  });
  const clips: Record<string, SheetClip> = {};
  for (const [base, frames] of groups) {
    frames.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
    clips[base.replace(/[^A-Za-z0-9_ .-]/g, "_")] = { frames: frames.map((f) => f.index), fps: 10, mode: "loop" };
  }
  return clips;
}

/** The XML atlas used by Kenney and Starling: <SubTexture name x y width height/>. */
export function xmlSheet(xml: string, image: string): Sheet {
  if (xml.length > 2_000_000) throw new FormatError("the atlas file is too large");
  const frames: SheetFrame[] = [];
  const names: string[] = [];
  for (const [, attributes] of xml.matchAll(/<SubTexture\s([^>]*?)\/?>/g)) {
    const get = (name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
    const [x, y, w, h] = ["x", "y", "width", "height"].map((n) => Number(get(n)));
    if (![x, y, w, h].every(Number.isInteger) || w <= 0 || h <= 0) continue;
    names.push(get("name") ?? String(frames.length));
    frames.push({ i: 0, x, y, w, h });
  }
  if (frames.length === 0) throw new FormatError("no frames in the atlas");
  return { format: 1, images: [image], frames: frames.slice(0, 4000), clips: clipsFromNames(names.slice(0, 4000)), anchor: [0.5, 1] };
}

/** One image per frame. */
export function looseSheet(images: { path: string; width: number; height: number }[]): Sheet {
  const sorted = [...images].sort((a, b) => a.path.localeCompare(b.path, "en", { numeric: true }));
  return {
    format: 1,
    images: sorted.map((s) => s.path),
    frames: sorted.map((s, i) => ({ i, x: 0, y: 0, w: s.width, h: s.height })),
    clips: clipsFromNames(sorted.map((s) => s.path.split("/").at(-1)!)),
    anchor: [0.5, 1],
  };
}

/** Pretty JSON where lists and small objects stay on one line, so diffs read well. */
export function stringify(value: unknown, indent = ""): string {
  const flat = JSON.stringify(value);
  if (flat === undefined) return "null";
  if (typeof value !== "object" || value === null || (flat.length + indent.length <= 100 && !flat.includes('"rows"'))) return flat;
  const next = indent + "  ";
  const items = Array.isArray(value)
    ? value.map((item) => next + stringify(item, next))
    : Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => `${next}${JSON.stringify(k)}: ${stringify(v, next)}`);
  const [open, close] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  return `${open}\n${items.join(",\n")}\n${indent}${close}`;
}
