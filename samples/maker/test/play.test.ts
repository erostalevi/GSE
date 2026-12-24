import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTilemap } from "@gse/runtime";
import { ROWS, SIZE, spawnHero, starterLevel, step, TILE, type Controls } from "../shared/play.ts";

const still: Controls = { move: 0, jumpPressed: false, jumpHeld: false, down: false };
const dt = 1 / 60;
function run(input: Partial<Controls>, frames: number, map = starterLevel(), hero = spawnHero()) {
  const events: string[] = [];
  for (let i = 0; i < frames; i++) {
    events.push(...step(map, hero, { ...still, jumpPressed: i === 0 && !!input.jumpPressed, ...{ move: input.move ?? 0, jumpHeld: !!input.jumpHeld, down: !!input.down } }, dt));
  }
  return { map, hero, events };
}

test("stands on the ground, then jumps", () => {
  const { map, hero } = run({}, 60);
  const floor = (ROWS - 2) * SIZE - hero.h;
  assert.equal(hero.y, floor);
  const after = run({ jumpPressed: true, jumpHeld: true }, 12, map, hero);
  assert.deepEqual(after.events, ["jump"]);
  assert.ok(hero.y < floor - 30);
});

test("coins are collected once, spikes and pits kill, the flag wins", () => {
  const map = starterLevel();
  const hero = spawnHero();
  map.set(3, ROWS - 3, TILE.coin);
  assert.deepEqual(run({ move: 1 }, 20, map, hero).events.filter((e) => e === "coin"), ["coin"]);
  map.set(8, ROWS - 3, TILE.spikes);
  assert.ok(run({ move: 1 }, 60, map, hero).events.includes("die"));
  const pit = spawnHero();
  pit.x = 19 * SIZE;
  assert.ok(run({}, 90, starterLevel(), pit).events.includes("die"));
  const end = spawnHero();
  end.x = 55 * SIZE;
  assert.ok(run({ move: 1 }, 30, starterLevel(), end).events.includes("win"));
});

test("a spring launches higher than a jump", () => {
  const hero = spawnHero();
  hero.x = 35 * SIZE;
  hero.y -= 40;
  let top = Infinity;
  const map = starterLevel();
  for (let i = 0; i < 90; i++) {
    step(map, hero, still, dt);
    if (hero.vy < 0) top = Math.min(top, hero.y);
  }
  assert.ok((ROWS - 2) * SIZE - top > 100);
});

test("the starter level survives saving", () => {
  const map = starterLevel();
  assert.deepEqual(parseTilemap(JSON.parse(JSON.stringify(map))).toJSON(), map.toJSON());
});
