import { clipboard, isNative, nativeConfig } from "@gse/runtime";
import { createNetClient, createRegionMenu, NetError, type Room } from "@gse/net";
import { game, legal, type Action, type Input, type State } from "../shared/game.ts";
import { envidoPoints, manilhaRank, type Card } from "../shared/rules.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const say = (text: string) => (element("status").textContent = text);
const SUIT = { c: "♣", h: "♥", s: "♠", d: "♦" };
const LABEL: Record<Exclude<Action, "play">, string> = {
  truco: "Truco!", envido: "Envido", real: "Real envido", falta: "Falta envido", flor: "Flor",
  accept: "Quero", decline: "Não quero", fold: "Fold", rematch: "Rematch",
};

const config = nativeConfig()?.multiplayer;
const client = createNetClient({ game, master: config?.master ?? "http://127.0.0.1:20090" });
let room: Room<State, Input> | null = null;

function show(inRoom: boolean) {
  element("menu").hidden = inRoom;
  element("table").hidden = !inRoom;
}

function cardElement(card: Card | null, vira: Card | null, tag: "div" | "button" = "div") {
  const node = document.createElement(tag);
  node.className = "card";
  if (!card) node.classList.add("back");
  else {
    node.textContent = `${card.r}${SUIT[card.s]}`;
    if (card.s === "h" || card.s === "d") node.classList.add("red");
    if (vira && card.r === manilhaRank(vira)) node.classList.add("manilha");
  }
  return node;
}

function slot(title: string, ...nodes: HTMLElement[]) {
  const wrapper = document.createElement("div");
  wrapper.className = "slot";
  wrapper.append(...nodes, title);
  return wrapper;
}

function button(text: string, click: () => void) {
  const node = document.createElement("button");
  node.textContent = text;
  node.addEventListener("click", click);
  return node;
}

function render() {
  if (!room) return;
  const state = room.state;
  const id = room.playerId;
  const me = state.players[id];
  const rivalId = Object.keys(state.players).find((p) => p !== id);
  const rival = rivalId ? state.players[rivalId] : null;
  const who = (player: string) => (player === id ? "You" : "Opponent");
  const actions = legal(state, id);

  element("code-label").textContent = room.code;
  element("score").textContent = `You ${me?.score ?? 0} : ${rival?.score ?? 0} Opponent`;
  element("rival").replaceChildren(...Array.from({ length: rival?.cards ?? 0 }, () => cardElement(null, null)));
  element("vira").replaceChildren(
    ...(state.vira ? [cardElement(state.vira, null), document.createTextNode("vira")] : []),
  );

  // Between hands, keep the last one on the table until the first new card.
  const fresh = state.tricks.length === 1 && Object.keys(state.tricks[0].cards).length === 0;
  const tricks = fresh && state.previous ? state.previous.tricks : state.tricks;
  element("tricks").replaceChildren(
    ...tricks.flatMap((trick) =>
      Object.entries(trick.cards).map(([player, card]) => {
        const node = slot(who(player), cardElement(card, fresh && state.previous ? null : state.vira));
        if (fresh && state.previous) node.style.opacity = "0.45";
        return node;
      }),
    ),
  );

  element("hand").replaceChildren(
    ...(me?.hand ?? []).map((card, index) => {
      const node = cardElement(card, state.vira, "button") as HTMLButtonElement;
      node.disabled = !actions.includes("play");
      node.addEventListener("click", () => room?.send({ type: "play", card: index }));
      return node;
    }),
  );
  element("actions").replaceChildren(
    ...actions
      .filter((a): a is Exclude<Action, "play"> => a !== "play")
      .map((type) => button(type === "truco" ? (["Truco!", "Retruco!", "Vale quatro!"][(state.truco.pending?.value ?? state.truco.value) - 1] ?? LABEL.truco) : LABEL[type], () => room?.send({ type }))),
  );

  element("message").textContent = !rival
    ? "Waiting for an opponent..."
    : state.winner
      ? `${state.winner === id ? "You won" : "You lost"} the match!`
      : `${actions.length ? "Your move" : "Opponent's move"}. Hand worth ${state.truco.value}. ${who(state.mano)} ${state.mano === id ? "are" : "is"} mano.` +
        (actions.includes("envido") || actions.includes("accept") ? ` Your envido: ${envidoPoints(me.hand)}.` : "");

  element("log").replaceChildren(
    ...state.log.map((entry) => {
      const line = document.createElement("div");
      line.textContent = `${who(entry.by)} ${entry.text}`;
      return line;
    }),
  );
}

async function enter(action: () => Promise<Room<State, Input>>) {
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

createRegionMenu(client, element("region"));
client.start().then(
  () => say(client.servers().length ? "" : "No game servers are available"),
  () => say("Cannot reach the master server"),
);
