import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevel } from "../src/formats.ts";
import { createProgress } from "../src/progress.ts";
import type { SaveStore } from "../src/save.ts";

const levels = { cave: parseLevel({ format: 1, width: 1, height: 1, tileSize: 16, tileset: "tiles", layers: [], spawns: [{ x: 1, y: 1, name: "west" }] }) };

function memory(data: Record<string, unknown> = {}) {
  const store: SaveStore = {
    get: async (key) => data[key] ?? null,
    set: async (key, value) => void (data[key] = JSON.parse(JSON.stringify(value))),
    remove: async (key) => void delete data[key],
    keys: async () => Object.keys(data),
  };
  const reports: string[] = [];
  return { data, reports, progress: createProgress({ store, levels, report: (m) => reports.push(m) }) };
}

test("a save comes back, and the old kind is read once", async () => {
  const { progress, data } = memory({ "gse:state": { "global:coins": 3 } });
  assert.deepEqual(await progress.load("main"), { values: { "global:coins": 3 } });
  await progress.write("main", { values: { "global:coins": 4 }, level: "cave", spawn: "west" });
  assert.deepEqual(await progress.load("main"), { values: { "global:coins": 4 }, level: "cave", spawn: "west" });
  await progress.erase("main");
  assert.deepEqual(data, {});
});

test("what a save claims is checked", async () => {
  const at = (data: unknown) => ({ "save:main": { version: 1, data } });
  const gone = memory(at({ values: { "global:a": 1, "scene:b": 2, __proto__x: 3 }, level: "nowhere" }));
  assert.deepEqual(await gone.progress.load("main"), { values: { "global:a": 1 } });
  assert.equal(gone.reports.length, 1);
  assert.deepEqual(await memory(at({ values: {}, level: "cave", spawn: "north" })).progress.load("main"), { values: {} });
  assert.deepEqual(await memory(at("nonsense")).progress.load("main"), { values: {} });
});

test("a save from a newer version is never written over, and slots are limited", async () => {
  const newer = { version: 9, data: { values: {} } };
  const { progress, data, reports } = memory({ "save:main": newer });
  await progress.load("main");
  await progress.write("main", { values: { "global:a": 1 } });
  assert.deepEqual(data["save:main"], newer);
  for (let i = 0; i < 12; i++) await progress.write(`slot-${i}`, { values: {} });
  assert.equal(Object.keys(data).length, 10);
  assert.ok(reports.some((r) => /at most/.test(r)));
  await progress.write("../x", { values: {} });
  assert.equal(data["save:../x"], undefined);
});
