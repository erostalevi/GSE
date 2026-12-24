import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevel, parseObjectType } from "../src/formats.ts";
import { applyPlayerLevel, toPlayerLevel } from "../src/maker.ts";

const base = parseLevel({
  format: 1, width: 4, height: 4, tileSize: 16, color: "#000000", tileset: "tiles", backgrounds: [],
  layers: [{ name: "ground", kind: "solid", rows: ["0,0,0,0", "0,0,0,0", "0,0,0,0", "1,1,1,1"] }],
  objects: [{ id: "boss", type: "boss", x: 0, y: 0, code: "objects/boss" }],
  spawns: [{ x: 8, y: 8 }],
});
const types = {
  boss: parseObjectType({ format: 1, w: 16, h: 16 }),
  crate: parseObjectType({ format: 1, w: 16, h: 16, placeable: true }),
};

test("a player level keeps the author's objects and takes only tiles and placeable things", () => {
  const data = toPlayerLevel(base);
  data.layers.ground = ["2,0,0,0", "0,0,0,0", "0,0,0,0", "0,0,0,0"];
  data.objects.push({ type: "crate", x: 16, y: 16 });
  // Extra fields are how someone would try to smuggle code in.
  Object.assign(data.objects[1], { code: "objects/evil", events: { onTouch: [{ handler: "a.b" }] } });
  const level = applyPlayerLevel(base, data, types, 4);
  assert.equal(level.objects[0].code, "objects/boss");
  assert.deepEqual(level.objects[1], { id: "made-1", type: "crate", x: 16, y: 16 });
  assert.equal(level.layers[0].rows[0], "2,0,0,0");
});

test("broken or cheating player levels are refused", () => {
  const change = (edit: (d: ReturnType<typeof toPlayerLevel>) => void) => {
    const data = toPlayerLevel(base);
    edit(data);
    return () => applyPlayerLevel(base, data, types, 4);
  };
  assert.throws(change((d) => d.objects.push({ type: "boss", x: 0, y: 0 })), /cannot place/);
  assert.throws(change((d) => d.objects.push({ type: "__proto__", x: 0, y: 0 })), /cannot place/);
  assert.throws(change((d) => d.objects.push({ type: "crate", x: 1e9, y: 0 })), /outside/);
  assert.throws(change((d) => (d.layers.ground = ["9,0,0,0", "0,0,0,0", "0,0,0,0", "0,0,0,0"])), /no such tile/);
  assert.throws(change((d) => (d.layers.ground = ["0"])), /does not fit/);
  assert.throws(change((d) => d.objects.push(...Array(600).fill({ type: "crate", x: 0, y: 0 }))), /at most/);
  assert.throws(() => applyPlayerLevel(base, { format: 2 }, types, 4), /not a player level/);
});
