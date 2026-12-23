import { clipboard, isNative, nativeConfig } from "@gse/runtime";
import { createNetClient, createRegionMenu, NetError, type Room } from "@gse/net";
import { game, type Pick, type State } from "../shared/game.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string) => (element("status").textContent = text);
const ICON: Record<Pick, string> = { rock: "✊", paper: "✋", scissors: "✌️" };

const config = nativeConfig()?.multiplayer;
const client = createNetClient({ game, master: config?.master ?? "http://127.0.0.1:20090" });
const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-pick]")];
let room: Room<State, Pick> | null = null;

function show(inRoom: boolean) {
  element("menu").hidden = inRoom;
  element("table").hidden = !inRoom;
}

function render() {
  if (!room) return;
  const state = room.state;
  const me = state.players[room.playerId];
  const other = Object.entries(state.players).find(([id]) => id !== room!.playerId)?.[1];
  element("code-label").textContent = room.code;
  element("score").textContent = `${me?.score ?? 0} : ${other?.score ?? 0}`;
  element("message").textContent = !other
    ? "Waiting for an opponent..."
    : me.pick
      ? `You picked ${ICON[me.pick as Pick]}. Waiting...`
      : other.pick
        ? "Opponent has picked. Your turn!"
        : `Round ${state.round}: pick one`;
  for (const button of buttons) button.disabled = !other || Boolean(me?.pick);

  const last = state.last;
  if (!last) return void (element("last").textContent = "");
  const mine = last.picks[room.playerId];
  const theirs = Object.entries(last.picks).find(([id]) => id !== room!.playerId)?.[1];
  if (!mine || !theirs) return;
  const result = last.winner === null ? "Draw" : last.winner === room.playerId ? "You won" : "You lost";
  element("last").textContent = `Last round: ${ICON[mine]} vs ${ICON[theirs]}. ${result}.`;
}

async function enter(action: () => Promise<Room<State, Pick>>) {
  say("Connecting...");
  try {
    room = await action();
    say("");
    show(true);
    room.on((event) => {
      if (event !== "lost") return render();
      room = null;
      show(false);
      say("Connection lost.");
    });
    render();
  } catch (error) {
    say(error instanceof NetError ? `Could not enter: ${error.code}` : "Could not enter the room");
  }
}

element("create").addEventListener("click", () => enter(() => client.createRoom()));
element("join").addEventListener("click", () => enter(() => client.joinRoom(element<HTMLInputElement>("code").value)));
element("leave").addEventListener("click", () => {
  room?.leave();
  room = null;
  show(false);
});
element("copy").addEventListener("click", () => {
  if (room && isNative()) void clipboard.write(room.code);
});
for (const button of buttons) {
  button.addEventListener("click", () => room?.send(button.dataset.pick as Pick));
}

createRegionMenu(client, element("region"));
client.start().then(
  () => say(client.servers().length ? "" : "No game servers are available"),
  () => say("Cannot reach the master server"),
);
