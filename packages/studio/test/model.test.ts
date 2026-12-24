import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLevel } from "@gse/runtime/formats";
import { duplicateObject, fill, knockbackPath, newLevel, paintLine, paintRect, placeObject, readLayer, renameScript, uniqueName, writeLayer } from "../web/model.ts";

test("painting stays inside the level and fill stops at other tiles", () => {
  const grid = readLayer(["0,0,0", "1,1,1", "0,0,0"]);
  paintRect(grid, [2, 2], [-4, 2], 5);
  fill(grid, [0, 0], 7);
  fill(grid, [9, 9], 3);
  assert.deepEqual(writeLayer(grid), ["7,7,7", "1,1,1", "5,5,5"]);
});

test("new objects and copies get their own names", () => {
  const level = newLevel("tiles", 4, 4);
  const first = placeObject(level, "crate", 10.4, 3);
  placeObject(level, "crate", 20, 3);
  const copy = duplicateObject(level, first.id, 16)!;
  assert.deepEqual(level.objects.map((o) => o.id), ["crate-1", "crate-2", "crate-3"]);
  assert.equal(copy.x, 26);
  assert.equal(uniqueName("door-7", []), "door-1");
  assert.deepEqual(parseLevel(level), level);
});

test("renaming a script keeps levels and handlers pointing at it", () => {
  const level = { code: "levels/a", objects: [{ code: "objects/door", events: { onUse: [{ handler: "handlers.open" }, { handler: "other.open" }] } }] };
  assert.ok(renameScript(level, "objects/door", "objects/gate"));
  assert.ok(renameScript(level, "shared/handlers", "shared/doors/all"));
  assert.ok(!renameScript(level, "shared/missing", "shared/x"));
  assert.deepEqual(level.objects[0], { code: "objects/gate", events: { onUse: [{ handler: "doors/all.open" }, { handler: "other.open" }] } });
});

test("a quick drag leaves no gaps", () => {
  const grid = readLayer(["0,0,0,0", "0,0,0,0"]);
  paintLine(grid, [0, 0], [3, 1], 2);
  assert.ok([0, 1, 2, 3].every((x) => grid[0][x] === 2 || grid[1][x] === 2));
});

test("more damage throws a target further, and weight holds it back", () => {
  const move = { damage: 10, knockback: { base: 100, growth: 2, angle: 45 } };
  const target = { weight: 1, gravity: 900, fall: 400 };
  const far = (percent: number, weight = 1) => knockbackPath(move, { ...target, weight }, percent).at(-1)![0];
  assert.ok(far(0) > 0 && far(60) > far(0) && far(120) > far(60));
  assert.ok(far(60, 2) < far(60));
});
