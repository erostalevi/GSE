/** Authoritative game server: rooms, input checks, snapshots and master registration. */
import { randomBytes, randomInt } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { encode } from "./codec.ts";
import { diff, type Patch } from "./delta.ts";
import type { GameContext, GameDefinition } from "./game.ts";
import { createCounter, rateKey } from "./master.ts";
import {
  cleanName, isPrivateHost, PROTOCOL, type ErrorCode, type ServerEntry, type ServerMessage,
} from "./protocol.ts";

export interface ServerOptions {
  id: string;
  name: string;
  /** Public addresses that reach this server, as players should use them. */
  urls: string[];
  port: number;
  host?: string;
  master?: { url: string; key: string; everyMs?: number };
  maxRooms?: number;
  maxConnections?: number;
  /** Limits per network address, so one machine cannot fill the server. */
  maxConnectionsPerAddress?: number;
  maxRoomsPerAddress?: number;
  /** Counted per address across sockets, so reconnecting does not reset them. */
  connectionsPerMinutePerAddress?: number;
  /** Joins with a wrong room code, after which that address cannot join for a while. */
  missedJoinsPerMinutePerAddress?: number;
  /** A socket that stays outside a room this long is closed. */
  idleMs?: number;
  /** Behind a reverse proxy, read the player's address from X-Forwarded-For. */
  trustProxy?: boolean;
  /** How long a dropped player keeps their place. */
  reconnectMs?: number;
  /** How often connections are checked for life. */
  heartbeatMs?: number;
  log?: (message: string) => void;
}

interface Player {
  id: string;
  name: string;
  token: string;
  socket: WebSocket | null;
  queue: { seq: number; input: unknown }[];
  /** Inputs the player may still have applied; refills one per tick. */
  credit: number;
  ack: number;
  /** What this player last received; null means send everything. */
  seen: { state: unknown } | null;
  expiry?: NodeJS.Timeout;
}

interface Room<State> {
  code: string;
  state: State;
  players: Map<string, Player>;
  public: boolean;
  owner: string;
  events: { name: string; data?: unknown; from?: string; to?: string }[];
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_BUFFERED = 256 * 1024;
/** This far behind, the connection is not going to catch up. */
const MAX_BACKLOG = 16 * MAX_BUFFERED;
const MAX_QUEUE = 8;
const MAX_CREDIT = 4;
const MAX_EVENTS = 64;

/** Error text can quote what a player sent: keep it short and on one line. */
const printable = (problem: unknown) =>
  String((problem as Error)?.message).replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").slice(0, 200);

export async function createGameServer<State, Input>(
  game: GameDefinition<State, Input>,
  options: ServerOptions,
) {
  if (options.master) {
    const master = new URL(options.master.url);
    if (master.protocol !== "https:" && !isPrivateHost(master.hostname)) {
      throw new Error("the master URL must use https, or the registration key would travel unprotected");
    }
  }
  const log = options.log ?? (() => {});
  const tickRate = game.tickRate ?? 30;
  const dt = 1 / tickRate;
  const realtime = game.mode === "realtime";
  const reconnectMs = options.reconnectMs ?? 15_000;
  const rooms = new Map<string, Room<State>>();
  const sessions = new Map<string, { room: Room<State>; player: Player }>();
  const addresses = new Map<string, number>();
  const connects = createCounter();
  const misses = createCounter();
  const forget = setInterval(() => (connects.clear(), misses.clear()), 60_000);
  const alive = new WeakSet<WebSocket>();
  let closing = false;

  const http = createServer((request, response) => {
    response.writeHead(request.url === "/health" ? 200 : 404).end(request.url === "/health" ? "ok" : "");
  });
  const sockets = new WebSocketServer({ server: http, maxPayload: 16 * 1024 });

  const send = (socket: WebSocket | null, message: ServerMessage) => {
    if (socket?.readyState !== 1) return;
    // Events and replies cannot be skipped like snapshots, so a reader that stopped is cut off.
    if (socket.bufferedAmount > MAX_BACKLOG) return socket.terminate();
    socket.send(JSON.stringify(message));
  };

  /** Game code must not be able to take the server down. */
  const guarded = (what: string, run: () => void) => {
    try {
      run();
    } catch (problem) {
      log(`${what} failed: ${printable(problem)}`);
    }
  };

  const context = (room: Room<State>, from?: string): GameContext => ({
    emit(name, data, to) {
      if (room.events.length < MAX_EVENTS) room.events.push({ name, data, to, from });
    },
  });

  const announce = (room: Room<State>) => {
    const players = [...room.players.keys()];
    const names = Object.fromEntries([...room.players.values()].map((p) => [p.id, p.name]));
    for (const p of room.players.values()) send(p.socket, { t: "players", players, names });
  };

  /** Sends each player what changed since what they last got, then what happened. */
  const publish = (room: Room<State>) => {
    // Without hidden information everyone sees the same thing: copy and compare it once.
    let shared: unknown;
    const patches = new Map<unknown, Patch | null>();
    for (const player of room.players.values()) {
      const socket = player.socket;
      if (socket?.readyState !== 1) continue;
      // A backed-up connection skips updates and gets everything once it drains.
      if (socket.bufferedAmount > MAX_BUFFERED) {
        player.seen = null;
        continue;
      }
      const visible = game.view
        ? structuredClone(game.view(room.state, player.id))
        : (shared ??= structuredClone(room.state));
      let message: ServerMessage;
      if (!player.seen) {
        message = { t: "full", state: visible, ack: player.ack };
      } else {
        let patch = game.view ? undefined : patches.get(player.seen.state);
        if (patch === undefined) {
          patch = diff(player.seen.state, visible);
          if (!game.view) patches.set(player.seen.state, patch);
        }
        // Realtime clients also need the ack when nothing moved, to drop predicted inputs.
        if (!patch && !realtime) continue;
        message = { t: "delta", patch, ack: player.ack };
      }
      player.seen = { state: visible };
      socket.send(realtime ? encode(message) : JSON.stringify(message));
    }
    for (const { name, data, from, to } of room.events.splice(0)) {
      for (const player of room.players.values()) {
        if (to === undefined || to === player.id) send(player.socket, { t: "event", name, data, from });
      }
    }
  };

  const removePlayer = (room: Room<State>, player: Player) => {
    clearTimeout(player.expiry);
    sessions.delete(player.token);
    if (!room.players.delete(player.id)) return;
    guarded("leave", () => game.leave?.(room.state, player.id));
    if (room.players.size === 0) return void rooms.delete(room.code);
    guarded("update", () => {
      announce(room);
      if (!realtime) publish(room);
    });
  };

  const addPlayer = (room: Room<State>, socket: WebSocket, name: unknown) => {
    const player: Player = {
      id: randomBytes(6).toString("hex"),
      name: cleanName(name) || `Player ${room.players.size + 1}`,
      token: randomBytes(24).toString("hex"),
      socket,
      queue: [],
      credit: 2,
      ack: 0,
      seen: null,
    };
    try {
      game.join?.(room.state, player.id);
    } catch (problem) {
      if (room.players.size === 0) rooms.delete(room.code);
      throw problem;
    }
    room.players.set(player.id, player);
    sessions.set(player.token, { room, player });
    return player;
  };

  const newCode = () => {
    for (;;) {
      const code = `${options.id}-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;
      if (!rooms.has(code)) return code;
    }
  };

  const addressOf = (request: IncomingMessage) => {
    const forwarded = options.trustProxy
      ? String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()
      : "";
    return rateKey(forwarded || (request.socket.remoteAddress ?? ""));
  };

  sockets.on("connection", (socket, request) => {
    // First of all: an error event nobody listens to would end the process.
    socket.on("error", () => {});
    const address = addressOf(request);
    const count = addresses.get(address) ?? 0;
    if (
      connects.add(address) > (options.connectionsPerMinutePerAddress ?? 300) ||
      sockets.clients.size > (options.maxConnections ?? 200) ||
      count >= (options.maxConnectionsPerAddress ?? 16)
    ) {
      return socket.close(1013);
    }
    addresses.set(address, count + 1);
    alive.add(socket);
    socket.on("pong", () => alive.add(socket));

    let greeted = false;
    let seat: { room: Room<State>; player: Player } | null = null;
    // Token bucket: enough for one input per tick plus some slack.
    let budget = tickRate * 2;
    let refilled = Date.now();
    let strikes = 0;
    // Probes only ping and leave; anything idle without a room is dropped.
    let idle: NodeJS.Timeout | undefined;
    const expectRoom = () => {
      clearTimeout(idle);
      idle = setTimeout(() => socket.close(1008), options.idleMs ?? 30_000);
    };
    expectRoom();

    const error = (code: ErrorCode) => send(socket, { t: "error", code });
    const enter = (next: { room: Room<State>; player: Player }) => {
      seat = next;
      clearTimeout(idle);
      const { room, player } = next;
      send(socket, {
        t: "joined", code: room.code, playerId: player.id, token: player.token,
        players: [...room.players.keys()],
        names: Object.fromEntries([...room.players.values()].map((p) => [p.id, p.name])),
        tickRate,
      });
      announce(room);
      publish(room);
    };

    const open = (isPublic: boolean, name: unknown) => {
      const owned = [...rooms.values()].filter((r) => r.owner === address).length;
      if (rooms.size >= (options.maxRooms ?? 50) || owned >= (options.maxRoomsPerAddress ?? 8)) {
        return error("server-full");
      }
      const room: Room<State> = {
        code: newCode(), state: game.setup(), players: new Map(), public: isPublic, owner: address, events: [],
      };
      rooms.set(room.code, room);
      return enter({ room, player: addPlayer(room, socket, name) });
    };

    const handle = (raw: RawData) => {
      const now = Date.now();
      budget = Math.min(tickRate * 2, budget + ((now - refilled) / 1000) * tickRate * 1.5);
      refilled = now;
      // Old bursts are forgiven, so only a sustained flood disconnects.
      if (budget > tickRate) strikes = 0;
      if (budget < 1) {
        if (++strikes > 100) socket.close(1008);
        return error("rate-limited");
      }
      budget--;

      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        // The parser's error quotes the input, so it is not logged.
        log("message failed: not valid JSON");
        return error("bad-message");
      }
      if (message?.t === "ping" && Number.isFinite(message.n)) {
        return send(socket, { t: "pong", n: message.n, server: options.id });
      }
      if (message?.t === "hello") {
        greeted =
          message.protocol === PROTOCOL && message.game === game.id && message.version === game.version;
        if (!greeted) error("wrong-version");
        return;
      }
      if (!greeted) return error("bad-message");

      if (message.t === "input" && seat) {
        const { room, player } = seat;
        const input = game.parseInput(message.data);
        const last = player.queue.at(-1)?.seq ?? player.ack;
        if (input === null || !Number.isSafeInteger(message.seq) || message.seq <= last) {
          return error("bad-message");
        }
        if (!realtime) {
          game.applyInput(room.state, player.id, input, 0, context(room, player.id));
          player.ack = message.seq;
          return publish(room);
        }
        if (player.queue.length >= MAX_QUEUE) player.queue.shift();
        player.queue.push({ seq: message.seq, input });
        return;
      }
      if (message.t === "leave" && seat) {
        const { room, player } = seat;
        seat = null;
        expectRoom();
        return removePlayer(room, player);
      }
      if (seat) return error("bad-message");

      if (message.t === "create") return open(message.public === true, message.name);
      if (message.t === "quick") {
        const room = [...rooms.values()].find((r) => r.public && r.players.size < game.maxPlayers);
        return room ? enter({ room, player: addPlayer(room, socket, message.name) }) : open(true, message.name);
      }
      if (message.t === "join") {
        // Refused before looking, so a blocked address learns nothing about which codes exist.
        if (misses.get(address) >= (options.missedJoinsPerMinutePerAddress ?? 20)) return error("rate-limited");
        const room = rooms.get(String(message.code).toUpperCase().replace(/^.*-/, `${options.id}-`));
        if (!room) {
          misses.add(address);
          return error("no-such-room");
        }
        if (room.players.size >= game.maxPlayers) return error("room-full");
        return enter({ room, player: addPlayer(room, socket, message.name) });
      }
      if (message.t === "resume") {
        const found = sessions.get(String(message.token));
        if (!found) return error("expired");
        clearTimeout(found.player.expiry);
        const previous = found.player.socket;
        found.player.socket = socket;
        found.player.seen = null;
        found.player.queue = [];
        previous?.close(4000);
        return enter(found);
      }
      error("bad-message");
    };

    socket.on("message", (raw) => {
      try {
        handle(raw);
      } catch (problem) {
        // Never send internal details to clients.
        log(`message failed: ${printable(problem)}`);
        error("bad-message");
      }
    });
    socket.on("close", () => {
      clearTimeout(idle);
      const left = (addresses.get(address) ?? 1) - 1;
      if (left > 0) addresses.set(address, left);
      else addresses.delete(address);
      // A resumed player already has a newer socket.
      if (closing || !seat || seat.player.socket !== socket) return;
      const { room, player } = seat;
      player.socket = null;
      player.expiry = setTimeout(() => removePlayer(room, player), reconnectMs);
    });
  });

  // A network can vanish without closing anything; unanswered pings find out.
  const liveness = setInterval(() => {
    for (const socket of sockets.clients) {
      if (!alive.delete(socket)) socket.terminate();
      else socket.ping();
    }
  }, options.heartbeatMs ?? 5000);

  const step = () => {
    for (const room of rooms.values()) {
      try {
        for (const player of room.players.values()) {
          // One input per tick on average, however fast they arrive; a little more to catch up after lag.
          player.credit = Math.min(MAX_CREDIT, player.credit + 1);
          const count = Math.min(player.queue.length, player.credit, player.queue.length > 3 ? 3 : 1);
          for (const { seq, input } of player.queue.splice(0, count)) {
            game.applyInput(room.state, player.id, input as Input, dt, context(room, player.id));
            player.ack = seq;
            player.credit--;
          }
        }
        game.tick?.(room.state, dt, context(room));
        publish(room);
      } catch (problem) {
        log(`room ${room.code} failed and was closed: ${printable(problem)}`);
        for (const player of [...room.players.values()]) {
          player.socket?.close(1011);
          removePlayer(room, player);
        }
      }
    }
  };

  // Timers run late, so follow the clock: otherwise the game runs slower than the players' inputs arrive.
  let previous = performance.now();
  let owed = 0;
  const ticker = realtime
    ? setInterval(() => {
        const now = performance.now();
        owed = Math.min(owed + (now - previous) / 1000, 0.25);
        previous = now;
        for (; owed >= dt; owed -= dt) step();
      }, Math.max(2, Math.floor(500 / tickRate)))
    : undefined;

  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host ?? "0.0.0.0", resolve);
  });
  const port = (http.address() as AddressInfo).port;

  const entry: ServerEntry = { id: options.id, name: options.name, urls: options.urls };
  const register = async () => {
    if (!options.master) return;
    try {
      const response = await fetch(new URL("/v1/servers", options.master.url), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${options.master.key}` },
        body: JSON.stringify({ ...entry, game: game.id, version: game.version }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) log(`master refused registration: ${response.status}`);
    } catch {
      log("master is unreachable");
    }
  };
  await register();
  const registration = setInterval(register, options.master?.everyMs ?? 10_000);
  log(`game server "${options.name}" listening on port ${port}`);

  return {
    port,
    get roomCount() {
      return rooms.size;
    },
    async close() {
      closing = true;
      clearInterval(ticker);
      clearInterval(registration);
      clearInterval(liveness);
      clearInterval(forget);
      for (const { player } of sessions.values()) clearTimeout(player.expiry);
      sessions.clear();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}

/** Server settings from the environment, as set by `gse dev` and the Dockerfile. */
export function serverOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ServerOptions {
  const port = Number(env.GSE_SERVER_PORT ?? 20100);
  const url = env.GSE_MASTER_URL;
  const key = env.GSE_MASTER_KEY;
  return {
    id: env.GSE_SERVER_ID ?? "local",
    name: env.GSE_SERVER_NAME ?? "Local",
    urls: (env.GSE_SERVER_URLS ?? `ws://127.0.0.1:${port}`).split(",").map((u) => u.trim()),
    port,
    host: env.GSE_SERVER_HOST,
    master: url && key ? { url, key } : undefined,
    trustProxy: env.GSE_SERVER_TRUST_PROXY === "1",
    log: console.log,
  };
}
