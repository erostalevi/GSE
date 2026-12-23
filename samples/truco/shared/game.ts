/**
 * Truco soldado, 1 against 1. The server runs these rules. `legal` is the single
 * source of truth for what a player may do; the client uses it to show buttons.
 */
import { defineGame } from "@gse/net";
import {
  envidoPoints, florPoints, handWinner, hasFlor, shuffledDeck, strength, TARGET, type Card,
} from "./rules.ts";

export const ACTIONS = [
  "play", "truco", "envido", "real", "falta", "flor", "accept", "decline", "fold", "rematch",
] as const;
export type Action = (typeof ACTIONS)[number];
export interface Input {
  type: Action;
  /** Position in your hand, for "play". */
  card?: number;
}

export interface Trick {
  cards: Record<string, Card>;
  /** Undefined while in progress, null when tied. */
  winner?: string | null;
}

export interface State {
  players: Record<string, { score: number; hand: Card[]; cards: number }>;
  mano: string;
  turn: string;
  lead: string;
  vira: Card | null;
  tricks: Trick[];
  /** Points the hand is worth, who made the last accepted call, and a call awaiting an answer. */
  truco: { value: number; by: string | null; pending: { by: string; value: number } | null };
  envido: {
    done: boolean;
    calls: ("envido" | "real" | "falta")[];
    pending: { by: string; stake: number; refused: number } | null;
  };
  previous: { tricks: Trick[]; winner: string; points: number } | null;
  log: { by: string; text: string }[];
  winner: string | null;
}

const ids = (state: State) => Object.keys(state.players);
const other = (state: State, id: string) => ids(state).find((p) => p !== id)!;
const note = (state: State, by: string, text: string) => void (state.log = [...state.log.slice(-4), { by, text }]);

function deal(state: State, mano: string) {
  const deck = shuffledDeck();
  for (const player of Object.values(state.players)) {
    player.hand = deck.splice(0, 3);
    player.cards = 3;
  }
  Object.assign(state, {
    mano, turn: mano, lead: mano,
    vira: deck[0],
    tricks: [{ cards: {} }],
    truco: { value: 1, by: null, pending: null },
    envido: { done: false, calls: [], pending: null },
  });
}

/** Adds points and ends the match at once when someone reaches the target. */
function award(state: State, id: string, amount: number): boolean {
  const player = state.players[id];
  player.score = Math.min(TARGET, player.score + amount);
  if (player.score >= TARGET) state.winner = id;
  return state.winner !== null;
}

function endHand(state: State, winner: string, amount: number) {
  state.previous = { tricks: state.tricks, winner, points: amount };
  note(state, winner, `took the hand (+${amount})`);
  if (!award(state, winner, amount)) deal(state, other(state, state.mano));
}

const holds = (state: State, id: string) => state.players[id].hand;
/** Envido and flor belong to the first trick, before you play your card. */
const beforeFirstCard = (state: State, id: string) =>
  !state.envido.done && state.tricks.length === 1 && !state.tricks[0].cards[id] && state.truco.value === 1;

export function legal(state: State, id: string): Action[] {
  if (!state.players[id] || ids(state).length < 2) return [];
  if (state.winner) return ["rematch"];
  const early = beforeFirstCard(state, id);
  const flor = early && hasFlor(holds(state, id));
  const { pending } = state.envido;

  if (pending) {
    if (pending.by === id) return [];
    // A flor beats any envido.
    if (flor) return ["flor"];
    const actions: Action[] = ["accept", "decline"];
    const { calls } = state.envido;
    if (!calls.includes("falta")) {
      if (!calls.includes("real")) {
        if (calls.length < 2) actions.push("envido");
        actions.push("real");
      }
      actions.push("falta");
    }
    return actions;
  }

  // "Envido comes first": it may answer a truco called before you played.
  const envido: Action[] = flor ? ["flor"] : early ? ["envido", "real", "falta"] : [];
  const call = state.truco.pending;
  if (call) {
    if (call.by === id) return [];
    return ["accept", "decline", ...(call.value < 4 ? (["truco"] as Action[]) : []), ...envido];
  }
  if (state.turn !== id) return [];
  const raise = state.truco.value < 4 && state.truco.by !== id;
  return ["play", ...(raise ? (["truco"] as Action[]) : []), ...envido, "fold"];
}

function playCard(state: State, id: string, index: number) {
  const hand = holds(state, id);
  const trick = state.tricks[state.tricks.length - 1];
  const [card] = hand.splice(index, 1);
  state.players[id].cards = hand.length;
  trick.cards[id] = card;
  const rival = other(state, id);
  if (!trick.cards[rival]) return void (state.turn = rival);

  const difference = strength(card, state.vira!) - strength(trick.cards[rival], state.vira!);
  trick.winner = difference === 0 ? null : difference > 0 ? id : rival;
  const winner = handWinner(state.tricks.map((t) => t.winner!), state.mano);
  if (winner) return endHand(state, winner, state.truco.value);
  state.lead = state.turn = trick.winner ?? state.lead;
  state.tricks.push({ cards: {} });
}

function scoreFlor(state: State, id: string) {
  const rival = other(state, id);
  state.envido = { done: true, calls: [], pending: null };
  if (!hasFlor(holds(state, rival))) {
    note(state, id, "called Flor (+3)");
    return void award(state, id, 3);
  }
  const [mine, theirs] = [florPoints(holds(state, id)), florPoints(holds(state, rival))];
  const winner = mine > theirs || (mine === theirs && state.mano === id) ? id : rival;
  note(state, winner, `won the Flor, ${Math.max(mine, theirs)} against ${Math.min(mine, theirs)} (+6)`);
  award(state, winner, 6);
}

function callEnvido(state: State, id: string, type: "envido" | "real" | "falta") {
  const current = state.envido.pending?.stake ?? 0;
  const leader = Math.max(...Object.values(state.players).map((p) => p.score));
  const stake = type === "falta" ? TARGET - leader : current + (type === "envido" ? 2 : 3);
  state.envido.calls.push(type);
  state.envido.pending = { by: id, stake, refused: current || 1 };
  note(state, id, `called ${{ envido: "Envido", real: "Real envido", falta: "Falta envido" }[type]}`);
}

function answerEnvido(state: State, id: string, accepted: boolean) {
  const { by, stake, refused } = state.envido.pending!;
  state.envido = { done: true, calls: state.envido.calls, pending: null };
  if (!accepted) {
    note(state, id, `refused (+${refused} to the caller)`);
    return void award(state, by, refused);
  }
  const [theirs, mine] = [envidoPoints(holds(state, by)), envidoPoints(holds(state, id))];
  const winner = theirs > mine || (theirs === mine && state.mano === by) ? by : id;
  note(state, winner, `won the Envido, ${Math.max(mine, theirs)} against ${Math.min(mine, theirs)} (+${stake})`);
  award(state, winner, stake);
}

export const game = defineGame<State, Input>({
  id: "truco-soldado",
  version: "1",
  mode: "turn",
  maxPlayers: 2,
  setup: () => ({
    players: {}, mano: "", turn: "", lead: "", vira: null, tricks: [],
    truco: { value: 1, by: null, pending: null },
    envido: { done: false, calls: [], pending: null },
    previous: null, log: [], winner: null,
  }),
  join(state, id) {
    state.players[id] = { score: 0, hand: [], cards: 0 };
    if (ids(state).length === 2) deal(state, ids(state)[0]);
  },
  leave(state, id) {
    delete state.players[id];
    for (const player of Object.values(state.players)) Object.assign(player, { score: 0, hand: [], cards: 0 });
    Object.assign(state, { vira: null, tricks: [], previous: null, log: [], winner: null });
  },
  parseInput(raw) {
    const input = raw as Partial<Input> | null;
    if (!input || !ACTIONS.includes(input.type as Action)) return null;
    if (input.type !== "play") return { type: input.type! };
    return [0, 1, 2].includes(input.card as number) ? { type: "play", card: input.card } : null;
  },
  applyInput(state, id, { type, card }) {
    if (!legal(state, id).includes(type)) return;
    switch (type) {
      case "play":
        if (card! < holds(state, id).length) playCard(state, id, card!);
        return;
      case "truco": {
        const call = state.truco.pending;
        // Raising an open call accepts it first.
        if (call) Object.assign(state.truco, { value: call.value, by: call.by });
        const value = state.truco.value + 1;
        state.truco.pending = { by: id, value };
        note(state, id, `called ${["Truco", "Retruco", "Vale quatro"][value - 2]}!`);
        return;
      }
      case "envido":
      case "real":
      case "falta":
        return callEnvido(state, id, type);
      case "flor":
        return scoreFlor(state, id);
      case "accept": {
        if (state.envido.pending) return answerEnvido(state, id, true);
        const { by, value } = state.truco.pending!;
        state.truco = { value, by, pending: null };
        note(state, id, `said Quero (hand worth ${value})`);
        return;
      }
      case "decline":
        if (state.envido.pending) return answerEnvido(state, id, false);
        note(state, id, "said Não quero");
        return endHand(state, state.truco.pending!.by, state.truco.value);
      case "fold":
        note(state, id, "folded");
        return endHand(state, other(state, id), state.truco.value);
      case "rematch": {
        for (const player of Object.values(state.players)) player.score = 0;
        Object.assign(state, { winner: null, previous: null, log: [] });
        return deal(state, other(state, state.mano));
      }
    }
  },
  // The opponent's cards are never sent: only how many they hold.
  view(state, viewer) {
    return {
      ...state,
      players: Object.fromEntries(
        Object.entries(state.players).map(([id, p]) => [id, id === viewer ? p : { ...p, hand: [] }]),
      ),
    };
  },
});
