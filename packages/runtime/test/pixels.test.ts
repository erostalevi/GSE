import assert from "node:assert/strict";
import { test } from "node:test";
import { frameSize, parseSheet } from "../src/formats.ts";
import { ART_COLUMNS, artFrameAt, parseArt, parseDrawing, rasterise } from "../src/pixels.ts";

const art = (change: (a: any) => void = () => {}) => {
  const value: any = {
    format: 1, kind: "pixels", width: 2, height: 1,
    palette: { "0": "#00000000", r: "#ff0000", half: "#0000ff80" },
    layers: { base: { name: "base" }, top: { name: "top" } },
    layerOrder: ["base", "top"],
    frames: { a: { cels: { base: { rows: ["r,0"] } } }, b: { cels: { base: { rows: ["r,r"] }, top: { rows: ["half,0"] } } } },
    frameOrder: ["a", "b"],
  };
  change(value);
  return value;
};
const pixel = (p: ReturnType<typeof rasterise>, x: number, y = 0) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

test("frames sit side by side, layers blend bottom first", () => {
  const picture = rasterise(parseArt(art()));
  assert.deepEqual([picture.width, picture.height], [4, 1]);
  assert.deepEqual(pixel(picture, 0), [255, 0, 0, 255]);
  assert.deepEqual(pixel(picture, 1), [0, 0, 0, 0]);
  assert.deepEqual(pixel(picture, 2), [127, 0, 128, 255]);
  assert.deepEqual(pixel(picture, 3), [255, 0, 0, 255]);
});

test("a hidden layer is not drawn", () => {
  const picture = rasterise(parseArt(art((a) => (a.layers.top.hidden = true))));
  assert.deepEqual(pixel(picture, 2), [255, 0, 0, 255]);
});

test("a new frame never moves the earlier ones", () => {
  const source = parseArt(art());
  assert.deepEqual(artFrameAt(source, 1), [2, 0]);
  assert.deepEqual(artFrameAt(source, ART_COLUMNS), [0, 1]);
});

test("bad drawings are refused", () => {
  const refused: [string, (a: any) => void][] = [
    ["unknown colour", (a) => (a.frames.a.cels.base.rows = ["x,0"])],
    ["inherited name", (a) => (a.frames.a.cels.base.rows = ["toString,0"])],
    ["short row", (a) => (a.frames.a.cels.base.rows = ["r"])],
    ["missing layer", (a) => (a.frames.a.cels.nope = { rows: ["r,0"] })],
    ["order lists a frame twice", (a) => (a.frameOrder = ["a", "a"])],
    ["colour syntax", (a) => (a.palette.r = "red")],
    ["too large", (a) => (a.width = 257)],
    ["no frames", (a) => ((a.frames = {}), (a.frameOrder = []))],
    ["prototype key", (a) => (a.palette = JSON.parse('{"__proto__":"#ffffff"}'))],
  ];
  for (const [what, change] of refused) assert.throws(() => parseArt(art(change)), what);
});

test("a sheet's scale sets the size in game units", () => {
  const data = { format: 1, images: ["art/a.art.json"], frames: [{ i: 0, x: 0, y: 0, w: 64, h: 32 }], clips: {} };
  assert.deepEqual(frameSize(parseSheet(data), parseSheet(data).frames[0]), [64, 32]);
  const scaled = parseSheet({ ...data, scale: 4, smooth: true });
  assert.deepEqual(frameSize(scaled, scaled.frames[0]), [16, 8]);
  assert.equal(scaled.smooth, true);
  assert.throws(() => parseSheet({ ...data, scale: 0 }));
});

test("a high resolution drawing only names pictures in its own folder", () => {
  const raster = (image: string) => ({ format: 1, kind: "raster", width: 1024, height: 1024, layers: { l: { name: "l" } }, layerOrder: ["l"], frames: { f: { cels: { l: { image } } } }, frameOrder: ["f"] });
  assert.equal(parseDrawing(raster("art/hero/f-l-1.png"), "art/hero.art.json").kind, "raster");
  for (const image of ["art/other/f.png", "art/hero/../x.png", "assets/a.png", "art/hero/f.jpg", "/etc/x.png"]) {
    assert.throws(() => parseDrawing(raster(image), "art/hero.art.json"), image);
  }
  assert.throws(() => parseDrawing({ ...raster("art/hero/a.png"), width: 4097 }, "art/hero.art.json"), /width/);
  assert.throws(() => parseArt(raster("art/hero/a.png")), /kind/);
});
