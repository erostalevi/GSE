/**
 * The simulation of a level: objects, their scripts, physics and fighting. It runs in
 * fixed steps, keeps everything in one plain `state`, and never touches the DOM, so it can
 * be paused, rewound, replayed and tested.
 */
import {
  MOVES, parseRows, type Fighter, type Level, type Move, type ObjectType, type PlacedObject, type BoxTuple, type Sheet, launch } from "./formats.ts";
import { createTilemap, moveAndCollide, type TileKind } from "./tilemap.ts";

export const TICKS = 60;
const DT = 1 / TICKS;
const GRAVITY = 900;

/** Every event the engine sends by itself. */
export const BUILT_IN = [
  "onLoad", "onStart", "onTick", "onDestroy", "onTouch", "onLeft", "onUse", "onHit", "onLand", "onBump",
  "onJump", "onAttack", "onStrike", "onKnockout", "onWin", "onAnimationEnd", "onOutOfBounds",
];
export const BUTTONS = ["left", "right", "up", "down", "jump", "attack", "dash", "use"] as const;
export type Buttons = Partial<Record<(typeof BUTTONS)[number], boolean>>;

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

export interface FighterState {
  percent: number;
  stocks: number;
  airJumps: number;
  airDash: boolean;
  move: string | null;
  moveTicks: number;
  dashTicks: number;
  stun: number;
  safe: number;
  hitList: string[];
  out: boolean;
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
  props: Record<string, unknown>;
  groups: string[];
  scripts: string[];
  events: NonNullable<PlacedObject["events"]>;
  data: Record<string, Record<string, unknown>>;
  cooldowns: Record<string, number>;
  touching: string[];
  spawned: boolean;
  /** So each of these is sent once, when it starts. */
  bumping: boolean;
  outside: boolean;
  animationEnded: number;
  frameEvent?: { since: number; clip: string; step: number };
  fighter: FighterState | null;
}

export interface WorldState {
  tick: number;
  seed: number;
  nextId: number;
  freeze: number;
  winner: number | null;
  started: boolean;
  objects: WorldObject[];
  shared: Record<string, unknown>;
  timers: { at: number; object: string; script: string; fn: string }[];
  previous: Record<string, Buttons>;
}

/** Something to hear or see; rules never depend on these. */
export interface Output {
  kind: "sound" | "effect" | "shake" | "event";
  name: string;
  x: number;
  y: number;
  data?: unknown;
}

export interface WorldOptions {
  level: Level;
  types: Record<string, ObjectType>;
  fighters?: Record<string, Fighter>;
  sheets?: Record<string, Sheet>;
  /** By file path without extension, e.g. "objects/crate" or "shared/doors". */
  scripts?: Record<string, ScriptModule>;
  /** How many fighters take part. */
  players?: number;
  seed?: number;
  saved?: Record<string, unknown>;
  stocks?: number;
  onError?: (message: string) => void;
}

/** The type of the hidden object that runs the level's script. */
export const LEVEL = "$level";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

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
  const { level, fighters = {}, sheets = {}, scripts = {} } = options;
  // The level's own script runs on a hidden object.
  const types: Record<string, ObjectType> = { ...options.types, [LEVEL]: { format: 1, w: 1, h: 1, body: "none", props: {} } };
  const report = options.onError ?? ((message: string) => console.error(message));
  const reported = new Set<string>();
  const complain = (message: string) => {
    if (reported.has(message)) return;
    reported.add(message);
    report(message);
  };

  const map = createTilemap(level.width, level.height, level.tileSize);
  for (const layer of level.layers) {
    if (layer.kind !== "solid" && layer.kind !== "oneway") continue;
    const cells = parseRows(layer.rows, level.width, level.height, layer.name);
    cells.forEach((tile, i) => {
      if (tile) map.set(i % level.width, Math.floor(i / level.width), layer.kind === "solid" ? 1 : 2);
    });
  }
  const kind = (tile: number): TileKind => (tile === 1 ? "solid" : tile === 2 ? "oneway" : "empty");

  let state: WorldState = {
    tick: 0, seed: (options.seed ?? 1) % 2147483647 || 1, nextId: 1, freeze: 0, winner: null, started: false,
    objects: [], shared: structuredClone(options.saved ?? {}), timers: [], previous: {},
  };
  let output: Output[] = [];
  let inputs: Record<number, Buttons> = {};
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
      get percent() { return object.fighter?.percent ?? 0; },
      set percent(v: number) { if (object.fighter) object.fighter.percent = Math.max(0, v); },
      get stocks() { return object.fighter?.stocks ?? 0; },
      set stocks(v: number) { if (object.fighter) object.fighter.stocks = Math.max(0, Math.floor(v)); },
      play(clip: string) { setClip(object, clip, true); },
      destroy() { queue.push(() => remove(object)); },
      /** Calls a function of another object's scripts, at the end of this step. */
      send(name: string, ...args: unknown[]) { queue.push(() => dispatch(object, name, args)); },
      /** Hurts and pushes a fighter; other objects get the "hit" event. */
      damage(amount: number, pushX = 0, pushY = 0) {
        queue.push(() => hurt(object, amount, pushX, pushY, Math.min(40, Math.round(Math.hypot(pushX, pushY) / 15)), null));
      },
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

  const builtins = (script: string) => ({
    level: {
      width: level.width * level.tileSize,
      height: level.height * level.tileSize,
      get: (id: string) => {
        const found = find(id);
        return found ? handle(found) : null;
      },
      all: (type?: string) => state.objects.filter((o) => o.type !== LEVEL && (!type || o.type === type)).map(handle),
      /** Ends the game with this player as the winner. */
      win: (player: number) => win(player),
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
    button: (name: string) => {
      const player = running?.object.player;
      return player !== null && player !== undefined && !!inputs[player]?.[name as "jump"];
    },
  });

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
    const fighter = type.fighter && player !== null ? fighters[type.fighter] : undefined;
    const scriptList = [type.code, placed.code].filter((s): s is string => !!s);
    const object: WorldObject = {
      id: placed.id, type: placed.type, x: placed.x, y: placed.y, w: type.w, h: type.h, vx: 0, vy: 0, facing: 1,
      body: fighter ? "dynamic" : type.body, player, ground: false, visible: true,
      clip: type.clip ?? fighter?.clips.idle ?? "", clipSince: state.tick,
      props: structuredClone({ ...type.props, ...placed.props }),
      groups: [...(type.groups ?? []), ...(placed.groups ?? [])],
      scripts: [...new Set(scriptList)],
      events: structuredClone({ ...type.events, ...placed.events }),
      data: {}, cooldowns: {}, touching: [], spawned: false, bumping: false, outside: false, animationEnded: -1,
      fighter: fighter ? {
        percent: 0, stocks: options.stocks ?? 3, airJumps: fighter.airJumps, airDash: true, move: null,
        moveTicks: 0, dashTicks: 0, stun: 0, safe: 0, hitList: [], out: false,
      } : null,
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

  function win(player: number) {
    if (state.winner !== null) return;
    state.winner = player;
    for (const object of state.objects) later(object, "onWin", player);
  }

  function setClip(object: WorldObject, clip: string, restart = false) {
    if (object.clip === clip && !restart) return;
    object.clip = clip;
    object.clipSince = state.tick;
  }

  const spawnPoint = (player: number) => level.spawns[player % Math.max(1, level.spawns.length)] ?? { x: 32, y: 32 };

  if (level.code) create({ id: "level", type: LEVEL, x: 0, y: 0, code: level.code }, null);

  for (const placed of level.objects) {
    if (!types[placed.type]) complain(`${placed.id}: there is no object type called "${placed.type}"`);
    else if (!types[placed.type].fighter) create(placed, null);
  }
  // Fighters placed in the level are the players, in order; extra ones use spawn points.
  const placedFighters = level.objects.filter((o) => types[o.type]?.fighter);
  const fighterType = placedFighters[0]?.type ?? Object.keys(types).find((name) => types[name].fighter);
  for (let player = 0; player < (options.players ?? Math.max(placedFighters.length, 1)) && fighterType; player++) {
    const placed = placedFighters[player] ?? { id: `player-${player + 1}`, type: fighterType, ...spawnPoint(player) };
    const object = create(placed, player);
    object.facing = object.x > (level.width * level.tileSize) / 2 ? -1 : 1;
  }

  // ---- fighting ----

  function frameBoxes(object: WorldObject, which: "hurt" | "hit"): Box[] | null {
    const sheet = sheets[types[object.type].sheet ?? ""];
    if (!sheet) return null;
    const frame = sheet.frames[clipFrame(sheet, object.clip, state.tick - object.clipSince)];
    return frame?.[which]?.map((box) => placeBox(object, box)) ?? null;
  }

  const moveOf = (object: WorldObject): Move | undefined => {
    const fighter = fighters[types[object.type].fighter ?? ""];
    return object.fighter?.move ? fighter?.moves[object.fighter.move as "jab"] : undefined;
  };

  /** Boxes that hurt and can be hurt right now; also used by the debug view. */
  function boxesOf(object: WorldObject) {
    const hurtable = frameBoxes(object, "hurt") ?? [{ x: object.x, y: object.y, w: object.w, h: object.h }];
    const move = moveOf(object);
    const t = object.fighter?.moveTicks ?? 0;
    const live = move && t >= move.startup && t < move.startup + move.active;
    return { hurt: hurtable, hit: live ? (frameBoxes(object, "hit") ?? [placeBox(object, move.box)]) : [] };
  }

  function hurt(target: WorldObject, damage: number, vx: number, vy: number, stun: number, from: WorldObject | null) {
    const f = target.fighter;
    if (f) {
      if (f.out || f.safe > 0) return;
      f.percent += damage;
      f.stun = stun;
      f.move = null;
      f.dashTicks = 0;
      target.vx = vx;
      target.vy = vy;
      target.ground = false;
    }
    dispatch(target, "onHit", [{ damage, from: from && handle(from) }]);
  }

  function strike(attacker: WorldObject) {
    const move = moveOf(attacker);
    const hits = boxesOf(attacker).hit;
    if (!move || hits.length === 0) return;
    for (const target of state.objects) {
      if (target === attacker || attacker.fighter!.hitList.includes(target.id)) continue;
      if (target.fighter ? target.fighter.out || target.fighter.safe > 0 : target.body === "none") continue;
      const area = boxesOf(target).hurt;
      const at = hits.find((h) => area.some((b) => overlaps(h, b)));
      if (!at) continue;
      attacker.fighter!.hitList.push(target.id);
      later(attacker, "onStrike", handle(target));
      const fighter = fighters[types[target.type].fighter ?? ""];
      const percent = (target.fighter?.percent ?? 0) + move.damage;
      const { speed, vx, vy, stun } = launch(move, fighter?.weight ?? 1, percent);
      hurt(target, move.damage, vx * attacker.facing, vy, stun, attacker);
      if (move.onHit) queue.push(() => runList(target, move.onHit!));
      state.freeze = Math.max(state.freeze, move.hitstop);
      const where = { x: at.x + at.w / 2, y: at.y + at.h / 2 };
      if (move.sound) output.push({ kind: "sound", name: move.sound, ...where });
      if (move.effect) output.push({ kind: "effect", name: move.effect, ...where });
      output.push({ kind: "shake", name: "", ...where, data: Math.min(0.7, speed / 700) });
    }
  }

  function approach(value: number, target: number, step: number) {
    return value < target ? Math.min(value + step, target) : Math.max(value - step, target);
  }

  function control(object: WorldObject, fighter: Fighter) {
    const f = object.fighter!;
    const player = object.player!;
    const now = inputs[player] ?? {};
    const was = state.previous[player] ?? {};
    const pressed = (b: (typeof BUTTONS)[number]) => !!now[b] && !was[b];
    const direction = (now.right ? 1 : 0) - (now.left ? 1 : 0);
    if (f.safe > 0) f.safe--;
    if (object.ground) {
      f.airJumps = fighter.airJumps;
      f.airDash = true;
    }

    if (f.stun > 0) {
      f.stun--;
      object.vx = approach(object.vx, 0, 200 * DT);
    } else if (f.move) {
      f.moveTicks++;
      const move = moveOf(object)!;
      if (object.ground) object.vx = approach(object.vx, 0, 900 * DT);
      if (f.moveTicks >= move.startup + move.active + move.recovery) f.move = null;
    } else if (f.dashTicks > 0) {
      f.dashTicks--;
      if (f.dashTicks === 0) object.vx *= 0.4;
    } else {
      if (direction) object.facing = direction > 0 ? 1 : -1;
      object.vx = approach(object.vx, direction * fighter.speed, (object.ground ? 1600 : 900) * DT);
      if (pressed("jump")) {
        if (object.ground) object.vy = -fighter.jump;
        else if (f.airJumps > 0) (f.airJumps--, (object.vy = -fighter.jump * 0.9));
        if (object.vy < 0) {
          output.push({ kind: "sound", name: "jump", x: object.x, y: object.y });
          later(object, "onJump");
        }
      }
      // A short press gives a short hop.
      if (!now.jump && was.jump && object.vy < 0) object.vy *= 0.5;
      if (pressed("dash") && (object.ground || f.airDash)) {
        f.dashTicks = fighter.dash.ticks;
        object.vx = object.facing * fighter.dash.speed;
        object.vy = 0;
        if (!object.ground) f.airDash = false;
        output.push({ kind: "effect", name: "dust", x: object.x + object.w / 2, y: object.y + object.h });
      }
      if (pressed("attack")) {
        const wanted = !object.ground && !now.up ? "air" : now.up ? "up" : now.down ? "down" : direction ? "side" : "jab";
        const name = [wanted as (typeof MOVES)[number], ...MOVES].find((m) => fighter.moves[m]);
        const move = name && fighter.moves[name];
        if (move) {
          f.move = name;
          f.moveTicks = 0;
          f.hitList = [];
          if (move.lunge) {
            if (move.lunge[0]) object.vx = object.facing * move.lunge[0];
            if (move.lunge[1]) object.vy = -move.lunge[1];
          }
          setClip(object, move.clip, true);
          later(object, "onAttack", name);
        }
      }
    }
    if (f.dashTicks === 0) object.vy = Math.min(fighter.fall, object.vy + fighter.gravity * DT);
  }

  function animate(object: WorldObject, fighter: Fighter) {
    const f = object.fighter!;
    if (f.stun > 0) setClip(object, fighter.clips.hurt);
    else if (!f.move) {
      setClip(object, f.dashTicks > 0 ? fighter.clips.dash
        : !object.ground ? (object.vy < 0 ? fighter.clips.jump : fighter.clips.fall)
        : Math.abs(object.vx) > 10 ? fighter.clips.run : fighter.clips.idle);
    }
  }

  function knockedOut(object: WorldObject) {
    const f = object.fighter!;
    output.push({ kind: "effect", name: "out", x: object.x, y: object.y });
    output.push({ kind: "sound", name: "out", x: object.x, y: object.y });
    output.push({ kind: "shake", name: "", x: 0, y: 0, data: 0.8 });
    f.stocks--;
    later(object, "onKnockout", f.stocks);
    const fighting = state.objects.filter((o) => o.fighter);
    if (f.stocks <= 0) {
      f.out = true;
      object.visible = false;
    } else {
      Object.assign(object, spawnPoint(object.player!), { vx: 0, vy: 0 });
      Object.assign(f, { percent: 0, stun: 0, move: null, dashTicks: 0, safe: 90 });
    }
    const left = fighting.filter((o) => !o.fighter!.out);
    if (fighting.length > 1 && left.length === 1) win(left[0].player!);
  }

  function physics(object: WorldObject) {
    const fighter = object.fighter ? fighters[types[object.type].fighter!] : undefined;
    if (object.fighter?.out) return;
    if (object.fighter && fighter) control(object, fighter);
    else if (object.body === "dynamic") object.vy = Math.min(600, object.vy + GRAVITY * DT);
    const drop = object.player !== null && !!inputs[object.player]?.down;
    if (object.body === "dynamic") {
      const hit = moveAndCollide(map, object, object.vx * DT, object.vy * DT, kind, drop);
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
    if (object.fighter && fighter) {
      animate(object, fighter);
      const zone = level.blast ?? { x: -100, y: -200, w: level.width * level.tileSize + 200, h: level.height * level.tileSize + 300 };
      if (!overlaps(object, zone)) knockedOut(object);
    } else if (object.body !== "none") {
      const outside = !overlaps(object, { x: 0, y: 0, w: level.width * level.tileSize, h: level.height * level.tileSize });
      if (outside && !object.outside) later(object, "onOutOfBounds");
      object.outside = outside;
    }
  }

  function touches() {
    const active = state.objects.filter((o) => o.body !== "none" && !o.fighter?.out);
    for (const object of active) {
      if (!object.scripts.length && !object.events.onTouch && !object.events.onLeft) continue;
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

  /** A player pressing "use" while on an object. */
  function uses() {
    for (const player of state.objects) {
      if (player.player === null || player.fighter?.out) continue;
      if (!inputs[player.player]?.use || state.previous[player.player]?.use) continue;
      for (const object of state.objects) {
        if (object !== player && object.body !== "none" && overlaps(object, player)) dispatch(object, "onUse", [handle(player)]);
      }
    }
  }

  /** A clip that plays once has reached its last frame. */
  function animationEnds() {
    for (const object of state.objects) {
      const clip = sheets[types[object.type].sheet ?? ""]?.clips[object.clip];
      if (clip?.mode !== "once" || object.animationEnded === object.clipSince) continue;
      if (state.tick - object.clipSince < Math.ceil((clip.frames.length / clip.fps) * TICKS)) continue;
      object.animationEnded = object.clipSince;
      later(object, "onAnimationEnd", object.clip);
    }
  }

  /** Sends the events attached to animation frames, to the one object showing them. */
  function frameEvents() {
    for (const object of state.objects) {
      const clip = sheets[types[object.type].sheet ?? ""]?.clips[object.clip];
      if (!clip?.events) continue;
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

  function drain() {
    // Bounded, so two objects that keep sending to each other cannot hang the game.
    for (let n = 0; queue.length && n < 1000; n++) queue.shift()!();
    queue = [];
  }

  function step(buttons: Record<number, Buttons> = {}): Output[] {
    inputs = buttons;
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

    for (const object of [...state.objects]) {
      if (object.player === null) continue;
      for (const script of object.scripts) {
        for (const info of scripts[script]?.meta.functions ?? []) {
          for (const name of info.on) {
            const button = name.startsWith("button:") ? (name.slice(7) as "jump") : null;
            if (button && inputs[object.player]?.[button] && !state.previous[object.player]?.[button]) call(object, script, info.name);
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
      for (const script of object.scripts) {
        for (const info of scripts[script]?.meta.functions ?? []) {
          if (info.every && state.tick % Math.max(1, Math.round(info.every * TICKS)) === 0) call(object, script, info.name);
        }
      }
      dispatch(object, "onTick");
    }
    for (const object of [...state.objects]) physics(object);
    for (const object of state.objects) if (object.fighter?.move) strike(object);
    touches();
    uses();
    animationEnds();
    frameEvents();
    drain();
    state.previous = structuredClone(buttons);
    state.tick++;
    return output;
  }

  return {
    level,
    step,
    boxes: boxesOf,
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
