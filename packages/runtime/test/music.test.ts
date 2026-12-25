import assert from "node:assert/strict";
import { test } from "node:test";
import { createMusic } from "../src/music.ts";
import { parseSong, TICKS_PER_BEAT as T } from "../src/song.ts";

/** Enough of WebAudio to record what would have sounded. */
function fake() {
  const starts: { at: number; hz: number; stop: number }[] = [];
  const param = () => ({ value: 1, events: [] as [string, number, number][], cancelScheduledValues() {}, setValueAtTime(v: number, t: number) { this.events.push(["set", v, t]); }, linearRampToValueAtTime(v: number, t: number) { this.events.push(["ramp", v, t]); } });
  const node = () => ({ connect() {}, disconnect() {}, gain: param(), pan: param(), threshold: param(), ratio: param(), frequency: param(), playbackRate: param(), type: "" });
  const gains: ReturnType<typeof node>[] = [];
  const context = {
    currentTime: 0,
    sampleRate: 100,
    createGain: () => (gains.push(node()), gains.at(-1)!),
    createDynamicsCompressor: node,
    createStereoPanner: node,
    createBiquadFilter: node,
    createOscillator: () => {
      const made = { ...node(), onended: null, start(at: number) { starts.push({ at, hz: made.frequency.value, stop: Infinity }); index = starts.length - 1; }, stop(t: number) { starts[index].stop = Math.min(starts[index].stop, t); } };
      let index = -1;
      return made;
    },
    createBuffer: () => ({ getChannelData: () => new Float32Array(100) }),
    createBufferSource: node,
    createPeriodicWave: () => ({}),
  };
  const audio = { context: context as unknown as AudioContext, bus: () => node() as unknown as AudioNode, buffer: () => undefined };
  const run = (music: { pump(): void }, to: number) => {
    for (; context.currentTime < to; context.currentTime = Math.round((context.currentTime + 0.025) * 1000) / 1000) music.pump();
  };
  return { audio, context, starts, gains, run };
}

const song = (pitch: number) => parseSong({
  format: 1, bpm: 120, beats: 4,
  instruments: { i: { wave: "square", env: [0, 0, 1, 0.01] } },
  tracks: { t: { instrument: "i" } },
  loops: { l: { track: "t", bars: 1, notes: [0, 1, 2, 3].map((b) => ({ id: `n${b}`, at: b * T, len: T / 2, pitch, vel: 1 })) } },
  sections: { a: { name: "main", bars: 1, loops: { l: true } }, b: { name: "outro", bars: 1, loops: {} } },
  progression: ["a", "b"],
  intensity: [{ id: "calm", name: "calm", gains: { t: 0.2 } }, { id: "full", name: "full", gains: { t: 1 } }],
});
const beats = (starts: { at: number }[]) => starts.map((s) => Math.round((s.at - 0.03) * 2 * 1000) / 1000);

test("notes fall on the audio clock and the progression repeats", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69) }, { timer: false });
  music.play("x");
  music.play("x");
  f.run(music, 5.9);
  assert.deepEqual(beats(f.starts), [0, 1, 2, 3, 8, 9, 10, 11]);
  assert.equal(f.starts[0].hz, 440);
});

test("another song takes over at the next bar, and stop waits for it too", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69), y: song(81) }, { timer: false });
  music.play("x");
  f.run(music, 0.4);
  music.play("y", { at: "bar", fade: 0 });
  f.run(music, 2.4);
  assert.equal(music.song, "y");
  assert.deepEqual(f.starts.map((s) => s.hz), [440, 440, 440, 440, 880]);
  music.stop({ at: "beat", fade: 0 });
  const heard = f.starts.length;
  f.run(music, 6);
  assert.ok(f.starts.length <= heard + 1);
  assert.equal(music.song, null);
});

test("sections jump and intensity fades at the asked boundary", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69) }, { timer: false });
  music.play("x");
  f.run(music, 0.2);
  music.section("outro", { at: "beat" });
  music.intensity("full", { at: "bar", fade: 1 });
  f.run(music, 1.9);
  assert.equal(f.starts.length, 1, "the outro is silent");
  const track = f.gains.find((g) => g.gain.events.some(([kind, v]) => kind === "ramp" && v === 1) && g.gain.events.some(([, v]) => v === 0.2))!;
  const [, , when] = track.gain.events.at(-1)!;
  assert.ok(Math.abs(when - (0.03 + 2 + 1)) < 0.01, `ramp ends at ${when}`);
});

test("holding stops the music where it is and carries on from there", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69) }, { timer: false });
  music.play("x");
  f.run(music, 0.6);
  music.hold(true);
  f.run(music, 3);
  assert.equal(f.starts.length, 2);
  music.hold(false);
  f.run(music, 3.5);
  assert.equal(f.starts.length, 3);
  assert.ok(Math.abs(f.starts[2].at - (0.03 + 1 + 2.4)) < 0.05, String(f.starts[2].at));
});

test("following the same state twice does nothing new", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69) }, { timer: false });
  const state = { song: "x", section: null, intensity: null, jumps: 0, at: "bar" as const, fade: 0 };
  music.follow(state);
  music.follow({ ...state });
  f.run(music, 0.6);
  assert.equal(f.starts.length, 2);
  music.follow({ ...state, song: "missing" });
  assert.equal(music.song, "x");
  music.follow(null);
  f.run(music, 4);
  assert.equal(music.song, null);
});

test("a song changed while held starts where the pause ends, not after it again", () => {
  const f = fake();
  const music = createMusic(f.audio, { x: song(69), y: song(81) }, { timer: false });
  music.play("x");
  f.run(music, 0.6);
  music.hold(true);
  f.run(music, 60);
  music.play("y", { at: "now" });
  f.run(music, 61);
  music.hold(false);
  const before = f.starts.length;
  f.run(music, 62);
  assert.ok(f.starts.length > before, "the new song is heard at once");
});

test("notes beyond what can sound at one instant are never made", () => {
  const f = fake();
  const many = song(69);
  many.loops.l.notes = Array.from({ length: 500 }, (_, i) => ({ id: `n${i}`, at: 0, len: T, pitch: 60, vel: 1 }));
  const music = createMusic(f.audio, { x: many }, { timer: false });
  music.play("x");
  f.run(music, 0.1);
  assert.equal(f.starts.length, 32);
});
