/** The rules, used by the server (for real) and the client (to predict). No DOM, Node or network here. */
import { defineGame } from "@gse/net";

export const FIELD = 320;
export const SIZE = 16;
const SPEED = 120;
const STEP = 16;

export interface State {
  players: Record<string, { x: number; y: number }>;
}

export interface Input {
  dx: number;
  dy: number;
}

const mode = "{{pace}}" as "turn" | "realtime";
const inside = (value: number) => Math.min(FIELD - SIZE, Math.max(0, value));
const isStep = (value: unknown) => value === -1 || value === 0 || value === 1;

export const game = defineGame<State, Input>({
  id: "{{name}}",
  // Raise this when the rules change: older clients are then refused.
  version: "1",
  mode,
  maxPlayers: 8,
  setup: () => ({ players: {} }),
  join(state, id) {
    const taken = Object.keys(state.players).length;
    state.players[id] = { x: 24 + taken * 32, y: FIELD / 2 };
  },
  leave(state, id) {
    delete state.players[id];
  },
  parseInput(raw) {
    const input = raw as Partial<Input> | null;
    return input && isStep(input.dx) && isStep(input.dy) ? { dx: input.dx!, dy: input.dy! } : null;
  },
  applyInput(state, id, { dx, dy }, dt) {
    const player = state.players[id];
    if (!player) return;
    const distance = mode === "realtime" ? SPEED * dt : STEP;
    player.x = inside(player.x + dx * distance);
    player.y = inside(player.y + dy * distance);
  },
});
