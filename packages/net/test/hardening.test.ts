import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createNetClient, type GameEvent } from "../src/client.ts";
import { decode, encode } from "../src/codec.ts";
import { defineGame } from "../src/game.ts";
import { createMaster, rateKey } from "../src/master.ts";
import { cleanName, PROTOCOL } from "../src/protocol.ts";
import { createGameServer, type ServerOptions } from "../src/server.ts";

interface State { moves: Record<string, number> }

const game = defineGame<State, number>({
  id: "hard", version: "1", mode: "realtime", tickRate: 30, maxPlayers: 2,
  setup: () => ({ moves: {} }),
  join: (s, id) => void (s.moves[id] = 0),
  leave: (s, id) => void delete s.moves[id],
  parseInput: (raw) => (raw === 1 ? 1 : null),
  applyInput: (s, id, _, __, context) => {
    s.moves[id]++;
    if (s.moves[id] === 1) context?.emit("first", { id });
  },
});

const KEY = "test-key-0123456789";
const cleanup: (() => unknown)[] = [];
after(async () => {
  for (const close of cleanup.reverse()) await close();
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(10);
  }
};

async function server(extra: Partial<ServerOptions> = {}) {
  const made = await createGameServer(game, { id: "x", name: "X", urls: [], port: 0, host: "127.0.0.1", ...extra });
  cleanup.push(() => made.close());
  return made;
}

function raw(port: number) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const received: any[] = [];
  socket.on("message", (data, binary) => received.push(binary ? decode(data as Buffer) : JSON.parse(String(data))));
  socket.on("error", () => {});
  const open = new Promise((resolve) => socket.once("open", resolve));
  const closed = new Promise<number>((resolve) => socket.once("close", resolve));
  const send = (message: unknown) => socket.send(JSON.stringify(message));
  const hello = () => send({ t: "hello", protocol: PROTOCOL, game: "hard", version: "1" });
  return { socket, received, open, closed, send, hello };
}

test("an oversized message to a full server does not crash it", async () => {
  const s = await server({ maxConnections: 1 });
  const first = raw(s.port);
  await first.open;
  const extra = raw(s.port);
  await extra.open;
  extra.socket.send("x".repeat(64 * 1024));
  await extra.closed;
  first.send({ t: "ping", n: 1 });
  await until(() => first.received.some((m) => m.t === "pong"));
});

test("one address cannot fill the server", async () => {
  const s = await server({ maxConnectionsPerAddress: 3, maxRoomsPerAddress: 2 });
  const clients = [raw(s.port), raw(s.port), raw(s.port)];
  await Promise.all(clients.map((c) => c.open));
  for (const c of clients) (c.hello(), c.send({ t: "create" }));
  await until(() => clients[2].received.some((m) => m.code === "server-full"));
  assert.equal(s.roomCount, 2);
  const extra = raw(s.port);
  assert.equal(await extra.closed, 1013);
});

test("sending inputs faster than the tick rate gives no extra speed", async () => {
  const s = await server();
  const player = raw(s.port);
  await player.open;
  player.hello();
  player.send({ t: "create" });
  await until(() => player.received.some((m) => m.t === "joined"));
  let seq = 0;
  const flood = setInterval(() => player.send({ t: "input", seq: ++seq, data: 1 }), 1000 / 90);
  await sleep(1500);
  clearInterval(flood);
  const acks = player.received.filter((m) => m.t === "delta").map((m) => m.ack);
  const applied = player.received.filter((m) => m.t === "delta" && m.patch).length;
  assert.ok(acks.length > 20);
  assert.ok(applied <= 1.5 * 30 + 6, `applied on ${applied} ticks`);
  const moves = player.received.reduce((total, m) => {
    const change = m.patch?.[1]?.[0]?.[1]?.[1]?.[0]?.[1];
    return change ? change[1] : total;
  }, 0);
  assert.ok(moves <= 1.5 * 30 + 6, `${moves} moves in 1.5 s at 30 per second`);
});

test("dead connections are dropped and free their room", async () => {
  const s = await server({ heartbeatMs: 50, reconnectMs: 50 });
  const ghost = raw(s.port);
  await ghost.open;
  ghost.hello();
  ghost.send({ t: "create" });
  await until(() => s.roomCount === 1);
  // Stops reading, so pings are never answered.
  (ghost.socket as any)._socket.pause();
  await until(() => s.roomCount === 0);
});

test("names, quick match, events and ping", async () => {
  const master = await createMaster({ key: KEY, port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${master.port}`;
  const port = 22000 + Math.floor(Math.random() * 20000);
  const s = await server({ port, urls: [`ws://127.0.0.1:${port}`], master: { url, key: KEY } });
  const [a, b] = [createNetClient({ game, master: url }), createNetClient({ game, master: url })];
  cleanup.push(() => master.close(), () => a.close(), () => b.close());
  await a.start();
  await b.start();
  const one = await a.quickMatch({ name: "Ana\u202e\n" });
  const two = await b.quickMatch({ name: "Beto" });
  assert.equal(one.code, two.code);
  assert.equal(s.roomCount, 1);
  await until(() => Object.keys(one.names).length === 2);
  assert.deepEqual(Object.values(one.names), ["Ana", "Beto"]);
  const heard: GameEvent[] = [];
  const own: GameEvent[] = [];
  two.onEvent((e) => heard.push(e));
  one.onEvent((e) => own.push(e));
  one.send(1);
  await until(() => heard.length === 1);
  await sleep(100);
  assert.equal(own.length, 1, "the sender hears it once, from prediction");
  await until(() => one.ping >= 0 && two.players.length === 2);

  one.send(1);
  one.leave();
  const [p, q] = await Promise.all([b.createRoom(), b.createRoom()]);
  await sleep(100);
  assert.notEqual(p.code, q.code);
  await until(() => s.roomCount === 1);
});

test("per server keys, and a master URL that would leak the key is refused", async () => {
  const master = await createMaster({
    port: 0, host: "127.0.0.1", serverKeys: { scl: "scl-key-0123456789", mia: "mia-key-0123456789" },
  });
  cleanup.push(() => master.close());
  const post = (key: string, id: string) =>
    fetch(`http://127.0.0.1:${master.port}/v1/servers`, {
      method: "POST", headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify({ id, name: id, urls: ["wss://a.example.com"], game: "hard", version: "1" }),
    }).then((r) => r.status);
  assert.equal(await post("scl-key-0123456789", "scl"), 204);
  assert.equal(await post("scl-key-0123456789", "mia"), 403);
  assert.equal(await post("nope", "mia"), 401);
  await assert.rejects(server({ master: { url: "http://master.example.com", key: KEY } }), /https/);
  assert.equal(rateKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2");
});

test("wrong room codes and new connections are limited per address, across sockets", async () => {
  const s = await server({ missedJoinsPerMinutePerAddress: 2, connectionsPerMinutePerAddress: 4 });
  const enter = async (code?: string) => {
    const client = raw(s.port);
    await client.open;
    client.hello();
    client.send(code ? { t: "join", code } : { t: "create" });
    await until(() => client.received.some((m) => m.t === "joined" || m.t === "error"));
    return { client, reply: client.received.find((m) => m.t === "joined" || m.t === "error") };
  };
  const room = (await enter()).reply.code;
  for (let i = 0; i < 2; i++) assert.equal((await enter("x-AAAAAA")).reply.code, "no-such-room");
  const blocked = await enter(room);
  assert.equal(blocked.reply.code, "rate-limited", "even the right code, so nothing is learned");
  blocked.client.send({ t: "ping", n: 1 });
  await until(() => blocked.client.received.some((m) => m.t === "pong"));
  assert.equal(await raw(s.port).closed, 1013);
});

test("IPv6 is grouped by /64 however it is written", () => {
  for (const address of ["2001:db8::1", "2001:0DB8:0:0:ffff::9", "2001:db8::1.2.3.4", "2001:db8::2%en0"]) {
    assert.equal(rateKey(address), "2001:db8:0:0", address);
  }
  assert.notEqual(rateKey("2001:db8:0:1::1"), rateKey("2001:db8::1"));
  assert.equal(rateKey("::1"), "0:0:0:0");
  assert.equal(rateKey("::ffff:10.0.0.1"), "::ffff:10.0.0.1");
  assert.equal(rateKey("10.0.0.1"), "10.0.0.1");
});

test("a full address table does not refuse heartbeats, and bad keys stay limited", async () => {
  const master = await createMaster({
    key: KEY, port: 0, host: "127.0.0.1", trustProxy: true, maxAddresses: 2, requestsPerMinute: 3,
  });
  cleanup.push(() => master.close());
  const post = (key: string, from: string) =>
    fetch(`http://127.0.0.1:${master.port}/v1/servers`, {
      method: "POST", headers: { authorization: `Bearer ${key}`, "x-forwarded-for": from },
      body: JSON.stringify({ id: "a", name: "a", urls: ["wss://a.example.com"], game: "hard", version: "1" }),
    }).then((r) => r.status);
  await post("nope", "10.0.0.1");
  await post("nope", "10.0.0.2");
  assert.equal(await post(KEY, "10.0.0.3"), 204);
  for (let i = 0; i < 3; i++) assert.equal(await post("nope", "10.0.0.4"), 401);
  assert.equal(await post("nope", "10.0.0.4"), 429);
  assert.equal(await post(KEY, "10.0.0.4"), 429, "the limit must not reveal a right guess");
});

test("a socket that leaves its room is idle-timed-out again", async () => {
  const s = await server({ idleMs: 100 });
  const client = raw(s.port);
  await client.open;
  client.hello();
  client.send({ t: "create" });
  await until(() => client.received.some((m) => m.t === "joined"));
  await sleep(200);
  assert.equal(client.socket.readyState, WebSocket.OPEN);
  client.send({ t: "leave" });
  assert.equal(await client.closed, 1008);
});

test("what a player sends is not written to the log", async () => {
  const lines: string[] = [];
  const s = await server({ log: (line) => void lines.push(line) });
  const client = raw(s.port);
  await client.open;
  client.socket.send("secret\nforged line");
  await until(() => client.received.some((m) => m.code === "bad-message"));
  assert.ok(lines.includes("message failed: not valid JSON"));
  assert.ok(!lines.join("|").includes("forged"));
});

test("a player who stops reading is cut off instead of buffered without end", async () => {
  const loud = defineGame<object, number>({
    id: "hard", version: "1", mode: "turn", maxPlayers: 2,
    setup: () => ({}),
    parseInput: () => 1,
    applyInput: (_, __, ___, ____, context) => context?.emit("big", "x".repeat(512 * 1024)),
  });
  const made = await createGameServer(loud, {
    id: "x", name: "X", urls: [], port: 0, host: "127.0.0.1", heartbeatMs: 60_000, reconnectMs: 50,
  });
  cleanup.push(() => made.close());
  const talker = raw(made.port);
  const sleeper = raw(made.port);
  await Promise.all([talker.open, sleeper.open]);
  talker.hello();
  talker.send({ t: "create" });
  await until(() => talker.received.some((m) => m.t === "joined"));
  sleeper.hello();
  sleeper.send({ t: "join", code: talker.received.find((m) => m.t === "joined").code });
  await until(() => sleeper.received.some((m) => m.t === "joined"));
  (sleeper.socket as any)._socket.pause();
  let seq = 0;
  const flood = setInterval(() => talker.send({ t: "input", seq: ++seq, data: 1 }), 50);
  try {
    await until(() => talker.received.findLast((m) => m.t === "players")?.players.length === 1, 8000);
  } finally {
    clearInterval(flood);
  }
});

test("the master starts with per server keys and an empty shared key", async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/masterMain.ts", import.meta.url))], {
    env: { ...process.env, GSE_MASTER_KEY: "", GSE_MASTER_KEYS: `scl:${KEY}`, GSE_MASTER_PORT: "0" },
  });
  cleanup.push(() => void child.kill());
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  await until(() => output.includes("master listening"), 5000);
  child.kill();
});

test("names are cleaned and the codec handles large and non-ASCII values", () => {
  assert.equal(cleanName("  a\u0000b".padEnd(40, "c")).length, 16);
  const big = { ["ñ".repeat(100)]: "é".repeat(10_000), list: Array.from({ length: 5000 }, (_, i) => i + 0.5) };
  assert.deepEqual(decode(encode(big)), big);
});
