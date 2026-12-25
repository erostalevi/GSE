import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../../compile/src/index.ts";
import { actionsOf, DEFAULT_INPUT } from "../src/formats.ts";
import { toBits, worldRules, type OnlineState } from "../src/online.ts";

const walk = (await import(`data:text/javascript,${encodeURIComponent(compile(`function onTick() { self.vx = 100 * axis("left", "right"); }`, "objects/walk").code)}`)).default;
const bits = (buttons: Record<string, boolean>) => toBits(actionsOf(DEFAULT_INPUT), buttons);

const row = (value: number) => Array(20).fill(value).join(",");
const rules = worldRules("test", {
  start: "arena",
  scripts: { "../code/objects/walk.gse": walk },
  json: {
    "../levels/arena.level.json": {
      format: 1, width: 20, height: 10, tileSize: 16, tileset: "tiles",
      layers: [{ name: "ground", kind: "solid", rows: [...Array(8).fill(row(0)), row(1), row(1)] }],
      objects: [], spawns: [{ x: 100, y: 100 }, { x: 130, y: 100 }],
    },
    "../objects/hero.object.json": { format: 1, w: 10, h: 16, body: "dynamic", player: true, code: "objects/walk" },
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
  rules.applyInput(state, "b", { buttons: bits({ right: true }) });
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
  rules.applyInput(state, "a", { buttons: bits({ a: true }) });
  rules.tick(state);
  assert.deepEqual(state.tapped, {});
});
