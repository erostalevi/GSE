/** Game client: finds servers, keeps the best address, and mirrors the room state. */
import { decode } from "./codec.ts";
import { applyPatch, interpolate, type Patch } from "./delta.ts";
import type { GameDefinition } from "./game.ts";
import {
  cleanName, isAllowedServerUrl, parseServerEntry, PROTOCOL, serverOfCode,
  type ClientMessage, type ErrorCode, type ServerEntry, type ServerMessage,
} from "./protocol.ts";
import { createChooser, score, type Hysteresis, type Probe } from "./selection.ts";

/** Where the chosen region and the last server list are remembered. */
export interface Store {
  get(key: string): Promise<unknown> | unknown;
  set(key: string, value: unknown): Promise<unknown> | unknown;
}

export interface ClientOptions<State, Input> {
  game: GameDefinition<State, Input>;
  master: string;
  store?: Store;
  allowCustomServer?: boolean;
  probeRounds?: number;
  /** How often to re-check, in the menu and during a match. */
  lobbyCheckMs?: number;
  matchCheckMs?: number;
  hysteresis?: Hysteresis;
}

export interface ServerStatus {
  id: string;
  name: string;
  /** Null until measured or when unreachable. */
  latency: number | null;
  current: boolean;
}

export class NetError extends Error {
  code: ErrorCode | "unreachable";
  constructor(code: ErrorCode | "unreachable") {
    super(code);
    this.code = code;
  }
}

const PROBE_TIMEOUT = 2000;
const MAX_SERVERS = 32;
const PROBES_AT_ONCE = 6;
const PING_MS = 2000;
/** Silence this long means the connection is gone, even if the socket has not noticed. */
const DEAD_MS = 8000;
const CUSTOM = "custom";

export interface EnterOptions {
  /** Shown to other players. */
  name?: string;
  /** Lets quick match put strangers in this room. */
  public?: boolean;
}

export type RoomEvent = "state" | "players" | "lost" | "reconnected";
export interface GameEvent {
  name: string;
  data?: unknown;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    }),
  );
  return results;
}

const memoryStore = (): Store => {
  const values = new Map<string, unknown>();
  return { get: (k) => values.get(k), set: (k, v) => void values.set(k, v) };
};

/** A few pings over one socket. The reply must name the expected server. */
export function probe(url: string, expect: string | null, rounds: number): Promise<Probe> {
  return new Promise((resolve) => {
    const samples: number[] = [];
    let socket: WebSocket;
    let sentAt = 0;
    let n = 0;
    const finish = () => {
      clearTimeout(timer);
      socket?.close();
      resolve({ samples, sent: rounds });
    };
    const timer = setTimeout(finish, PROBE_TIMEOUT);
    const ping = () => {
      sentAt = performance.now();
      socket.send(JSON.stringify({ t: "ping", n: ++n }));
    };
    try {
      socket = new WebSocket(url);
    } catch {
      return finish();
    }
    socket.onopen = ping;
    socket.onerror = finish;
    socket.onclose = finish;
    socket.onmessage = (event) => {
      let reply: ServerMessage;
      try {
        reply = JSON.parse(String(event.data));
      } catch {
        return finish();
      }
      if (reply.t !== "pong" || reply.n !== n) return;
      if (expect !== null && reply.server !== expect) return finish();
      samples.push(performance.now() - sentAt);
      if (n < rounds) ping();
      else finish();
    };
  });
}

export function createNetClient<State, Input>(options: ClientOptions<State, Input>) {
  const { game } = options;
  const store = options.store ?? memoryStore();
  const rounds = options.probeRounds ?? 4;
  const listKey = `gse.servers.${game.id}`;
  const choiceKey = `gse.region.${game.id}`;

  let servers: ServerEntry[] = [];
  let custom: ServerEntry | null = null;
  let preference: string | null = null;
  const latency = new Map<string, number>();
  const serverChooser = createChooser(options.hysteresis);
  const addressChooser = createChooser(options.hysteresis);
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((l) => l());
  let room: ReturnType<typeof createRoom> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const all = () => (custom ? [...servers, custom] : servers);
  const current = () => all().find((s) => s.id === (preference ?? serverChooser.current)) ?? null;

  async function refresh(): Promise<void> {
    let list: unknown;
    try {
      const url = new URL("/v1/servers", options.master);
      url.searchParams.set("game", game.id);
      url.searchParams.set("version", game.version);
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(String(response.status));
      list = ((await response.json()) as { servers: unknown }).servers;
      await store.set(listKey, list);
    } catch {
      list = await store.get(listKey);
      if (!Array.isArray(list)) throw new NetError("unreachable");
    }
    // A hostile or broken list must not make every player open thousands of sockets.
    const seen = new Map<string, ServerEntry>();
    for (const item of Array.isArray(list) ? list : []) {
      const entry = parseServerEntry(item);
      if (entry && !seen.has(entry.id) && seen.size < MAX_SERVERS) seen.set(entry.id, entry);
    }
    servers = [...seen.values()];
    changed();
  }

  /** Measures a server through every address and returns the scores by address. */
  async function measure(entry: ServerEntry): Promise<Map<string, number>> {
    const expect = entry.id === CUSTOM ? null : entry.id;
    const scores = new Map(
      await Promise.all(entry.urls.map(async (url) => [url, score(await probe(url, expect, rounds))] as const)),
    );
    const best = Math.min(...scores.values());
    if (best === Infinity) latency.delete(entry.id);
    else latency.set(entry.id, Math.round(best));
    return scores;
  }

  async function measureAll(): Promise<void> {
    const results = await mapLimited(all(), PROBES_AT_ONCE, async (s) => [s.id, await measure(s)] as const);
    serverChooser.update(new Map(results.map(([id, scores]) => [id, Math.min(...scores.values())])));
    changed();
  }

  const bestUrl = async (entry: ServerEntry) => {
    const scores = await measure(entry);
    addressChooser.reset();
    const url = addressChooser.update(scores);
    if (!url) throw new NetError("unreachable");
    return url;
  };

  function schedule(): void {
    clearTimeout(timer);
    if (closed) return;
    const wait = room ? (options.matchCheckMs ?? 30_000) : (options.lobbyCheckMs ?? 10_000);
    timer = setTimeout(async () => {
      try {
        if (room) {
          // Mid match only another address of the same server is allowed.
          const url = addressChooser.update(await measure(room.entry));
          if (url && url !== room.url) await room.move(url);
          changed();
        } else {
          await measureAll();
        }
      } catch {
        // The next round tries again.
      }
      schedule();
    }, wait);
  }

  function createRoom(entry: ServerEntry, firstUrl: string) {
    let url = firstUrl;
    let socket: WebSocket;
    let code = "";
    let playerId = "";
    let token = "";
    let players: string[] = [];
    let names: Record<string, string> = {};
    let ping = 0;
    let heard = 0;
    let moving = false;
    let recovering = false;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const gameEvents = new Set<(event: GameEvent) => void>();
    const deliver = (name: string, data?: unknown) => gameEvents.forEach((l) => l({ name, data }));
    const predicts = () => game.mode === "realtime" && !game.view;
    let tickRate = game.tickRate ?? 30;
    let serverState: unknown;
    let predicted: unknown;
    let seq = 0;
    let pending: { seq: number; input: Input }[] = [];
    let history: { at: number; state: unknown }[] = [];
    let left = false;
    const events = new Set<(event: RoomEvent) => void>();
    const emit = (event: RoomEvent) => events.forEach((l) => l(event));

    const predict = () => {
      if (game.mode !== "realtime" || game.view) return (predicted = serverState);
      predicted = structuredClone(serverState);
      for (const { input } of pending) game.applyInput(predicted as State, playerId, input, 1 / tickRate);
    };

    const receive = (message: ServerMessage) => {
      if (message.t === "full" || message.t === "delta") {
        if (message.t === "full") serverState = message.state;
        else if (message.patch) serverState = applyPatch(serverState, message.patch as Patch);
        pending = pending.filter((p) => p.seq > message.ack);
        history = [...history.slice(-30), { at: performance.now(), state: serverState }];
        predict();
        emit("state");
      } else if (message.t === "players") {
        players = message.players;
        names = message.names;
        emit("players");
      } else if (message.t === "event") {
        // Our own were already played when we predicted the input.
        if (!(predicts() && message.from === playerId)) deliver(message.name, message.data);
      } else if (message.t === "pong") {
        ping = Math.round(performance.now() - message.n);
      }
    };

    /** Opens a socket, enters the room and resolves once the first state arrived. */
    function open(address: string, first: ClientMessage): Promise<WebSocket> {
      return new Promise((resolve, reject) => {
        const next = new WebSocket(address);
        next.binaryType = "arraybuffer";
        let entered = false;
        const timeout = setTimeout(() => next.close(), 5000);
        next.onopen = () => {
          next.send(JSON.stringify({ t: "hello", protocol: PROTOCOL, game: game.id, version: game.version }));
          next.send(JSON.stringify(first));
        };
        next.onmessage = (event) => {
          heard = performance.now();
          let message: ServerMessage;
          try {
            message = (typeof event.data === "string"
              ? JSON.parse(event.data)
              : decode(new Uint8Array(event.data as ArrayBuffer))) as ServerMessage;
          } catch {
            return next.close();
          }
          if (message.t === "error" && !entered) {
            clearTimeout(timeout);
            next.onclose = null;
            next.close();
            return reject(new NetError(message.code));
          }
          if (message.t === "joined") {
            ({ code, playerId, token, players, names, tickRate } = message);
            return;
          }
          receive(message);
          if (message.t === "full" && !entered) {
            entered = true;
            clearTimeout(timeout);
            resolve(next);
          }
        };
        next.onclose = (event) => {
          clearTimeout(timeout);
          if (!entered) return reject(new NetError("unreachable"));
          // 4000: the server replaced this socket with our newer one.
          if (next === socket && !left && !moving && event.code !== 4000) void recover();
        };
      });
    }

    async function move(address: string): Promise<void> {
      const previous = socket;
      moving = true;
      try {
        const next = await open(address, { t: "resume", token });
        // The player may have left while we were connecting.
        if (left) {
          next.send(JSON.stringify({ t: "leave" }));
          return next.close();
        }
        socket = next;
      } finally {
        moving = false;
      }
      url = address;
      previous.close();
      pending = [];
      emit("reconnected");
    }

    function watch(): void {
      heartbeat = setInterval(() => {
        if (recovering || moving || socket.readyState !== 1) return;
        if (performance.now() - heard > DEAD_MS) {
          socket.onclose = null;
          socket.close();
          return void recover();
        }
        socket.send(JSON.stringify({ t: "ping", n: performance.now() }));
      }, PING_MS);
    }

    async function recover(): Promise<void> {
      if (recovering) return;
      recovering = true;
      try {
        await retry();
      } finally {
        recovering = false;
      }
    }

    async function retry(): Promise<void> {
      // Try every address for a while; the server holds the seat for 15 seconds.
      for (let attempt = 0; attempt < 6 && !left; attempt++) {
        try {
          await move(await bestUrl(entry));
          return;
        } catch (error) {
          if (error instanceof NetError && error.code === "expired") break;
          await new Promise((r) => setTimeout(r, 500 * 2 ** Math.min(attempt, 3)));
        }
      }
      if (left) return;
      leave();
      emit("lost");
    }

    function leave(): void {
      left = true;
      clearInterval(heartbeat);
      if (socket?.readyState === 1) socket.send(JSON.stringify({ t: "leave" }));
      socket?.close();
      if (room === handle) room = null;
      schedule();
    }

    const handle = {
      entry,
      move,
      async start(first: ClientMessage) {
        socket = await open(url, first);
        heard = performance.now();
        watch();
      },
      /** Round trip to the server in ms, measured during the match. */
      get ping() { return ping; },
      get names() { return names; },
      /** Things the rules announced with `emit`: play sounds and effects here. */
      onEvent(listener: (event: GameEvent) => void) {
        gameEvents.add(listener);
        return () => void gameEvents.delete(listener);
      },
      get url() { return url; },
      get code() { return code; },
      get playerId() { return playerId; },
      get players() { return players; },
      /** Server state with this player's unconfirmed inputs applied. */
      get state() { return predicted as State; },
      /**
       * State for drawing a realtime game: others are blended between snapshots and
       * slightly in the past; pass your own player's part from `state`.
       */
      smoothState(delayMs = (2 * 1000) / tickRate): State {
        if (history.length < 2) return serverState as State;
        const at = performance.now() - delayMs;
        const next = history.findIndex((h) => h.at >= at);
        if (next === 0) return history[0].state as State;
        if (next === -1) return history[history.length - 1].state as State;
        const a = history[next - 1];
        const b = history[next];
        return interpolate(a.state, b.state, (at - a.at) / (b.at - a.at)) as State;
      },
      send(input: Input): void {
        if (socket?.readyState !== 1) return;
        pending.push({ seq: ++seq, input });
        if (pending.length > 120) pending.shift();
        socket.send(JSON.stringify({ t: "input", seq, data: input }));
        if (predicts()) {
          // Only this first application plays effects; replays after a snapshot stay silent.
          game.applyInput(predicted as State, playerId, input, 1 / tickRate, {
            emit: (name, data, to) => void ((to === undefined || to === playerId) && deliver(name, data)),
          });
        }
      },
      on(listener: (event: RoomEvent) => void) {
        events.add(listener);
        return () => void events.delete(listener);
      },
      leave,
    };
    return handle;
  }

  let entering: Promise<unknown> = Promise.resolve();

  /** One at a time, so a double click cannot leave an orphan room behind. */
  function enter(entry: ServerEntry, first: ClientMessage) {
    const attempt = entering.then(async () => {
      room?.leave();
      const next = createRoom(entry, await bestUrl(entry));
      await next.start(first);
      if (closed) {
        next.leave();
        throw new NetError("unreachable");
      }
      room = next;
      schedule();
      return next;
    });
    entering = attempt.catch(() => {});
    return attempt;
  }

  async function chosen(): Promise<ServerEntry> {
    if (!current()) await measureAll();
    const entry = current();
    if (!entry) throw new NetError("unreachable");
    return entry;
  }

  return {
    /** Loads the list, measures it and starts periodic checks. */
    async start(): Promise<void> {
      preference = ((await store.get(choiceKey)) as string | null) ?? null;
      await refresh();
      if (preference && !servers.some((s) => s.id === preference)) preference = null;
      await measureAll();
      schedule();
    },
    async refresh() {
      await refresh();
      await measureAll();
    },
    servers(): ServerStatus[] {
      const active = room?.entry.id ?? current()?.id;
      return all().map((s) => ({
        id: s.id, name: s.name, latency: latency.get(s.id) ?? null, current: s.id === active,
      }));
    },
    /** A server id, or null to choose automatically. Takes effect for the next room. */
    async select(id: string | null): Promise<void> {
      preference = id !== null && all().some((s) => s.id === id) ? id : null;
      await store.set(choiceKey, preference);
      changed();
    },
    get selected() {
      return preference;
    },
    /** Lets a player type an address, if the manifest allows it. */
    async useCustomServer(address: string): Promise<void> {
      if (!options.allowCustomServer) throw new Error("this game does not allow custom servers");
      if (!isAllowedServerUrl(address)) throw new Error("use wss://, or ws:// on your local network");
      custom = { id: CUSTOM, name: "Custom", urls: [address] };
      await measure(custom);
      preference = CUSTOM;
      changed();
    },
    onServersChanged(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async createRoom(settings: EnterOptions = {}) {
      return enter(await chosen(), { t: "create", name: cleanName(settings.name), public: settings.public });
    },
    /** Joins an open public room on the chosen server, or opens one. */
    async quickMatch(settings: Pick<EnterOptions, "name"> = {}) {
      return enter(await chosen(), { t: "quick", name: cleanName(settings.name) });
    },
    async joinRoom(code: string, settings: Pick<EnterOptions, "name"> = {}) {
      const wanted = code.trim();
      const id = serverOfCode(wanted).toLowerCase();
      const find = () => servers.find((s) => s.id.toLowerCase() === id) ?? custom ?? undefined;
      if (!find()) await refresh();
      const entry = find();
      if (!entry) throw new NetError("no-such-room");
      return enter(entry, { t: "join", code: wanted, name: cleanName(settings.name) });
    },
    close() {
      closed = true;
      room?.leave();
      clearTimeout(timer);
    },
  };
}

export type NetClient = ReturnType<typeof createNetClient>;
export type Room<State, Input> = Awaited<ReturnType<ReturnType<typeof createNetClient<State, Input>>["createRoom"]>>;
