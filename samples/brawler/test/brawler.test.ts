import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { compile } from "@gse/compile";
import { createWorld, parseLevel, parseObjectType, parseSheet, type ScriptModule } from "@gse/runtime";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const all = <T>(folder: string, parse: (v: unknown) => T) =>
  Object.fromEntries(readdirSync(folder).map((file) => [file.split(".")[0], parse(read(`${folder}/${file}`))]));

async function setup() {
  const scripts: Record<string, ScriptModule> = {};
  for (const name of ["hero", "spring"]) {
    const { code, problems } = compile(readFileSync(`code/objects/${name}.gse`, "utf8"), `code/objects/${name}.gse`);
    assert.deepEqual(problems, []);
    scripts[`objects/${name}`] = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
  }
  const errors: string[] = [];
  const world = createWorld({
    level: parseLevel(read("levels/arena.level.json")),
    types: all("objects", parseObjectType),
    sheets: all("sheets", parseSheet),
    scripts,
    players: 2,
    onError: (message) => errors.push(message),
  });
  for (let i = 0; i < 60; i++) world.step();
  const [a, b] = [0, 1].map((n) => world.state.objects.find((o) => o.player === n)!);
  return { world, errors, a, b };
}

test("both players land on the stage", async () => {
  const { a, b, errors } = await setup();
  assert.deepEqual([a, b].map((o) => [o.ground, o.y + o.h]), [[true, 240], [true, 240]]);
  assert.deepEqual(errors, []);
});

test("the slime block throws a player into the air", async () => {
  const { world, a } = await setup();
  const spring = world.state.objects.find((o) => o.id === "spring-1")!;
  Object.assign(a, { x: spring.x, y: spring.y });
  world.step();
  world.step();
  assert.ok(a.vy < -300, `vy ${a.vy}`);
});

test("one player can knock the other out of the arena", async () => {
  const { world, a, b, errors } = await setup();
  const lives = () => world.state.hud.player1.text.split("●").length - 1;
  const buttons = (attack: boolean) => ({ 0: { buttons: { attack, right: attack } } });
  // Keep swinging from right behind until a life is gone.
  for (let i = 0; i < 3000 && lives() === 3; i++) {
    if (b.ground) Object.assign(a, { x: b.x - 14, y: b.y, facing: 1, vx: 0, vy: 0 });
    world.step(buttons(i % 40 === 0));
  }
  assert.equal(lives(), 2);
  assert.deepEqual(errors, []);
});
