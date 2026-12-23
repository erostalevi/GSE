import assert from "node:assert/strict";
import { test } from "node:test";
import { body, game, KEY, PLAYER, type State } from "../shared/game.ts";
import { touchesSolid } from "../shared/level.ts";

const dt = 1 / 60;

function arena(...ids: string[]) {
  const state = game.setup();
  for (const id of ids) game.join!(state, id);
  return state;
}
function run(state: State, id: string, keys: number, frames = 1, aim = 0) {
  for (let i = 0; i < frames; i++) {
    game.applyInput(state, id, { keys, aim }, dt);
    game.tick!(state, dt);
  }
  return state.players[id];
}

test("lands on the floor and jumps, once more in the air, no more", () => {
  const state = arena("a");
  const floor = run(state, "a", 0, 60).y;
  assert.equal(floor, 344 - PLAYER.h);
  const p = run(state, "a", KEY.up, 6);
  assert.ok(p.y < floor - 20);
  run(state, "a", 0, 2);
  assert.ok(run(state, "a", KEY.up).vy < -250, "double jump");
  run(state, "a", 0, 8);
  const before = state.players.a.vy;
  assert.ok(run(state, "a", KEY.up).vy > before, "no third jump");
});

test("slides down a wall and jumps away from it", () => {
  const state = arena("a");
  Object.assign(state.players.a, { x: 9, y: 220 });
  const p = run(state, "a", KEY.left, 30);
  assert.equal(p.wall, -1);
  assert.ok(p.vy <= 70);
  assert.ok(run(state, "a", KEY.left | KEY.up).vx > 100, "pushed off the wall");
});

test("a dash is fast, works once in the air and never enters a wall", () => {
  const state = arena("a");
  run(state, "a", 0, 60);
  const start = state.players.a.x;
  run(state, "a", KEY.right | KEY.dash, 8);
  assert.ok(state.players.a.x - start > 45);
  run(state, "a", KEY.left, 2);
  for (let i = 0; i < 300; i++) {
    run(state, "a", i % 20 === 0 ? KEY.left | KEY.dash : KEY.left);
    assert.ok(!touchesSolid(body(state.players.a)));
  }
  Object.assign(state.players.a, { x: 100, y: 40, airDash: true, dashCooldown: 0, ground: false, keys: 0 });
  run(state, "a", KEY.dash);
  assert.equal(state.players.a.airDash, false);
});

test("three hits kill, score a point and respawn; a dash dodges", () => {
  const state = arena("a", "b");
  const place = () => {
    Object.assign(state.players.a, { x: 30, y: 326 });
    Object.assign(state.players.b, { x: 100, y: 326 });
  };
  for (let shot = 0; shot < 3; shot++) {
    place();
    state.players.a.fireCooldown = 0;
    run(state, "a", KEY.fire);
    run(state, "a", 0, 15);
  }
  assert.equal(state.players.a.score, 1);
  assert.ok(state.players.b.dead > 0);
  run(state, "a", 0, 130);
  assert.deepEqual([state.players.b.dead, state.players.b.health], [0, 3]);
  place();
  Object.assign(state.players.b, { dash: 10 });
  state.players.a.fireCooldown = 0;
  run(state, "a", KEY.fire, 15);
  assert.equal(state.players.b.health, 3);
});

test("replaying the same inputs gives the same result, so prediction holds", () => {
  const start = arena("a");
  const copy = structuredClone(start);
  for (let i = 0; i < 200; i++) {
    const input = { keys: (i * 7) % 64, aim: i / 10 };
    game.applyInput(start, "a", input, dt);
    game.applyInput(copy, "a", input, dt);
  }
  assert.deepEqual(start, copy);
});

test("rejects odd input", () => {
  for (const bad of [null, { keys: 64, aim: 0 }, { keys: 1.5, aim: 0 }, { keys: 1, aim: Infinity }]) {
    assert.equal(game.parseInput(bad), null);
  }
});
