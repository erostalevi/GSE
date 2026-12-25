/**
 * The simulation of a level: objects, their scripts, physics and overlaps. What the
 * game is about (moving, scoring, winning) is written in its scripts. It runs in
 * fixed steps, keeps everything in one plain `state`, and never touches the DOM, so it can
 * be paused, rewound, replayed and tested.
 */
import type { MusicAt, MusicOptions, MusicState } from "./music.ts";
import type { Song } from "./song.ts";
import { SLOT_NAME } from "./progress.ts";
import { parseRows, type BoxTuple, type Level, type ObjectType, type PlacedObject, type Sheet } from "./formats.ts";
import { createTilemap, moveAndCollide, type TileKind } from "./tilemap.ts";

export const TICKS = 60;
const DT = 1 / TICKS;
const MAX_FALL = 600;

/** Every event the engine sends by itself. */
export const BUILT_IN = [
  "onLoad", "onStart", "onTick", "onDestroy", "onTouch", "onLeft", "onUse", "onClick", "onOverlap", "onLand", "onBump",
  "onAnimationEnd", "onOutOfBounds",
];
/** What one player is doing: action names that are held, and where they point. */
export type Buttons = Record<string, boolean | undefined>;
export interface PlayerInput {
  buttons: Buttons;
  /** `x`, `y` in the level; `screenX`, `screenY` in the view. */
  pointer?: { x: number; y: number; down: boolean; screenX?: number; screenY?: number };
}

/** Text, a box or a picture on screen, set by a script. */
export interface HudText {
  text: string;
  x?: number;
  y?: number;
  size?: number;
  color?: string;
  align?: "left" | "center" | "right";
  /** A filled rectangle: [x, y, width, height] in the view. */
  box?: BoxTuple;
  /** A frame of this sheet's clip, its top left corner at x, y. */
  sheet?: string;
  clip?: string;
  /** Wrap the text to this many view pixels. */
  width?: number;
  /** Higher draws later; otherwise in the order first set. */
  order?: number;
  /** Only on this player's screen, when each has their own (online). */
  player?: number;
}

/** What `packages/compile` produces for a `.gse` file. */
export interface ScriptModule {
  meta: {
    file: string;
    variables: { name: string; scope: string; group?: string; saved: boolean; local: boolean; watch?: string }[];
    functions: { name: string; every?: number; cooldown?: number; on: string[]; params: { name: string; default: unknown }[] }[];
    tunables: { name: string }[];
    emits?: { name: string; label: string; declared: boolean }[];
    listens?: { name: string; label: string; custom: boolean }[];
  };
  create?(gse: Record<string, unknown>): ScriptInstance;
  errors?: string[];
}

interface ScriptInstance {
  functions: Record<string, (...args: unknown[]) => unknown>;
  initial: Record<string, () => unknown>;
  enter(self: unknown, time: number, dt: number): void;
  get(): Record<string, unknown>;
  set(values: Record<string, unknown>): void;
  tune(name: string, value: unknown): void;
}

export interface WorldObject {
  id: string;
  type: string;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  body: ObjectType["body"];
  player: number | null;
  ground: boolean;
  visible: boolean;
  clip: string;
  clipSince: number;
  gravity: number;
  /** Falls through one way tiles while true. */
  drop: boolean;
  tint: string;
  alpha: number;
  order: number;
  props: Record<string, unknown>;
  groups: string[];
  scripts: string[];
  events: NonNullable<PlacedObject["events"]>;
  data: Record<string, Record<string, unknown>>;
  cooldowns: Record<string, number>;
  touching: string[];
  overlapping: string[];
  spawned: boolean;
  /** So each of these is sent once, when it starts. */
  bumping: boolean;
  outside: boolean;
  animationEnded: number;
  frameEvent?: { since: number; clip: string; step: number };
}

/** What scripts asked of the view. Empty leaves it following the players. */
export interface CameraState {
  /** The object to follow instead of the players. */
  follow?: string;
  /** A fixed point to look at. */
  at?: { x: number; y: number };
  zoom?: number;
  /** The view stays inside this part of the level. */
  area?: Box;
}

export interface WorldState {
  /** The level being played. */
  level: string;
  /** What scripts did to this level's tiles: hidden layers, and tiles by layer and cell. */
  tiles: { hidden: string[]; changed: Record<string, Record<number, number>> };
  camera: CameraState;
  /** Where the game resumes next launch, as a script last set it. */
  checkpoint: { level: string; spawn?: string } | null;
  /** Changes whenever the level or its tiles do. */
  tileStamp: string;
  tick: number;
  seed: number;
  nextId: number;
  freeze: number;
  paused: boolean;
  /** The player's own choices, from 0 to 1; stored per device, outside save slots. */
  volume: { music: number; effects: number };
  /** The song that should be playing; null leaves music to the level's sound file. */
  music: MusicState | null;
  /** Set by `level.end()`: the players may start again. */
  ended: boolean;
  hud: Record<string, HudText>;
  started: boolean;
  objects: WorldObject[];
  shared: Record<string, unknown>;
  timers: { at: number; object: string; script: string; fn: string }[];
  previous: Record<string, PlayerInput>;
}

/** Something to hear or see; rules never depend on these. */
export interface Output {
  /** "save" asks whoever runs the world to read or write storage. */
  kind: "sound" | "effect" | "shake" | "event" | "save";
  name: string;
  x: number;
  y: number;
  data?: unknown;
}

export interface WorldOptions {
  /** A game of one level. Or give `levels` and `start`. */
  level?: Level;
  levels?: Record<string, Level>;
  /** The level to begin in, by its name in `levels`. */
  start?: string;
  types: Record<string, ObjectType>;
  sheets?: Record<string, Sheet>;
  /** By file path without extension, e.g. "objects/crate" or "shared/doors". */
  scripts?: Record<string, ScriptModule>;
  /** How many players take part. */
  players?: number;
  seed?: number;
  saved?: Record<string, unknown>;
  /** From the save: in its level, players appear at its spawn. */
  checkpoint?: WorldState["checkpoint"];
  /** The save slot in use. */
  slot?: string;
  volume?: WorldState["volume"];
  /** Songs a script may play, by name. */
  songs?: Record<string, Song>;
  onError?: (message: string) => void;
}

const MAX_CHANGED = 5000;

const timing = (settings?: MusicOptions) => ({
  at: (["now", "beat", "bar", "loop"].includes(settings?.at as string) ? settings!.at : "bar") as MusicAt,
  fade: Number.isFinite(settings?.fade) ? Math.max(0, Math.min(10, settings!.fade!)) : 0.5,
});

const hashOf = (value: string) => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
};

const freshTiles = (level: Level): WorldState["tiles"] => ({ hidden: level.layers.filter((l) => l.hidden).map((l) => l.name), changed: {} });

/** The type of the hidden object that runs the level's script. */
export const LEVEL = "$level";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Objects as they are drawn: by `order`, and by age within one order. */
export const drawOrder = <T extends { order: number }>(objects: readonly T[]) => [...objects].sort((a, b) => a.order - b.order);

/** A box given relative to the feet, facing right. */
export const placeBox = (object: WorldObject, [x, y, w, h]: BoxTuple): Box => ({
  x: object.x + object.w / 2 + (object.facing > 0 ? x : -x - w),
  y: object.y + object.h + y,
  w,
  h,
});

/** Where in a clip's frame list playback is after some steps of its own frame rate. */
function clipPosition(clip: Sheet["clips"][string], step: number): number {
  const n = clip.frames.length;
  if (clip.mode === "once") return Math.min(step, n - 1);
  if (clip.mode === "pingpong" && n > 2) {
    const at = step % (n * 2 - 2);
    return at < n ? at : n * 2 - 2 - at;
  }
  return step % n;
}

const clipStep = (clip: Sheet["clips"][string], ticks: number) => Math.max(0, Math.floor((ticks / TICKS) * clip.fps));

/** Which frame of a clip shows after some ticks. */
export function clipFrame(sheet: Sheet, name: string, ticks: number): number {
  const clip = sheet.clips[name] ?? Object.values(sheet.clips)[0];
  return clip ? clip.frames[clipPosition(clip, clipStep(clip, ticks))] : 0;
}

export function createWorld(options: WorldOptions) {
  const { sheets = {}, scripts = {} } = options;
  const levels = options.levels ?? { [options.start ?? "main"]: options.level! };
  const first = options.start ?? Object.keys(levels)[0];
  if (!Object.hasOwn(levels, first) || !levels[first]) throw new Error(`there is no level called "${first}"`);
  let level = levels[first];
  // The level's own script runs on a hidden object.
  const types: Record<string, ObjectType> = { ...options.types, [LEVEL]: { format: 1, w: 1, h: 1, body: "none", props: {} } };
  const songs = options.songs ?? {};
  /** A level whose `music` is a song starts it, or lets it carry on; a sound file ends it. */
  const songFor = (file: string | undefined, previous: MusicState | null): MusicState | null => {
    const name = /^fx\/(.+)\.music\.json$/.exec(file ?? "")?.[1];
    if (!name || !Object.hasOwn(songs, name)) return null;
    return previous?.song === name ? previous : { song: name, section: null, intensity: null, jumps: 0, at: "bar", fade: 1 };
  };
  const report = options.onError ?? ((message: string) => console.error(message));
  const reported = new Set<string>();
  const complain = (message: string) => {
    if (reported.has(message)) return;
    reported.add(message);
    report(message);
  };

  let map = createTilemap(1, 1, 1);
  /** The stamp of what `map` was built from. */
  let built = "";
  /** The current level's tiles as its file has them, by layer. */
  let authored = new Map<string, Uint16Array>();
  let authoredFor: Level | null = null;
  function cellsOf(name: string): Uint16Array | undefined {
    if (authoredFor !== level) {
      authoredFor = level;
      authored = new Map(level.layers.map((l) => [l.name, parseRows(l.rows, level.width, level.height, l.name)]));
    }
    return authored.get(name);
  }
  /** A layer's tiles as they are now, or null while it is hidden. */
  function tilesOf(name: string): Uint16Array | null {
    const base = cellsOf(name);
    if (!base || state.tiles.hidden.includes(name)) return null;
    if (!Object.hasOwn(state.tiles.changed, name)) return base;
    const cells = base.slice();
    for (const [at, tile] of Object.entries(state.tiles.changed[name])) cells[Number(at)] = tile;
    return cells;
  }
  /** Set when tiles change, so the work is done once however many did. */
  let stale = false;
  /** Builds what collides, if the level or its tiles are not what was built last. */
  function sync() {
    if (stale) state.tileStamp = hashOf(JSON.stringify([state.level, state.tiles]));
    stale = false;
    if (state.tileStamp === built) return;
    built = state.tileStamp;
    map = createTilemap(level.width, level.height, level.tileSize);
    for (const layer of level.layers) {
      if (layer.kind !== "solid" && layer.kind !== "oneway") continue;
      tilesOf(layer.name)?.forEach((tile, i) => {
        if (tile) map.set(i % level.width, Math.floor(i / level.width), layer.kind === "solid" ? 1 : 2);
      });
    }
  }
  /** Asked for by a script; taken up at the end of the step, never in the middle of one. */
  let travel: { level: string; spawn?: string } | null = null;
  const kind = (tile: number): TileKind => (tile === 1 ? "solid" : tile === 2 ? "oneway" : "empty");

  let state: WorldState = {
    level: first, checkpoint: options.checkpoint ?? null, tiles: freshTiles(level), camera: {}, tileStamp: "", tick: 0, seed: (options.seed ?? 1) % 2147483647 || 1, nextId: 1, freeze: 0, paused: false, volume: { music: 1, effects: 1, ...options.volume }, music: songFor(level.music, null), ended: false, hud: {}, started: false,
    objects: [], shared: structuredClone(options.saved ?? {}), timers: [], previous: {},
  };
  stale = true;
  sync();
  let output: Output[] = [];
  let inputs: Record<number, PlayerInput> = {};
  let queue: (() => void)[] = [];
  const instances = new Map<string, ScriptInstance | null>();
  let locals = new Map<string, unknown>();
  const handles = new WeakMap<WorldObject, Handle>();
  let running: { object: WorldObject; script: string } | null = null;

  const find = (id: string) => state.objects.find((o) => o.id === id);

  const random = () => (state.seed = (state.seed * 48271) % 2147483647) / 2147483647;

  // ---- what scripts see ----

  type Handle = ReturnType<typeof makeHandle>;
  function makeHandle(object: WorldObject) {
    return {
      get id() { return object.id; },
      get type() { return object.type; },
      get x() { return object.x; }, set x(v: number) { object.x = v; },
      get y() { return object.y; }, set y(v: number) { object.y = v; },
      get vx() { return object.vx; }, set vx(v: number) { object.vx = v; },
      get vy() { return object.vy; }, set vy(v: number) { object.vy = v; },
      get w() { return object.w; },
      get h() { return object.h; },
      get facing() { return object.facing; }, set facing(v: number) { object.facing = v < 0 ? -1 : 1; },
      get ground() { return object.ground; },
      get visible() { return object.visible; }, set visible(v: boolean) { object.visible = v; },
      get player() { return object.player; },
      get props() { return object.props; },
      get gravity() { return object.gravity; }, set gravity(v: number) { object.gravity = v; },
      get drop() { return object.drop; }, set drop(v: boolean) { object.drop = !!v; },
      get tint() { return object.tint; }, set tint(v: string) { object.tint = String(v).slice(0, 30); },
      get alpha() { return object.alpha; }, set alpha(v: number) { if (Number.isFinite(v)) object.alpha = Math.max(0, Math.min(1, v)); },
      get order() { return object.order; }, set order(v: number) { if (Number.isFinite(v)) object.order = Math.max(-100, Math.min(100, v)); },
      /** Setting it starts that animation, unless it is already playing. */
      get clip() { return object.clip; }, set clip(v: string) { setClip(object, String(v)); },
      play(clip: string) { setClip(object, clip, true); },
      destroy() { queue.push(() => remove(object)); },
      /** Calls a function of another object's scripts, at the end of this step. */
      send(name: string, ...args: unknown[]) { queue.push(() => dispatch(object, name, args)); },
    };
  }
  const handle = (object: WorldObject) => {
    let found = handles.get(object);
    if (!found) handles.set(object, (found = makeHandle(object)));
    ids.set(found, object.id);
    return found;
  };

  // A script may keep an object in a variable. State is plain data, so it holds the id.
  const ids = new WeakMap<object, string>();
  const plainRecord = (v: object) => Object.getPrototypeOf(v) === Object.prototype;
  /** Returns the same value when there was nothing to replace, so shared values stay shared. */
  function swap(value: unknown, replace: (v: object) => { with: unknown } | null, depth = 0): unknown {
    if (typeof value !== "object" || value === null || depth > 6) return value;
    const found = replace(value);
    if (found) return found.with;
    if (!Array.isArray(value) && !plainRecord(value)) return value;
    let changed = false;
    const entries = Object.entries(value).map(([key, item]) => {
      const next = swap(item, replace, depth + 1);
      changed ||= next !== item;
      return [key, next] as const;
    });
    if (!changed) return value;
    return Array.isArray(value) ? entries.map(([, item]) => item) : Object.fromEntries(entries);
  }
  const pack = (value: unknown) => swap(value, (v) => (ids.has(v) ? { with: { $object: ids.get(v) } } : null));
  const unpack = (value: unknown) => swap(value, (v) => {
    if (!("$object" in v)) return null;
    const found = find(String(v.$object));
    return { with: found ? handle(found) : null };
  });

  const emit = (name: string, data?: unknown) => {
    const at = (data ?? running?.object) as { x?: number; y?: number } | undefined;
    output.push({ kind: "event", name, x: at?.x ?? 0, y: at?.y ?? 0, data });
    const source = running?.object;
    queue.push(() => {
      // Handlers linked to this one object in Studio; built in events are not sent this way.
      if (source && !BUILT_IN.includes(name)) runLinks(source, name);
      for (const object of [...state.objects]) {
        for (const script of object.scripts) {
          for (const info of scripts[script]?.meta.functions ?? []) {
            if (info.on.includes(name)) call(object, script, info.name, [data]);
          }
        }
      }
    });
  };
  const show = (kindOf: Output["kind"]) => (name: string, at?: { x?: number; y?: number }) => {
    const from = at ?? (running && { x: running.object.x + running.object.w / 2, y: running.object.y + running.object.h / 2 });
    output.push({ kind: kindOf, name: String(name), x: from?.x ?? 0, y: from?.y ?? 0 });
  };

  const cell = (column: number, row: number) =>
    Number.isInteger(column) && Number.isInteger(row) && column >= 0 && row >= 0 && column < level.width && row < level.height ? row * level.width + column : -1;

  const request = (name: "use" | "erase", slot: string) => {
    if (!SLOT_NAME.test(String(slot))) return complain(`not a save slot name: ${slot}`);
    output.push({ kind: "save", name, x: 0, y: 0, data: String(slot) });
  };

  const builtins = (script: string) => ({
    level: {
      get name() { return state.level; },
      get width() { return level.width * level.tileSize; },
      get height() { return level.height * level.tileSize; },
      /** The points where players appear. */
      get spawns() { return structuredClone(level.spawns); },
      /** Takes the players to another level, at a named spawn if one is given. */
      go: (name: string, spawn?: string) => {
        if (!Object.hasOwn(levels, name)) return void complain(`${script}: there is no level called "${name}"`);
        travel = { level: name, spawn };
      },
      get: (id: string) => {
        const found = find(id);
        return found ? handle(found) : null;
      },
      all: (type?: string) => state.objects.filter((o) => o.type !== LEVEL && (!type || o.type === type)).map(handle),
      /** The game resumes here: this level, at this spawn. */
      checkpoint: (spawn?: string) => {
        if (spawn !== undefined && !level.spawns.some((s) => s.name === spawn)) return void complain(`${script}: there is no spawn called "${spawn}"`);
        state.checkpoint = { level: state.level, ...(spawn !== undefined && { spawn }) };
        output.push({ kind: "save", name: "checkpoint", x: 0, y: 0 });
      },
      save: {
        get slot() { return options.slot ?? "main"; },
        /** Changes to another save and starts from it. */
        use: (slot: string) => request("use", slot),
        erase: (slot: string) => request("erase", slot),
      },
      /** Draws a layer and lets it collide, or neither. */
      showLayer: (name: string, shown = true) => {
        if (!cellsOf(String(name))) return void complain(`${script}: there is no layer called "${name}"`);
        const hidden = state.tiles.hidden.filter((n) => n !== name);
        if (!shown) hidden.push(String(name));
        state.tiles.hidden = hidden.sort();
        stale = true;
      },
      /** Changes one tile; 0 empties it. */
      setTile: (name: string, column: number, row: number, tile: number) => {
        const base = cellsOf(String(name));
        const at = cell(column, row);
        const most = sheets[level.tileset]?.frames.length ?? 0xffff;
        if (!base || at < 0 || name === "__proto__" || !Number.isInteger(tile) || tile < 0 || tile > most) {
          return void complain(`${script}: there is no such tile to set in "${name}"`);
        }
        const changed = Object.hasOwn(state.tiles.changed, name) ? state.tiles.changed[name] : {};
        if (tile === base[at]) delete changed[at];
        else {
          const total = () => Object.values(state.tiles.changed).reduce((n, c) => n + Object.keys(c).length, 0);
          if (!Object.hasOwn(changed, at) && total() >= MAX_CHANGED) return void complain(`${script}: too many changed tiles`);
          changed[at] = tile;
        }
        if (Object.keys(changed).length) state.tiles.changed[name] = changed;
        else delete state.tiles.changed[name];
        stale = true;
      },
      /** The tile there now, hidden layer or not; 0 when empty. */
      tileAt: (name: string, column: number, row: number) => {
        const base = cellsOf(String(name));
        const at = cell(column, row);
        if (!base || at < 0) return 0;
        const changed = Object.hasOwn(state.tiles.changed, name) ? state.tiles.changed[name] : undefined;
        return changed?.[at] ?? base[at];
      },
      /** Songs: `level.music.play("theme")`. They switch on the next bar unless told otherwise. */
      music: {
        play: (song: string, settings?: MusicOptions) => {
          if (!Object.hasOwn(songs, song)) return void complain(`${script}: there is no song called "${song}"`);
          if (state.music?.song !== song) state.music = { song, section: null, intensity: null, jumps: 0, ...timing(settings) };
        },
        intensity: (name: string, settings?: MusicOptions) => {
          const playing = state.music?.song;
          if (!playing || !songs[playing].intensity.some((i) => i.name === name || i.id === name)) return void complain(`${script}: there is no intensity called "${name}"`);
          state.music = { ...state.music!, intensity: name, ...timing(settings) };
        },
        section: (name: string, settings?: MusicOptions) => {
          const song = state.music?.song ? songs[state.music.song] : undefined;
          if (!song?.progression.some((id) => id === name || song.sections[id].name === name)) return void complain(`${script}: the song has no section "${name}"`);
          state.music = { ...state.music!, section: name, jumps: state.music!.jumps + 1, ...timing(settings) };
        },
        stop: (settings?: MusicOptions) => void (state.music = { song: null, section: null, intensity: null, jumps: 0, ...timing(settings) }),
      },
      /** The view: `level.camera.follow(self)`. It moves there smoothly, and a new level resets it. */
      camera: {
        /** Follows one object; nothing goes back to the players. */
        follow: (target?: Handle | null) => {
          const id = target ? ids.get(target) : undefined;
          if (target && !id) return void complain(`${script}: camera.follow() takes an object`);
          delete state.camera.at;
          if (id) state.camera.follow = id;
          else delete state.camera.follow;
        },
        /** Looks at a point and stays there. */
        lookAt: (x: number, y: number) => {
          if (!Number.isFinite(x) || !Number.isFinite(y)) return void complain(`${script}: camera.lookAt() takes x and y`);
          delete state.camera.follow;
          state.camera.at = { x, y };
        },
        /** A fixed zoom, 1 being one game pixel per view pixel; nothing goes back to automatic. */
        zoom: (value?: number | null) => {
          if (value === undefined || value === null) delete state.camera.zoom;
          else if (Number.isFinite(value)) state.camera.zoom = Math.max(0.1, Math.min(16, value));
          else complain(`${script}: camera.zoom() takes a number`);
        },
        /** Keeps the view inside part of the level, such as one room; nothing frees it. */
        area: (x?: number | null, y?: number, w?: number, h?: number) => {
          if (x === undefined || x === null) return void delete state.camera.area;
          if (![x, y, w, h].every(Number.isFinite) || !(w! > 0 && h! > 0)) return void complain(`${script}: camera.area() takes x, y, width and height`);
          state.camera.area = { x, y: y!, w: w!, h: h! };
        },
        reset: () => void (state.camera = {}),
      },
      /** Reads a volume, or sets it: `level.volume("music", 0.5)`. */
      volume: (group: "music" | "effects", value?: number) => {
        if (group !== "music" && group !== "effects") return void complain(`${script}: volume is "music" or "effects"`);
        if (value !== undefined && Number.isFinite(value)) state.volume[group] = Math.max(0, Math.min(1, value));
        return state.volume[group];
      },
      get paused() { return state.paused; },
      /** Stops everything but objects whose type has `whilePaused`. */
      pause: (on = true) => void (state.paused = !!on),
      /** Marks the game as over, so players may start again. */
      end: () => void (state.ended = true),
      spawn: (type: string, x: number, y: number) => {
        if (!types[type]) return void complain(`${script}: there is no object type called "${type}"`);
        if (state.objects.length >= 1000) return void complain(`${script}: too many objects`);
        const object = create({ id: `${type}-n${state.nextId++}`, type, x, y }, null);
        queue.push(() => start(object));
        return handle(object);
      },
    },
    emit,
    signal: (name: string) => ({ emit: (data?: unknown) => emit(name, data) }),
    random,
    ref: () => "",
    destroy: (target?: Handle) => (target ?? (running && handle(running.object)))?.destroy(),
    after: (seconds: number, fn: unknown) => {
      if (!running) return;
      const instance = instances.get(running.script);
      const name = Object.entries(instance?.functions ?? {}).find(([, f]) => f === fn)?.[0];
      if (!name) return complain(`${running.script}: after() needs a function declared in the same file`);
      if (state.timers.length >= 1000) return complain(`${running.script}: too many timers`);
      state.timers.push({ at: state.tick + Math.max(1, Math.round(seconds * TICKS)), object: running.object.id, script: running.script, fn: name });
    },
    cooldown: (name: string, seconds: number, run: (...args: unknown[]) => unknown) =>
      (...args: unknown[]) => {
        const object = running?.object;
        const at = `${script}.${name}`;
        if (!object || (object.cooldowns[at] ?? 0) > state.tick) return;
        object.cooldowns[at] = state.tick + Math.round(seconds * TICKS);
        return run(...args);
      },
    sound: show("sound"),
    effect: show("effect"),
    shake: (amount = 0.4) => void output.push({ kind: "shake", name: "", x: 0, y: 0, data: amount }),
    button: (name: string) => !!own()?.buttons[name],
    pressed: (name: string) => !!own()?.buttons[name] && !before()?.buttons[name],
    released: (name: string) => !own()?.buttons[name] && !!before()?.buttons[name],
    /** -1, 0 or 1 from two actions, e.g. axis("left", "right"). */
    axis: (negative: string, positive: string) => Number(!!own()?.buttons[positive]) - Number(!!own()?.buttons[negative]),
    /** `value` moved towards `target` by at most `step`. */
    approach: (value: number, target: number, step: number) => (value < target ? Math.min(value + step, target) : Math.max(value - step, target)),
    /** Where this object's player points (the first player's, for other objects). */
    pointer: {
      get x() { return own()?.pointer?.x ?? 0; },
      get y() { return own()?.pointer?.y ?? 0; },
      get down() { return !!own()?.pointer?.down; },
      get screenX() { return own()?.pointer?.screenX ?? 0; },
      get screenY() { return own()?.pointer?.screenY ?? 0; },
    },
    /**
     * Shows text on screen under a key; an empty value removes it. Give options alone for
     * a box or a picture: `hud("panel", { box: [8, 8, 100, 40] })`.
     */
    hud: (key: string, value?: unknown, options: Omit<HudText, "text"> = {}) => {
      const name = String(key).slice(0, 60);
      if (name === "__proto__") return;
      const alone = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Omit<HudText, "text">) : null;
      const given = alone ?? options;
      const text = alone || value === undefined || value === null ? "" : String(value).slice(0, 500);
      const box = Array.isArray(given.box) && given.box.length === 4 && given.box.every(Number.isFinite) ? (given.box.slice() as BoxTuple) : undefined;
      if (!text && !box && !given.sheet) return void delete state.hud[name];
      if (!Object.hasOwn(state.hud, name) && Object.keys(state.hud).length >= 100) return complain(`${script}: too much text on screen`);
      const { x, y, size, color, align, sheet, clip, width, order, player } = given;
      const more = Object.entries({ box, sheet, clip, width, order, player }).filter(([, v]) => v !== undefined);
      state.hud[name] = { text, x, y, size, color, align, ...Object.fromEntries(more) };
    },
    /** Holds the whole game still for a moment. */
    freeze: (seconds: number) => void (state.freeze = Math.max(state.freeze, Math.min(TICKS * 5, Math.round(seconds * TICKS)))),
  });

  /** The input of the running object's player; of the first player for any other object. */
  const own = () => inputs[running?.object.player ?? 0];
  const before = () => state.previous[running?.object.player ?? 0];

  function instanceOf(script: string): ScriptInstance | null {
    let found = instances.get(script);
    if (found !== undefined) return found;
    const module = scripts[script];
    found = null;
    if (!module) complain(`code/${script}.gse is missing`);
    else if (module.errors?.length || !module.create) (module.errors ?? []).forEach(complain);
    else {
      try {
        found = module.create(builtins(script));
      } catch (error) {
        complain(`code/${script}.gse: ${(error as Error).message}`);
      }
    }
    instances.set(script, found);
    return found;
  }

  /** Where a variable's value lives, by its scope. */
  function slot(object: WorldObject, script: string, v: ScriptModule["meta"]["variables"][number]): string | null {
    if (v.local || v.scope === "Object") return null;
    if (v.scope === "Type") return `type:${object.type}:${v.name}`;
    if (v.scope === "Group") return `group:${v.group}:${v.name}`;
    if (v.scope === "Player") return `player:${object.player ?? 0}:${v.name}`;
    return `${v.scope.toLowerCase()}:${v.name}`;
  }

  function call(object: WorldObject, script: string, name: string, args: unknown[] = []) {
    const instance = instanceOf(script);
    const fn = instance?.functions[name];
    if (!instance || !fn) return;
    const variables = scripts[script].meta.variables;
    const own = (object.data[script] ??= {});
    const values: Record<string, unknown> = {};
    const before = running;
    running = { object, script };
    try {
      instance.enter(handle(object), state.tick * DT, DT);
      for (const v of variables) {
        const shared = slot(object, script, v);
        const local = v.local ? `${object.id}:${script}:${v.name}` : null;
        if (local !== null) {
          if (!locals.has(local)) locals.set(local, instance.initial[v.name]());
          values[v.name] = unpack(locals.get(local));
        } else {
          const store = shared === null ? own : state.shared;
          const at = shared ?? v.name;
          if (!Object.hasOwn(store, at)) store[at] = instance.initial[v.name]();
          values[v.name] = unpack(store[at]);
        }
      }
      instance.set(values);
      try {
        fn(...args);
      } finally {
        const after = instance.get();
        for (const v of variables) {
          const shared = slot(object, script, v);
          const value = pack(after[v.name]);
          if (v.local) locals.set(`${object.id}:${script}:${v.name}`, value);
          else if (shared === null) own[v.name] = value;
          else state.shared[shared] = value;
        }
      }
    } catch (error) {
      complain(`code/${script}.gse ${name}(): ${(error as Error).message}`);
    } finally {
      running = before;
    }
  }

  /** Runs one event on an object: its scripts first, then the handlers linked in Studio. */
  function dispatch(object: WorldObject, event: string, args: unknown[] = []) {
    for (const script of object.scripts) call(object, script, event, args);
    runLinks(object, event);
  }

  function runLinks(object: WorldObject, event: string) {
    runList(object, object.events[event] ?? []);
  }

  function runList(object: WorldObject, links: NonNullable<PlacedObject["events"]>[string]) {
    for (const link of links) {
      const [file, name] = link.handler.split(".");
      const script = `shared/${file}`;
      const info = scripts[script]?.meta.functions.find((f) => f.name === name);
      if (!info) {
        complain(`${object.id}: the handler "${link.handler}" does not exist`);
        continue;
      }
      call(object, script, name, info.params.map((p) => link.params?.[p.name] ?? p.default));
    }
  }

  // ---- objects ----

  function create(placed: PlacedObject, player: number | null): WorldObject {
    const type = types[placed.type];
    const scriptList = [type.code, placed.code].filter((s): s is string => !!s);
    const object: WorldObject = {
      id: placed.id, type: placed.type, x: placed.x, y: placed.y, w: type.w, h: type.h, vx: 0, vy: 0, facing: 1,
      body: type.body, player, ground: false, visible: true,
      clip: type.clip ?? "idle", clipSince: state.tick, gravity: type.gravity ?? 1, drop: false, tint: "", alpha: type.alpha ?? 1, order: type.order ?? 0,
      props: structuredClone({ ...type.props, ...placed.props }),
      groups: [...(type.groups ?? []), ...(placed.groups ?? [])],
      scripts: [...new Set(scriptList)],
      events: structuredClone({ ...type.events, ...placed.events }),
      data: {}, cooldowns: {}, touching: [], overlapping: [], spawned: false, bumping: false, outside: false, animationEnded: -1,
    };
    state.objects.push(object);
    return object;
  }

  function start(object: WorldObject) {
    if (object.spawned) return;
    object.spawned = true;
    dispatch(object, "onLoad");
  }

  function remove(object: WorldObject) {
    const at = state.objects.indexOf(object);
    if (at < 0) return;
    state.objects.splice(at, 1);
    dispatch(object, "onDestroy");
    state.timers = state.timers.filter((t) => t.object !== object.id);
  }

  /** Sends an event once the current step's movement is done. */
  const later = (object: WorldObject, name: string, ...args: unknown[]) => void queue.push(() => dispatch(object, name, args));

  function setClip(object: WorldObject, clip: string, restart = false) {
    if (object.clip === clip && !restart) return;
    object.clip = clip;
    object.clipSince = state.tick;
  }

  const spawnPoint = (player: number, name?: string) => {
    const spot = (name ? level.spawns.find((s) => s.name === name) : undefined) ?? level.spawns[player % Math.max(1, level.spawns.length)];
    return spot ? { x: spot.x, y: spot.y } : { x: 32, y: 32 };
  };

  /** The level's script and every placed object that no player controls. */
  function populate() {
    if (level.code) create({ id: "level", type: LEVEL, x: 0, y: 0, code: level.code }, null);
    for (const placed of level.objects) {
      if (!types[placed.type]) complain(`${placed.id}: there is no object type called "${placed.type}"`);
      else if (!types[placed.type].player) {
        // A player carried in from another level may already have this id.
        const taken = state.objects.some((o) => o.id === placed.id);
        create(taken ? { ...placed, id: `${placed.id}-n${state.nextId++}` } : placed, null);
      }
    }
  }

  populate();
  // Player objects placed in the level are the players, in order; extra ones use spawn points.
  const placedPlayers = level.objects.filter((o) => types[o.type]?.player);
  const anyPlayerType = Object.values(levels).flatMap((l) => l.objects).find((o) => types[o.type]?.player)?.type
    ?? Object.keys(types).find((name) => types[name].player);
  const playerType = placedPlayers[0]?.type ?? anyPlayerType;
  for (let player = 0; player < (options.players ?? Math.max(placedPlayers.length, 1)) && playerType; player++) {
    const spot = options.checkpoint?.level === first && options.checkpoint.spawn ? spawnPoint(player, options.checkpoint.spawn) : null;
    create({ ...(placedPlayers[player] ?? { id: `player-${player + 1}`, type: playerType, ...spawnPoint(player) }), ...spot }, player);
  }

  /** Moves to another level: players come along, what belonged to the old one is left. */
  function arrive(to: { level: string; spawn?: string }) {
    const players = state.objects.filter((o) => o.player !== null);
    level = levels[to.level];
    state.level = to.level;
    state.tiles = freshTiles(level);
    state.camera = {};
    state.music = songFor(level.music, state.music);
    stale = true;
    state.objects = players;
    state.timers = [];
    state.hud = {};
    state.freeze = 0;
    state.paused = false;
    for (const at of Object.keys(state.shared)) if (at.startsWith("scene:")) delete state.shared[at];
    for (const at of [...locals.keys()]) if (!players.some((p) => at.startsWith(`${p.id}:`))) locals.delete(at);
    for (const object of players) {
      Object.assign(object, spawnPoint(object.player!, to.spawn), { vx: 0, vy: 0, ground: false, bumping: false, outside: false, touching: [], overlapping: [] });
    }
    populate();
    // Loaded now, so the first picture of the level is already as its scripts set it up.
    const added = state.objects.filter((o) => !o.spawned);
    for (const object of added) start(object);
    drain();
    for (const object of added) if (state.objects.includes(object)) dispatch(object, "onStart");
    drain();
    sync();
  }

  /** The body of an object, and the named boxes of the frame it shows. */
  function boxesOf(object: WorldObject) {
    const sheet = sheets[types[object.type].sheet ?? ""];
    const frame = sheet?.frames[clipFrame(sheet, object.clip, state.tick - object.clipSince)];
    return {
      body: { x: object.x, y: object.y, w: object.w, h: object.h } as Box,
      tagged: (frame?.boxes ?? []).map(({ tag, box }) => ({ tag, ...placeBox(object, box) })),
    };
  }

  function physics(object: WorldObject) {
    if (object.body === "dynamic") {
      const pull = level.gravity * object.gravity;
      if (pull) object.vy = Math.min(MAX_FALL, object.vy + pull * DT);
      const hit = moveAndCollide(map, object, object.vx * DT, object.vy * DT, kind, object.drop);
      const wall = hit.left || hit.right;
      if (wall && !object.bumping) later(object, "onBump", hit.left ? "left" : "right");
      object.bumping = wall;
      if (hit.bottom && !object.ground) later(object, "onLand");
      if (hit.left || hit.right) object.vx = 0;
      if (hit.top || hit.bottom) object.vy = 0;
      object.ground = hit.bottom;
    } else {
      object.x += object.vx * DT;
      object.y += object.vy * DT;
    }
    if (object.body !== "none") {
      const outside = !overlaps(object, { x: 0, y: 0, w: level.width * level.tileSize, h: level.height * level.tileSize });
      if (outside && !object.outside) later(object, "onOutOfBounds");
      object.outside = outside;
    }
  }

  const listens = (object: WorldObject, ...events: string[]) => object.scripts.length > 0 || events.some((e) => object.events[e]);

  function touches() {
    const active = state.objects.filter((o) => o.body !== "none");
    for (const object of active) {
      if (!takes(object) || !listens(object, "onTouch", "onLeft")) continue;
      const now = active.filter((other) => other !== object && overlaps(object, other)).map((o) => o.id);
      const before = object.touching;
      object.touching = now;
      for (const id of now) if (!before.includes(id)) dispatch(object, "onTouch", [handle(find(id)!)]);
      for (const id of before) {
        const other = find(id);
        if (!now.includes(id) && other) dispatch(object, "onLeft", [handle(other)]);
      }
    }
  }

  /** Named boxes meeting: `onOverlap(other, mine, theirs)`, once each time they begin to. */
  function tagged() {
    const boxed = state.objects.map((object) => ({ object, boxes: boxesOf(object).tagged })).filter((o) => o.boxes.length);
    for (const { object, boxes } of boxed) {
      if (!takes(object) || !listens(object, "onOverlap")) continue;
      const now = new Map<string, [WorldObject, string, string]>();
      for (const other of boxed) {
        if (other.object === object) continue;
        for (const mine of boxes) {
          for (const theirs of other.boxes) {
            if (overlaps(mine, theirs)) now.set(JSON.stringify([other.object.id, mine.tag, theirs.tag]), [other.object, mine.tag, theirs.tag]);
          }
        }
      }
      const earlier = object.overlapping;
      object.overlapping = [...now.keys()];
      for (const [key, [other, mine, theirs]] of now) if (!earlier.includes(key)) dispatch(object, "onOverlap", [handle(other), mine, theirs]);
    }
    for (const object of state.objects) if (!boxed.some((o) => o.object === object)) object.overlapping = [];
  }

  /** A player pressing "use" while on an object, or pointing at one and pressing. */
  function uses() {
    for (const [player, input] of Object.entries(inputs)) {
      const earlier = state.previous[player];
      if (input.pointer?.down && !earlier?.pointer?.down) {
        const { x, y } = input.pointer;
        // The one drawn last is on top.
        const top = drawOrder(state.objects).reverse().find((o) => o.visible && o.type !== LEVEL && takes(o) && overlaps(o, { x, y, w: 1, h: 1 }));
        if (top) dispatch(top, "onClick", [Number(player)]);
      }
    }
    for (const user of state.objects) {
      if (user.player === null || !takes(user) || !inputs[user.player]?.buttons.use || state.previous[user.player]?.buttons.use) continue;
      for (const object of state.objects) {
        if (object !== user && takes(object) && object.body !== "none" && overlaps(object, user)) dispatch(object, "onUse", [handle(user)]);
      }
    }
  }

  /** A clip that plays once has reached its last frame. */
  function animationEnds() {
    for (const object of state.objects) {
      const clip = sheets[types[object.type].sheet ?? ""]?.clips[object.clip];
      if (!takes(object) || clip?.mode !== "once" || object.animationEnded === object.clipSince) continue;
      if (state.tick - object.clipSince < Math.ceil((clip.frames.length / clip.fps) * TICKS)) continue;
      object.animationEnded = object.clipSince;
      later(object, "onAnimationEnd", object.clip);
    }
  }

  /** Sends the events attached to animation frames, to the one object showing them. */
  function frameEvents() {
    for (const object of state.objects) {
      const clip = sheets[types[object.type].sheet ?? ""]?.clips[object.clip];
      if (!clip?.events || !takes(object)) continue;
      const step = clipStep(clip, state.tick - object.clipSince);
      const done = object.frameEvent?.since === object.clipSince && object.frameEvent.clip === object.clip ? object.frameEvent.step : -1;
      // Each frame once, even when the game froze for a while.
      for (let at = Math.max(done + 1, step - clip.frames.length + 1); at <= step; at++) {
        if (clip.mode === "once" && at >= clip.frames.length) break;
        const name = clip.events[clipPosition(clip, at)];
        if (name) queue.push(() => notify(object, name));
      }
      object.frameEvent = { since: object.clipSince, clip: object.clip, step };
    }
  }

  /** A custom event for one object only: its `@on` functions and linked handlers. */
  function notify(object: WorldObject, event: string) {
    for (const script of object.scripts) {
      for (const info of scripts[script]?.meta.functions ?? []) {
        if (info.on.includes(event)) call(object, script, info.name);
      }
    }
    if (!BUILT_IN.includes(event)) runLinks(object, event);
  }

  /** Whether an object is taking part in this step. */
  let takes: (object: WorldObject) => boolean = () => true;

  /** Moves a paused object's clocks along, so they carry on where they were. */
  function hold() {
    for (const object of state.objects) {
      if (takes(object)) continue;
      if (object.animationEnded === object.clipSince) object.animationEnded++;
      if (object.frameEvent?.since === object.clipSince) object.frameEvent.since++;
      object.clipSince++;
      for (const at of Object.keys(object.cooldowns)) object.cooldowns[at]++;
    }
    for (const timer of state.timers) {
      const object = find(timer.object);
      if (object && !takes(object)) timer.at++;
    }
  }

  function drain() {
    // Bounded, so two objects that keep sending to each other cannot hang the game.
    for (let n = 0; queue.length && n < 1000; n++) queue.shift()!();
    queue = [];
  }

  function step(players: Record<number, PlayerInput> = {}): Output[] {
    inputs = players;
    output = [];
    if (state.freeze > 0) {
      state.freeze--;
      state.tick++;
      return output;
    }
    for (const object of [...state.objects]) start(object);
    drain();
    if (!state.started) {
      state.started = true;
      for (const object of [...state.objects]) dispatch(object, "onStart");
      drain();
    }

    // Decided once, so a pause or its end takes hold on the next step for everyone alike.
    const paused = state.paused;
    takes = (object: WorldObject) => !paused || !!types[object.type].whilePaused;
    if (paused) hold();

    for (const object of [...state.objects]) {
      if (object.player === null || !takes(object)) continue;
      for (const script of object.scripts) {
        for (const info of scripts[script]?.meta.functions ?? []) {
          for (const name of info.on) {
            const button = name.startsWith("button:") ? name.slice(7) : null;
            if (button && inputs[object.player]?.buttons[button] && !state.previous[object.player]?.buttons[button]) call(object, script, info.name);
          }
        }
      }
    }
    const due = state.timers.filter((t) => t.at <= state.tick);
    state.timers = state.timers.filter((t) => t.at > state.tick);
    for (const timer of due) {
      const object = find(timer.object);
      if (object) call(object, timer.script, timer.fn);
    }
    for (const object of [...state.objects]) {
      if (!takes(object)) continue;
      for (const script of object.scripts) {
        for (const info of scripts[script]?.meta.functions ?? []) {
          if (info.every && state.tick % Math.max(1, Math.round(info.every * TICKS)) === 0) call(object, script, info.name);
        }
      }
      dispatch(object, "onTick");
    }
    sync();
    for (const object of [...state.objects]) if (takes(object)) physics(object);
    touches();
    tagged();
    uses();
    animationEnds();
    frameEvents();
    drain();
    if (travel) {
      const to = travel;
      travel = null;
      arrive(to);
    }
    sync();
    state.previous = structuredClone(players);
    state.tick++;
    return output;
  }

  return {
    /** The level being played. */
    get level() {
      return level;
    },
    step,
    boxes: boxesOf,
    /** A layer's tiles as they are now, or null while hidden. For drawing. */
    tiles: tilesOf,
    get state() {
      return state;
    },
    /** A copy that can be put back with `restore`. */
    snapshot: () => structuredClone(state),
    /** `local` holds the `@local` values that go with this state, when one world serves several. */
    restore(saved: WorldState, local?: Map<string, unknown>) {
      if (local) locals = local;
      state = structuredClone(saved);
      queue = [];
      travel = null;
      level = levels[Object.hasOwn(levels, state.level) ? state.level : first];
      stale = false;
      sync();
    },
    /** Changes a `@tunable` value while running. */
    tune(script: string, name: string, value: unknown) {
      const instance = instanceOf(script);
      if (!instance || !scripts[script].meta.tunables.some((t) => t.name === name)) return;
      instance.tune(name, value);
      if (scripts[script].meta.variables.some((v) => v.name === name)) {
        instance.initial[name] = () => value;
        for (const object of state.objects) if (object.data[script]) object.data[script][name] = value;
        for (const at of Object.keys(state.shared)) if (at.endsWith(`:${name}`)) state.shared[at] = value;
      }
    },
    /** Values marked `@watch`, for the debug view. */
    watched() {
      const rows: { object: string; label: string; value: unknown }[] = [];
      for (const object of state.objects) {
        for (const script of object.scripts) {
          for (const v of scripts[script]?.meta.variables ?? []) {
            if (!v.watch) continue;
            const at = slot(object, script, v);
            // Before the script first runs there is nothing stored, so show what it starts as.
            const store = at === null ? object.data[script] : state.shared;
            const key = at === null ? v.name : at;
            const value = store && Object.hasOwn(store, key) ? store[key] : instanceOf(script)?.initial[v.name]?.();
            rows.push({ object: object.id, label: v.watch, value });
          }
        }
      }
      return rows;
    },
    /** Values marked `@saved`, to keep between launches. */
    saved() {
      const keep: Record<string, unknown> = {};
      for (const module of Object.values(scripts)) {
        for (const v of module.meta.variables) {
          if (!v.saved) continue;
          for (const [at, value] of Object.entries(state.shared)) {
            if (at.startsWith(`${v.scope.toLowerCase()}:`) && at.endsWith(`:${v.name}`)) keep[at] = value;
          }
        }
      }
      return keep;
    },
  };
}

export type World = ReturnType<typeof createWorld>;
