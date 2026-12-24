import assert from "node:assert/strict";
import { test } from "node:test";
import { createAudio } from "../src/audio.ts";
import { createCamera } from "../src/camera.ts";
import { createEffects } from "../src/fx.ts";
import { rms } from "../src/media.ts";
import { createSaves, type SaveStore } from "../src/save.ts";
import { createAnimator, gridFrames, parseAseprite, type Clip } from "../src/sprites.ts";
import { createTilemap, moveAndCollide, parseTilemap, type TileKind } from "../src/tilemap.ts";

function memory(): SaveStore & { values: Map<string, unknown>; writes: number } {
  const values = new Map<string, unknown>();
  const store = {
    values,
    writes: 0,
    get: async (k: string) => values.get(k) ?? null,
    set: async (k: string, v: unknown) => void (store.writes++, values.set(k, v)),
    remove: async (k: string) => void values.delete(k),
    keys: async () => [...values.keys()],
  };
  return store;
}

test("animator: loop, once, pingpong and frame events", () => {
  const events: string[] = [];
  const clips: Record<"walk" | "hit" | "swing", Clip> = {
    walk: { frames: [0, 1], fps: 10, events: { 1: "step" } },
    hit: { frames: [2, 3], fps: 10, mode: "once" },
    swing: { frames: [0, 1, 2], fps: 10, mode: "pingpong" },
  };
  const anim = createAnimator({ frames: gridFrames(40, 20, 10, 10), clips }, "walk", (e) => events.push(e));
  anim.update(0.45);
  assert.deepEqual(events, ["step", "step"]);
  anim.play("hit");
  anim.update(5);
  assert.deepEqual([anim.done, anim.frame.x], [true, 30]);
  anim.play("swing");
  const seen = [anim.frame.x];
  for (let i = 0; i < 4; i++) (anim.update(0.1001), seen.push(anim.frame.x));
  assert.deepEqual(seen, [0, 10, 20, 10, 0]);
  anim.update(1e9);
  assert.throws(() => anim.play("nope" as "walk"));
});

test("aseprite exports become frames and clips", () => {
  const atlas = parseAseprite({
    frames: { a: { frame: { x: 0, y: 0, w: 8, h: 8 }, duration: 200 } },
    meta: { frameTags: [{ name: "idle", from: 0, to: 0 }] },
  });
  assert.deepEqual([atlas.frames[0].duration, atlas.clips.idle.frames], [0.2, [0]]);
  assert.throws(() => parseAseprite({ frames: [] }));
});

test("levels survive saving, and damaged files are refused", () => {
  const map = createTilemap(20, 10, 16);
  map.set(3, 2, 7);
  const again = parseTilemap(JSON.parse(JSON.stringify(map)));
  assert.equal(again.get(3, 2), 7);
  assert.equal(again.get(99, 99), 0);
  for (const bad of [null, { width: 1e6, height: 1e6, tileSize: 1, tiles: [] },
    { width: 2, height: 1, tileSize: 1, tiles: [1, 99] }, { width: 2, height: 1, tileSize: 1, tiles: [1, 1] }]) {
    assert.throws(() => parseTilemap(bad));
  }
});

test("tile collision: walls, floors, one-way platforms and high speed", () => {
  const map = createTilemap(10, 10, 10);
  for (let c = 0; c < 10; c++) map.set(c, 8, 1);
  map.set(5, 7, 1);
  map.set(2, 5, 2);
  const kind = (t: number): TileKind => (t === 1 ? "solid" : t === 2 ? "oneway" : "empty");
  const body = { x: 0, y: 72, w: 8, h: 8 };
  assert.equal(moveAndCollide(map, body, 500, 0, kind).right, true);
  assert.equal(body.x, 42);
  const falling = { x: 21, y: 0, w: 8, h: 8 };
  assert.equal(moveAndCollide(map, falling, 0, 500, kind).bottom, true);
  assert.equal(falling.y, 42, "lands on the one-way platform");
  moveAndCollide(map, falling, 0, 500, kind, true);
  assert.equal(falling.y, 72, "drops through to the floor");
  moveAndCollide(map, falling, 0, -40, kind);
  assert.equal(falling.y, 32, "jumps up through it");
});

test("camera stays in bounds and converts coordinates both ways", () => {
  const camera = createCamera({ width: 100, height: 100, bounds: { x: 0, y: 0, width: 300, height: 50 } });
  camera.follow({ x: 1000, y: 1000 }, 1);
  assert.deepEqual([camera.x, camera.y], [250, 25]);
  camera.zoom = 2;
  const point = camera.toWorld(camera.toScreen({ x: 210, y: 30 }));
  assert.deepEqual(point, { x: 210, y: 30 });
});

test("particles expire and are capped", () => {
  const fx = createEffects(10);
  fx.burst(0, 0, { count: 50 });
  assert.equal(fx.count, 10);
  fx.update(5);
  assert.equal(fx.count, 0);
});

test("saves: defaults, migration, newer versions and autosave", async () => {
  const store = memory();
  const v1 = createSaves({ version: 1, store, defaults: () => ({ coins: 0 }) });
  assert.deepEqual(await v1.load(), { coins: 0 });
  await v1.save({ coins: 5 });
  const v2 = createSaves({
    version: 2, store, defaults: () => ({ gold: 0 }), autosaveMs: 10,
    migrate: (old) => ({ gold: (old as { coins: number }).coins }),
  });
  assert.deepEqual(await v2.load(), { gold: 5 });
  store.writes = 0;
  v2.autosave({ gold: 6 });
  v2.autosave({ gold: 7 });
  await v2.flush();
  assert.deepEqual([store.writes, await v2.load(), await v2.slots()], [1, { gold: 7 }, ["main"]]);
  await assert.rejects(v1.load(), /newer version/);
});

test("audio limits stacked voices and keeps volume through mute", () => {
  let started = 0;
  const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {} });
  const node = () => ({ gain: param(), pan: param(), playbackRate: param(), connect() {}, disconnect() {} });
  const gains: ReturnType<typeof node>[] = [];
  const context = {
    state: "running", destination: {}, currentTime: 0,
    createGain: () => (gains.push(node()), gains.at(-1)),
    createBuffer: () => ({ copyToChannel() {} }),
    createBufferSource: () => ({ ...node(), start: () => started++, stop() {} }),
  } as unknown as AudioContext;
  const audio = createAudio({ context, maxVoices: 2 });
  audio.add("beep", new Float32Array(4));
  for (let i = 0; i < 5; i++) audio.play("beep");
  assert.equal(started, 2);
  audio.setVolume("master", 0.5);
  audio.muted = true;
  assert.equal(gains[0].gain.value, 0);
  audio.muted = false;
  assert.equal(gains[0].gain.value, 0.5);
  assert.throws(() => audio.play("missing"));
});

test("loudness", () => {
  assert.equal(rms(new Float32Array([0.5, -0.5])), 0.5);
  assert.equal(rms(new Float32Array(0)), 0);
});
