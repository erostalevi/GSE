/** Authoritative game server: rooms, input checks, snapshots and master registration. */
import { randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { encode } from "./codec.ts";
import { diff } from "./delta.ts";
import type { GameDefinition } from "./game.ts";
import { PROTOCOL, type ErrorCode, type ServerEntry, type ServerMessage } from "./protocol.ts";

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
  /** How long a dropped player keeps their place. */
  reconnectMs?: number;
  log?: (message: string) => void;
}

interface Player {
  id: string;
  token: string;
  socket: WebSocket | null;
  queue: { seq: number; input: unknown }[];
  ack: number;
  /** What this player last received; null means send everything. */
  seen: { state: unknown } | null;
  expiry?: NodeJS.Timeout;
}

interface Room<State> {
  code: string;
  state: State;
  players: Map<string, Player>;
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_BUFFERED = 256 * 1024;
const MAX_QUEUE = 8;

export async function createGameServer<State, Input>(
  game: GameDefinition<State, Input>,
  options: ServerOptions,
) {
  const log = options.log ?? (() => {});
  const tickRate = game.tickRate ?? 30;
  const dt = 1 / tickRate;
  const realtime = game.mode === "realtime";
  const reconnectMs = options.reconnectMs ?? 15_000;
  const rooms = new Map<string, Room<State>>();
  const sessions = new Map<string, { room: Room<State>; player: Player }>();

  const http = createServer((request, response) => {
    response.writeHead(request.url === "/health" ? 200 : 404).end(request.url === "/health" ? "ok" : "");
  });
  const sockets = new WebSocketServer({ server: http, maxPayload: 16 * 1024 });

  const send = (socket: WebSocket | null, message: ServerMessage) => {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  };
  const announce = (room: Room<State>) => {
    for (const p of room.players.values()) send(p.socket, { t: "players", players: [...room.players.keys()] });
  };

  /** Sends each player what changed since what they last got. */
  const publish = (room: Room<State>) => {
    for (const player of room.players.values()) {
      const socket = player.socket;
      if (socket?.readyState !== 1) continue;
      // A backed-up connection skips updates and gets everything once it drains.
      if (socket.bufferedAmount > MAX_BUFFERED) {
        player.seen = null;
        continue;
      }
      const visible = structuredClone(game.view ? game.view(room.state, player.id) : room.state);
      let message: ServerMessage;
      if (!player.seen) {
        message = { t: "full", state: visible, ack: player.ack };
      } else {
        const patch = diff(player.seen.state, visible);
        // Realtime clients also need the ack when nothing moved, to drop predicted inputs.
        if (!patch && !realtime) continue;
        message = { t: "delta", patch, ack: player.ack };
      }
      player.seen = { state: visible };
      socket.send(realtime ? encode(message) : JSON.stringify(message));
    }
  };

  const removePlayer = (room: Room<State>, player: Player) => {
    clearTimeout(player.expiry);
    sessions.delete(player.token);
    if (!room.players.delete(player.id)) return;
    game.leave?.(room.state, player.id);
    if (room.players.size === 0) return void rooms.delete(room.code);
    announce(room);
    if (!realtime) publish(room);
  };

  const addPlayer = (room: Room<State>, socket: WebSocket) => {
    const player: Player = {
      id: randomBytes(6).toString("hex"),
      token: randomBytes(24).toString("hex"),
      socket,
      queue: [],
      ack: 0,
      seen: null,
    };
    room.players.set(player.id, player);
    sessions.set(player.token, { room, player });
    game.join?.(room.state, player.id);
    return player;
  };

  const newCode = () => {
    for (;;) {
      const code = `${options.id}-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;
      if (!rooms.has(code)) return code;
    }
  };

  sockets.on("connection", (socket) => {
    if (sockets.clients.size > (options.maxConnections ?? 200)) return socket.close(1013);
    let greeted = false;
    let seat: { room: Room<State>; player: Player } | null = null;
    // Token bucket: enough for one input per tick plus some slack.
    let budget = tickRate * 2;
    let refilled = Date.now();
    let strikes = 0;
    // Probes only ping and leave; anything idle without a room is dropped.
    let idle = setTimeout(() => socket.close(1008), 30_000);

    const error = (code: ErrorCode) => send(socket, { t: "error", code });
    const enter = (next: { room: Room<State>; player: Player }) => {
      seat = next;
      clearTimeout(idle);
      const { room, player } = next;
      send(socket, {
        t: "joined", code: room.code, playerId: player.id, token: player.token,
        players: [...room.players.keys()], tickRate,
      });
      announce(room);
      publish(room);
    };

    const handle = (raw: RawData) => {
      const now = Date.now();
      budget = Math.min(tickRate * 2, budget + ((now - refilled) / 1000) * tickRate * 1.5);
      refilled = now;
      if (budget < 1) {
        if (++strikes > 100) socket.close(1008);
        return error("rate-limited");
      }
      budget--;

      const message = JSON.parse(String(raw));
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
        const input = game.parseInput(message.data);
        if (input === null || !Number.isSafeInteger(message.seq) || message.seq <= seat.player.ack) {
          return error("bad-message");
        }
        if (!realtime) {
          game.applyInput(seat.room.state, seat.player.id, input, 0);
          seat.player.ack = message.seq;
          return publish(seat.room);
        }
        if (seat.player.queue.length >= MAX_QUEUE) seat.player.queue.shift();
        seat.player.queue.push({ seq: message.seq, input });
        return;
      }
      if (message.t === "leave" && seat) {
        const { room, player } = seat;
        seat = null;
        return removePlayer(room, player);
      }
      if (seat) return error("bad-message");

      if (message.t === "create") {
        if (rooms.size >= (options.maxRooms ?? 50)) return error("server-full");
        const room: Room<State> = { code: newCode(), state: game.setup(), players: new Map() };
        rooms.set(room.code, room);
        return enter({ room, player: addPlayer(room, socket) });
      }
      if (message.t === "join") {
        const room = rooms.get(String(message.code).toUpperCase().replace(/^.*-/, `${options.id}-`));
        if (!room) return error("no-such-room");
        if (room.players.size >= game.maxPlayers) return error("room-full");
        return enter({ room, player: addPlayer(room, socket) });
      }
      if (message.t === "resume") {
        const found = sessions.get(String(message.token));
        if (!found) return error("expired");
        clearTimeout(found.player.expiry);
        const previous = found.player.socket;
        found.player.socket = socket;
        found.player.seen = null;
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
        log(`message failed: ${(problem as Error).message}`);
        error("bad-message");
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(idle);
      // A resumed player already has a newer socket.
      if (!seat || seat.player.socket !== socket) return;
      const { room, player } = seat;
      player.socket = null;
      player.expiry = setTimeout(() => removePlayer(room, player), reconnectMs);
    });
  });

  const tick = () => {
    for (const room of rooms.values()) {
      try {
        for (const player of room.players.values()) {
          // One input per tick; two when catching up, so lag cannot become extra speed for long.
          const count = player.queue.length > 3 ? 2 : 1;
          for (const { seq, input } of player.queue.splice(0, count)) {
            game.applyInput(room.state, player.id, input as Input, dt);
            player.ack = seq;
          }
        }
        game.tick?.(room.state, dt);
        publish(room);
      } catch (problem) {
        log(`room ${room.code} failed and was closed: ${(problem as Error).message}`);
        for (const player of [...room.players.values()]) {
          player.socket?.close(1011);
          removePlayer(room, player);
        }
      }
    }
  };
  const ticker = realtime ? setInterval(tick, 1000 / tickRate) : undefined;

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
  const heartbeat = setInterval(register, options.master?.everyMs ?? 10_000);
  log(`game server "${options.name}" listening on port ${port}`);

  return {
    port,
    get roomCount() {
      return rooms.size;
    },
    async close() {
      clearInterval(ticker);
      clearInterval(heartbeat);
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
    log: console.log,
  };
}
