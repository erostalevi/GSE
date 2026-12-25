/**
 * Online play for a Studio project: the same files and rules run on a server, which is
 * the only authority. `worldRules` is a game definition for `@gse/net`; players send the
 * buttons they hold and get the whole world back.
 */
import { actionsOf, DEFAULT_INPUT, parseInput, parseLevel, parseObjectType, parseSheet } from "./formats.ts";
import { byName, type GameFiles } from "./player.ts";
import { parseSong } from "./song.ts";
import { createWorld, type Buttons, type Output, type PlayerInput, type WorldState } from "./world.ts";

export interface OnlineState {
  world: WorldState;
  /** Player id to player number. */
  seats: Record<string, number>;
  /** Buttons held now, and pressed since the last tick, so a quick tap is not lost. */
  held: Record<string, number>;
  tapped: Record<string, number>;
  pointers: Record<string, PlayerInput["pointer"]>;
}

export interface OnlineInput {
  buttons: number;
  restart?: boolean;
  pointer?: PlayerInput["pointer"];
}

/** Held actions as one number, by their place in the game's list of actions. */
export const toBits = (actions: readonly string[], buttons: Buttons) => actions.reduce((bits, name, i) => (buttons[name] ? bits | (1 << i) : bits), 0);
const fromBits = (actions: readonly string[], bits: number): Buttons => Object.fromEntries(actions.map((name, i) => [name, !!(bits & (1 << i))]));

/** A short fingerprint, so a client with other files cannot join. */
function fingerprint(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

export function worldRules(id: string, files: Pick<GameFiles, "json" | "scripts" | "start" | "players">) {
  const levels = byName(files.json, "levels", "level", parseLevel);
  if (!levels[files.start]) throw new Error(`there is no level called "${files.start}"`);
  const types = byName(files.json, "objects", "object", parseObjectType);
  const actions = actionsOf(byName(files.json, "input", "input", parseInput).main ?? DEFAULT_INPUT);
  const sheets = byName(files.json, "sheets", "sheet", parseSheet);
  const scripts = Object.fromEntries(Object.entries(files.scripts).map(([path, module]) => [path.replace(/^.*?code\//, "").replace(/\.gse$/, ""), module]));
  const songs = byName(files.json, "fx", "music", parseSong);
  const players = files.players ?? 2;
  const make = () => createWorld({ levels, start: files.start, types, sheets, scripts, players, seed: 1 + Math.floor(Math.random() * 1e6), saved: {}, songs, onError: console.error });
  // One simulation is reused for every room: each tick loads that room's state.
  const world = make();
  // `@local` values are not part of the state, so each room has its own.
  const locals = new WeakMap<OnlineState, Map<string, unknown>>();
  // State travels as data, so keep it to what survives the trip.
  const plain = (state: WorldState) => JSON.parse(JSON.stringify(state)) as WorldState;

  return {
    id,
    version: fingerprint(JSON.stringify(Object.keys(files.json).sort().map((k) => [k.replace(/^(\.\.?\/)+/, ""), files.json[k]]))),
    mode: "realtime" as const,
    tickRate: 60,
    maxPlayers: players,
    setup: (): OnlineState => ({ world: plain(make().snapshot()), seats: {}, held: {}, tapped: {}, pointers: {} }),
    join(state: OnlineState, playerId: string) {
      const taken = new Set(Object.values(state.seats));
      let seat = 0;
      while (taken.has(seat)) seat++;
      state.seats[playerId] = seat;
    },
    leave(state: OnlineState, playerId: string) {
      delete state.seats[playerId];
      delete state.held[playerId];
      delete state.tapped[playerId];
      delete state.pointers[playerId];
    },
    parseInput(raw: unknown): OnlineInput | null {
      const input = raw as OnlineInput | null;
      if (!Number.isInteger(input?.buttons) || input!.buttons < 0 || input!.buttons >= 1 << actions.length) return null;
      const at = input!.pointer;
      const screen = at && Number.isFinite(at.screenX) && Number.isFinite(at.screenY) ? { screenX: at.screenX, screenY: at.screenY } : {};
      const pointer = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y, down: at.down === true, ...screen } : undefined;
      return { buttons: input!.buttons, restart: input!.restart === true, ...(pointer && { pointer }) };
    },
    applyInput(state: OnlineState, playerId: string, input: OnlineInput) {
      state.held[playerId] = input.buttons;
      state.tapped[playerId] = (state.tapped[playerId] ?? 0) | input.buttons;
      state.pointers[playerId] = input.pointer;
      if (input.restart && state.world.ended) {
        state.world = plain(make().snapshot());
        locals.delete(state);
      }
    },
    tick(state: OnlineState, _dt: number, context?: { emit(name: string, data?: unknown): void }) {
      // Wait for a second player, in games that have one.
      if (Object.keys(state.seats).length < Math.min(2, players)) {
        // Or everything pressed while waiting would happen at once.
        state.tapped = {};
        return;
      }
      if (!locals.has(state)) locals.set(state, new Map());
      world.restore(state.world, locals.get(state));
      const inputs: Record<number, PlayerInput> = {};
      for (const [playerId, seat] of Object.entries(state.seats)) {
        inputs[seat] = { buttons: fromBits(actions, (state.held[playerId] ?? 0) | (state.tapped[playerId] ?? 0)), pointer: state.pointers[playerId] };
      }
      // Saving is each device's own affair.
      for (const output of world.step(inputs)) if (output.kind !== "save") context?.emit("output", output);
      state.tapped = {};
      state.world = plain(world.snapshot());
    },
  };
}

/** What `runGame` needs to show a match that runs on a server. */
export interface Remote {
  world(): WorldState | null;
  send(input: OnlineInput): void;
  /** Which player this device is, for on-screen items meant for one of them. */
  seat?(): number | undefined;
  /** A line shown over the game, e.g. the room code or a lost connection. */
  status?(): string;
  /** Sounds and effects the server announced. */
  onOutput(listener: (output: Output) => void): void;
}
