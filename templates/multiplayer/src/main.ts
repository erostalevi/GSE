import { createInput, createLoop, createScreen, isNative, nativeConfig, storage } from "@gse/runtime";
import { createNetClient, createRegionMenu, NetError, type Room } from "@gse/net";
import { FIELD, game, SIZE, type Input, type State } from "../shared/game.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const menu = element("menu");
const hud = element("hud");
const status = element("status");
const say = (text: string) => (status.textContent = text);

const config = nativeConfig()?.multiplayer;
const client = createNetClient({
  game,
  master: config?.master ?? "http://127.0.0.1:20090",
  allowCustomServer: config?.allowCustomServer,
  // In a plain browser there is no native storage.
  store: isNative()
    ? { get: (key) => storage.get(key), set: (key, value) => storage.set(key, value) }
    : {
        get: (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        set: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
      },
});

const screen = createScreen(element<HTMLCanvasElement>("game"), { width: FIELD, height: FIELD });
const input = createInput({
  left: ["ArrowLeft", "KeyA", "PadLeft"],
  right: ["ArrowRight", "KeyD", "PadRight"],
  up: ["ArrowUp", "KeyW", "PadUp"],
  down: ["ArrowDown", "KeyS", "PadDown"],
});

let room: Room<State, Input> | null = null;
const realtime = game.mode === "realtime";

function update() {
  if (!room) return;
  input.poll();
  const active = (action: "left" | "right" | "up" | "down") =>
    realtime ? input.isDown(action) : input.wasPressed(action);
  const dx = Number(active("right")) - Number(active("left"));
  const dy = Number(active("down")) - Number(active("up"));
  if (dx || dy) room.send({ dx, dy });
  input.endUpdate();
}

function render() {
  screen.clear("#1c1e2e");
  if (!room) return;
  const smooth = realtime ? room.smoothState() : room.state;
  for (const [id, player] of Object.entries(smooth.players)) {
    const mine = id === room.playerId;
    // Your own square uses the predicted position, so it reacts at once.
    const { x, y } = mine ? room.state.players[id] : player;
    screen.context.fillStyle = mine ? "#ffd166" : "#4ca0ff";
    screen.context.fillRect(x, y, SIZE, SIZE);
  }
  const latency = client.servers().find((s) => s.current)?.latency;
  hud.textContent = `Room ${room.code}  |  ${room.players.length} player(s)  |  ${latency ?? "?"} ms`;
}

createLoop({ update, render, updatesPerSecond: game.tickRate ?? 30, pauseWhenHidden: !realtime }).start();

async function enter(action: () => Promise<Room<State, Input>>) {
  say("Connecting...");
  try {
    room = await action();
    menu.hidden = true;
    hud.hidden = false;
    room.on((event) => {
      if (event !== "lost") return;
      room = null;
      menu.hidden = false;
      hud.hidden = true;
      say("Connection lost. Pick another region or create a new room.");
    });
  } catch (error) {
    say(error instanceof NetError ? `Could not enter: ${error.code}` : "Could not enter the room");
  }
}

element("create").addEventListener("click", () => enter(() => client.createRoom()));
element("join").addEventListener("click", () =>
  enter(() => client.joinRoom(element<HTMLInputElement>("code").value)),
);

createRegionMenu(client, element("region"));
client.start().then(
  () => say(client.servers().length ? "" : "No game servers are available"),
  () => say("Cannot reach the master server"),
);
