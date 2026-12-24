import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { compile } from "@gse/compile";
import { createWorld, parseFighter, parseLevel, parseObjectType, parseSheet, type ScriptModule } from "@gse/runtime";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const all = <T>(folder: string, parse: (v: unknown) => T) =>
  Object.fromEntries(readdirSync(folder).map((file) => [file.split(".")[0], parse(read(`${folder}/${file}`))]));

async function setup() {
  const { code, problems } = compile(readFileSync("code/objects/spring.gse", "utf8"), "code/objects/spring.gse");
  assert.deepEqual(problems, []);
  const spring = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default as ScriptModule;
  const errors: string[] = [];
  const world = createWorld({
    level: parseLevel(read("levels/arena.level.json")),
    types: all("objects", parseObjectType),
    fighters: all("fighters", parseFighter),
    sheets: all("sheets", parseSheet),
    scripts: { "objects/spring": spring },
    players: 2,
    onError: (message) => errors.push(message),
  });
  for (let i = 0; i < 60; i++) world.step();
  return { world, errors };
}

test("both fighters land on the stage", async () => {
  const { world, errors } = await setup();
  const fighters = world.state.objects.filter((o) => o.fighter);
  assert.deepEqual(fighters.map((o) => [o.ground, o.y + o.h]), [[true, 240], [true, 240]]);
  assert.deepEqual(errors, []);
});

test("the slime block throws a fighter into the air", async () => {
  const { world } = await setup();
  const hero = world.state.objects.find((o) => o.player === 0)!;
  const spring = world.state.objects.find((o) => o.id === "spring-1")!;
  Object.assign(hero, { x: spring.x, y: spring.y });
  world.step();
  world.step();
  assert.ok(hero.vy < -300, `vy ${hero.vy}`);
});

test("one player can knock the other out of the arena", async () => {
  const { world } = await setup();
  const [a, b] = [0, 1].map((n) => world.state.objects.find((o) => o.player === n)!);
  // Keep swinging from right behind until a stock is gone.
  for (let i = 0; i < 3000 && b.fighter!.stocks === 3; i++) {
    if (b.ground && b.fighter!.stun === 0 && !a.fighter!.move) Object.assign(a, { x: b.x - 14, y: b.y, facing: 1, vx: 0, vy: 0 });
    world.step({ 0: { attack: i % 4 === 0, right: i % 4 < 2 } });
  }
  assert.equal(b.fighter!.stocks, 2);
});
