import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSong } from "../../runtime/src/song.ts";
import * as tune from "../web/tune.ts";
import { encodeWav } from "../web/wav.ts";

const valid = (song: ReturnType<typeof tune.newSong>) => parseSong(structuredClone(song));

test("a new song is valid, and stays so as tracks, loops and sections come and go", () => {
  const song = tune.newSong();
  valid(song);
  const track = tune.addTrack(song, "bass");
  song.loops.b = { name: "b", track, bars: 1, follow: "none", notes: [] };
  song.sections.s1.loops.b = true;
  valid(song);
  assert.equal(tune.removeInstrument(song, "i1"), false);
  tune.removeTrack(song, "t1");
  valid(song);
  assert.deepEqual(Object.keys(song.loops), ["b"]);
  assert.equal(tune.removeInstrument(song, "i1"), true);
  tune.removeSection(song, "s1");
  assert.deepEqual([song.progression, song.loopFrom], [[], 0]);
  valid(song);
});

test("the loop point follows its section when the progression changes", () => {
  const song = tune.newSong();
  song.progression = ["s1", "s1", "s1"];
  song.loopFrom = 2;
  tune.removeEntry(song, 0);
  assert.equal(song.loopFrom, 1);
  tune.removeEntry(song, 1);
  assert.equal(song.loopFrom, 0);
});

test("shortening drops what no longer fits", () => {
  const song = tune.newSong();
  song.loops.l1.notes = [{ id: "a", at: 0, len: 900, pitch: 60, vel: 1 }, { id: "b", at: 500, len: 10, pitch: 60, vel: 1 }];
  song.sections.s1.chords = { "0": "I", "12": "V" };
  song.loops.l1.bars = 1;
  song.sections.s1.bars = 2;
  tune.trim(song);
  assert.deepEqual(song.loops.l1.notes.map((n) => [n.id, n.len]), [["a", 384]]);
  assert.deepEqual(song.sections.s1.chords, { "0": "I" });
  valid(song);
});

test("chords are written one per bar, or on a beat", () => {
  const song = tune.newSong();
  for (const [text, back] of [["I vi IV V", "I vi IV V"], ["I . V", "I . V"], ["I@0 V@6", "I@0 V@6"], ["", ""]]) {
    assert.equal(tune.setChords(song, "s1", text), null);
    assert.equal(tune.chordText(song, "s1"), back);
  }
  assert.match(tune.setChords(song, "s1", "I X")!, /not a chord/);
  assert.match(tune.setChords(song, "s1", "I I I I I")!, /past the end/);
});

test("a WAV header describes the samples that follow", () => {
  const wav = encodeWav([new Float32Array([0, 1, -2]), new Float32Array([0.5, 0, 0])], 8000);
  const view = new DataView(wav.buffer);
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), "RIFF");
  assert.deepEqual([view.getUint32(4, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint32(40, true), wav.length], [48, 2, 8000, 12, 56]);
  assert.deepEqual([view.getInt16(48, true), view.getInt16(52, true)], [32767, -32767]);
});
