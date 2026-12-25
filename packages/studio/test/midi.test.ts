import assert from "node:assert/strict";
import { test } from "node:test";
import { notesBetween, parseSong } from "../../runtime/src/song.ts";
import { readMidi, writeMidi } from "../web/midi.ts";

const song = parseSong({
  format: 1, bpm: 96, beats: 3,
  instruments: { a: { wave: "square" }, b: { wave: "noise" } },
  tracks: { t: { name: "tune", instrument: "a" }, d: { name: "taps", instrument: "b", gain: 0.5 } },
  loops: {
    x: { track: "t", bars: 2, notes: [{ id: "1", at: 0, len: 96, pitch: 60, vel: 1 }, { id: "2", at: 96, len: 48, pitch: 60, vel: 0.5 }, { id: "3", at: 480, len: 96, pitch: 72, vel: 0.8 }] },
    y: { track: "d", bars: 1, notes: [{ id: "4", at: 0, len: 12, pitch: 60, vel: 1 }] },
  },
  sections: { s: { bars: 2, loops: { x: true, y: true } } },
  progression: ["s"],
  intensity: [{ id: "i", name: "quiet", gains: { t: 1 } }],
});
const heard = (s: typeof song) => notesBetween(s, { tick: 0, entry: 0 }, 0, 576).map((n) => [s.tracks[n.track].name, n.at, n.len, n.pitch, Math.round(n.vel * 100)]).sort();

/** A format 0 file with running status, at 480 ticks a beat, ended by a note-on of zero. */
const small = (body: number[]) => new Uint8Array([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224, 77, 84, 114, 107, 0, 0, 0, body.length, ...body]);

test("notes, tempo and meter survive a round trip", () => {
  const { song: back, dropped } = readMidi(writeMidi(song));
  assert.equal(back.bpm, 96);
  assert.equal(back.beats, 3);
  assert.deepEqual(heard(back), heard(song));
  assert.deepEqual(back.instruments.i2.wave, "noise");
  assert.deepEqual(dropped, ["controllers"]);
});

test("an intensity leaves its silent tracks out", () => {
  assert.deepEqual(Object.values(readMidi(writeMidi(song, "quiet")).song.tracks).map((t) => t.name), ["tune"]);
});

test("running status is read and times are rescaled", () => {
  const { song: read } = readMidi(small([0, 0x90, 60, 100, 0x83, 0x60, 60, 0, 0, 0xff, 0x2f, 0]));
  assert.deepEqual(read.loops["l1-1"].notes.map((n) => [n.at, n.len, n.pitch]), [[0, 96, 60]]);
});

test("broken and hostile files are refused", () => {
  const good = writeMidi(song);
  assert.throws(() => readMidi(good.subarray(0, 40)), /ends too soon/);
  assert.throws(() => readMidi(new Uint8Array([1, 2, 3, 4, 5])), /not a MIDI/);
  assert.throws(() => readMidi(small([0, 60, 100])), /damaged/);
  assert.throws(() => readMidi(small([0xff, 0xff, 0xff, 0xff, 0])), /too long/);
  assert.throws(() => readMidi(small([0, 0xff, 0x2f, 0])), /no notes/);
  assert.throws(() => readMidi(new Uint8Array(3 * 1024 * 1024)), /over 2 MB/);
  const frames = small([0, 0xff, 0x2f, 0]);
  frames[12] = 0xe7;
  assert.throws(() => readMidi(frames), /frames/);
});
