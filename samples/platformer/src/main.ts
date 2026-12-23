import { clipboard, createInput, createLoop, createScreen, isNative, nativeConfig } from "@gse/runtime";
import { createNetClient, createRegionMenu, NetError, type Room } from "@gse/net";
import { game, KEY, PLAYER, type Input, type State } from "../shared/game.ts";
import { HEIGHT, SOLIDS, WIDTH } from "../shared/level.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string) => (element("status").textContent = text);
const COLORS = ["#ffd166", "#4ca0ff", "#ef476f", "#06d6a0", "#c77dff", "#ff9f1c", "#e9ecef", "#80ed99"];
const NAMES = ["Yellow", "Blue", "Red", "Green", "Purple", "Orange", "White", "Lime"];

const config = nativeConfig()?.multiplayer;
const client = createNetClient({ game, master: config?.master ?? "http://127.0.0.1:20090" });
const screen = createScreen(element<HTMLCanvasElement>("game"), { width: WIDTH, height: HEIGHT });
const input = createInput({
  left: ["KeyA", "ArrowLeft", "PadLeft"],
  right: ["KeyD", "ArrowRight", "PadRight"],
  up: ["KeyW", "Space", "ArrowUp", "Pad0"],
  down: ["KeyS", "ArrowDown", "PadDown"],
  dash: ["ShiftLeft", "ShiftRight", "Mouse2", "Pad1"],
  fire: ["Mouse0", "Pad7"],
});
addEventListener("contextmenu", (event) => event.preventDefault());

let room: Room<State, Input> | null = null;

function aimAngle(): number {
  const me = room!.state.players[room!.playerId];
  const mouse = screen.toGame(input.pointer.x, input.pointer.y);
  return Math.atan2(mouse.y - (me.y + PLAYER.h / 2), mouse.x - (me.x + PLAYER.w / 2));
}

function update() {
  if (!room?.state?.players[room.playerId]) return;
  input.poll();
  let keys = 0;
  // A tap shorter than one update still counts.
  for (const action of ["left", "right", "up", "down", "dash", "fire"] as const) {
    if (input.isDown(action) || input.wasPressed(action)) keys |= KEY[action];
  }
  room.send({ keys, aim: aimAngle() });
  input.endUpdate();
}

function render() {
  const { context } = screen;
  screen.clear("#171a2b");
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
    context.fillStyle = color;
    context.globalAlpha = real.dash > 0 ? 0.55 : 1;
    context.fillRect(x, y, PLAYER.w, PLAYER.h);
    context.globalAlpha = 1;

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

  const me = latest.players[room.playerId];
  if (me.dead > 0) {
    context.fillStyle = "#fff";
    context.font = "20px sans-serif";
    context.textAlign = "center";
    context.fillText(`Back in ${me.dead.toFixed(1)}`, WIDTH / 2, HEIGHT / 2);
  }

  element("room").textContent = `Room ${room.code}`;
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
    room.on((event) => {
      if (event !== "lost") return;
      room = null;
      show(false);
      say("Connection lost.");
    });
  } catch (error) {
    say(error instanceof NetError ? `Could not enter: ${error.code}` : "Could not enter the room");
  }
}

element("create").addEventListener("click", () => enter(() => client.createRoom()));
element("join").addEventListener("click", () => enter(() => client.joinRoom(element<HTMLInputElement>("code").value)));
element("copy").addEventListener("click", (event) => {
  (event.currentTarget as HTMLElement).blur();
  if (room && isNative()) void clipboard.write(room.code);
});

createRegionMenu(client, element("region"));
client.start().then(
  () => say(client.servers().length ? "" : "No game servers are available"),
  () => say("Cannot reach the master server"),
);
