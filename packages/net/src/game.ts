/**
 * A multiplayer game's rules. Plain code: no DOM, Node or network, because the
 * server runs it for real and the client runs it to predict.
 */
export interface GameContext {
  /**
   * Tells players that something happened, for sounds and effects. Sent to everyone, or
   * only to `to`. Never put hidden information in an event meant for everyone.
   */
  emit(name: string, data?: unknown, to?: string): void;
}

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
  applyInput(state: State, playerId: string, input: Input, dt: number, context?: GameContext): void;
  /** Realtime only: the rest of the world. */
  tick?(state: State, dt: number, context?: GameContext): void;
  /** What one player may see. Use it to hide cards, fog of war and so on. */
  view?(state: State, playerId: string): unknown;
}

export const defineGame = <State, Input>(game: GameDefinition<State, Input>) => game;
