import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { compile } from "@gse/compile";
import { createWorld, parseInput, parseLevel, parseObjectType, parseSheet, type ScriptModule, type WorldState } from "@gse/runtime";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const all = <T>(folder: string, parse: (v: unknown) => T) =>
  Object.fromEntries(readdirSync(folder).map((file) => [file.split(".")[0], parse(read(`${folder}/${file}`))]));

const scripts: Record<string, ScriptModule> = {};
for (const file of readdirSync("code/objects")) {
  const { code, problems } = compile(readFileSync(`code/objects/${file}`, "utf8"), `code/objects/${file}`);
  assert.deepEqual(problems, []);
  scripts[`objects/${file.replace(".gse", "")}`] = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
}

function setup(saved: Record<string, unknown> = {}, checkpoint?: WorldState["checkpoint"]) {
  const errors: string[] = [];
  const world = createWorld({
    levels: all("levels", parseLevel), start: checkpoint?.level ?? "house", checkpoint, saved,
    types: all("objects", parseObjectType), sheets: all("sheets", parseSheet), scripts,
    onError: (message) => errors.push(message),
  });
  const hero = () => world.state.objects.find((o) => o.player === 0)!;
  const run = (ticks: number, buttons: Record<string, boolean> = {}) => {
    for (let i = 0; i < ticks; i++) world.step({ 0: { buttons } });
  };
  /** One press and release. */
  const tap = (name: string) => (run(1, { [name]: true }), run(1));
  const stand = (x: number) => (Object.assign(hero(), { x, y: 175, vy: 0 }), run(5));
  run(30);
  return { world, errors, hero, run, tap, stand };
}

test("walking between the rooms, both ways, arrives at the named spawns", () => {
  const { world, errors, hero, run } = setup();
  for (let i = 0; i < 400 && world.state.level === "house"; i++) run(1, { right: true });
  assert.deepEqual([world.state.level, hero().x], ["garden", 48]);
  run(5);
  for (let i = 0; i < 100 && world.state.level === "garden"; i++) run(1, { left: true });
  assert.deepEqual([world.state.level, hero().x], ["house", 320]);
  assert.deepEqual(errors, []);
});

test("the bell swaps one layer for another, and the tide is saved", () => {
  const { world, errors, tap, stand } = setup({}, { level: "garden", spawn: "west" });
  assert.equal(world.tiles("raft"), null);
  assert.ok(world.tiles("stones"));
  stand(226);
  tap("use");
  assert.ok(world.tiles("raft") && world.tiles("high-water"));
  assert.equal(world.tiles("stones"), null);
  assert.equal(world.saved()["global:high"], true);
  assert.equal(setup(world.saved(), { level: "garden" }).world.tiles("stones"), null, "still high next launch");
  assert.deepEqual(errors, []);
});

test("the bell can be walked to from the door at low tide, and the water passed at high", () => {
  const { world, hero, run, tap } = setup({}, { level: "garden", spawn: "west" });
  for (let i = 0; i < 300 && hero().x < 224; i++) run(1, { right: true });
  assert.ok(hero().x >= 224, "stopped at " + hero().x);
  tap("use");
  assert.ok(world.tiles("raft"));
  for (let i = 0; i < 300 && hero().x < 500; i++) run(1, { right: true, jump: i % 40 === 0 });
  assert.ok(hero().x >= 500, "stopped at " + hero().x);
});

test("the lamp is a checkpoint, and a new world starts there", () => {
  const { world, errors, tap, stand } = setup({}, { level: "garden", spawn: "west" });
  stand(96);
  tap("use");
  assert.deepEqual(world.state.checkpoint, { level: "garden", spawn: "lamp" });
  const again = setup(world.saved(), world.state.checkpoint);
  assert.deepEqual([again.world.state.level, again.hero().x], ["garden", 96]);
  assert.deepEqual(errors, []);
});

test("talking pauses the world until the box is closed", () => {
  const { world, errors, hero, run, tap, stand } = setup();
  stand(152);
  tap("use");
  assert.equal(world.state.paused, true);
  assert.match(world.state.hud["say.text"].text, /garden floods/);
  const x = hero().x;
  run(20, { right: true });
  assert.equal(hero().x, x);
  tap("use");
  assert.equal(world.state.paused, false);
  assert.equal(world.state.hud["say.text"], undefined);
  assert.deepEqual(errors, []);
});

test("the menu changes the music volume and a saved setting", () => {
  const { world, errors, hero, run, tap } = setup();
  tap("menu");
  assert.equal(world.state.paused, true);
  tap("left");
  assert.equal(world.state.volume.music, 0.75);
  tap("down");
  tap("right");
  assert.equal(world.saved()["global:brisk"], true);
  tap("menu");
  assert.equal(world.state.paused, false);
  const x = hero().x;
  run(10, { right: true });
  assert.ok(hero().x - x > 20, "the brisk pace");
  assert.deepEqual(errors, []);
});

test("the input file is valid", () => {
  assert.equal(parseInput(read("input/main.input.json")).players.length, 1);
});
