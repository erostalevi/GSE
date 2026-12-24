// Draws and synthesizes the samples' art and sound. All original, so no license to track.
// Usage: node scripts/make-assets.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

function png(width, height, rgba) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

function image(width, height) {
  const rgba = Buffer.alloc(width * height * 4);
  const rect = (x, y, w, h, color) => {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (px >= 0 && py >= 0 && px < width && py < height) {
          rgba.set([1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)).concat(255), (py * width + px) * 4);
        }
      }
    }
  };
  return { rect, save: (path) => writeFileSync(path, png(width, height, rgba)) };
}

// ---- hero: 16x20 cells, one row per player colour ----
export const HERO = { w: 16, h: 20 };
const COLORS = ["#ffd166", "#4ca0ff", "#ef476f", "#06d6a0", "#c77dff", "#ff9f1c", "#e9ecef", "#80ed99"];
// [bob, leftFoot[x,y], rightFoot[x,y], arm height, eyes]
const POSES = {
  idle: [[0, [4, 17], [9, 17], 11, "open"], [1, [4, 17], [9, 17], 12, "open"]],
  run: [
    [0, [2, 16], [11, 17], 10, "open"], [1, [5, 17], [8, 15], 11, "open"],
    [0, [11, 16], [2, 17], 12, "open"], [1, [8, 17], [5, 15], 11, "open"],
  ],
  jump: [[0, [4, 15], [10, 16], 8, "open"]],
  fall: [[0, [3, 17], [10, 16], 7, "open"]],
  wall: [[0, [8, 16], [10, 13], 8, "open"]],
  dash: [[3, [1, 17], [4, 17], 12, "shut"]],
  hurt: [[1, [3, 17], [10, 17], 7, "shut"]],
};
const FRAMES = Object.values(POSES).flat();

function hero(path, jsonPath) {
  const art = image(HERO.w * FRAMES.length, HERO.h * COLORS.length);
  COLORS.forEach((color, row) => {
    FRAMES.forEach(([bob, left, right, arm, eyes], column) => {
      const x = column * HERO.w;
      const y = row * HERO.h;
      const box = (dx, dy, w, h, c) => art.rect(x + dx, y + dy, w, h, c);
      for (const [fx, fy] of [left, right]) box(fx, fy, 3, 3, "#2b2d42");
      box(3, 2 + bob, 10, 15 - bob, "#1b1b2f");
      box(4, 3 + bob, 8, 13 - bob, color);
      box(5, 5 + bob, 7, 4, "#fde8d0");
      if (eyes === "open") {
        box(8, 6 + bob, 1, 2, "#1b1b2f");
        box(10, 6 + bob, 1, 2, "#1b1b2f");
      } else {
        box(8, 7 + bob, 3, 1, "#1b1b2f");
      }
      box(3, arm, 3, 3, "#fde8d0");
    });
  });
  art.save(path);
  // Aseprite's export format, so real art exported from it drops in.
  let from = 0;
  const tags = Object.entries(POSES).map(([name, poses]) => {
    const tag = { name, from, to: from + poses.length - 1, direction: "forward" };
    from += poses.length;
    return tag;
  });
  const frames = FRAMES.map((_, i) => ({
    frame: { x: i * HERO.w, y: 0, w: HERO.w, h: HERO.h },
    duration: i < 2 ? 450 : 90,
  }));
  writeFileSync(jsonPath, JSON.stringify({ frames, meta: { frameTags: tags } }) + "\n");
}

// ---- tiles: 16x16 cells: grass, dirt, plank, spikes, spring, flag, coin x4, brick ----
function tiles(path) {
  const art = image(16 * 11, 16);
  const cell = (i) => (dx, dy, w, h, c) => art.rect(i * 16 + dx, dy, w, h, c);
  let box = cell(0);
  box(0, 0, 16, 16, "#8a5a3b");
  box(0, 0, 16, 5, "#4caf50");
  for (let i = 0; i < 16; i += 4) box(i, 5, 2, 2, "#4caf50");
  for (const [x, y] of [[3, 9], [11, 11], [7, 13]]) box(x, y, 2, 2, "#6d4730");
  box = cell(1);
  box(0, 0, 16, 16, "#8a5a3b");
  for (const [x, y] of [[2, 3], [10, 2], [6, 8], [12, 11], [3, 13]]) box(x, y, 2, 2, "#6d4730");
  box = cell(2);
  box(0, 0, 16, 5, "#c98d4b");
  box(0, 5, 16, 1, "#7a4f27");
  box(2, 2, 1, 1, "#7a4f27");
  box(13, 2, 1, 1, "#7a4f27");
  box = cell(3);
  for (let s = 0; s < 4; s++) for (let row = 0; row < 8; row++) box(s * 4 + (row < 4 ? 1 : 0), 15 - row, row < 4 ? 2 : 4, 1, "#cfd2dc");
  box = cell(4);
  box(1, 13, 14, 3, "#555b6e");
  box(3, 10, 10, 3, "#adb5bd");
  box(1, 7, 14, 3, "#ef476f");
  box = cell(5);
  box(3, 1, 2, 15, "#e9ecef");
  box(5, 2, 9, 7, "#06d6a0");
  [8, 6, 2, 6].forEach((width, i) => {
    box = cell(6 + i);
    const x = 8 - width / 2;
    box(x, 3, width, 10, "#ffb703");
    if (width > 4) box(x + 2, 5, width - 4, 6, "#ffe066");
  });
  box = cell(10);
  box(0, 0, 16, 16, "#8d3b3b");
  for (let y = 0; y < 16; y += 8) {
    box(0, y + 7, 16, 1, "#d9b8a0");
    box(y ? 4 : 12, y, 1, 7, "#d9b8a0");
  }
  art.save(path);
}

// ---- sound ----
const RATE = 22050;
function wav(path, samples) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s)) * 32767), 44 + i * 2));
  writeFileSync(path, out);
}

let seed = 7;
const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
const square = (phase) => (phase % 1 < 0.5 ? 1 : -1);
const triangle = (phase) => 4 * Math.abs((phase % 1) - 0.5) - 1;

/** A tone sliding from one pitch to another, fading out. */
function tone(seconds, from, to, { wave = square, volume = 0.3, hiss = 0 } = {}) {
  let phase = 0;
  return Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const t = i / (seconds * RATE);
    phase += (from + (to - from) * t) / RATE;
    const value = wave(phase) * (1 - hiss) + noise() * hiss;
    return value * volume * (1 - t) * Math.min(1, i / 40);
  });
}
const sequence = (...parts) => parts.flat();

const SOUNDS = {
  jump: tone(0.14, 260, 620),
  dash: tone(0.18, 900, 200, { hiss: 0.8 }),
  shoot: tone(0.09, 880, 220, { volume: 0.2 }),
  hit: tone(0.12, 300, 80, { hiss: 0.5 }),
  die: tone(0.45, 420, 50, { hiss: 0.3 }),
  land: tone(0.07, 140, 60, { wave: triangle, volume: 0.5, hiss: 0.4 }),
  spring: tone(0.25, 180, 900, { wave: triangle, volume: 0.5 }),
  coin: sequence(tone(0.06, 988, 988, { volume: 0.2 }), tone(0.18, 1319, 1319, { volume: 0.2 })),
  win: sequence(...[523, 659, 784, 1047].map((f) => tone(0.13, f, f, { volume: 0.25 }))),
};

/** An eight bar loop: bass and a simple melody. */
function music() {
  const beat = 0.2;
  const hz = (semitones) => 220 * 2 ** (semitones / 12);
  const chords = [0, -4, 3, -2, 0, -4, 3, 5];
  const melody = [12, null, 15, 19, null, 17, 15, null];
  const out = [];
  chords.forEach((root, bar) => {
    for (let step = 0; step < 8; step++) {
      const bass = tone(beat, hz(root - 12), hz(root - 12), { wave: triangle, volume: step % 2 ? 0.18 : 0.3 });
      const note = melody[(step + bar * 3) % melody.length];
      const lead = note === null ? null : tone(beat, hz(note + (bar % 4 === 3 ? -2 : 0)), hz(note), { volume: 0.07 });
      out.push(...bass.map((s, i) => s + (lead?.[i] ?? 0)));
    }
  });
  return out;
}

const here = join(import.meta.dirname, "..", "samples");
const shared = ["die", "jump", "music"];
const USES = { platformer: [...shared, "dash", "hit", "shoot"], maker: [...shared, "coin", "land", "spring", "win"] };
for (const [sample, sounds] of Object.entries(USES)) {
  const out = join(here, sample, "src", "assets");
  mkdirSync(out, { recursive: true });
  hero(join(out, "hero.png"), join(out, "hero.json"));
  if (sample === "maker") tiles(join(out, "tiles.png"));
  seed = 7;
  for (const name of sounds) wav(join(out, `${name}.wav`), name === "music" ? music() : SOUNDS[name]);
}
console.log("assets written");
