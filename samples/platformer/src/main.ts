import {
  clipboard, createAnimator, createAudio, createCamera, createEffects, createInput, createLoop, createScreen,
  isNative, loadAssets, nativeConfig, parseAseprite,
} from "@gse/runtime";
import heroData from "./assets/hero.json";
import heroUrl from "./assets/hero.png";
import dash from "./assets/dash.wav";
import die from "./assets/die.wav";
import hit from "./assets/hit.wav";
import jump from "./assets/jump.wav";
import music from "./assets/music.wav";
import shoot from "./assets/shoot.wav";
import { createNetClient, createRegionMenu, NetError, type Room } from "@gse/net";
import { game, KEY, PLAYER, type Input, type State } from "../shared/game.ts";
import { HEIGHT, SOLIDS, WIDTH } from "../shared/level.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string) => (element("status").textContent = text);
const COLORS = ["#ffd166", "#4ca0ff", "#ef476f", "#06d6a0", "#c77dff", "#ff9f1c", "#e9ecef", "#80ed99"];
const NAMES = ["Yellow", "Blue", "Red", "Green", "Purple", "Orange", "White", "Lime"];

const config = nativeConfig()?.multiplayer;
const client = createNetClient({ game, master: config?.master ?? "http://127.0.0.1:20090" });
const screen = createScreen(element<HTMLCanvasElement>("game"), { width: WIDTH, height: HEIGHT, pixelArt: true });
const input = createInput({
  left: ["KeyA", "ArrowLeft", "PadLeft"],
  right: ["KeyD", "ArrowRight", "PadRight"],
  up: ["KeyW", "Space", "ArrowUp", "Pad0"],
  down: ["KeyS", "ArrowDown", "PadDown"],
  dash: ["ShiftLeft", "ShiftRight", "Mouse2", "Pad1"],
  fire: ["Mouse0", "Pad7"],
  mute: ["KeyM"],
});
addEventListener("contextmenu", (event) => event.preventDefault());

let room: Room<State, Input> | null = null;

const assets = await loadAssets({ hero: heroUrl });
const audio = createAudio();
await audio.load({ dash, die, hit, jump, music, shoot });
audio.setVolume("music", 0.3);
const effects = createEffects();
const camera = createCamera({ width: WIDTH, height: HEIGHT });
const atlas = parseAseprite(heroData);
const animators = new Map<string, { animator: ReturnType<typeof createAnimator<string>>; hurt: number }>();
const animated = (id: string) => {
  let found = animators.get(id);
  if (!found) animators.set(id, (found = { animator: createAnimator(atlas, "idle"), hurt: 0 }));
  return found;
};

function react(name: string, { x, y, id }: { x: number; y: number; id: string }) {
  // Heard from where it happened.
  audio.play(name, { pan: (x / WIDTH) * 1.6 - 0.8, vary: 0.08, volume: name === "shoot" ? 0.5 : 0.8 });
  if (name === "jump") effects.burst(x, y + PLAYER.h / 2, { color: "#e9ecef", count: 5, gravity: 300 });
  if (name === "dash") effects.burst(x, y, { color: "#8ecae6", count: 10 });
  if (name === "hit") {
    animated(id).hurt = 0.2;
    effects.burst(x, y, { color: "#ef476f", count: 8, gravity: 300 });
    effects.text(x, y - 14, "-1", "#ff8fa3");
  }
  if (name === "die") {
    effects.burst(x, y, { color: ["#ef476f", "#ffd166", "#fff"], count: 40, speed: [60, 200], gravity: 300 });
    camera.shake(0.6);
    if (id === room?.playerId) effects.flash("#ef476f");
  }
}

function aimAngle(): number {
  const me = room!.state.players[room!.playerId];
  const mouse = screen.toGame(input.pointer.x, input.pointer.y);
  return Math.atan2(mouse.y - (me.y + PLAYER.h / 2), mouse.x - (me.x + PLAYER.w / 2));
}

function update(dt: number) {
  input.poll();
  effects.update(dt);
  camera.update(dt);
  if (input.wasPressed("mute")) audio.muted = !audio.muted;
  if (!room?.state?.players[room.playerId]) return input.endUpdate();
  for (const [id, p] of Object.entries(room.state.players)) {
    const entry = animated(id);
    entry.hurt = Math.max(0, entry.hurt - dt);
    entry.animator.play(
      entry.hurt > 0 ? "hurt" : p.dash > 0 ? "dash" : p.wall !== 0 && p.vy > 0 ? "wall"
        : !p.ground ? (p.vy < 0 ? "jump" : "fall") : Math.abs(p.vx) > 10 ? "run" : "idle",
    );
    entry.animator.update(dt);
  }
  let keys = 0;
  // A tap shorter than one update still counts.
  for (const action of ["left", "right", "up", "down", "dash", "fire"] as const) {
    if (input.isDown(action) || input.wasPressed(action)) keys |= KEY[action];
  }
  room.send({ keys, aim: aimAngle() });
  input.endUpdate();
}

function render() {
  screen.clear("#171a2b");
  camera.draw(screen.context, scene);
  effects.drawFlash(screen.context, WIDTH, HEIGHT);
}

function scene() {
  const { context } = screen;
  context.fillStyle = "#3d4266";
  for (const s of SOLIDS) context.fillRect(s.x, s.y, s.w, s.h);
  if (!room?.state?.players[room.playerId]) return;

  const latest = room.state;
  const smooth = room.smoothState();

  context.fillStyle = "#fff";
  for (const bullet of Object.values(smooth.bullets)) context.fillRect(bullet.x - 2, bullet.y - 2, 4, 4);

  for (const [id, other] of Object.entries(smooth.players)) {
    const mine = id === room.playerId;
    const real = latest.players[id];
    if (!real || real.dead > 0) continue;
    // Your own player is predicted; the others are blended between snapshots.
    const { x, y } = mine ? real : other;
    const color = COLORS[real.color];
    const frame = animated(id).animator.frame;
    context.save();
    context.globalAlpha = real.dash > 0 ? 0.6 : 1;
    context.translate(Math.round(x + PLAYER.w / 2), Math.round(y + PLAYER.h));
    // Sliding faces away from the wall.
    if ((real.wall !== 0 ? -real.wall : real.facing) < 0) context.scale(-1, 1);
    // One row per colour in the sheet.
    context.drawImage(assets.image("hero"), frame.x, real.color * frame.h, frame.w, frame.h, -8, -19, frame.w, frame.h);
    context.restore();

    const aim = mine ? aimAngle() : real.aim;
    const cx = x + PLAYER.w / 2;
    const cy = y + PLAYER.h / 2;
    context.strokeStyle = "#fff";
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(cx + Math.cos(aim) * 5, cy + Math.sin(aim) * 5);
    context.lineTo(cx + Math.cos(aim) * 15, cy + Math.sin(aim) * 15);
    context.stroke();

    for (let i = 0; i < PLAYER.health; i++) {
      context.fillStyle = i < real.health ? color : "#555";
      context.fillRect(x + i * 4.5, y - 6, 3, 3);
    }
    if (mine) {
      context.fillStyle = "#fff";
      context.fillRect(cx - 1, y - 11, 2, 3);
    }
  }

  effects.draw(context);
  context.fillStyle = "#fff";
  context.font = "9px sans-serif";
  context.textAlign = "center";
  for (const [id, other] of Object.entries(smooth.players)) {
    const real = latest.players[id];
    if (real && real.dead === 0 && id !== room.playerId) context.fillText(room.names[id] ?? "", other.x + PLAYER.w / 2, other.y - 9);
  }

  const me = latest.players[room.playerId];
  if (me.dead > 0) {
    context.fillStyle = "#fff";
    context.font = "20px sans-serif";
    context.textAlign = "center";
    context.fillText(`Back in ${me.dead.toFixed(1)}`, WIDTH / 2, HEIGHT / 2);
  }

  element("room").textContent = `Room ${room.code} · ${room.ping} ms`;
  element("scores").textContent = Object.values(latest.players)
    .map((p) => `${NAMES[p.color]}${p === me ? " (you)" : ""}: ${p.score}`)
    .join("   ");
}

createLoop({ update, render, updatesPerSecond: game.tickRate, pauseWhenHidden: false }).start();

function show(inRoom: boolean) {
  element("menu").hidden = inRoom;
  element("hud").hidden = !inRoom;
}

async function enter(action: () => Promise<Room<State, Input>>) {
  say("Connecting...");
  (document.activeElement as HTMLElement | null)?.blur();
  try {
    room = await action();
    say("");
    show(true);
    audio.music("music");
    room.onEvent(({ name, data }) => react(name, data as { x: number; y: number; id: string }));
    room.on((event) => {
      if (event !== "lost") return;
      room = null;
      animators.clear();
      audio.music(null);
      show(false);
      say("Connection lost.");
    });
  } catch (error) {
    say(error instanceof NetError ? `Could not enter: ${error.code}` : "Could not enter the room");
  }
}

const name = () => element<HTMLInputElement>("name").value;
element("quick").addEventListener("click", () => enter(() => client.quickMatch({ name: name() })));
element("create").addEventListener("click", () => enter(() => client.createRoom({ name: name() })));
element("join").addEventListener("click", () =>
  enter(() => client.joinRoom(element<HTMLInputElement>("code").value, { name: name() })),
);
element("copy").addEventListener("click", (event) => {
  (event.currentTarget as HTMLElement).blur();
  if (room && isNative()) void clipboard.write(room.code);
});

createRegionMenu(client, element("region"));
client.start().then(
  () => say(client.servers().length ? "" : "No game servers are available"),
  () => say("Cannot reach the master server"),
);
