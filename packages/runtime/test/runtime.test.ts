import { createCamera } from "../src/camera.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { curve, spriteAnimation, tween } from "../src/anim.ts";
import { frameRect } from "../src/draw.ts";
import { createInput } from "../src/input.ts";
import { createLoop, type Scheduler } from "../src/loop.ts";
import { rectsOverlap, seededRandom, Vector2, Vector3 } from "../src/math.ts";
import { NotNativeError, storage } from "../src/native.ts";
import { computeViewport } from "../src/screen.ts";

function manualScheduler() {
  let next: ((t: number) => void) | null = null;
  const scheduler: Scheduler = { request: (cb) => ((next = cb), 1), cancel: () => (next = null) };
  return { scheduler, tick: (t: number) => next?.(t) };
}

test("vectors", () => {
  assert.ok(new Vector2(3, 4).normalize().equals(new Vector2(0.6, 0.8)));
  assert.ok(new Vector2().normalize().equals(new Vector2()));
  assert.ok(new Vector2(1, 0).rotate(Math.PI / 2).equals(new Vector2(0, 1)));
  assert.equal(new Vector3(1, 0, 0).cross(new Vector3(0, 1, 0)).z, 1);
  assert.equal(rectsOverlap({ x: 0, y: 0, width: 1, height: 1 }, { x: 1, y: 0, width: 1, height: 1 }), false);
});

test("seeded random repeats and stays in range", () => {
  const a = seededRandom(7);
  const b = seededRandom(7);
  for (let i = 0; i < 100; i++) {
    const value = a.int(1, 6);
    assert.equal(value, b.int(1, 6));
    assert.ok(value >= 1 && value <= 6);
  }
});

test("loop runs fixed steps whatever the frame rate, and limits catch-up", () => {
  const { scheduler, tick } = manualScheduler();
  let updates = 0;
  const loop = createLoop({ scheduler, updatesPerSecond: 60, update: () => updates++ });
  loop.start();
  for (let ms = 0; ms <= 1000; ms += 1000 / 120) tick(ms);
  assert.ok(Math.abs(updates - 60) <= 1, String(updates));
  updates = 0;
  tick(60_000);
  assert.ok(updates <= 15, String(updates));
});

test("loop fps cap skips frames", () => {
  const { scheduler, tick } = manualScheduler();
  let draws = 0;
  const loop = createLoop({ scheduler, maxFps: 30, update() {}, render: () => draws++ });
  loop.start();
  for (let i = 0; i < 120; i++) tick((i * 1000) / 120);
  assert.ok(draws >= 29 && draws <= 31, String(draws));
});

test("animation, tween and curve", () => {
  const walk = spriteAnimation([4, 5, 6], 10);
  walk.update(0.35);
  assert.equal(walk.frame, 4);
  const once = spriteAnimation([1, 2], 10, false);
  once.update(5);
  assert.deepEqual([once.frame, once.done], [2, true]);
  const move = tween(0, 10, 2);
  assert.equal(move.update(1), 5);
  const path = curve([{ time: 0, value: 0 }, { time: 2, value: 4 }]);
  assert.deepEqual([path(-1), path(1), path(9)], [0, 2, 4]);
  assert.throws(() => curve([]));
});

test("input reports presses once and forgets keys on blur", () => {
  const target = new EventTarget();
  const input = createInput({ jump: ["Space", "Pad0"] }, { target, gamepads: () => [] });
  const key = (type: string) => target.dispatchEvent(Object.assign(new Event(type), { code: "Space" }));
  key("keydown");
  assert.deepEqual([input.isDown("jump"), input.wasPressed("jump")], [true, true]);
  input.endUpdate();
  assert.equal(input.wasPressed("jump"), false);
  target.dispatchEvent(new Event("blur"));
  assert.equal(input.isDown("jump"), false);
});

test("typing in a text field is left alone", () => {
  const target = new EventTarget();
  const input = createInput({ left: ["KeyA"] }, { target, gamepads: () => [] });
  const event = Object.assign(new Event("keydown", { cancelable: true }), { code: "KeyA" });
  Object.defineProperty(event, "target", { value: { tagName: "INPUT" } });
  target.dispatchEvent(event);
  assert.deepEqual([event.defaultPrevented, input.isDown("left")], [false, false]);
});

test("screen scaling keeps the aspect ratio", () => {
  const view = computeViewport({ width: 100, height: 100 }, { width: 400, height: 250 }, "fit");
  assert.deepEqual([view.width, view.height, view.x, view.y], [250, 250, 75, 0]);
  assert.equal(computeViewport({ width: 100, height: 100 }, { width: 400, height: 250 }, "integer").scaleX, 2);
  assert.deepEqual(frameRect({ image: { width: 64, height: 32 } as never, frameWidth: 16, frameHeight: 16 }, 5),
    { x: 16, y: 16, width: 16, height: 16 });
});

test("native features fail clearly outside a GSE window", async () => {
  await assert.rejects(storage.get("x"), NotNativeError);
});

test("a camera framing one point settles at the largest zoom allowed, on whole pixels", () => {
  const camera = createCamera({ width: 384, height: 216, smoothing: 6, pixelSnap: true });
  for (let i = 0; i < 200; i++) camera.frame([{ x: 100.3, y: 50.7 }], 90, 1 / 60);
  assert.equal(camera.zoom, 1);
  const corner = camera.toScreen({ x: 0, y: 0 });
  assert.deepEqual([corner.x % 1, corner.y % 1], [0, 0]);
});

test("each player can have their own gamepad, and a lone player any", () => {
  const pad = (...on: number[]) => ({ buttons: [0, 1].map((i) => ({ pressed: on.includes(i) })), axes: [0, 0] }) as unknown as Gamepad;
  let pads: (Gamepad | null)[] = [pad(), null, pad(0)];
  const input = createInput({ "0:a": ["Pad0"], "1:a": ["Pad0"], any: ["Pad0"] }, { target: new EventTarget(), gamepads: () => pads, padFor: (a) => (a === "any" ? undefined : Number(a[0])) });
  input.poll();
  assert.deepEqual([input.isDown("0:a"), input.isDown("1:a"), input.isDown("any"), input.wasPressed("1:a")], [false, true, true, true]);
  input.endUpdate();
  input.poll();
  assert.equal(input.wasPressed("1:a"), false);
  pads = [pad(0)];
  input.poll();
  assert.deepEqual([input.isDown("0:a"), input.isDown("1:a"), input.wasPressed("0:a")], [true, false, true]);
});

test("a held zoom wins over the fit, and an area moves the target smoothly inside it", () => {
  const camera = createCamera({ width: 100, height: 100, bounds: { x: 0, y: 0, width: 1000, height: 1000 } });
  camera.lookAt({ x: 500, y: 500 });
  const area = { x: 0, y: 0, w: 200, h: 200 };
  camera.frame([{ x: 500, y: 500 }], 10, 1 / 60, 1, { zoom: 2, area });
  assert.ok(camera.x < 500 && camera.x > 175, "it glides, not jumps");
  for (let i = 0; i < 600; i++) camera.frame([{ x: 500, y: 500 }], 10, 1 / 60, 1, { zoom: 2, area });
  assert.equal(camera.zoom, 2);
  assert.ok(Math.abs(camera.x - 175) < 0.01 && Math.abs(camera.y - 175) < 0.01);
});
