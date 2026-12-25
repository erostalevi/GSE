import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSheet, type Sheet } from "@gse/runtime/formats";
import { clipsUsing, pack, rebuilt, type Place } from "../src/pack.ts";

const options = { padding: 1, extrude: 1, maxSize: 64 };
const pieces = [{ name: "a", w: 20, h: 30 }, { name: "b", w: 30, h: 10 }, { name: "c", w: 16, h: 16 }, { name: "d", w: 16, h: 16 }, { name: "e", w: 60, h: 40 }];
const overlap = (a: Place, b: Place) => a.page === b.page && a.x < b.x + b.w + 3 && b.x < a.x + a.w + 3 && a.y < b.y + b.h + 3 && b.y < a.y + a.h + 3;

test("pieces never overlap, stay inside their page and pack the same way every time", () => {
  const packed = pack(pieces, options);
  assert.equal(packed.places.length, pieces.length);
  for (const [i, a] of packed.places.entries()) {
    const page = packed.pages[a.page];
    assert.ok(a.x >= 1 && a.y >= 1 && a.x + a.w + 1 <= page.w && a.y + a.h + 1 <= page.h, a.name);
    assert.ok(page.w <= 64 && page.h <= 64);
    for (const b of packed.places.slice(i + 1)) assert.ok(!overlap(a, b), `${a.name} over ${b.name}`);
  }
  assert.ok(packed.pages.length > 1, "it took a second page");
  assert.deepEqual(pack([...pieces].reverse(), options), packed);
  assert.throws(() => pack([{ name: "huge", w: 63, h: 1 }], options), /huge/);
  assert.deepEqual(pack([], options), { pages: [], places: [] });
});

test("a rebuild keeps frame numbers, boxes and clips, and frees what left", () => {
  const empty: Sheet = { format: 1, images: [], frames: [], clips: {}, anchor: [0.5, 1] };
  const first = rebuilt(empty, pack(pieces.slice(2, 4), options), ["p1.png"], { walk: ["c", "d"] });
  assert.deepEqual(first.frames.map((f) => f.name), ["c", "d"]);
  assert.deepEqual(first.clips.walk.frames, [0, 1]);
  first.frames[1].boxes = [{ tag: "body", box: [0, 0, 1, 1] }];
  first.clips.walk.events = { "1": "step" };
  assert.deepEqual(clipsUsing(first, (name) => name === "c"), ["walk"]);

  const second = rebuilt(first, pack([pieces[3], pieces[0]], options), ["p1.png"], {});
  assert.deepEqual(second.frames.map((f) => f.name), ["a", "d"], "the new piece took the freed number");
  assert.equal(second.frames[1].boxes?.length, 1);
  assert.deepEqual(second.clips.walk, { frames: [1], fps: 8, mode: "loop", events: { "0": "step" } });
  parseSheet(second);

  const none = rebuilt(second, pack([], options), []);
  assert.deepEqual([none.frames, none.clips], [[], {}]);
});
