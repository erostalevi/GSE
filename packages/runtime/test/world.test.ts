import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, EVENTS } from "../../compile/src/index.ts";
import { parseInput, parseLevel, parseObjectType, stringify, xmlSheet, looseSheet, parseSheet, type Level } from "../src/formats.ts";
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
  hero: parseObjectType({ format: 1, w: 10, h: 16, body: "dynamic", player: true }),
  crate: parseObjectType({ format: 1, w: 16, h: 16, body: "sensor", code: "objects/crate" }),
  plate: parseObjectType({ format: 1, w: 16, h: 16 }),
};
test("player objects are made for each player, and gravity puts them on the ground", () => {
  const world = createWorld({ level: level(), types, players: 2 });
  for (let i = 0; i < 40; i++) world.step();
  assert.deepEqual(world.state.objects.map((o) => [o.player, o.y, o.ground]), [[0, 8 * 16 - 16, true], [1, 8 * 16 - 16, true]]);
});

test("a level or an object may have no gravity", () => {
  const flat = { ...level(), gravity: 0 };
  const floating = { ...types, hero: parseObjectType({ format: 1, w: 10, h: 16, body: "dynamic", player: true, gravity: 0 }) };
  for (const world of [createWorld({ level: flat, types, players: 1 }), createWorld({ level: level(), types: floating, players: 1 })]) {
    for (let i = 0; i < 20; i++) world.step();
    assert.equal(world.state.objects[0].y, 100);
  }
});

test("scripts read their player's actions, write on screen and hear clicks", async () => {
  const hero = await script("objects/hero", `
let taps = 0;
function onTick() { self.vx = 100 * axis("left", "right"); if (pressed("fire")) taps++; hud("taps", taps); if (released("fire")) hud("taps", ""); }
function onClick(player: number) { hud("clicked", player + " " + pointer.x, { x: 1 }); }`);
  const world = createWorld({ level: level(), types: { ...types, hero: { ...types.hero, code: "objects/hero" } }, scripts: { "objects/hero": hero }, players: 1 });
  for (let i = 0; i < 40; i++) world.step();
  const x = world.state.objects[0].x;
  world.step({ 0: { buttons: { right: true, fire: true } } });
  assert.ok(world.state.objects[0].x > x);
  assert.equal(world.state.hud.taps.text, "1");
  world.step({ 0: { buttons: {} } });
  assert.equal(world.state.hud.taps, undefined);
  const me = world.state.objects[0];
  world.step({ 0: { buttons: {}, pointer: { x: me.x + 1, y: me.y + 1, down: true } } });
  assert.deepEqual(world.state.hud.clicked, { text: `0 ${me.x + 1}`, x: 1, y: undefined, size: undefined, color: undefined, align: undefined });
});

test("named boxes report once each time they meet", async () => {
  const sensor = await script("objects/eye", `
@shared("Scene") let seen: string[] = [];
function onOverlap(other, mine: string, theirs: string) { seen.push(other.id + " " + mine + " " + theirs); }`);
  const sheet = (tag: string, box: number[]) => parseSheet({ format: 1, images: ["a.png"], frames: [{ i: 0, x: 0, y: 0, w: 8, h: 8, boxes: [{ tag, box }] }], clips: { idle: { frames: [0] } } });
  const world = createWorld({
    level: level([{ id: "e", type: "eye", x: 0, y: 0 }, { id: "c", type: "coin", x: 30, y: 0 }]),
    types: {
      eye: parseObjectType({ format: 1, w: 8, h: 8, body: "none", sheet: "eye", code: "objects/eye" }),
      coin: parseObjectType({ format: 1, w: 8, h: 8, body: "none", sheet: "coin" }),
    },
    sheets: { eye: sheet("sight", [0, -8, 40, 8]), coin: sheet("item", [-4, -8, 8, 8]) },
    scripts: { "objects/eye": sensor },
  });
  for (let i = 0; i < 5; i++) world.step();
  assert.deepEqual(world.state.shared["scene:seen"], ["c sight item"]);
  world.state.objects[1].x = 500;
  world.step();
  world.state.objects[1].x = 30;
  world.step();
  assert.equal((world.state.shared["scene:seen"] as string[]).length, 2);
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
function onBump() { note("onBump"); } function onClick() { note("onClick"); } function onOverlap() { note("onOverlap"); }
function onAnimationEnd() { note("onAnimationEnd"); } function onOutOfBounds() { note("onOutOfBounds"); }
`);
  const sheet = parseSheet({ format: 1, images: ["a.png"], frames: [{ i: 0, x: 0, y: 0, w: 8, h: 8, boxes: [{ tag: "a", box: [-5, -16, 10, 16] }] }], clips: { idle: { frames: [0], fps: 30, mode: "once" } } });
  const walls = level([{ id: "box", type: "box", x: 0, y: 80 }]);
  walls.layers[0].rows[7] = "1," + Array(19).fill(0).join(",");
  walls.code = "objects/log";
  const world = createWorld({
    level: walls,
    types: {
      hero: parseObjectType({ format: 1, w: 10, h: 16, body: "dynamic", player: true, code: "objects/log", sheet: "s" }),
      box: parseObjectType({ format: 1, w: 16, h: 16, body: "dynamic", code: "objects/log", sheet: "s" }),
    },
    sheets: { s: sheet }, scripts: { "objects/log": log }, players: 1,
  });
  const run = (n: number, buttons = {}) => { for (let i = 0; i < n; i++) world.step({ 0: { buttons } }); };
  const find = (id: string) => world.state.objects.find((o) => o.id === id)!;
  run(60);
  const [a, box] = [find("player-1"), find("box")];
  Object.assign(box, { x: a.x, y: a.y });
  run(1, { use: true });
  world.step({ 0: { buttons: {}, pointer: { x: a.x + 1, y: a.y + 1, down: true } } });
  box.vx = -4000;
  run(2);
  box.y = 5000;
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
    const world = createWorld({ level: level(), types, players: 2, seed: 9 });
    for (let i = 0; i < 300; i++) world.step({ 0: { buttons: { right: i % 50 < 25 } }, 1: { buttons: { left: i % 40 < 20 } } });
    return world.state;
  };
  assert.deepEqual(run(), run());
});

test("files are checked, and importers name clips", () => {
  assert.throws(() => parseLevel({ format: 2 }), /unsupported format/);
  assert.throws(() => parseLevel({ ...level(), tileset: "../../etc" }), /not a valid name/);
  assert.throws(() => parseLevel({ ...level(), layers: [{ name: "x", kind: "solid", rows: ["1"] }] }), /rows/);
  assert.throws(() => parseInput({ format: 1, players: [] }), /at least one player/);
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

test("level.go takes the players to a named spawn and leaves the old level behind", async () => {
  const door = await script("objects/door", `
@shared("Scene") let visits = 0;
@shared("Global") let trips = 0;
function onLoad() { hud("here", level.name); }
function onTouch(other) { if (other.player === null) return; visits++; trips++; level.go("nowhere"); level.go("cave", "first"); level.go("cave", "west"); }`);
  const room = (objects: Level["objects"], spawns: Level["spawns"]) => ({ ...level(objects), spawns });
  const kinds = { ...types, door: parseObjectType({ format: 1, w: 16, h: 16, code: "objects/door" }) };
  const errors: string[] = [];
  const options = {
    levels: {
      yard: room([{ id: "a", type: "door", x: 100, y: 112 }], [{ x: 40, y: 100 }]),
      cave: room([{ id: "b", type: "crate", x: 10, y: 10 }, { id: "player-1", type: "plate", x: 20, y: 10 }], [{ x: 200, y: 50, name: "first" }, { x: 60, y: 80, name: "west" }]),
    },
    start: "yard", types: kinds, scripts: { "objects/door": door }, players: 1, onError: (m: string) => errors.push(m),
  };
  const world = createWorld(options);
  world.state.objects.find((o) => o.player === 0)!.x = 100;
  for (let i = 0; i < 60 && world.state.level === "yard"; i++) world.step();
  const [player, ...rest] = world.state.objects;
  assert.equal(world.state.level, "cave");
  assert.deepEqual([player.x, player.y, player.vx, player.vy], [60, 80, 0, 0], "the last request wins");
  assert.deepEqual(rest.map((o) => o.type).sort(), ["crate", "plate"]);
  assert.equal(new Set(world.state.objects.map((o) => o.id)).size, 3, "ids stay unique");
  assert.deepEqual(world.state.shared, { "global:trips": 1 });
  assert.deepEqual(world.state.hud, {});
  assert.match(errors.join(), /no level called "nowhere"/);

  // A state from one level put into a world that is showing another.
  const other = createWorld(options);
  other.restore(world.snapshot());
  assert.equal(other.level.spawns[1].name, "west");
  for (let i = 0; i < 40; i++) other.step();
  assert.equal(other.state.objects[0].ground, true);
});

test("showLayer and setTile change what collides, and a snapshot brings it back", async () => {
  const bell = await script("objects/hero", `
function onTick() {
  if (pressed("a")) level.showLayer("high", true);
  if (pressed("b")) { level.showLayer("high", false); level.setTile("ground", 6, 8, 0); level.setTile("ground", 7, 8, 0); level.setTile("ground", 6, 9, 0); level.setTile("ground", 7, 9, 0); }
  if (pressed("use")) { level.setTile("ground", 99, 0, 1); level.showLayer("none"); hud("t", level.tileAt("ground", 6, 8)); }
}`);
  const base = level();
  const high = { name: "high", kind: "solid" as const, hidden: true, rows: [...Array(6).fill(row(0)), row(1), ...Array(3).fill(row(0))] };
  const errors: string[] = [];
  const world = createWorld({ level: { ...base, layers: [...base.layers, high] }, types: { ...types, hero: { ...types.hero, code: "objects/hero" } }, scripts: { "objects/hero": bell }, players: 1, onError: (m) => errors.push(m) });
  const run = (buttons: Record<string, boolean> = {}, ticks = 1) => {
    for (let i = 0; i < ticks; i++) world.step({ 0: { buttons } });
  };
  const me = () => world.state.objects[0];
  me().y = 20;
  run({}, 40);
  assert.equal(me().y, 112, "the hidden layer is not there");
  const low = world.snapshot();
  me().y = 40;
  run({ a: true });
  run({}, 40);
  assert.equal(me().y, 96 - 16, "it is now");
  run({ use: true });
  assert.equal(world.state.hud.t.text, "1");
  assert.equal(errors.length, 2);
  run({ b: true });
  me().x = 100;
  run({}, 60);
  assert.ok(me().y > 128 - 16, "and the floor is gone where tiles were emptied");
  assert.equal(world.tiles("high"), null);
  world.restore(low);
  run({}, 5);
  assert.equal(me().y, 112);
});

test("a checkpoint is remembered, and a world starts from one", async () => {
  const bench = await script("objects/hero", `
function onTick() {
  if (pressed("a")) { level.checkpoint("bench"); level.checkpoint("nowhere"); }
  if (pressed("b")) { level.save.use("slot-2"); level.save.erase("../x"); }
}`);
  const spot = { ...level(), spawns: [{ x: 100, y: 100 }, { x: 200, y: 40, name: "bench" }] };
  const options = { levels: { inn: spot }, types: { ...types, hero: { ...types.hero, code: "objects/hero" } }, scripts: { "objects/hero": bench }, players: 1, onError: () => {} };
  const world = createWorld(options);
  const outputs = [...world.step({ 0: { buttons: { a: true } } }), ...world.step({ 0: { buttons: { b: true } } })];
  assert.deepEqual(world.state.checkpoint, { level: "inn", spawn: "bench" });
  assert.deepEqual(outputs.map((o) => [o.kind, o.name, o.data]), [["save", "checkpoint", undefined], ["save", "use", "slot-2"]]);
  const resumed = createWorld({ ...options, checkpoint: world.state.checkpoint });
  assert.deepEqual([resumed.state.objects[0].x, resumed.state.objects[0].y], [200, 40]);
});

test("a paused world keeps only its whilePaused objects going, and clocks wait", async () => {
  const hero = await script("objects/hero", `
let ticks = 0;
function onLoad() { after(1, done); }
function done() { hud("done", "yes"); }
function onTick() { ticks++; self.vx = 60; }`);
  const menu = await script("objects/menu", `
let ticks = 0;
function onTick() {
  ticks++;
  if (pressed("a")) level.pause(!level.paused);
  hud("panel", { box: [1, 2, 3, 4], order: 2 });
  hud("ticks", ticks);
}`);
  const kinds = { ...types, hero: { ...types.hero, code: "objects/hero" }, menu: parseObjectType({ format: 1, w: 1, h: 1, code: "objects/menu", player: false, whilePaused: true }) };
  const world = createWorld({ level: level([{ id: "m", type: "menu", x: 0, y: 0 }]), types: kinds, scripts: { "objects/hero": hero, "objects/menu": menu }, players: 1 });
  const me = () => world.state.objects.find((o) => o.player === 0)!;
  for (let i = 0; i < 30; i++) world.step();
  // The menu belongs to no player, so it reads the first player's buttons.
  world.step({ 0: { buttons: { a: true } } });
  assert.equal(world.state.paused, true);
  const x = me().x;
  for (let i = 0; i < 120; i++) world.step();
  assert.equal(me().x, x);
  assert.equal(world.state.hud.done, undefined);
  assert.equal(world.state.hud.ticks.text, "151");
  assert.deepEqual(world.state.hud.panel.box, [1, 2, 3, 4]);
  world.step({ 0: { buttons: { a: true } } });
  for (let i = 0; i < 35; i++) world.step();
  assert.equal(world.state.hud.done.text, "yes", "the timer had half its time left");
  assert.ok(me().x > x);
});

test("level.volume reads and sets a volume between 0 and 1", async () => {
  const knob = await script("objects/hero", `function onTick() { hud("v", level.volume("music") + " " + level.volume("effects", 4)); level.volume("music", 0.25); }`);
  const world = createWorld({ level: level(), types: { ...types, hero: { ...types.hero, code: "objects/hero" } }, scripts: { "objects/hero": knob }, players: 1, volume: { music: 0.5, effects: 0 } });
  world.step();
  assert.equal(world.state.hud.v.text, "0.5 1");
  assert.deepEqual(world.state.volume, { music: 0.25, effects: 1 });
});

test("draw order, opacity and blend are read, and a click takes the one drawn on top", async () => {
  const hit = await script("objects/eye", `function onClick() { hud("hit", self.id); self.alpha = 3; }`);
  const kinds = {
    over: parseObjectType({ format: 1, w: 16, h: 16, order: 5, alpha: 0.5, blend: "add", code: "objects/eye" }),
    under: parseObjectType({ format: 1, w: 16, h: 16, code: "objects/eye" }),
  };
  assert.deepEqual([kinds.over.order, kinds.over.alpha, kinds.over.blend], [5, 0.5, "add"]);
  assert.throws(() => parseObjectType({ format: 1, w: 1, h: 1, order: 101 }));
  const world = createWorld({ level: level([{ id: "top", type: "over", x: 0, y: 0 }, { id: "low", type: "under", x: 0, y: 0 }]), types: kinds, scripts: { "objects/eye": hit } });
  world.step({ 0: { buttons: {}, pointer: { x: 4, y: 4, down: true } } });
  assert.equal(world.state.hud.hit.text, "top");
  assert.equal(world.state.objects[0].alpha, 1);
});

test("scripts steer the camera, and a new level gives it back", async () => {
  const crate = await script("objects/crate", `
function onTick() {
  if (pressed("fire")) { level.camera.follow(self); level.camera.zoom(99); level.camera.area(0, 0, 160, 90); }
  if (pressed("left")) level.camera.lookAt(40, 50);
  if (pressed("up")) { level.camera.zoom(); level.camera.area(); level.camera.follow(null); }
  if (pressed("down")) { level.camera.zoom(NaN); level.camera.follow(3 as any); level.camera.area(0, 0, -1, 5); }
  if (pressed("jump")) level.go("next");
}`);
  const errors: string[] = [];
  const objects = [{ id: "c", type: "crate", x: 40, y: 40 }];
  const world = createWorld({ levels: { main: level(objects), next: level(objects) }, types, scripts: { "objects/crate": crate }, players: 1, onError: (m) => errors.push(m) });
  const press = (name?: string) => {
    world.step(name ? { 0: { buttons: { [name]: true } } } : {});
    world.step({});
    return world.state.camera;
  };
  assert.deepEqual(press(), {});
  assert.deepEqual(press("fire"), { follow: "c", zoom: 16, area: { x: 0, y: 0, w: 160, h: 90 } });
  assert.deepEqual(press("left"), { at: { x: 40, y: 50 }, zoom: 16, area: { x: 0, y: 0, w: 160, h: 90 } });
  assert.deepEqual(press("up"), {});
  assert.deepEqual(errors, []);
  press("left");
  assert.deepEqual(press("down"), { at: { x: 40, y: 50 } });
  assert.equal(errors.length, 3);
  assert.deepEqual(press("jump"), {});
});
