import assert from "node:assert/strict";
import { test } from "node:test";
import { game } from "../shared/game.ts";

test("players cannot leave the field or send odd input", () => {
  const state = game.setup();
  game.join!(state, "a");
  for (let i = 0; i < 500; i++) game.applyInput(state, "a", { dx: -1, dy: 0 }, 1 / 30);
  assert.equal(state.players.a.x, 0);
  assert.equal(game.parseInput({ dx: 50, dy: 0 }), null);
  assert.equal(game.parseInput(null), null);
});
