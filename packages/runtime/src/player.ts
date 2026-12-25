/**
 * Runs a Studio project in the browser: loads its files, draws the world, reads players'
 * input and offers pause, step, rewind and live tuning. A game's main file only calls
 * `runGame`.
 */
import { createAudio } from "./audio.ts";
import { createMusic, sampleKey } from "./music.ts";
import { parseSong } from "./song.ts";
import { createCamera } from "./camera.ts";
import { exportFile, importFile } from "./files.ts";
import { actionsOf, DEFAULT_INPUT, frameSize, tagColor, parseEffects, parseInput, parseLevel, parseObjectType, parseRows, parseSheet, type Level, type Sheet } from "./formats.ts";
import { createEffects } from "./fx.ts";
import { createInput } from "./input.ts";
import { parseArt, rasterise, type ArtSource } from "./pixels.ts";
import { createProgress, SLOT_NAME, type Progress } from "./progress.ts";
import { createLoop } from "./loop.ts";
import { toBits, type Remote } from "./online.ts";
import { applyPlayerLevel, toPlayerLevel, MAX_OBJECTS } from "./maker.ts";
import { embedded } from "./embed.ts";
import { defaultStore } from "./save.ts";
import { createScreen } from "./screen.ts";
import { systemBindings, type SystemKey } from "./system.ts";
import { wrapText } from "./text.ts";
import { clipFrame, createWorld, drawOrder, LEVEL, TICKS, type Output, type PlayerInput, type ScriptModule, type WorldObject, type WorldState } from "./world.ts";

export interface GameFiles {
  /** `import.meta.glob` results, keyed by path: levels, objects, sheets, fx, input. */
  json: Record<string, unknown>;
  assets: Record<string, string>;
  scripts: Record<string, ScriptModule>;
  /** Level to open when the address does not name one. */
  start: string;
  view?: { width: number; height: number };
  /** How many local players; by default as many as the level has player objects. */
  players?: number;
  /**
   * Development controls: pause, step, rewind, boxes, restart at any time and the link to
   * Studio. By default only while code can be reloaded, so a built game has none.
   */
  debug?: boolean;
  /** How the view follows the players. `maxZoom` 1 draws one game pixel per view pixel. */
  camera?: { maxZoom?: number; padding?: number };
  /** Lets players build on the level with Tab. */
  maker?: boolean;
  /** Show a match that runs on a server instead of simulating here. */
  remote?: Remote;
  canvas?: HTMLCanvasElement;
  /** Pass `import.meta.hot` to keep the match while code is edited. */
  hot?: { on(event: string, run: () => void): void };
}

const HISTORY = TICKS * 10;
const STASH = "gse:state";
const SLOT_KEY = "gse:slot";
const VOLUME_KEY = "gse:volume";
/** How loud music is at full volume, under the sound effects. */
const MUSIC = 0.35;

/** "../levels/arena.level.json" with folder "levels" gives "arena". */
export function byName<T>(files: Record<string, unknown>, folder: string, suffix: string, parse: (v: unknown, where: string) => T) {
  const out: Record<string, T> = {};
  for (const [path, data] of Object.entries(files)) {
    const match = new RegExp(`(?:^|/)${folder}/(.+)\\.${suffix}\\.json$`).exec(path);
    if (match) out[match[1]] = parse(data, `${folder}/${match[1]}`);
  }
  return out;
}

/** A pixel drawing as a picture. */
function artCanvas(art: ArtSource): HTMLCanvasElement {
  const { width, height, data } = rasterise(art);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

export async function runGame(files: GameFiles) {
  const debug = files.debug ?? !!files.hot;
  const query = new URLSearchParams(embedded() ? "" : location.search);
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < 50 && !errors.includes(message)) errors.push(message);
    console.error(message);
  };

  const levels = byName(files.json, "levels", "level", parseLevel);
  const types = byName(files.json, "objects", "object", parseObjectType);
  const inputMap = byName(files.json, "input", "input", parseInput).main ?? DEFAULT_INPUT;
  const actions = actionsOf(inputMap);
  const sheets = byName(files.json, "sheets", "sheet", parseSheet);
  const effectFiles = byName(files.json, "fx", "fx", parseEffects);
  const songs = byName(files.json, "fx", "music", parseSong);
  const fx = { sounds: Object.assign({}, ...Object.values(effectFiles).map((f) => f.sounds)), effects: Object.assign({}, ...Object.values(effectFiles).map((f) => f.effects)) } as ReturnType<typeof parseEffects>;

  const store = defaultStore();
  const progress = createProgress({ store, levels, report: fail });
  const kept = await store.get(SLOT_KEY).catch(() => null);
  let slot = typeof kept === "string" && SLOT_NAME.test(kept) ? kept : "main";
  // Online, the world belongs to the server: this device's progress is left alone.
  let loaded: Progress = files.remote ? { values: {} } : await progress.load(slot);
  const asked = levels[query.get("level") ?? ""] ? query.get("level")! : null;
  let levelName = asked ?? loaded.level ?? files.start;
  const chosen = ((await store.get(VOLUME_KEY).catch(() => null)) ?? {}) as { music?: unknown; effects?: unknown };
  const level01 = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 1 ? v : 1);
  let volume = { music: level01(chosen.music), effects: level01(chosen.effects) };
  let applied = "";
  /** Follows what scripts set, and keeps it for next time. */
  function hear(next: WorldState["volume"]) {
    const text = JSON.stringify(next);
    if (text === applied) return;
    if (applied) void store.set(VOLUME_KEY, next).catch(() => {});
    applied = text;
    volume = { ...next };
    audio.setVolume("music", MUSIC * next.music);
    audio.setVolume("sfx", next.effects);
  }
  // The level on screen; scripts may move the game to another.
  let level = levels[levelName];
  let shown = levelName;
  if (!level) throw new Error(`there is no level called "${levelName}"`);

  const scripts: Record<string, ScriptModule> = {};
  for (const [path, module] of Object.entries(files.scripts)) {
    scripts[path.replace(/^.*?code\//, "").replace(/\.gse$/, "")] = module;
  }
  const urls: Record<string, string> = {};
  for (const [path, url] of Object.entries(files.assets)) urls[path.replace(/^(\.\.?\/)+/, "")] = url;

  const images = new Map<string, HTMLImageElement | HTMLCanvasElement>();
  const drawings = byName(files.json, "art", "art", (value) => value);
  const wanted = new Set([...Object.values(sheets).flatMap((s) => s.images), ...Object.values(levels).flatMap((l) => l.backgrounds.map((b) => b.image))]);
  await Promise.all(
    [...wanted].map(
      (path) =>
        new Promise<void>((resolve) => {
          const name = /^art\/(.+)\.art\.json$/.exec(path)?.[1];
          if (name !== undefined) {
            try {
              if (!(name in drawings)) throw new Error(`there is no file ${path}; is "art" in the files the game loads?`);
              images.set(path, artCanvas(parseArt(drawings[name], path)));
            } catch (error) {
              fail((error as Error).message);
            }
            return resolve();
          }
          const image = new Image();
          image.onload = () => (images.set(path, image), resolve());
          image.onerror = () => (fail(`cannot load the image ${path}`), resolve());
          if (urls[path]) image.src = urls[path];
          else (fail(`there is no file ${path}`), resolve());
        }),
    ),
  );

  const audio = createAudio();
  const music = createMusic(audio, songs);
  await Promise.all(
    [...Object.entries(fx.sounds).map(([name, s]) => [name, s.file] as const), ...[...new Set(Object.values(levels).flatMap((l) => (l.music && !l.music.endsWith(".music.json") ? [l.music] : [])))].map((file) => [`music:${file}`, file] as const), ...[...new Set(Object.values(songs).flatMap((song) => Object.values(song.instruments).flatMap((i) => (i.sample ? [i.sample] : []))))].map((file) => [sampleKey(file), file] as const)].map(
      ([name, file]) => (urls[file] ? audio.load({ [name]: urls[file] }).catch((e: Error) => fail(e.message)) : fail(`there is no file ${file}`)),
    ),
  );

  const view = files.view ?? { width: 384, height: 216 };
  const canvas = files.canvas ?? embedded()?.canvas ?? document.body.appendChild(document.createElement("canvas"));
  const screen = createScreen(canvas, { ...view, pixelArt: true });
  const sizeOf = (l: Level) => ({ width: l.width * l.tileSize, height: l.height * l.tileSize });
  let size = sizeOf(level);
  const camera = createCamera({ ...view, bounds: { x: 0, y: 0, ...size }, smoothing: 6, pixelSnap: true });
  const particles = createEffects();

  const saved = { ...loaded.values };
  let checkpoint: WorldState["checkpoint"] = loaded.level ? { level: loaded.level, spawn: loaded.spawn } : null;
  // Each level as played: the author's, or the player's version of it.
  const boards: Record<string, Level> = { ...levels };
  const tilesIn = (l: Level) => sheets[l.tileset]?.frames.length ?? 0;
  const madeKey = (name: string) => `gse:maker:${name}`;
  if (files.maker) {
    for (const [name, author] of Object.entries(levels)) {
      const made = await store.get(madeKey(name)).catch(() => null);
      if (!made) continue;
      try {
        boards[name] = applyPlayerLevel(author, made, types, tilesIn(author));
      } catch (error) {
        fail(`your level could not be opened: ${(error as Error).message}`);
      }
    }
  }
  let board = boards[levelName];
  const make = () => createWorld({ levels: boards, start: levelName, types, sheets, scripts, players: files.players, seed: 1 + Math.floor(Math.random() * 1e6), saved, checkpoint, slot, volume, songs, onError: fail });
  let world = make();

  // Put a match back after a code change reloaded the page.
  try {
    const kept = JSON.parse(sessionStorage.getItem(STASH) ?? "null") as { level: string; state: WorldState } | null;
    if (kept?.level === levelName && boards[kept.state.level] && kept.state.objects.every((o) => o.type === LEVEL || types[o.type])) world.restore(kept.state);
    sessionStorage.removeItem(STASH);
  } catch {
    // A stale or unreadable copy just means a fresh start.
  }
  files.hot?.on("vite:beforeFullReload", () => sessionStorage.setItem(STASH, JSON.stringify({ level: levelName, state: world.state })));

  // "Play from here": put the first player at a point.
  const at = (query.get("at") ?? "").split(",").map(Number);
  if (at.length === 2 && at.every(Number.isFinite)) {
    const first = world.state.objects.find((o) => o.player === 0);
    if (first) Object.assign(first, { x: at[0] - first.w / 2, y: at[1] - first.h });
  }

  // The game's own actions come first: a system key it uses is left to the game.
  const bound = new Set(inputMap.players.flatMap((actionsFor) => Object.values(actionsFor).flat()));
  const input = createInput(Object.fromEntries([
    ...Object.entries(systemBindings({ debug, maker: !!files.maker, bound })),
    ...inputMap.players.flatMap((actionsFor, n) => Object.entries(actionsFor).map(([name, codes]) => [`${n}:${name}`, codes])),
  ]), {
    // With several players on one screen each has their own pad; alone, any pad will do.
    padFor: (action) => (inputMap.players.length > 1 && !files.remote && /^\d+:/.test(action) ? Number(action.split(":")[0]) : undefined),
  });
  const key = (name: SystemKey) => input.wasPressed(`gse:${name}`);

  let paused = false;
  let showBoxes = debug && query.get("boxes") === "1";
  let history: WorldState[] = [];
  let cursor = -1;

  const seek = (index: number) => {
    if (history.length === 0) return;
    paused = true;
    cursor = Math.max(0, Math.min(history.length - 1, index));
    world.restore(history[cursor]);
    follows();
  };

  // What scripts asked storage to do, carried out after the step that asked.
  let pending: Output[] = [];
  let switching = false;
  let written = "";

  /** Writes the save, unless this moment is not one the player is really in. */
  function persist() {
    if (files.remote || switching || building || (cursor >= 0 && cursor < history.length - 1)) return;
    const at = world.state.checkpoint;
    const next: Progress = { values: world.saved(), ...(at && { level: at.level, ...(at.spawn && { spawn: at.spawn }) }) };
    const text = JSON.stringify(next);
    if (text === written || (!at && text === '{"values":{}}')) return;
    written = text;
    void progress.write(slot, next).catch((error: Error) => fail(`could not save: ${error.message}`));
  }

  /** Starts over from a slot, which may hold nothing. */
  async function open(name: string) {
    loaded = await progress.load(name);
    slot = name;
    await store.set(SLOT_KEY, slot);
    for (const key of Object.keys(saved)) delete saved[key];
    Object.assign(saved, loaded.values);
    checkpoint = loaded.level ? { level: loaded.level, spawn: loaded.spawn } : null;
    levelName = loaded.level ?? files.start;
    written = "";
    fresh();
  }

  function saveRequests() {
    const [item] = pending.splice(0, 1);
    if (!item) return;
    if (item.name === "checkpoint") return persist();
    const name = String(item.data);
    if (item.name === "use") persist();
    switching = true;
    const done = item.name === "use" ? open(name) : progress.erase(name).then(() => (name === slot ? open(name) : undefined));
    void done.catch((error: Error) => fail(`could not open the save: ${error.message}`)).finally(() => (switching = false));
  }

  function show(outputs: Output[]) {
    for (const item of outputs) {
      if (item.kind === "sound" && audio.has(item.name)) {
        const sound = fx.sounds[item.name];
        audio.play(item.name, { volume: sound?.volume ?? 0.8, vary: sound?.vary ?? 0.05 });
      }
      if (item.kind === "effect") particles.burst(item.x, item.y, fx.effects[item.name] ?? {});
      if (item.kind === "shake") camera.shake(Number(item.data) || 0.3);
      if (item.kind === "save") pending.push(item);
    }
  }

  // Where the mouse or finger is, for the first player.
  let pointer = { x: 0, y: 0, screenX: 0, screenY: 0, down: false, tapped: false };
  const track = (event: PointerEvent) => {
    const seen = screen.toGame(event.clientX, event.clientY);
    const at = camera.toWorld(seen);
    pointer = { ...pointer, x: at.x, y: at.y, screenX: seen.x, screenY: seen.y };
  };
  canvas.addEventListener("pointermove", track);
  canvas.addEventListener("pointerdown", (event) => (track(event), (pointer.down = pointer.tapped = true)));
  addEventListener("pointerup", () => (pointer.down = false));

  function players(): Record<number, PlayerInput> {
    const out = Object.fromEntries(inputMap.players.map((_, n) => [n, {
      buttons: Object.fromEntries(actions.map((a) => [a, input.isDown(`${n}:${a}`) || input.wasPressed(`${n}:${a}`)])),
      ...(n === 0 && { pointer: { x: pointer.x, y: pointer.y, screenX: pointer.screenX, screenY: pointer.screenY, down: pointer.down || pointer.tapped } }),
    } as PlayerInput]));
    pointer.tapped = false;
    return out;
  }

  /** Draws and sounds like the level the world is in now. */
  function follows() {
    sound();
    if (world.state.level === shown || !boards[world.state.level]) {
      if (world.state.tileStamp !== stamp) drawLayers();
      return;
    }
    persist();
    shown = world.state.level;
    level = levels[shown];
    board = boards[shown];
    size = sizeOf(level);
    redraw();
    camera.setBounds({ x: 0, y: 0, ...size });
    // Arrive looking at the players, not travelling across the level to them.
    frame(10);
    target = Math.max(0, board.layers.findIndex((l) => l.kind === "solid"));
    palette = paletteOf();
    made.length = 0;
    playMusic();
  }

  /** A song in the world's state wins over the level's sound file. */
  const playMusic = () => audio.music(!world.state.music && level.music && audio.has(`music:${level.music}`) ? `music:${level.music}` : null);
  function sound() {
    music.follow(world.state.music);
    playMusic();
  }

  function advance() {
    // Moving on after rewinding replaces what came after.
    if (cursor >= 0 && cursor < history.length - 1) history.length = cursor + 1;
    show(world.step(players()));
    // Copying the world every step is only worth it when it can be rewound.
    follows();
    if (!debug) return;
    history.push(world.snapshot());
    if (history.length > HISTORY) history.shift();
    cursor = history.length - 1;
  }

  function restart() {
    // What was earned so far carries into the new match.
    Object.assign(saved, world.saved());
    checkpoint = world.state.checkpoint;
    levelName = asked ?? checkpoint?.level ?? files.start;
    fresh();
  }

  function fresh() {
    pending = [];
    world = make();
    history = [];
    cursor = -1;
    follows();
  }

  // ---- building ----

  let building = false;
  let drawing: "paint" | "erase" | null = null;
  let brush: { tile: number } | { type: string } = { tile: 1 };
  let target = Math.max(0, board.layers.findIndex((l) => l.kind === "solid"));
  let notice = "";
  let last = { x: 0, y: 0 };
  const made: Level[] = [];
  const placeable = Object.keys(types).filter((name) => types[name].placeable);
  const SLOT = 18;
  const paletteOf = () => [
    ...Array.from({ length: Math.min(tilesIn(level), 40) }, (_, i) => ({ tile: i + 1 })),
    ...placeable.map((type) => ({ type })),
  ];
  let palette = paletteOf();
  const slotAt = (x: number, y: number) => {
    const perRow = Math.floor(view.width / SLOT);
    const index = y >= 2 && y < 2 + Math.ceil(palette.length / perRow) * SLOT ? Math.floor((y - 2) / SLOT) * perRow + Math.floor(x / SLOT) : -1;
    return { index, perRow };
  };

  const change = (next: Level) => {
    board = boards[shown] = next;
    restart();
    redraw();
    void store.set(madeKey(shown), toPlayerLevel(board)).catch(() => (notice = "Not saved"));
  };
  const keep = () => {
    made.push(board);
    if (made.length > 50) made.shift();
  };

  function apply(x: number, y: number) {
    const size = level.tileSize;
    const column = Math.floor(x / size);
    const row = Math.floor(y / size);
    if (column < 0 || row < 0 || column >= level.width || row >= level.height) return;
    const data = toPlayerLevel(board);
    const under = data.objects.findIndex((o) => types[o.type] && x >= o.x && x < o.x + types[o.type].w && y >= o.y && y < o.y + types[o.type].h);
    if (drawing === "erase" && under >= 0) {
      // Only what players could put back may be removed.
      if (!types[data.objects[under].type].placeable) return;
      data.objects.splice(under, 1);
    } else if (drawing === "paint" && "type" in brush) {
      if (under >= 0 || data.objects.length >= MAX_OBJECTS) return;
      const type = types[brush.type];
      data.objects.push({ type: brush.type, x: column * size + (size - type.w) / 2, y: (row + 1) * size - type.h });
    } else {
      const name = level.layers[target].name;
      const cells = data.layers[name][row].split(",");
      const value = drawing === "paint" && "tile" in brush ? String(brush.tile) : "0";
      if (cells[column] === value) return;
      cells[column] = value;
      data.layers[name][row] = cells.join(",");
    }
    change(applyPlayerLevel(levels[shown], data, types, tilesIn(level)));
  }

  const point = (event: PointerEvent) => screen.toGame(event.clientX, event.clientY);
  if (files.maker) {
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("pointerdown", (event) => {
      if (!building) return;
      const at = point(event);
      const { index } = slotAt(at.x, at.y);
      if (index >= 0) return void (brush = palette[index] ?? brush);
      keep();
      drawing = event.button === 2 ? "erase" : "paint";
      last = camera.toWorld(at);
      apply(last.x, last.y);
    });
    canvas.addEventListener("pointermove", (event) => {
      // Objects are placed one click at a time.
      if (!building || !drawing || (drawing === "paint" && "type" in brush)) return;
      const world = camera.toWorld(point(event));
      // Fill in what a quick drag skipped over.
      const steps = Math.max(1, Math.ceil(Math.hypot(world.x - last.x, world.y - last.y) / (level.tileSize / 2)));
      const from = last;
      for (let i = 1; i <= steps; i++) apply(from.x + ((world.x - from.x) * i) / steps, from.y + ((world.y - from.y) * i) / steps);
      last = world;
    });
    addEventListener("pointerup", () => (drawing = null));
  }

  function build(dt: number) {
    const speed = 220 * dt;
    const held = (a: "Left" | "Right" | "Up" | "Down") => Number(input.isDown(`gse:pan${a}`) || input.isDown(`0:${a.toLowerCase()}`));
    camera.lookAt({ x: camera.x + (held("Right") - held("Left")) * speed, y: camera.y + (held("Down") - held("Up")) * speed });
    if (key("layer")) target = (target + 1) % level.layers.length;
    if (key("undo") && made.length) change(made.pop()!);
    if (key("reset")) (keep(), change(levels[shown]));
    if (key("export")) void exportFile(`${shown}.level.json`, JSON.stringify(toPlayerLevel(board))).then((ok) => (notice = ok ? "Saved to a file" : ""));
    if (key("import")) {
      void importFile(["json"]).then((file) => {
        if (!file) return;
        if (file.text.length > 2_000_000) return void (notice = "That file is too large");
        keep();
        change(applyPlayerLevel(levels[shown], JSON.parse(file.text), types, tilesIn(level)));
        notice = `Opened ${file.name}`;
      }).catch((error: Error) => (notice = error.message));
    }
  }

  function drawPalette() {
    const { context } = screen;
    const { perRow } = slotAt(0, 0);
    palette.forEach((item, i) => {
      const x = (i % perRow) * SLOT;
      const y = 2 + Math.floor(i / perRow) * SLOT;
      context.fillStyle = "#000a";
      context.fillRect(x, y, SLOT, SLOT);
      const sheet = sheets["tile" in item ? level.tileset : (types[item.type].sheet ?? "")];
      const frame = sheet?.frames["tile" in item ? item.tile - 1 : (sheet.clips[types[item.type].clip ?? "idle"]?.frames[0] ?? 0)];
      const image = frame && images.get(sheet.images[frame.i]);
      if (frame && image) context.drawImage(image, frame.x, frame.y, frame.w, frame.h, x + 1, y + 1, SLOT - 2, SLOT - 2);
      if (("tile" in item && "tile" in brush && item.tile === brush.tile) || ("type" in item && "type" in brush && item.type === brush.type)) {
        context.strokeStyle = "#5fd0c5";
        context.lineWidth = 1;
        context.strokeRect(x + 0.5, y + 0.5, SLOT - 1, SLOT - 1);
      }
    });
    context.fillStyle = "#fff";
    context.font = "8px monospace";
    context.textAlign = "center";
    context.fillText(`Building: ${level.layers[target].name} · left paint, right erase · L layer · Z undo · X save · I open · N reset · Tab play`, view.width / 2, view.height - 6, view.width - 4);
    if (notice) context.fillText(notice, view.width / 2, view.height - 16);
  }

  files.remote?.onOutput((output) => show([output]));

  /** Keeps every player's object in view, unless a script asked for something else. */
  function frame(dt: number) {
    const asked = world.state.camera;
    const followed = asked.follow ? world.state.objects.find((o) => o.id === asked.follow) : undefined;
    // An object that is gone leaves the view with the players.
    const shown = followed ? [followed] : world.state.objects.filter((o) => o.player !== null && o.visible);
    const points = asked.at ? [asked.at] : shown.map((o) => ({ x: o.x + o.w / 2, y: o.y }));
    if (points.length) camera.frame(points, files.camera?.padding ?? 90, dt, files.camera?.maxZoom ?? 1, asked);
    else camera.update(dt);
  }

  function follow(dt: number) {
    if (key("mute")) audio.muted = !audio.muted;
    if (key("boxes")) showBoxes = !showBoxes;
    const mine = players()[0];
    files.remote!.send({ buttons: toBits(actions, mine.buttons), pointer: mine.pointer, restart: key("restart") && (debug || !!world.state.ended) });
    const state = files.remote!.world();
    if (state) world.restore(state);
    follows();
    particles.update(dt);
    camera.update(dt);
    frame(dt);
    input.endUpdate();
  }

  function update(dt: number) {
    input.poll();
    if (files.remote) return follow(dt);
    if (files.maker && key("build")) {
      building = !building;
      drawing = null;
      notice = "";
      restart();
      redraw();
    }
    if (switching) return input.endUpdate();
    saveRequests();
    // Online, the volume in the shared world is not this player's to follow.
    hear(world.state.volume);
    if (building) {
      build(dt);
      camera.update(dt);
      return input.endUpdate();
    }
    if (key("pause")) paused = !paused;
    if (key("boxes")) showBoxes = !showBoxes;
    if (key("mute")) audio.muted = !audio.muted;
    if (key("restart") && (debug || world.state.ended)) restart();
    if (key("back")) seek(cursor - (input.isDown("gse:fast") ? TICKS : 1));
    if (key("forward")) seek(cursor + (input.isDown("gse:fast") ? TICKS : 1));
    if (key("step") && paused) advance();
    if (!paused) advance();
    music.hold(paused);
    particles.update(paused ? 0 : dt);
    camera.update(dt);
    frame(dt);
    input.endUpdate();
  }

  // ---- drawing ----

  const tinted = new Map<string, HTMLCanvasElement>();
  function tint(path: string, color: string): CanvasImageSource | undefined {
    const image = images.get(path);
    if (!image || !color) return image;
    const key = `${path}|${color}`;
    let copy = tinted.get(key);
    if (!copy) {
      copy = document.createElement("canvas");
      copy.width = image.width;
      copy.height = image.height;
      const context = copy.getContext("2d")!;
      context.drawImage(image, 0, 0);
      context.globalCompositeOperation = "hue";
      context.fillStyle = color;
      context.fillRect(0, 0, copy.width, copy.height);
      context.globalCompositeOperation = "destination-in";
      context.drawImage(image, 0, 0);
      tinted.set(key, copy);
      // A script may animate a tint; the oldest colours are made again if they come back.
      if (tinted.size > 64) tinted.delete(tinted.keys().next().value!);
    }
    return copy;
  }

  function drawFrame(sheet: Sheet, index: number, x: number, y: number, flip: boolean, color = "") {
    const frame = sheet.frames[index];
    const image = frame && tint(sheet.images[frame.i], color);
    if (!image) return;
    const { context } = screen;
    context.save();
    context.translate(Math.round(x), Math.round(y));
    if (flip) context.scale(-1, 1);
    const [w, h] = frameSize(sheet, frame);
    if (sheet.smooth) context.imageSmoothingEnabled = true;
    context.drawImage(image, frame.x, frame.y, frame.w, frame.h, -Math.round(w * sheet.anchor[0]), -Math.round(h * sheet.anchor[1]), w, h);
    context.restore();
  }

  // Tiles seldom change, so each layer is drawn once, and again only when it does.
  const drawLayer = (cells: Uint16Array | null) => {
    const sheet = sheets[level.tileset];
    const picture = document.createElement("canvas");
    picture.width = size.width;
    picture.height = size.height;
    const context = picture.getContext("2d")!;
    cells?.forEach((tile, i) => {
      const frame = tile ? sheet?.frames[tile - 1] : undefined;
      const image = frame && images.get(sheet.images[frame.i]);
      if (!frame || !image) return;
      context.drawImage(image, frame.x, frame.y, frame.w, frame.h, (i % level.width) * level.tileSize, Math.floor(i / level.width) * level.tileSize, level.tileSize, level.tileSize);
    });
    return picture;
  };
  let layers: HTMLCanvasElement[] = [];
  let keys: string[] = [];
  let stamp = "";
  function drawLayers() {
    const { tiles } = world.state;
    stamp = world.state.tileStamp;
    const next = board.layers.map((layer) => JSON.stringify([building, tiles.hidden.includes(layer.name), tiles.changed[layer.name]]));
    // While building, every layer shows as the board has it, hidden ones too.
    layers = board.layers.map((layer, i) => (next[i] === keys[i] ? layers[i] : drawLayer(building ? parseRows(layer.rows, level.width, level.height, layer.name) : world.tiles(layer.name))));
    keys = next;
  }
  /** The board itself changed, so nothing drawn before can be kept. */
  const redraw = () => ((keys = []), drawLayers());
  redraw();

  function drawObject(object: WorldObject) {
    // The level's own script runs on an object with nothing to draw.
    if (object.type === LEVEL || !object.visible) return;
    const sheet = sheets[types[object.type].sheet ?? ""];
    const x = object.x + object.w / 2;
    const y = object.y + object.h;
    if (!sheet) {
      screen.context.fillStyle = "#8d99ae";
      screen.context.fillRect(object.x, object.y, object.w, object.h);
      return;
    }
    const { context } = screen;
    context.globalAlpha = object.alpha;
    context.globalCompositeOperation = types[object.type].blend === "add" ? "lighter" : "source-over";
    drawFrame(sheet, clipFrame(sheet, object.clip, world.state.tick - object.clipSince), x, y, object.facing < 0, object.tint);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
  }

  function drawHud() {
    const { context } = screen;
    const me = files.remote?.seat?.();
    // Sorting is stable, so items of one order stay as first set.
    const items = Object.values(world.state.hud).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    let line = 0;
    for (const item of items) {
      if (item.player !== undefined && me !== undefined && item.player !== me) continue;
      if (item.box) {
        context.fillStyle = item.color ?? "#000c";
        context.fillRect(...item.box);
      }
      if (item.sheet) {
        const sheet = sheets[item.sheet];
        const frame = sheet?.frames[clipFrame(sheet, item.clip ?? "idle", world.state.tick)];
        const image = frame && images.get(sheet.images[frame.i]);
        if (frame && image) context.drawImage(image, frame.x, frame.y, frame.w, frame.h, item.x ?? 0, item.y ?? 0, ...frameSize(sheet, frame));
        else fail(`there is no sheet called ${item.sheet} to show`);
      }
      if (!item.text) continue;
      const size = item.size ?? 14;
      context.font = `bold ${size}px monospace`;
      context.textAlign = item.align ?? "center";
      context.fillStyle = item.box ? "#fff" : (item.color ?? "#fff");
      const lines = item.width ? wrapText(item.text, item.width, (text) => context.measureText(text).width) : [item.text];
      const top = item.y ?? (line += size + 2);
      lines.forEach((text, n) => context.fillText(text, item.x ?? view.width / 2, top + n * (size + 2)));
    }
  }

  function render() {
    const { context } = screen;
    screen.clear(level.color);
    for (const background of level.backgrounds) {
      const image = images.get(background.image);
      if (!image) continue;
      const shift = -((camera.x * background.speed) % image.width);
      const top = Math.round((background.y ?? view.height - image.height) - (camera.y - view.height / 2) * (background.speedY ?? 0));
      for (let x = shift - image.width; x < view.width + image.width; x += image.width) context.drawImage(image, x, top);
    }
    camera.draw(context, () => {
      const drawKind = (front: boolean) => board.layers.forEach((layer, i) => {
        if ((layer.kind === "front") !== front || !layers[i]) return;
        context.globalAlpha = layer.alpha ?? 1;
        context.drawImage(layers[i], 0, 0);
        context.globalAlpha = 1;
      });
      drawKind(false);
      for (const object of drawOrder(world.state.objects)) drawObject(object);
      particles.draw(context);
      drawKind(true);
      if (showBoxes) {
        context.lineWidth = 0.5;
        for (const object of world.state.objects) {
          const boxes = world.boxes(object);
          context.strokeStyle = "#4cc9f0";
          context.strokeRect(boxes.body.x, boxes.body.y, boxes.body.w, boxes.body.h);
          for (const b of boxes.tagged) {
            context.strokeStyle = tagColor(b.tag);
            context.strokeRect(b.x, b.y, b.w, b.h);
          }
        }
      }
    });

    if (building) return drawPalette();
    drawHud();
    context.font = "bold 14px monospace";
    context.textAlign = "center";
    context.fillStyle = "#fff";
    const status = files.remote?.status?.();
    if (status) {
      const font = context.font;
      context.font = "8px monospace";
      context.fillText(status, view.width / 2, 12, view.width - 8);
      context.font = font;
    }
    if (paused) context.fillText(`Paused  ${cursor + 1}/${history.length}`, view.width / 2, 16);
    if (showBoxes || paused) {
      context.font = "8px monospace";
      context.textAlign = "left";
      world.watched().slice(0, 12).forEach((row, i) => context.fillText(`${row.object} ${row.label}: ${JSON.stringify(row.value)}`, 4, 28 + i * 9));
    }
  }

  const loop = createLoop({ update, render, updatesPerSecond: TICKS });

  // ---- Studio ----

  // Only the Studio page that embeds this game, on this machine, may control it.
  const local = /^http:\/\/(127\.0\.0\.1|localhost):\d+$/;
  let studio: string | null = null;
  if (debug) addEventListener("message", (event) => {
    if (window.parent === window || event.source !== window.parent || !local.test(event.origin)) return;
    studio = event.origin;
    const message = event.data as { gse?: string; value?: unknown; script?: string; name?: string };
    if (message.gse === "pause") paused = !!message.value;
    if (message.gse === "step") (paused = true), advance();
    if (message.gse === "seek") seek(Number(message.value));
    if (message.gse === "boxes") showBoxes = !!message.value;
    if (message.gse === "restart") restart();
    if (message.gse === "tune") world.tune(String(message.script), String(message.name), message.value);
  });
  if (debug) setInterval(() => {
    if (studio) window.parent.postMessage({ gse: "state", paused, cursor, length: history.length, watched: world.watched(), errors }, studio);
  }, 200);

  setInterval(persist, 2000);
  // A window being closed or put away is the last chance to write.
  addEventListener("pagehide", persist);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && persist());

  follows();
  playMusic();
  loop.start();

  return {
    get world() { return world; },
    get errors() { return errors; },
    restart,
    seek,
    set paused(value: boolean) { paused = value; },
    stop: () => (music.dispose(), loop.stop()),
  };
}
