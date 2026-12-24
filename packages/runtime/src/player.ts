/**
 * Runs a Studio project in the browser: loads its files, draws the world, reads players'
 * input and offers pause, step, rewind and live tuning. A game's main file only calls
 * `runGame`.
 */
import { createAudio } from "./audio.ts";
import { createCamera } from "./camera.ts";
import { parseEffects, parseFighter, parseLevel, parseObjectType, parseRows, parseSheet, type Sheet } from "./formats.ts";
import { createEffects } from "./fx.ts";
import { createInput } from "./input.ts";
import { createLoop } from "./loop.ts";
import { defaultStore } from "./save.ts";
import { createScreen } from "./screen.ts";
import { clipFrame, createWorld, TICKS, type Buttons, type Output, type ScriptModule, type WorldObject, type WorldState } from "./world.ts";

export interface GameFiles {
  /** `import.meta.glob` results, keyed by path: levels, objects, fighters, sheets, fx. */
  json: Record<string, unknown>;
  assets: Record<string, string>;
  scripts: Record<string, ScriptModule>;
  /** Level to open when the address does not name one. */
  start: string;
  view?: { width: number; height: number };
  players?: number;
  canvas?: HTMLCanvasElement;
  /** Pass `import.meta.hot` to keep the match while code is edited. */
  hot?: { on(event: string, run: () => void): void };
}

const HISTORY = TICKS * 10;
const STASH = "gse:state";
const TINTS = ["", "#7f9cff", "#7bd88f", "#c792ea"];

/** "../levels/arena.level.json" with folder "levels" gives "arena". */
function byName<T>(files: Record<string, unknown>, folder: string, suffix: string, parse: (v: unknown, where: string) => T) {
  const out: Record<string, T> = {};
  for (const [path, data] of Object.entries(files)) {
    const match = new RegExp(`(?:^|/)${folder}/(.+)\\.${suffix}\\.json$`).exec(path);
    if (match) out[match[1]] = parse(data, `${folder}/${match[1]}`);
  }
  return out;
}

export async function runGame(files: GameFiles) {
  const query = new URLSearchParams(location.search);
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
  const canvas = files.canvas ?? document.body.appendChild(document.createElement("canvas"));
  const screen = createScreen(canvas, { ...view, pixelArt: true });
  const size = { width: level.width * level.tileSize, height: level.height * level.tileSize };
  const camera = createCamera({ ...view, bounds: { x: 0, y: 0, ...size }, smoothing: 6 });
  const particles = createEffects();

  const store = defaultStore();
  const saved = ((await store.get(STASH).catch(() => null)) ?? {}) as Record<string, unknown>;
  const make = () => createWorld({ level, types, fighters, sheets, scripts, players: files.players ?? 2, seed: 1 + Math.floor(Math.random() * 1e6), saved, onError: fail });
  let world = make();

  // Put a match back after a code change reloaded the page.
  try {
    const kept = JSON.parse(sessionStorage.getItem(STASH) ?? "null") as { level: string; state: WorldState } | null;
    if (kept?.level === levelName && kept.state.objects.every((o) => types[o.type])) world.restore(kept.state);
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
    pause: ["KeyP"], step: ["KeyO"], back: ["BracketLeft"], forward: ["BracketRight"], boxes: ["KeyB"], restart: ["KeyR"], mute: ["KeyM"],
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
    world = make();
    history = [];
    cursor = -1;
  }

  function update(dt: number) {
    input.poll();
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

  // Tiles do not move, so draw each layer once.
  const layers = level.layers.map((layer) => {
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

  function drawObject(object: WorldObject) {
    if (!object.visible) return;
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
