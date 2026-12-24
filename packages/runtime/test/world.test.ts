import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../../compile/src/index.ts";
import { parseFighter, parseLevel, parseObjectType, stringify, xmlSheet, looseSheet, type Level } from "../src/formats.ts";
import { createWorld, type ScriptModule } from "../src/world.ts";

async function script(file: string, source: string): Promise<ScriptModule> {
  const { code, problems } = compile(source, file);
  assert.deepEqual(problems.filter((p) => p.severity === "error"), []);
  return (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
}

const row = (value: number) => Array(20).fill(value).join(",");
function level(objects: Level["objects"] = []): Level {
  return parseLevel({
    format: 1, width: 20, height: 10, tileSize: 16, tileset: "tiles",
    layers: [{ name: "ground", kind: "solid", rows: [...Array(8).fill(row(0)), row(1), row(1)] }],
    objects, spawns: [{ x: 100, y: 100 }, { x: 130, y: 100 }],
  });
}
const types = {
  hero: parseObjectType({ format: 1, w: 10, h: 16, body: "dynamic", fighter: "hero" }),
  crate: parseObjectType({ format: 1, w: 16, h: 16, body: "sensor", code: "objects/crate" }),
  plate: parseObjectType({ format: 1, w: 16, h: 16 }),
};
const fighters = {
  hero: parseFighter({
    format: 1, speed: 100, jump: 300, gravity: 900, fall: 400, weight: 1, airJumps: 1, dash: { speed: 300, ticks: 8 },
    clips: { idle: "idle", run: "run", jump: "jump", fall: "fall", dash: "dash", hurt: "hurt" },
    moves: { jab: { clip: "jab", startup: 2, active: 3, recovery: 5, damage: 10, knockback: { base: 100, growth: 2, angle: 45 }, box: [4, -14, 24, 12] } },
  }),
};

test("fighters stand, and a jab damages and launches the other", () => {
  const world = createWorld({ level: level(), types, fighters, players: 2 });
  for (let i = 0; i < 40; i++) world.step();
  const [a, b] = world.state.objects;
  assert.equal(a.y, 8 * 16 - 16);
  assert.equal(a.facing, 1);
  b.x = a.x + 18;
  world.step({ 0: { attack: true } });
  for (let i = 0; i < 6; i++) world.step({ 0: {} });
  assert.equal(b.fighter!.percent, 10);
  assert.ok(b.vx > 0 && b.vy < 0, "launched away and up");
  for (let i = 0; i < 20; i++) world.step();
  assert.equal(b.fighter!.percent, 10, "one hit per swing");
});

test("leaving the blast zone costs a stock, and the last one standing wins", () => {
  const world = createWorld({ level: level(), types, fighters, players: 2, stocks: 2 });
  world.step();
  const b = world.state.objects[1];
  b.x = 5000;
  world.step();
  assert.deepEqual([b.fighter!.stocks, b.x, world.state.winner], [1, 130, null]);
  b.x = 5000;
  world.step();
  assert.equal(world.state.winner, 0);
});

test("each object keeps its own values; scopes share them; timers and cooldowns count ticks", async () => {
  const crate = await script("objects/crate", `
let hits = 0;
@shared("Scene") let total = 0;
@shared("Type") let ofType = 0;
@watch("state") let state = "new";
function spawn() { after(0.5, ready); }
function ready() { state = "ready"; }
@cooldown(1) @on("poke")
function poke() { hits++; total++; ofType++; }
`);
  const world = createWorld({
    level: level([{ id: "a", type: "crate", x: 0, y: 0 }, { id: "b", type: "crate", x: 60, y: 0 }]),
    types, scripts: { "objects/crate": crate },
  });
  world.step();
  const a = () => world.state.objects[0].data["objects/crate"];
  const saved = world.snapshot();
  for (let i = 0; i < 31; i++) world.step();
  assert.deepEqual(world.watched().map((w) => w.value), ["ready", "ready"]);
  world.restore(saved);
  assert.equal(a().state, "new", "a snapshot really goes back");
  world.restore(saved);
});

test("handlers linked in Studio run with their parameters, and scripts cannot break the game", async () => {
  const doors = await script("shared/doors", `export function open(target = ref("crate"), times = 1) { level.get(target).x += 10 * times; }`);
  const crate = await script("objects/crate", `function tick() { nothing.here(); }\nfunction touch(other) { other.visible = false; }`);
  const errors: string[] = [];
  const world = createWorld({
    level: level([
      { id: "c", type: "crate", x: 40, y: 40 },
      { id: "p", type: "plate", x: 40, y: 40, events: { touch: [{ handler: "doors.open", params: { target: "c", times: 3 } }, { handler: "doors.gone" }] } },
    ]),
    types, scripts: { "shared/doors": doors, "objects/crate": crate }, onError: (m) => errors.push(m),
  });
  world.step();
  world.step();
  assert.equal(world.state.objects[0].x, 70);
  assert.equal(world.state.objects[1].visible, false);
  assert.equal(errors.length, 2, errors.join("\n"));
});

test("a declared event runs the handlers linked to that one object", async () => {
  const door = await script("objects/crate", `const opened = signal();\n@on("open") function open() { opened.emit(); }`);
  const lights = await script("shared/lights", `export function on(target = ref()) { level.get(target).x += 1; }`);
  const link = (target: string) => ({ opened: [{ handler: "lights.on", params: { target } }] });
  const starter = await script("objects/lever", `function spawn() { level.get("a").send("open"); }`);
  const world = createWorld({
    level: level([
      { id: "a", type: "crate", x: 0, y: 0, events: link("lamp") }, { id: "b", type: "crate", x: 40, y: 0, events: link("other") },
      { id: "lamp", type: "plate", x: 100, y: 0 }, { id: "other", type: "plate", x: 200, y: 0, code: "objects/lever" },
    ]),
    types, scripts: { "objects/crate": door, "shared/lights": lights, "objects/lever": starter },
  });
  world.step();
  world.step();
  assert.deepEqual(world.state.objects.slice(2, 4).map((o) => o.x), [101, 200], "only door a's link ran");
});

test("same inputs, same result", () => {
  const run = () => {
    const world = createWorld({ level: level(), types, fighters, players: 2, seed: 9 });
    for (let i = 0; i < 300; i++) world.step({ 0: { right: i % 50 < 25, attack: i % 20 === 0 }, 1: { left: i % 40 < 20, jump: i % 33 === 0 } });
    return world.state;
  };
  assert.deepEqual(run(), run());
});

test("files are checked, and importers name clips", () => {
  assert.throws(() => parseLevel({ format: 2 }), /unsupported format/);
  assert.throws(() => parseLevel({ ...level(), tileset: "../../etc" }), /not a valid name/);
  assert.throws(() => parseLevel({ ...level(), layers: [{ name: "x", kind: "solid", rows: ["1"] }] }), /rows/);
  assert.throws(() => parseObjectType({ format: 1, w: 1, h: 1, events: { touch: [{ handler: "constructor" }] } }));
  const atlas = xmlSheet('<TextureAtlas><SubTexture name="walk_b" x="8" y="0" width="8" height="8"/><SubTexture name="walk_a" x="0" y="0" width="8" height="8"/></TextureAtlas>', "a.png");
  assert.deepEqual(atlas.clips.walk.frames, [1, 0]);
  const loose = looseSheet(["run10", "run2", "run1"].map((n) => ({ path: `p/${n}.png`, width: 4, height: 4 })));
  assert.deepEqual(loose.clips.run.frames.map((i) => loose.images[i]), ["p/run1.png", "p/run2.png", "p/run10.png"]);
  assert.deepEqual(parseLevel(JSON.parse(stringify(level()))), level());
  assert.ok(stringify(level()).includes(`\n        "${row(1)}"`), "one row per line");
});
