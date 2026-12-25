import assert from "node:assert/strict";
import { test } from "node:test";
import { systemBindings } from "../src/system.ts";

const on = (keys: Record<string, string[]>) => Object.keys(keys).filter((k) => keys[k].length).map((k) => k.slice(4)).sort();

test("a shipped game has no pause, step, rewind, box or building keys", () => {
  assert.deepEqual(on(systemBindings({ debug: false, maker: false, bound: new Set() })), ["mute", "restart"]);
});

test("debug and building keys are there when asked for, unless the game uses them", () => {
  const keys = on(systemBindings({ debug: true, maker: false, bound: new Set(["KeyP"]) }));
  assert.deepEqual(keys, ["back", "boxes", "fast", "forward", "mute", "restart", "step"]);
  assert.ok(on(systemBindings({ debug: false, maker: true, bound: new Set(["Tab"]) })).includes("build"));
});
