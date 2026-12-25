import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../../compile/src/index.ts";
import { parseLevel, parseObjectType } from "../src/formats.ts";
import { parseSong } from "../src/song.ts";
import { createWorld, type ScriptModule } from "../src/world.ts";

const song = parseSong({
  format: 1, bpm: 120, instruments: { i: { wave: "sine" } }, tracks: { t: { instrument: "i" } }, sections: { a: { name: "main", bars: 1 } },
  progression: ["a"], intensity: [{ id: "c", name: "calm", gains: {} }],
});
const level = (music?: string) => parseLevel({ format: 1, width: 4, height: 4, tileSize: 16, tileset: "tiles", layers: [], objects: [], ...(music && { music }) });

test("a level's song starts it, carries over, and a sound file ends it", () => {
  const errors: string[] = [];
  const world = createWorld({ levels: { a: level("fx/theme.music.json"), b: level("fx/theme.music.json"), c: level("assets/x.ogg") }, start: "a", types: {}, songs: { theme: song }, onError: (m) => errors.push(m) });
  assert.equal(world.state.music?.song, "theme");
  const kept = world.snapshot();
  world.restore(kept);
  assert.deepEqual(world.state.music, kept.music);
  assert.deepEqual(errors, []);
});

async function script(source: string): Promise<ScriptModule> {
  const { code, problems } = compile(source, "objects/box");
  assert.deepEqual(problems.filter((p) => p.severity === "error"), []);
  return (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
}

test("scripts choose songs, mixes and sections", async () => {
  const errors: string[] = [];
  const box = await script(`
let music = 0;
function onStart() {
  level.music.play("theme", { at: "now", fade: 99 });
  level.music.intensity("calm");
  level.music.section("main", { at: "loop" });
  level.music.section("main");
  level.music.play("nothing");
  level.music.intensity("loud");
  hud("music", music);
}`);
  const world = createWorld({
    levels: { a: { ...level(), objects: [{ id: "b1", type: "box", x: 0, y: 0 }] } }, start: "a", songs: { theme: song }, onError: (m) => errors.push(m),
    types: { box: parseObjectType({ format: 1, w: 8, h: 8, body: "none", code: "objects/box" }) },
    scripts: { "objects/box": box },
  });
  world.step();
  assert.deepEqual(world.state.music, { song: "theme", section: "main", intensity: "calm", jumps: 2, at: "bar", fade: 0.5 });
  assert.equal(errors.length, 2);
});
