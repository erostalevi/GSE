import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createNetClient, NetError } from "../src/client.ts";
import { defineGame } from "../src/game.ts";
import { createMaster } from "../src/master.ts";
import { createGameServer } from "../src/server.ts";

interface State { x: Record<string, number>; ticks: number }

const rules = {
  version: "1.0.0",
  maxPlayers: 2,
  setup: (): State => ({ x: {}, ticks: 0 }),
  join: (s: State, id: string) => void (s.x[id] = 0),
  leave: (s: State, id: string) => void delete s.x[id],
  parseInput: (raw: unknown) => (raw === 1 || raw === -1 ? raw : null),
  applyInput: (s: State, id: string, step: number) => void (s.x[id] += step),
};
const turn = defineGame<State, number>({ ...rules, id: "turns", mode: "turn" });
const live = defineGame<State, number>({ ...rules, id: "live", mode: "realtime", tick: (s) => void s.ticks++ });

const KEY = "test-key-0123456789";
const cleanup: (() => unknown)[] = [];
after(async () => {
  for (const close of cleanup.reverse()) await close();
});

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

async function world(game: typeof turn) {
  const master = await createMaster({ key: KEY, port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${master.port}`;
  const port = 21000 + Math.floor(Math.random() * 20000);
  const server = await createGameServer(game, {
    id: "scl", name: "Santiago", urls: ["ws://127.0.0.1:1", `ws://127.0.0.1:${port}`],
    port, host: "127.0.0.1", master: { url, key: KEY }, reconnectMs: 2000,
  });
  const client = () => {
    const c = createNetClient({ game, master: url });
    cleanup.push(() => c.close());
    return c;
  };
  cleanup.push(() => master.close(), () => server.close());
  return { master, url, server, port, client };
}

test("turn game: list, join by code, shared state, full room", async () => {
  const { client, server } = await world(turn);
  const [a, b, c] = [client(), client(), client()];
  await Promise.all([a.start(), b.start(), c.start()]);
  assert.deepEqual(a.servers().map((s) => [s.name, s.current, s.latency !== null]), [["Santiago", true, true]]);

  const host = await a.createRoom();
  assert.match(host.code, /^scl-[A-Z2-9]{6}$/);
  const guest = await b.joinRoom(host.code.toLowerCase());
  await assert.rejects(c.joinRoom(host.code), (e: NetError) => e.code === "room-full");
  await assert.rejects(c.joinRoom("scl-NOPE99"), (e: NetError) => e.code === "no-such-room");

  host.send(1);
  guest.send(-1);
  await until(() => guest.state.x[host.playerId] === 1 && host.state.x[guest.playerId] === -1);
  guest.send(50 as number);
  guest.send(-1);
  await until(() => host.state.x[guest.playerId] === -2);

  guest.leave();
  await until(() => host.players.length === 1 && !(guest.playerId in host.state.x));
  host.leave();
  await until(() => server.roomCount === 0);
});

test("realtime game: prediction, ticks and moving to another address", async () => {
  const { client } = await world(live);
  const a = client();
  await a.start();
  const room = await a.createRoom();
  room.send(1);
  assert.equal(room.state.x[room.playerId], 1, "predicted before the server answers");
  await until(() => room.state.ticks > 3);
  assert.equal(room.state.x[room.playerId], 1, "confirmed input is not applied twice");

  const seat = room.playerId;
  await room.move(room.url);
  assert.equal(room.playerId, seat);
  assert.equal(room.state.x[seat], 1);
});

test("a different game version is refused", async () => {
  const { url } = await world(turn);
  const old = createNetClient({ game: { ...turn, version: "0.9.0" }, master: url });
  cleanup.push(() => old.close());
  await old.start();
  assert.deepEqual(old.servers(), []);
});

test("master accepts only holders of the key and valid entries", async () => {
  const { url } = await world(turn);
  const post = (key: string, body: unknown) =>
    fetch(`${url}/v1/servers`, {
      method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body),
    }).then((r) => r.status);
  const entry = { id: "x", name: "X", urls: ["wss://x.example.com"], game: "turns", version: "1.0.0" };
  assert.equal(await post("wrong", entry), 401);
  assert.equal(await post(KEY, { ...entry, urls: ["ws://evil.example.com"] }), 400);
  assert.equal(await post(KEY, entry), 204);
  await assert.rejects(createMaster({ key: "short", port: 0 }), /at least 16/);
});

test("a client uses its cached list when the master is down", async () => {
  const { url, master } = await world(turn);
  const values = new Map<string, unknown>();
  const store = { get: (k: string) => values.get(k), set: (k: string, v: unknown) => void values.set(k, v) };
  const first = createNetClient({ game: turn, master: url, store });
  await first.start();
  first.close();
  await master.close();
  const second = createNetClient({ game: turn, master: url, store });
  cleanup.push(() => second.close());
  await second.start();
  assert.equal(second.servers().length, 1);
});
