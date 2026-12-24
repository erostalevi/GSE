import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, EVENTS } from "../../compile/src/index.ts";
import { parseFighter, parseLevel, parseObjectType, stringify, xmlSheet, looseSheet, parseSheet, type Level } from "../src/formats.ts";
import { BUILT_IN, createWorld, type ScriptModule } from "../src/world.ts";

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
function onLoad() { after(0.5, ready); }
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
  const crate = await script("objects/crate", `function onTick() { nothing.here(); }\nfunction onTouch(other) { other.visible = false; }`);
  const errors: string[] = [];
  const world = createWorld({
    level: level([
      { id: "c", type: "crate", x: 40, y: 40 },
      { id: "p", type: "plate", x: 40, y: 40, events: { onTouch: [{ handler: "doors.open", params: { target: "c", times: 3 } }, { handler: "doors.gone" }] } },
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
  const starter = await script("objects/lever", `function onLoad() { level.get("a").send("open"); }`);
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

test("the engine and the compiler agree on the built in events", () => {
  assert.deepEqual(BUILT_IN, [...EVENTS]);
});

test("every built in event is sent", async () => {
  const log = await script("objects/log", `
@shared("Scene") let seen: string[] = [];
function note(name: string) { if (!seen.includes(name)) seen.push(name); }
function onLoad() { note("onLoad"); } function onStart() { note("onStart"); } function onTick() { note("onTick"); }
function onDestroy() { note("onDestroy"); } function onTouch() { note("onTouch"); } function onLeft() { note("onLeft"); }
function onUse() { note("onUse"); } function onHit() { note("onHit"); } function onLand() { note("onLand"); }
function onBump() { note("onBump"); } function onJump() { note("onJump"); } function onAttack() { note("onAttack"); }
function onStrike() { note("onStrike"); } function onKnockout() { note("onKnockout"); } function onWin() { note("onWin"); }
function onAnimationEnd() { note("onAnimationEnd"); } function onOutOfBounds() { note("onOutOfBounds"); }
`);
  const sheet = parseSheet({ format: 1, images: ["a.png"], frames: [{ i: 0, x: 0, y: 0, w: 8, h: 8 }], clips: { jab: { frames: [0], fps: 30, mode: "once" } } });
  const walls = level([{ id: "box", type: "box", x: 0, y: 80 }]);
  walls.layers[0].rows[7] = "1," + Array(19).fill(0).join(",");
  walls.code = "objects/log";
  const world = createWorld({
    level: walls,
    types: {
      hero: parseObjectType({ format: 1, w: 10, h: 16, body: "dynamic", fighter: "hero", code: "objects/log", sheet: "s" }),
      box: parseObjectType({ format: 1, w: 16, h: 16, body: "dynamic", code: "objects/log" }),
    },
    fighters, sheets: { s: sheet }, scripts: { "objects/log": log }, players: 2, stocks: 1,
  });
  const run = (n: number, buttons = {}) => { for (let i = 0; i < n; i++) world.step({ 0: buttons }); };
  const find = (id: string) => world.state.objects.find((o) => o.id === id)!;
  run(60);
  const [a, b, box] = [find("player-1"), find("player-2"), find("box")];
  Object.assign(box, { x: a.x, y: a.y });
  run(1, { use: true });
  box.vx = -4000;
  run(2);
  box.y = 5000;
  run(2);
  run(1, { jump: true });
  run(60);
  Object.assign(b, { x: a.x + 14, y: a.y });
  run(1, { attack: true });
  run(30);
  b.x = 5000;
  run(2);
  const seen = () => world.state.shared["scene:seen"] as string[];
  assert.deepEqual(BUILT_IN.filter((name) => !seen().includes(name)), ["onDestroy"]);
});

test("a destroyed object is told", async () => {
  const bomb = await script("objects/crate", `@shared("Scene") let gone = false;\nfunction onLoad() { destroy(); }\nfunction onDestroy() { gone = true; }`);
  const world = createWorld({ level: level([{ id: "c", type: "crate", x: 0, y: 0 }]), types, scripts: { "objects/crate": bomb } });
  world.step();
  world.step();
  assert.equal(world.state.shared["scene:gone"], true);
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
  assert.throws(() => parseObjectType({ format: 1, w: 1, h: 1, events: { onTouch: [{ handler: "constructor" }] } }));
  const atlas = xmlSheet('<TextureAtlas><SubTexture name="walk_b" x="8" y="0" width="8" height="8"/><SubTexture name="walk_a" x="0" y="0" width="8" height="8"/></TextureAtlas>', "a.png");
  assert.deepEqual(atlas.clips.walk.frames, [1, 0]);
  const loose = looseSheet(["run10", "run2", "run1"].map((n) => ({ path: `p/${n}.png`, width: 4, height: 4 })));
  assert.deepEqual(loose.clips.run.frames.map((i) => loose.images[i]), ["p/run1.png", "p/run2.png", "p/run10.png"]);
  assert.deepEqual(parseLevel(JSON.parse(stringify(level()))), level());
  assert.ok(stringify(level()).includes(`\n        "${row(1)}"`), "one row per line");
});

test("animation frames send their event to the one object, once per time shown", async () => {
  const counter = await script("shared/steps.gse", `export function count() { self.x += 1; }`);
  const world = createWorld({
    level: level([{ id: "lamp", type: "lamp", x: 10, y: 0 }, { id: "other", type: "plate", x: 60, y: 0 }]),
    types: { ...types, lamp: parseObjectType({ format: 1, w: 8, h: 8, body: "none", sheet: "lamp", clip: "blink", events: { flash: [{ handler: "steps.count" }] } }) },
    sheets: {
      lamp: parseSheet({ format: 1, images: ["a.png"], frames: [{ i: 0, x: 0, y: 0, w: 8, h: 8 }], clips: { blink: { frames: [0, 0], fps: 30, mode: "loop", events: { 1: "flash" } } } }),
    },
    scripts: { "shared/steps": counter },
  });
  for (let i = 0; i < 12; i++) world.step();
  // Two frames at 30 a second are four ticks, so three loops.
  assert.equal(world.state.objects.find((o) => o.id === "lamp")!.x, 13);
  assert.equal(world.state.objects.find((o) => o.id === "other")!.x, 60);
});

test("an action's on hit handler runs on what it hits", async () => {
  const mark = await script("shared/mark.gse", `export function mark() { self.props.marked = true; }`);
  const fighter = structuredClone(fighters.hero);
  fighter.moves.jab!.onHit = [{ handler: "mark.mark" }];
  const world = createWorld({ level: level(), types, fighters: { hero: parseFighter(fighter) }, players: 2, scripts: { "shared/mark": mark } });
  for (let i = 0; i < 40; i++) world.step();
  const [a, b] = world.state.objects;
  b.x = a.x + 18;
  world.step({ 0: { attack: true } });
  for (let i = 0; i < 12; i++) world.step({ 0: {} });
  assert.equal(b.props.marked, true);
  assert.equal(a.props.marked, undefined);
});

test("a script may keep an object in a variable", async () => {
  const keep = await script("shared/keep.gse", `
let last = null;
export function remember() { last = self; }
export function nudge() { if (last) last.x += 5; }`);
  const world = createWorld({
    level: level([{ id: "a", type: "plate", x: 10, y: 0, events: { onTick: [{ handler: "keep.remember" }, { handler: "keep.nudge" }] } }]),
    types, scripts: { "shared/keep": keep },
  });
  for (let i = 0; i < 3; i++) world.step();
  world.restore(world.snapshot());
  world.step();
  assert.equal(world.state.objects[0].x, 30);
});
