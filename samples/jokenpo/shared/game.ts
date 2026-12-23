/** Rock, paper, scissors for two. The server runs these rules; the pick stays secret until both chose. */
import { defineGame } from "@gse/net";

export const PICKS = ["rock", "paper", "scissors"] as const;
export type Pick = (typeof PICKS)[number];

const BEATS: Record<Pick, Pick> = { rock: "scissors", paper: "rock", scissors: "paper" };

export interface State {
  players: Record<string, { pick: Pick | "hidden" | null; score: number }>;
  round: number;
  last: { picks: Record<string, Pick>; winner: string | null } | null;
}

export const game = defineGame<State, Pick>({
  id: "jokenpo",
  version: "1",
  mode: "turn",
  maxPlayers: 2,
  setup: () => ({ players: {}, round: 1, last: null }),
  join(state, id) {
    state.players[id] = { pick: null, score: 0 };
  },
  leave(state, id) {
    delete state.players[id];
    // A new opponent starts a fresh match.
    for (const player of Object.values(state.players)) Object.assign(player, { pick: null, score: 0 });
    Object.assign(state, { round: 1, last: null });
  },
  parseInput: (raw) => (PICKS.includes(raw as Pick) ? (raw as Pick) : null),
  applyInput(state, id, pick) {
    const ids = Object.keys(state.players);
    const me = state.players[id];
    // No picking alone, and no changing your mind.
    if (ids.length < 2 || !me || me.pick) return;
    me.pick = pick;
    const [a, b] = ids;
    const first = state.players[a].pick as Pick | null;
    const second = state.players[b].pick as Pick | null;
    if (!first || !second) return;
    const winner = first === second ? null : BEATS[first] === second ? a : b;
    if (winner) state.players[winner].score++;
    state.last = { picks: { [a]: first, [b]: second }, winner };
    state.round++;
    state.players[a].pick = state.players[b].pick = null;
  },
  // What one player receives: the opponent's pick is never sent before the reveal.
  view(state, viewer) {
    return {
      ...state,
      players: Object.fromEntries(
        Object.entries(state.players).map(([id, p]) => [
          id,
          { ...p, pick: id !== viewer && p.pick ? "hidden" : p.pick },
        ]),
      ),
    };
  },
});
