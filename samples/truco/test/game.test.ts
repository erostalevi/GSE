import assert from "node:assert/strict";
import { test } from "node:test";
import { game, legal, type Action, type State } from "../shared/game.ts";
import { envidoPoints, handWinner, hasFlor, strength, type Card } from "../shared/rules.ts";

const card = (text: string) => ({ r: text[0], s: text[1] }) as Card;
const hand = (text: string) => text.split(" ").map(card);

/** A match where "a" is mano and the cards are chosen. */
function match(a: string, b: string, vira = "4d"): State {
  const state = game.setup();
  game.join!(state, "a");
  game.join!(state, "b");
  state.players.a.hand = hand(a);
  state.players.b.hand = hand(b);
  state.vira = card(vira);
  return state;
}
const act = (state: State, id: string, type: Action, index?: number) =>
  game.applyInput(state, id, { type, card: index }, 0);
const scores = (state: State) => [state.players.a.score, state.players.b.score];

test("the card after the vira is the manilha, clubs strongest", () => {
  assert.ok(strength(card("4c"), card("3d")) > strength(card("4h"), card("3d")));
  assert.ok(strength(card("4d"), card("3d")) > strength(card("3s"), card("3d")));
  assert.ok(strength(card("3s"), card("7d")) > strength(card("As"), card("7d")));
});

test("tied tricks", () => {
  assert.equal(handWinner(["a", "a"], "a"), "a");
  assert.equal(handWinner([null, "b"], "a"), "b");
  assert.equal(handWinner(["b", null], "a"), "b");
  assert.equal(handWinner(["a", "b"], "a"), null);
  assert.equal(handWinner(["a", "b", null], "b"), "a");
  assert.equal(handWinner([null, null, null], "b"), "b");
});

test("envido and flor values", () => {
  assert.equal(envidoPoints(hand("7h 6h Ks")), 33);
  assert.equal(envidoPoints(hand("7h 6s Ad")), 7);
  assert.equal(hasFlor(hand("Ac 2c Kc")), true);
});

test("truco ladder: only the other side may raise, refusing pays the previous value", () => {
  const state = match("3c 3h 3s", "6d 6h 7s");
  act(state, "a", "truco");
  assert.deepEqual(legal(state, "a"), []);
  act(state, "b", "accept");
  assert.ok(!legal(state, "a").includes("truco"), "the caller cannot raise again yet");
  act(state, "a", "play", 0);
  act(state, "b", "truco");
  act(state, "a", "truco");
  assert.equal(state.truco.pending!.value, 4);
  assert.ok(!legal(state, "b").includes("truco"));
  act(state, "b", "decline");
  assert.deepEqual(scores(state), [3, 0]);
});

test("envido answers a truco, then the truco still needs an answer", () => {
  const state = match("7h 6h Ks", "4s 5d Qc");
  act(state, "a", "truco");
  act(state, "b", "envido");
  act(state, "a", "real");
  act(state, "b", "accept");
  assert.deepEqual(scores(state), [5, 0]);
  assert.equal(state.truco.pending!.by, "a");
  assert.ok(!legal(state, "b").includes("envido"));
});

test("refused envido pays what was already agreed, falta pays what is missing", () => {
  const state = match("7h 6h Ks", "4s 5d Qc");
  act(state, "a", "envido");
  act(state, "b", "falta");
  act(state, "a", "decline");
  assert.deepEqual(scores(state), [0, 2]);
  const last = match("7h 6h Ks", "4s 5d Qc");
  last.players.b.score = 9;
  act(last, "a", "falta");
  act(last, "b", "accept");
  assert.deepEqual(scores(last), [3, 9]);
});

test("flor beats envido", () => {
  const state = match("7h 6h Ks", "4s 5s Qs");
  act(state, "a", "envido");
  assert.deepEqual(legal(state, "b"), ["flor"]);
  act(state, "b", "flor");
  assert.deepEqual(scores(state), [0, 3]);
});

test("the opponent's cards are never sent", () => {
  const state = match("3c 3h 3s", "6d 6h 7s");
  const seen = game.view!(state, "a") as State;
  assert.deepEqual([seen.players.a.hand.length, seen.players.b.hand, seen.players.b.cards], [3, [], 3]);
});

test("random matches always finish, with exactly one side able to act", () => {
  for (let round = 0; round < 500; round++) {
    const state = game.setup();
    game.join!(state, "a");
    game.join!(state, "b");
    let steps = 0;
    while (!state.winner) {
      const actors = ["a", "b"].filter((id) => legal(state, id).length);
      assert.equal(actors.length, 1, JSON.stringify(state));
      const [id] = actors;
      const options = legal(state, id);
      const type = options[Math.floor(Math.random() * options.length)];
      act(state, id, type, Math.floor(Math.random() * state.players[id].hand.length));
      assert.ok(++steps < 2000, "match does not end");
    }
    assert.ok(state.players[state.winner].score === 12);
    assert.deepEqual(legal(state, "a"), ["rematch"]);
  }
});
