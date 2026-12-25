import assert from "node:assert/strict";
import { test } from "node:test";
import { chordPitches, notesBetween, parseSong, TICKS_PER_BEAT as T } from "../src/song.ts";

const note = (at: number, pitch: number, len = T) => ({ id: `n${at}-${pitch}`, at, len, pitch, vel: 1 });
const raw = () => ({
  format: 1, bpm: 120, beats: 4, key: "C", scale: "major",
  instruments: { i: { wave: "square" } },
  tracks: { t: { instrument: "i" } },
  loops: {
    riff: { track: "t", bars: 1, notes: [note(0, 72), note(3 * T, 74, 2 * T)] },
    pad: { track: "t", bars: 1, follow: "chord", notes: [note(0, 0), note(2 * T, 3)] },
  },
  sections: {
    a: { bars: 2, loops: { riff: true } },
    b: { bars: 1, loops: { pad: true }, chords: { "0": "vi", "2": "V" } },
  },
  progression: ["a", "b"],
  loopFrom: 1,
});

test("chords come from the key and scale", () => {
  assert.deepEqual(chordPitches("C", "major", "I"), [60, 64, 67]);
  assert.deepEqual(chordPitches("C", "major", "vi"), [69, 72, 76]);
  assert.deepEqual(chordPitches("A", "minor", "iv"), [74, 77, 81]);
  assert.deepEqual(chordPitches("C", "major", "vii°"), [71, 74, 77]);
});

test("loops fill their sections and the progression loops from its mark", () => {
  const song = parseSong(raw());
  const bar = 4 * T;
  const notes = notesBetween(song, { tick: 0, entry: 0 }, 0, 4 * bar).map((n) => [n.at / T, n.pitch, n.len / T]);
  assert.deepEqual(notes, [
    [0, 72, 1], [3, 74, 2], [4, 72, 1], [7, 74, 1], // the last note is cut at the section end
    [8, 69, 1], [10, 79, 1], // vi then, on beat 2, the octave above V
    [12, 69, 1], [14, 79, 1], // loopFrom: b again
  ]);
});

test("spans that adjoin give every note once", () => {
  const song = parseSong(raw());
  const whole = notesBetween(song, { tick: 100, entry: 0 }, 0, 6000);
  const pieces = [];
  for (let from = 0; from < 6000; from += 37) pieces.push(...notesBetween(song, { tick: 100, entry: 0 }, from, Math.min(6000, from + 37)));
  assert.deepEqual(pieces, whole);
});

test("a song with no progression is silent, and bad songs are refused", () => {
  assert.deepEqual(notesBetween(parseSong({ ...raw(), progression: [], loopFrom: 0 }), { tick: 0, entry: 0 }, 0, 9999), []);
  const bad: [string, (s: any) => void][] = [
    ["bpm", (s) => (s.bpm = 1000)],
    ["wave", (s) => (s.instruments.i.wave = "buzz")],
    ["instrument", (s) => (s.tracks.t.instrument = "toString")],
    ["track", (s) => (s.loops.riff.track = "none")],
    ["pitch", (s) => (s.loops.riff.notes[0].pitch = 200)],
    ["at", (s) => (s.loops.riff.notes[0].at = 4 * T)],
    ["chord", (s) => (s.sections.b.chords = { "0": "X" })],
    ["outside", (s) => (s.sections.b.chords = { "9": "I" })],
    ["section", (s) => (s.progression = ["zz"])],
    ["sample", (s) => (s.instruments.i = { sample: "../x.wav" })],
    ["notes", (s) => (s.loops.riff.notes = Array.from({ length: 2001 }, () => note(0, 60)))],
  ];
  for (const [what, change] of bad) {
    const song = raw();
    change(song);
    assert.throws(() => parseSong(song), what);
  }
  assert.throws(() => parseSong(JSON.parse('{"format":1,"bpm":120,"tracks":{"__proto__":{}}}')), /bad name/);
});

test("a small file cannot ask for millions of notes", () => {
  const dense = raw() as any;
  dense.loops.riff.notes = Array.from({ length: 2000 }, (_, i) => ({ id: `n${i}`, at: 0, len: 1, pitch: 60, vel: 1 }));
  dense.sections.a.bars = 64;
  assert.throws(() => parseSong(dense), /a section plays at most/);
  dense.sections.a.bars = 8;
  dense.progression = Array(8).fill("a");
  assert.throws(() => parseSong(dense), /a song plays at most/);
});

test("ids that plain objects already use are refused", () => {
  const odd = raw() as any;
  odd.tracks = { constructor: { instrument: "i" } };
  odd.loops.riff.track = odd.loops.pad.track = "constructor";
  assert.throws(() => parseSong(odd), /cannot be an id/);
});
