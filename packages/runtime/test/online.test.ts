import assert from "node:assert/strict";
import { test } from "node:test";
import { toBits, worldRules, type OnlineState } from "../src/online.ts";

const row = (value: number) => Array(20).fill(value).join(",");
const rules = worldRules("test", {
  start: "arena",
  scripts: {},
  json: {
    "../levels/arena.level.json": {
      format: 1, width: 20, height: 10, tileSize: 16, tileset: "tiles",
      layers: [{ name: "ground", kind: "solid", rows: [...Array(8).fill(row(0)), row(1), row(1)] }],
      objects: [], spawns: [{ x: 100, y: 100 }, { x: 130, y: 100 }],
    },
    "../objects/hero.object.json": { format: 1, w: 10, h: 16, body: "dynamic", fighter: "hero" },
    "../fighters/hero.fighter.json": {
      format: 1, speed: 100, jump: 300, gravity: 900, fall: 400, weight: 1, airJumps: 1, dash: { speed: 300, ticks: 8 },
      clips: { idle: "idle", run: "run", jump: "jump", fall: "fall", dash: "dash", hurt: "hurt" }, moves: {},
    },
  },
});

/** The server sends state as JSON, so go through it here too. */
const send = (state: OnlineState): OnlineState => JSON.parse(JSON.stringify(state));

test("the match waits for two players, then moves the one who pressed", () => {
  let state = rules.setup();
  rules.join(state, "a");
  rules.tick(state);
  assert.equal(state.world.tick, 0, "waits for an opponent");
  rules.join(state, "b");
  assert.deepEqual(state.seats, { a: 0, b: 1 });
  for (let i = 0; i < 40; i++) rules.tick((state = send(state)));
  const before = state.world.objects.map((o) => o.x);
  rules.applyInput(state, "b", { buttons: toBits({ right: true }) });
  // Released before the next tick: the tap still counts once.
  rules.applyInput(state, "b", { buttons: 0 });
  rules.tick(state);
  assert.equal(state.world.objects[0].x, before[0]);
  assert.ok(state.world.objects[1].x > before[1]);
  assert.deepEqual(state.tapped, {});
});

test("a free seat is reused, and input from the network is checked", () => {
  const state = rules.setup();
  rules.join(state, "a");
  rules.join(state, "b");
  rules.leave(state, "a");
  rules.join(state, "c");
  assert.equal(state.seats.c, 0);
  assert.equal(rules.parseInput({ buttons: -1 }), null);
  assert.equal(rules.parseInput({ buttons: 1.5 }), null);
  assert.equal(rules.parseInput({ buttons: 1 << 20 }), null);
  assert.equal(rules.parseInput(null), null);
  assert.deepEqual(rules.parseInput({ buttons: 3, admin: true }), { buttons: 3, restart: false });
});

test("buttons pressed while waiting do not fire when the match starts", () => {
  const state = rules.setup();
  rules.join(state, "a");
  rules.applyInput(state, "a", { buttons: toBits({ jump: true }) });
  rules.tick(state);
  assert.deepEqual(state.tapped, {});
});
