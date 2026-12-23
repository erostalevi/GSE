/**
 * A multiplayer game's rules. Plain code: no DOM, Node or network, because the
 * server runs it for real and the client runs it to predict.
 */
export interface GameDefinition<State, Input> {
  id: string;
  /** Clients and servers must match exactly. */
  version: string;
  /** "turn": updates on change. "realtime": fixed tick with prediction. */
  mode: "turn" | "realtime";
  /** Realtime only. Default 30. */
  tickRate?: number;
  maxPlayers: number;
  setup(): State;
  join?(state: State, playerId: string): void;
  leave?(state: State, playerId: string): void;
  /** Input comes from the network. Return null to reject it. */
  parseInput(raw: unknown): Input | null;
  /** Put the player's own movement here: the client predicts with this function. */
  applyInput(state: State, playerId: string, input: Input, dt: number): void;
  /** Realtime only: the rest of the world. */
  tick?(state: State, dt: number): void;
  /** What one player may see. Use it to hide cards, fog of war and so on. */
  view?(state: State, playerId: string): unknown;
}

export const defineGame = <State, Input>(game: GameDefinition<State, Input>) => game;
