import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSheet } from "@gse/runtime/formats";
import { parseArt, rasterise } from "@gse/runtime/pixels";
import * as art from "../web/art.ts";

test("a new drawing, its sheet and every edit stay valid", () => {
  const source = art.newArt(4, 3);
  const [layer] = source.layerOrder;
  const [first] = source.frameOrder;
  const red = art.colorName(source, "#FF0000");
  assert.equal(art.colorName(source, "#ff0000"), red);

  const grid = art.readCel(source, first, layer);
  grid[0][0] = red;
  art.writeCel(source, first, layer, grid);
  const copy = art.addFrame(source, first);
  art.addFrame(source);
  const top = art.addLayer(source, "shade");
  art.moveLayer(source, top, -1);
  assert.deepEqual(source.layerOrder, [top, layer]);
  assert.deepEqual(source.frameOrder.slice(0, 2), [first, copy]);

  parseArt(JSON.parse(JSON.stringify(source)));
  const picture = rasterise(source);
  assert.deepEqual([...picture.data.slice(16, 20)], [255, 0, 0, 255], "the copied frame has the pixel");
  const sheet = parseSheet(art.drawingSheet("art/a.art.json", source));
  assert.deepEqual(sheet.frames[2], { i: 0, x: 8, y: 0, w: 4, h: 3 });
  assert.equal(art.artFrameOf(source, sheet.frames[1]), copy);
  assert.equal(art.drawingOf(sheet), "art/a.art.json");

  art.removeLayer(source, top);
  art.removeLayer(source, layer);
  assert.deepEqual(source.layerOrder, [layer], "the last layer stays");
});

test("an empty layer is not stored", () => {
  const source = art.newArt(2, 2);
  const [layer] = source.layerOrder;
  const [frame] = source.frameOrder;
  art.writeCel(source, frame, layer, art.readCel(source, frame, layer));
  assert.deepEqual(source.frames[frame].cels, {});
});

test("mirroring, and moving a selection", () => {
  assert.deepEqual(art.mirrored([0, 1], 4, 4, true, true), [[0, 1], [3, 1], [0, 2], [3, 2]]);
  const grid = [["a", "0", "0"], ["0", "0", "0"]];
  assert.deepEqual(art.moveArea(grid, art.areaOf([0, 0], [1, 0]), 2, 1, "0"), [["0", "0", "0"], ["0", "0", "a"]]);
  assert.deepEqual(grid[0], ["a", "0", "0"], "the original is kept");
});

test("palette files", () => {
  assert.deepEqual(art.parsePalette("ff0000\n#00FF00\nnot a colour\nff0000\n"), ["#ff0000", "#00ff00"]);
  assert.deepEqual(art.parsePalette("GIMP Palette\nName: x\n#\n255 0 0 red\n0 128 300 bad\n 0 0 255\n"), ["#ff0000", "#0000ff"]);
});
