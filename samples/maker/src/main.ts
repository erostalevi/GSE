import {
  createAnimator, createAudio, createCamera, createEffects, createInput, createLoop, createSaves, createScreen,
  exportFile, importFile, loadAssets, openCamera, openMicrophone, parseAseprite, parseTilemap, type LevelData,
  type Tilemap,
} from "@gse/runtime";
import { COLUMNS, ROWS, SIZE, spawnHero, starterLevel, step, TILE, type PlayEvent } from "../shared/play.ts";
import heroData from "./assets/hero.json";
import heroUrl from "./assets/hero.png";
import tilesUrl from "./assets/tiles.png";
import coin from "./assets/coin.wav";
import die from "./assets/die.wav";
import jump from "./assets/jump.wav";
import land from "./assets/land.wav";
import music from "./assets/music.wav";
import spring from "./assets/spring.wav";
import win from "./assets/win.wav";

const WIDTH = 640;
const HEIGHT = 360;
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string) => (element("status").textContent = text);

const screen = createScreen(element<HTMLCanvasElement>("game"), { width: WIDTH, height: HEIGHT, pixelArt: true });
const camera = createCamera({
  width: WIDTH, height: HEIGHT, smoothing: 8, deadzone: { width: 60, height: 50 },
  bounds: { x: 0, y: 0, width: COLUMNS * SIZE, height: ROWS * SIZE },
});
const effects = createEffects();
const audio = createAudio();
const input = createInput({
  left: ["KeyA", "ArrowLeft", "PadLeft"],
  right: ["KeyD", "ArrowRight", "PadRight"],
  up: ["KeyW", "ArrowUp", "PadUp"],
  down: ["KeyS", "ArrowDown", "PadDown"],
  jump: ["Space", "KeyW", "ArrowUp", "Pad0"],
  paint: ["Mouse0"],
  erase: ["Mouse2"],
  mode: ["Tab", "Pad9"],
  undo: ["KeyZ"],
  selfie: ["KeyC"],
  voice: ["KeyV"],
  mute: ["KeyM"],
  debug: ["F3"],
  t1: ["Digit1"], t2: ["Digit2"], t3: ["Digit3"], t4: ["Digit4"], t5: ["Digit5"], t6: ["Digit6"], t7: ["Digit7"],
});
addEventListener("contextmenu", (event) => event.preventDefault());

interface SaveData { level: LevelData }
const saves = createSaves<SaveData>({ version: 1, defaults: () => ({ level: starterLevel().toJSON() }) });

const assets = await loadAssets({ hero: heroUrl, tiles: tilesUrl });
await audio.load({ coin, die, jump, land, music, spring, win });
audio.setVolume("music", 0.4);

const atlas = parseAseprite(heroData);
const animator = createAnimator(atlas, "idle");

let level: Tilemap = starterLevel();
let playing = false;
let map = level;
let hero = spawnHero();
let tile: number = TILE.ground;
const history: LevelData[] = [];
let stroke = false;
let head: HTMLCanvasElement | null = null;
let mic: Awaited<ReturnType<typeof openMicrophone>> | null = null;
let loud = false;
let debug = false;
let slot = "1";

const load = async () => {
  try {
    level = parseTilemap((await saves.load(slot)).level);
    if (level.width !== COLUMNS || level.height !== ROWS) throw new Error("the level has another size");
  } catch (error) {
    level = starterLevel();
    say(`Could not load slot ${slot}: ${(error as Error).message}`);
  }
  history.length = 0;
  setMode(false);
};
const changed = () => saves.autosave({ level: level.toJSON() }, slot, (error) => say(`Not saved: ${(error as Error).message}`));
const remember = () => {
  history.push(level.toJSON());
  if (history.length > 50) history.shift();
};

function restart() {
  map = parseTilemap(level.toJSON());
  hero = spawnHero();
  camera.lookAt(hero);
}

function setMode(play: boolean) {
  playing = play;
  if (play) restart();
  else map = level;
  audio.music(play ? "music" : null);
  document.querySelector<HTMLButtonElement>('[data-do="mode"]')!.textContent = play ? "Edit (Tab)" : "Play (Tab)";
  element("help").textContent = play
    ? "A/D run · Space or W jump · S drop through planks · reach the flag · F3 debug"
    : "Left click paint · right click erase · 1-7 tile · WASD move view · Tab play";
}

const actions: Record<string, () => unknown> = {
  mode: () => setMode(!playing),
  undo() {
    const previous = history.pop();
    if (!previous || playing) return;
    level = map = parseTilemap(previous);
    changed();
  },
  new() {
    if (playing) setMode(false);
    remember();
    level = map = starterLevel();
    changed();
    say("Starter level restored (Undo brings yours back)");
  },
  async export() {
    const saved = await exportFile(`level-${slot}.json`, JSON.stringify(level));
    say(saved ? "Level exported" : "");
  },
  async import() {
    const file = await importFile(["json"]);
    if (!file) return;
    const next = parseTilemap(JSON.parse(file.text));
    if (next.width !== COLUMNS || next.height !== ROWS) throw new Error("the level has another size");
    if (playing) setMode(false);
    remember();
    level = map = next;
    changed();
    say(`Loaded ${file.name}`);
  },
  async selfie() {
    say("Smile...");
    const webcam = await openCamera({ width: 320, height: 240 });
    try {
      await new Promise((resolve) => setTimeout(resolve, 700));
      const full = webcam.snapshot();
      const side = Math.min(full.width, full.height);
      head = document.createElement("canvas");
      head.width = head.height = 32;
      head.getContext("2d")!.drawImage(full, (full.width - side) / 2, (full.height - side) / 2, side, side, 0, 0, 32, 32);
      say("That is you");
    } finally {
      // The camera is only on while taking the picture.
      webcam.stop();
    }
  },
  async voice() {
    if (mic) {
      mic.stop();
      mic = null;
      return say("Microphone off");
    }
    mic = await openMicrophone(audio.context);
    say("Microphone on: shout to jump");
  },
  mute() {
    audio.muted = !audio.muted;
    say(audio.muted ? "Sound off" : "Sound on");
  },
};
const act = (name: string) =>
  Promise.resolve()
    .then(actions[name])
    .catch((error: Error) => say(error.message));

for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-do]")) {
  button.addEventListener("click", () => {
    button.blur();
    void act(button.dataset.do!);
  });
}
element<HTMLSelectElement>("slot").addEventListener("change", async (event) => {
  const select = event.target as HTMLSelectElement;
  select.blur();
  await saves.flush().catch((error: Error) => say(error.message));
  slot = select.value;
  await load();
});
addEventListener("pagehide", () => void saves.flush());

const burst = (color: string | string[], count = 10, gravity = 300) =>
  effects.burst(hero.x + hero.w / 2, hero.y + hero.h / 2, { color, count, gravity });

function react(event: PlayEvent) {
  audio.play(event, { vary: 0.06, volume: 0.8 });
  if (event === "jump") burst("#e9ecef", 5);
  if (event === "land") burst("#8a5a3b", 7);
  if (event === "spring") camera.shake(0.3);
  if (event === "coin") {
    burst(["#ffb703", "#ffe066"], 12, 0);
    effects.text(hero.x + 5, hero.y - 4, "+1", "#ffe066");
  }
  if (event === "die") {
    burst(["#ef476f", "#ffd166"], 30);
    camera.shake(0.8);
    effects.flash("#ef476f");
    restart();
  }
  if (event === "win") {
    burst(["#06d6a0", "#ffd166", "#4ca0ff", "#c77dff"], 60);
    effects.flash("#fff");
    say(`Level complete with ${hero.coins} coins`);
    setMode(false);
  }
}

function update(dt: number) {
  input.poll();
  for (const name of ["mode", "undo", "selfie", "voice", "mute"]) {
    if (input.wasPressed(name as "mode")) void act(name);
  }
  if (input.wasPressed("debug")) debug = !debug;
  const direction = (input.isDown("right") ? 1 : 0) - (input.isDown("left") ? 1 : 0);

  // A shout counts once, like a button press.
  const shout = (mic?.level() ?? 0) > 0.15;
  const shouted = shout && !loud;
  loud = shout;

  if (playing) {
    const events = step(map, hero, {
      move: direction,
      jumpPressed: input.wasPressed("jump") || shouted,
      jumpHeld: input.isDown("jump") || shout,
      down: input.isDown("down"),
    }, dt);
    for (const event of events) {
      react(event);
      // These reset the hero, so later events of this step no longer apply.
      if (event === "die" || event === "win") break;
    }
    animator.play(!hero.ground ? (hero.vy < 0 ? "jump" : "fall") : Math.abs(hero.vx) > 10 ? "run" : "idle");
    camera.follow({ x: hero.x + hero.w / 2, y: hero.y }, dt);
  } else {
    for (let i = 1; i <= 7; i++) if (input.wasPressed(`t${i}` as "t1")) tile = i;
    const vertical = (input.isDown("down") ? 1 : 0) - (input.isDown("up") ? 1 : 0);
    camera.lookAt({ x: camera.x + direction * 260 * dt, y: camera.y + vertical * 260 * dt });
    const painting = input.isDown("paint") || input.wasPressed("paint");
    const erasing = input.isDown("erase") || input.wasPressed("erase");
    if (painting || erasing) {
      const at = camera.toWorld(screen.toGame(input.pointer.x, input.pointer.y));
      const column = Math.floor(at.x / SIZE);
      const row = Math.floor(at.y / SIZE);
      const next = erasing ? TILE.empty : tile;
      if (map.get(column, row) !== next && column >= 0 && row >= 0 && column < COLUMNS && row < ROWS) {
        if (!stroke) remember();
        stroke = true;
        map.set(column, row, next);
        audio.play("land", { rate: erasing ? 0.8 : 1.6, volume: 0.4 });
        changed();
      }
    } else {
      stroke = false;
    }
    animator.play("idle");
  }
  animator.update(dt);
  effects.update(dt);
  camera.update(dt);
  input.endUpdate();
}

/** Position of each tile in tiles.png. */
const ART: Record<number, number> = { 1: 0, 2: 10, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6 };
let time = 0;

function drawTile(value: number, x: number, y: number) {
  const index = value === TILE.coin ? 6 + (Math.floor(time * 8) % 4) : ART[value];
  screen.context.drawImage(assets.image("tiles"), index * SIZE, 0, SIZE, SIZE, x, y, SIZE, SIZE);
}

function render() {
  const { context } = screen;
  time = performance.now() / 1000;
  screen.clear("#1d2440");
  camera.draw(context, () => {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLUMNS; c++) {
        const value = map.get(c, r);
        if (!value) continue;
        // Ground with ground above it is drawn as dirt.
        if (value === TILE.ground && map.get(c, r - 1) === TILE.ground) {
          context.drawImage(assets.image("tiles"), SIZE, 0, SIZE, SIZE, c * SIZE, r * SIZE, SIZE, SIZE);
        } else {
          drawTile(value, c * SIZE, r * SIZE);
        }
      }
    }
    const frame = animator.frame;
    context.save();
    context.translate(Math.round(hero.x + hero.w / 2), Math.round(hero.y + hero.h));
    if (hero.facing < 0) context.scale(-1, 1);
    context.drawImage(assets.image("hero"), frame.x, frame.y, frame.w, frame.h, -8, -19, 16, 20);
    if (head) context.drawImage(head, -6, -19, 12, 11);
    context.restore();
    effects.draw(context);
  });
  effects.drawFlash(context, WIDTH, HEIGHT);

  if (!playing) {
    context.fillStyle = "#0008";
    context.fillRect(WIDTH - 150, 26, 146, 22);
    for (let i = 1; i <= 7; i++) {
      const x = WIDTH - 148 + (i - 1) * 20;
      drawTile(i, x, 29);
      if (i === tile) {
        context.strokeStyle = "#fff";
        context.strokeRect(x - 0.5, 28.5, 17, 17);
      }
    }
  }
  if (mic) {
    context.fillStyle = "#06d6a0";
    context.fillRect(8, 30, Math.min(1, mic.level() * 4) * 100, 6);
  }
  if (debug) {
    context.fillStyle = "#fff";
    context.font = "10px monospace";
    context.fillText(`${Math.round(loop.fps)} fps  particles ${effects.count}  hero ${hero.x.toFixed(0)},${hero.y.toFixed(0)}  ${animator.clip}`, 8, 44);
  }
}

const loop = createLoop({ update, render });
await load();
say("");
loop.start();
// For automated checks while developing.
if (import.meta.env.DEV) Object.assign(window, { maker: { audio, animator, camera, effects, get hero() { return hero; }, get level() { return level; } } });
