import assert from "node:assert/strict";
import { test } from "node:test";
import { game } from "../shared/game.ts";

test("a round stays secret until both picked, then scores", () => {
  const state = game.setup();
  game.join!(state, "a");
  game.applyInput(state, "a", "rock", 0);
  assert.equal(state.players.a.pick, null, "cannot pick alone");
  game.join!(state, "b");
  game.applyInput(state, "a", "rock", 0);
  game.applyInput(state, "a", "paper", 0);
  assert.equal((game.view!(state, "b") as typeof state).players.a.pick, "hidden");
  game.applyInput(state, "b", "scissors", 0);
  assert.deepEqual(state.last, { picks: { a: "rock", b: "scissors" }, winner: "a" });
  assert.deepEqual([state.players.a.score, state.round, state.players.a.pick], [1, 2, null]);
  assert.equal(game.parseInput("lizard"), null);
});
