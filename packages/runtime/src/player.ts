/**
 * Runs a Studio project in the browser: loads its files, draws the world, reads players'
 * input and offers pause, step, rewind and live tuning. A game's main file only calls
 * `runGame`.
 */
import { createAudio } from "./audio.ts";
import { createCamera } from "./camera.ts";
import { exportFile, importFile } from "./files.ts";
import { parseEffects, parseFighter, parseLevel, parseObjectType, parseRows, parseSheet, type Level, type Sheet } from "./formats.ts";
import { createEffects } from "./fx.ts";
import { createInput } from "./input.ts";
import { createLoop } from "./loop.ts";
import { toBits, type Remote } from "./online.ts";
import { applyPlayerLevel, toPlayerLevel, MAX_OBJECTS } from "./maker.ts";
import { embedded } from "./embed.ts";
import { defaultStore } from "./save.ts";
import { createScreen } from "./screen.ts";
import { clipFrame, createWorld, LEVEL, TICKS, type Buttons, type Output, type ScriptModule, type WorldObject, type WorldState } from "./world.ts";

export interface GameFiles {
  /** `import.meta.glob` results, keyed by path: levels, objects, fighters, sheets, fx. */
  json: Record<string, unknown>;
  assets: Record<string, string>;
  scripts: Record<string, ScriptModule>;
  /** Level to open when the address does not name one. */
  start: string;
  view?: { width: number; height: number };
  players?: number;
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
const TINTS = ["", "#7f9cff", "#7bd88f", "#c792ea"];

/** "../levels/arena.level.json" with folder "levels" gives "arena". */
export function byName<T>(files: Record<string, unknown>, folder: string, suffix: string, parse: (v: unknown, where: string) => T) {
  const out: Record<string, T> = {};
  for (const [path, data] of Object.entries(files)) {
    const match = new RegExp(`(?:^|/)${folder}/(.+)\\.${suffix}\\.json$`).exec(path);
    if (match) out[match[1]] = parse(data, `${folder}/${match[1]}`);
  }
  return out;
}

export async function runGame(files: GameFiles) {
  const query = new URLSearchParams(embedded() ? "" : location.search);
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < 50 && !errors.includes(message)) errors.push(message);
    console.error(message);
  };

  const levels = byName(files.json, "levels", "level", parseLevel);
  const types = byName(files.json, "objects", "object", parseObjectType);
  const fighters = byName(files.json, "fighters", "fighter", parseFighter);
  const sheets = byName(files.json, "sheets", "sheet", parseSheet);
  const effectFiles = byName(files.json, "fx", "fx", parseEffects);
  const fx = { sounds: Object.assign({}, ...Object.values(effectFiles).map((f) => f.sounds)), effects: Object.assign({}, ...Object.values(effectFiles).map((f) => f.effects)) } as ReturnType<typeof parseEffects>;

  const levelName = levels[query.get("level") ?? ""] ? query.get("level")! : files.start;
  const level = levels[levelName];
  if (!level) throw new Error(`there is no level called "${levelName}"`);

  const scripts: Record<string, ScriptModule> = {};
  for (const [path, module] of Object.entries(files.scripts)) {
    scripts[path.replace(/^.*?code\//, "").replace(/\.gse$/, "")] = module;
  }
  const urls: Record<string, string> = {};
  for (const [path, url] of Object.entries(files.assets)) urls[path.replace(/^(\.\.?\/)+/, "")] = url;

  const images = new Map<string, HTMLImageElement>();
  const wanted = new Set([...Object.values(sheets).flatMap((s) => s.images), ...level.backgrounds.map((b) => b.image)]);
  await Promise.all(
    [...wanted].map(
      (path) =>
        new Promise<void>((resolve) => {
          const image = new Image();
          image.onload = () => (images.set(path, image), resolve());
          image.onerror = () => (fail(`cannot load the image ${path}`), resolve());
          if (urls[path]) image.src = urls[path];
          else (fail(`there is no file ${path}`), resolve());
        }),
    ),
  );

  const audio = createAudio();
  await Promise.all(
    [...Object.entries(fx.sounds).map(([name, s]) => [name, s.file] as const), ...(level.music ? [["music", level.music] as const] : [])].map(
      ([name, file]) => (urls[file] ? audio.load({ [name]: urls[file] }).catch((e: Error) => fail(e.message)) : fail(`there is no file ${file}`)),
    ),
  );
  audio.setVolume("music", 0.35);

  const view = files.view ?? { width: 384, height: 216 };
  const canvas = files.canvas ?? embedded()?.canvas ?? document.body.appendChild(document.createElement("canvas"));
  const screen = createScreen(canvas, { ...view, pixelArt: true });
  const size = { width: level.width * level.tileSize, height: level.height * level.tileSize };
  const camera = createCamera({ ...view, bounds: { x: 0, y: 0, ...size }, smoothing: 6 });
  const particles = createEffects();

  const store = defaultStore();
  const saved = ((await store.get(STASH).catch(() => null)) ?? {}) as Record<string, unknown>;
  // The level being played: the author's, or the player's version of it.
  let board: Level = level;
  const tiles = sheets[level.tileset]?.frames.length ?? 0;
  const madeKey = `gse:maker:${levelName}`;
  if (files.maker) {
    const made = await store.get(madeKey).catch(() => null);
    if (made) {
      try {
        board = applyPlayerLevel(level, made, types, tiles);
      } catch (error) {
        fail(`your level could not be opened: ${(error as Error).message}`);
      }
    }
  }
  const make = () => createWorld({ level: board, types, fighters, sheets, scripts, players: files.players ?? 2, seed: 1 + Math.floor(Math.random() * 1e6), saved, onError: fail });
  let world = make();

  // Put a match back after a code change reloaded the page.
  try {
    const kept = JSON.parse(sessionStorage.getItem(STASH) ?? "null") as { level: string; state: WorldState } | null;
    if (kept?.level === levelName && kept.state.objects.every((o) => o.type === LEVEL || types[o.type])) world.restore(kept.state);
    sessionStorage.removeItem(STASH);
  } catch {
    // A stale or unreadable copy just means a fresh start.
  }
  files.hot?.on("vite:beforeFullReload", () => sessionStorage.setItem(STASH, JSON.stringify({ level: levelName, state: world.state })));

  // "Play from here": put the first player at a point.
  const at = (query.get("at") ?? "").split(",").map(Number);
  if (at.length === 2 && at.every(Number.isFinite)) {
    const hero = world.state.objects.find((o) => o.player === 0);
    if (hero) Object.assign(hero, { x: at[0] - hero.w / 2, y: at[1] - hero.h });
  }

  const input = createInput({
    left0: ["KeyA", "PadLeft"], right0: ["KeyD", "PadRight"], up0: ["KeyW", "PadUp"], down0: ["KeyS", "PadDown"],
    jump0: ["Space", "Pad0"], attack0: ["KeyF", "Mouse0", "Pad2"], dash0: ["KeyG", "ShiftLeft", "Pad1"], use0: ["KeyE", "Pad3"],
    left1: ["ArrowLeft"], right1: ["ArrowRight"], up1: ["ArrowUp"], down1: ["ArrowDown"],
    jump1: ["Slash"], attack1: ["Period"], dash1: ["Comma"], use1: ["ShiftRight"],
    pause: ["KeyP"], step: ["KeyO"], build: ["Tab"], undo: ["KeyZ"], layer: ["KeyL"], reset: ["KeyN"], export: ["KeyX"], import: ["KeyI"], back: ["BracketLeft"], forward: ["BracketRight"], boxes: ["KeyB"], restart: ["KeyR"], mute: ["KeyM"],
  });

  let paused = false;
  let showBoxes = query.get("boxes") === "1";
  let history: WorldState[] = [];
  let cursor = -1;

  const seek = (index: number) => {
    if (history.length === 0) return;
    paused = true;
    cursor = Math.max(0, Math.min(history.length - 1, index));
    world.restore(history[cursor]);
  };

  function show(outputs: Output[]) {
    for (const item of outputs) {
      if (item.kind === "sound" && audio.has(item.name)) {
        const sound = fx.sounds[item.name];
        audio.play(item.name, { volume: sound?.volume ?? 0.8, vary: sound?.vary ?? 0.05 });
      }
      if (item.kind === "effect") particles.burst(item.x, item.y, fx.effects[item.name] ?? {});
      if (item.kind === "shake") camera.shake(Number(item.data) || 0.3);
    }
  }

  function buttons(): Record<number, Buttons> {
    const read = (player: 0 | 1): Buttons =>
      Object.fromEntries((["left", "right", "up", "down", "jump", "attack", "dash", "use"] as const).map((b) => [b, input.isDown(`${b}${player}`) || input.wasPressed(`${b}${player}`)]));
    return { 0: read(0), 1: read(1) };
  }

  function advance() {
    // Moving on after rewinding replaces what came after.
    if (cursor >= 0 && cursor < history.length - 1) history.length = cursor + 1;
    show(world.step(buttons()));
    history.push(world.snapshot());
    if (history.length > HISTORY) history.shift();
    cursor = history.length - 1;
  }

  function restart() {
    // What was earned so far carries into the new match.
    Object.assign(saved, world.saved());
    world = make();
    history = [];
    cursor = -1;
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
  const palette = [
    ...Array.from({ length: Math.min(tiles, 40) }, (_, i) => ({ tile: i + 1 })),
    ...placeable.map((type) => ({ type })),
  ];
  const slotAt = (x: number, y: number) => {
    const perRow = Math.floor(view.width / SLOT);
    const index = y >= 2 && y < 2 + Math.ceil(palette.length / perRow) * SLOT ? Math.floor((y - 2) / SLOT) * perRow + Math.floor(x / SLOT) : -1;
    return { index, perRow };
  };

  const change = (next: Level) => {
    board = next;
    layers = drawLayers();
    restart();
    void store.set(madeKey, toPlayerLevel(board)).catch(() => (notice = "Not saved"));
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
    change(applyPlayerLevel(level, data, types, tiles));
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
    const held = (a: "left" | "right" | "up" | "down") => Number(input.isDown(`${a}0`) || input.isDown(`${a}1`));
    camera.lookAt({ x: camera.x + (held("right") - held("left")) * speed, y: camera.y + (held("down") - held("up")) * speed });
    if (input.wasPressed("layer")) target = (target + 1) % level.layers.length;
    if (input.wasPressed("undo") && made.length) change(made.pop()!);
    if (input.wasPressed("reset")) (keep(), change(level));
    if (input.wasPressed("export")) void exportFile(`${levelName}.level.json`, JSON.stringify(toPlayerLevel(board))).then((ok) => (notice = ok ? "Saved to a file" : ""));
    if (input.wasPressed("import")) {
      void importFile(["json"]).then((file) => {
        if (!file) return;
        if (file.text.length > 2_000_000) return void (notice = "That file is too large");
        keep();
        change(applyPlayerLevel(level, JSON.parse(file.text), types, tiles));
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

  function follow(dt: number) {
    if (input.wasPressed("mute")) audio.muted = !audio.muted;
    if (input.wasPressed("boxes")) showBoxes = !showBoxes;
    files.remote!.send({ buttons: toBits(buttons()[0]), restart: input.wasPressed("restart") });
    const state = files.remote!.world();
    if (state) world.restore(state);
    particles.update(dt);
    camera.update(dt);
    camera.frame(world.state.objects.filter((o) => o.fighter && !o.fighter.out).map((o) => ({ x: o.x + o.w / 2, y: o.y })), 90, dt, 1.4);
    input.endUpdate();
  }

  function update(dt: number) {
    input.poll();
    if (files.remote) return follow(dt);
    if (files.maker && input.wasPressed("build")) {
      building = !building;
      drawing = null;
      notice = "";
      restart();
    }
    if (building) {
      build(dt);
      camera.update(dt);
      return input.endUpdate();
    }
    if (input.wasPressed("pause")) paused = !paused;
    if (input.wasPressed("boxes")) showBoxes = !showBoxes;
    if (input.wasPressed("mute")) audio.muted = !audio.muted;
    if (input.wasPressed("restart")) restart();
    if (input.wasPressed("back")) seek(cursor - (input.isDown("dash0") ? TICKS : 1));
    if (input.wasPressed("forward")) seek(cursor + (input.isDown("dash0") ? TICKS : 1));
    if (input.wasPressed("step") && paused) advance();
    if (!paused) advance();
    particles.update(paused ? 0 : dt);
    camera.update(dt);
    const fighting = world.state.objects.filter((o) => o.fighter && !o.fighter.out);
    camera.frame(fighting.map((o) => ({ x: o.x + o.w / 2, y: o.y })), 90, dt, 1.4);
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
    context.drawImage(image, frame.x, frame.y, frame.w, frame.h, -Math.round(frame.w * sheet.anchor[0]), -Math.round(frame.h * sheet.anchor[1]), frame.w, frame.h);
    context.restore();
  }

  // Tiles do not move, so draw each layer once, and again when a player changes them.
  const drawLayers = () => board.layers.map((layer) => {
    const sheet = sheets[level.tileset];
    const picture = document.createElement("canvas");
    picture.width = size.width;
    picture.height = size.height;
    const context = picture.getContext("2d")!;
    parseRows(layer.rows, level.width, level.height, layer.name).forEach((tile, i) => {
      const frame = tile ? sheet?.frames[tile - 1] : undefined;
      const image = frame && images.get(sheet.images[frame.i]);
      if (!frame || !image) return;
      context.drawImage(image, frame.x, frame.y, frame.w, frame.h, (i % level.width) * level.tileSize, Math.floor(i / level.width) * level.tileSize, level.tileSize, level.tileSize);
    });
    return picture;
  });
  let layers = drawLayers();

  function drawObject(object: WorldObject) {
    // The level's own script runs on an object with nothing to draw.
    if (object.type === LEVEL || !object.visible) return;
    const sheet = sheets[types[object.type].sheet ?? ""];
    const x = object.x + object.w / 2;
    const y = object.y + object.h;
    // Blink while untouchable.
    if (object.fighter && object.fighter.safe % 10 > 6) return;
    if (!sheet) {
      screen.context.fillStyle = "#8d99ae";
      screen.context.fillRect(object.x, object.y, object.w, object.h);
      return;
    }
    const color = object.player === null ? "" : TINTS[object.player % TINTS.length];
    drawFrame(sheet, clipFrame(sheet, object.clip, world.state.tick - object.clipSince), x, y, object.facing < 0, color);
  }

  function render() {
    const { context } = screen;
    screen.clear(level.color);
    for (const background of level.backgrounds) {
      const image = images.get(background.image);
      if (!image) continue;
      const shift = -((camera.x * background.speed) % image.width);
      for (let x = shift - image.width; x < view.width + image.width; x += image.width) context.drawImage(image, x, view.height - image.height);
    }
    camera.draw(context, () => {
      for (const layer of layers) context.drawImage(layer, 0, 0);
      for (const object of world.state.objects) drawObject(object);
      particles.draw(context);
      if (showBoxes) {
        context.lineWidth = 0.5;
        for (const object of world.state.objects) {
          const boxes = world.boxes(object);
          context.strokeStyle = "#4cc9f0";
          for (const b of boxes.hurt) context.strokeRect(b.x, b.y, b.w, b.h);
          context.strokeStyle = "#ef233c";
          for (const b of boxes.hit) context.strokeRect(b.x, b.y, b.w, b.h);
        }
      }
    });

    if (building) return drawPalette();
    context.font = "bold 14px monospace";
    context.textAlign = "center";
    const fighting = world.state.objects.filter((o) => o.fighter);
    fighting.forEach((object, i) => {
      const x = (view.width / (fighting.length + 1)) * (i + 1);
      context.fillStyle = TINTS[object.player! % TINTS.length] || "#ffd166";
      context.fillText(`P${object.player! + 1} ${Math.round(object.fighter!.percent)}%  ${"●".repeat(object.fighter!.stocks)}`, x, view.height - 8);
    });
    context.fillStyle = "#fff";
    if (world.state.winner !== null) context.fillText(`Player ${world.state.winner + 1} wins  (R to play again)`, view.width / 2, view.height / 3);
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
  addEventListener("message", (event) => {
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
  setInterval(() => {
    if (studio) window.parent.postMessage({ gse: "state", paused, cursor, length: history.length, watched: world.watched(), errors }, studio);
  }, 200);

  let written = JSON.stringify(saved);
  setInterval(() => {
    // Online, the world belongs to the server: this device's progress is left alone.
    if (files.remote) return;
    const next = world.saved();
    const text = JSON.stringify(next);
    if (text !== written && text !== "{}") (written = text), void store.set(STASH, next).catch(() => {});
  }, 2000);

  if (level.music && audio.has("music")) audio.music("music");
  loop.start();

  return {
    get world() { return world; },
    get errors() { return errors; },
    restart,
    seek,
    set paused(value: boolean) { paused = value; },
    stop: () => loop.stop(),
  };
}
