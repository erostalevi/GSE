/**
 * Standard MIDI Files, to and from songs. Pure. A file comes from anywhere, so every
 * length is checked against the buffer and every count is bounded; the result goes
 * through parseSong like any other song.
 */
import { notesBetween, parseSong, sectionTicks, TICKS_PER_BEAT, type Instrument, type Song, type Wave } from "@gse/runtime/song";

export const MAX_MIDI_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS = 200_000;
const MAX_BARS = 64;
const NOISE_CHANNEL = 9;

interface Note {
  at: number;
  len: number;
  pitch: number;
  vel: number;
}
interface Part {
  name: string;
  channel: number;
  program: number;
  notes: Note[];
}

function reader(bytes: Uint8Array, from: number, to: number) {
  let at = from;
  const byte = () => {
    if (at >= to) throw new Error("the MIDI file ends too soon");
    return bytes[at++];
  };
  return {
    byte,
    get left() {
      return to - at;
    },
    take(length: number) {
      if (length > to - at) throw new Error("the MIDI file ends too soon");
      return bytes.subarray(at, (at += length));
    },
    number(size: number) {
      let value = 0;
      for (let i = 0; i < size; i++) value = value * 256 + byte();
      return value;
    },
    variable() {
      let value = 0;
      for (let i = 0; i < 4; i++) {
        const b = byte();
        value = value * 128 + (b & 0x7f);
        if (b < 0x80) return value;
      }
      throw new Error("the MIDI file has a number that is too long");
    },
  };
}

const chunkName = (data: Uint8Array) => String.fromCharCode(...data);

/** A preset for a General MIDI program. */
function preset(part: Part): Instrument {
  if (part.channel === NOISE_CHANNEL) return { name: "noise", wave: "noise", env: [0, 0.08, 0, 0.02], cutoff: 6000 };
  const p = part.program;
  if (p >= 32 && p <= 39) return { name: "bass", wave: "triangle", env: [0.005, 0.1, 0.8, 0.08] };
  if ((p >= 40 && p <= 55) || (p >= 88 && p <= 95)) return { name: "soft", wave: "saw", env: [0.08, 0.2, 0.7, 0.3], cutoff: 2500 };
  if (p >= 72 && p <= 79) return { name: "flute", wave: "sine", env: [0.03, 0.05, 0.8, 0.1] };
  if ((p >= 56 && p <= 71) || (p >= 80 && p <= 87)) return { name: "lead", wave: "square", env: [0.01, 0.1, 0.6, 0.12], cutoff: 4000 };
  return { name: "keys", wave: "triangle", env: [0.005, 0.3, 0.4, 0.15] };
}

export function readMidi(bytes: Uint8Array): { song: Song; dropped: string[] } {
  if (bytes.length > MAX_MIDI_BYTES) throw new Error("the MIDI file is over 2 MB");
  const file = reader(bytes, 0, bytes.length);
  if (chunkName(file.take(4)) !== "MThd") throw new Error("this is not a MIDI file");
  const header = file.take(file.number(4));
  if (header.length < 6) throw new Error("this is not a MIDI file");
  const format = header[1];
  if (header[0] || format > 1) throw new Error("only MIDI formats 0 and 1 are read");
  if (header[4] & 0x80) throw new Error("MIDI files timed in frames are not read");
  const division = header[4] * 256 + header[5];
  if (!division) throw new Error("the MIDI file has no time division");
  const ticks = (value: number) => Math.round((value * TICKS_PER_BEAT) / division);

  const dropped = new Set<string>();
  const parts = new Map<string, Part>();
  let bpm: number | null = null;
  let beats: number | null = null;
  let events = 0;
  for (let track = 0; file.left >= 8; track++) {
    const kind = chunkName(file.take(4));
    const data = file.take(file.number(4));
    if (kind !== "MTrk") continue;
    if (track > 256) throw new Error("the MIDI file has too many tracks");
    const t = reader(data, 0, data.length);
    let time = 0, status = 0, name = "";
    const programs: number[] = [];
    const open = new Map<number, { at: number; vel: number }[]>();
    const part = (channel: number) => {
      const id = `${track}:${channel}`;
      let found = parts.get(id);
      if (!found) parts.set(id, (found = { name, channel, program: programs[channel] ?? 0, notes: [] }));
      return found;
    };
    const close = (channel: number, pitch: number) => {
      const started = open.get(channel * 128 + pitch)?.shift();
      if (!started) return;
      const at = ticks(started.at);
      part(channel).notes.push({ at, len: Math.max(1, ticks(time) - at), pitch, vel: Math.round((started.vel / 127) * 100) / 100 });
    };
    while (t.left) {
      if (++events > MAX_EVENTS) throw new Error("the MIDI file has too many events");
      time += t.variable();
      let first = t.byte();
      if (first === 0xff) {
        const type = t.byte();
        const value = t.take(t.variable());
        if (type === 0x2f) break;
        if (type === 0x03) name = new TextDecoder().decode(value.subarray(0, 40));
        if (type === 0x51 && value.length === 3) {
          const next = 60_000_000 / Math.max(1, value[0] * 65536 + value[1] * 256 + value[2]);
          if (bpm === null) bpm = next;
          else if (Math.abs(next - bpm) > 0.01) dropped.add("tempo changes");
        }
        if (type === 0x58 && value.length >= 2) {
          const quarters = (value[0] * 4) / 2 ** value[1];
          const next = Math.max(1, Math.min(12, Math.round(quarters)));
          if (next !== quarters) dropped.add("the exact meter");
          if (beats === null) beats = next;
          else if (next !== beats) dropped.add("meter changes");
        }
        continue;
      }
      if (first === 0xf0 || first === 0xf7) {
        t.take(t.variable());
        dropped.add("system messages");
        continue;
      }
      // A data byte first means the status before it still holds.
      let data1: number;
      if (first & 0x80) (status = first), (data1 = t.byte());
      else if (status) data1 = first;
      else throw new Error("the MIDI file is damaged");
      const type = status >> 4, channel = status & 15;
      if (status >= 0xf0) throw new Error("the MIDI file is damaged");
      const data2 = type === 0xc || type === 0xd ? 0 : t.byte();
      if (data1 > 127 || data2 > 127) throw new Error("the MIDI file is damaged");
      if (type === 0x9 && data2 > 0) {
        const key = channel * 128 + data1;
        open.set(key, [...(open.get(key) ?? []).slice(-7), { at: time, vel: data2 }]);
      } else if (type === 0x8 || type === 0x9) close(channel, data1);
      else if (type === 0xc) programs[channel] = data1;
      else if (type === 0xb) dropped.add("controllers");
      else dropped.add("pitch bend and pressure");
    }
  }

  const tempo = Math.round(Math.max(20, Math.min(300, bpm ?? 120)) * 100) / 100;
  const meter = beats ?? 4;
  const bar = meter * TICKS_PER_BEAT;
  let found = [...parts.values()].filter((p) => p.notes.length);
  if (!found.length) throw new Error("the MIDI file has no notes");
  if (found.length > 16) {
    dropped.add(`${found.length - 16} tracks past the 16th`);
    found = found.slice(0, 16);
  }
  const length = found.reduce((most, p) => p.notes.reduce((m, n) => Math.max(m, n.at + 1), most), 0);
  const bars = Math.ceil(length / bar);
  const chunks = Math.min(Math.ceil(bars / MAX_BARS), 8);
  if (Math.ceil(bars / MAX_BARS) > 8) dropped.add(`everything after bar ${8 * MAX_BARS}`);

  const song = {
    format: 1, bpm: tempo, beats: meter, key: "C", scale: "major",
    instruments: {} as Record<string, unknown>, tracks: {} as Record<string, unknown>, trackOrder: [] as string[],
    loops: {} as Record<string, unknown>, sections: {} as Record<string, { name: string; bars: number; loops: Record<string, true> }>,
    progression: [] as string[], loopFrom: 0, intensity: [] as unknown[],
  };
  for (let c = 0; c < chunks; c++) {
    song.sections[`s${c + 1}`] = { name: c ? `imported ${c + 1}` : "imported", bars: Math.min(MAX_BARS, bars - c * MAX_BARS), loops: {} };
    song.progression.push(`s${c + 1}`);
  }
  let total = 0;
  found.forEach((part, i) => {
    const n = i + 1;
    const name = (part.name.trim() || `track ${n}`).slice(0, 40);
    song.instruments[`i${n}`] = preset(part);
    song.tracks[`t${n}`] = { name, instrument: `i${n}`, gain: 0.8 };
    song.trackOrder.push(`t${n}`);
    part.notes.sort((a, b) => a.at - b.at || a.pitch - b.pitch);
    for (let c = 0; c < chunks; c++) {
      const section = song.sections[`s${c + 1}`];
      const from = c * MAX_BARS * bar, to = from + section.bars * bar;
      let inside = part.notes.filter((note) => note.at >= from && note.at < to);
      const room = Math.min(2000, 20000 - total);
      if (inside.length > room) (dropped.add("notes past the limit"), (inside = inside.slice(0, room)));
      if (!inside.length) continue;
      total += inside.length;
      const id = `l${n}-${c + 1}`;
      song.loops[id] = {
        name: chunks > 1 ? `${name} ${c + 1}`.slice(0, 40) : name, track: `t${n}`, bars: section.bars, follow: "none",
        notes: inside.map((note, k) => ({ id: `n${c}-${k}`, at: note.at - from, len: Math.min(note.len, to - note.at), pitch: note.pitch, vel: note.vel })),
      };
      section.loops[id] = true;
    }
  });
  return { song: parseSong(song, "the MIDI file"), dropped: [...dropped] };
}

const PROGRAMS: Record<Wave, number> = { square: 80, pulse: 80, saw: 81, triangle: 38, sine: 73, noise: 0 };

function variable(value: number): number[] {
  const out = [value & 0x7f];
  for (let rest = value >>> 7; rest; rest >>>= 7) out.unshift((rest & 0x7f) | 0x80);
  return out;
}

const chunk = (name: string, data: number[]) => [...[...name].map((c) => c.charCodeAt(0)), (data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...data];

/** The progression played through once, as a format 1 file. */
export function writeMidi(song: Song, intensity?: string): Uint8Array<ArrayBuffer> {
  const length = song.progression.reduce((sum, id) => sum + sectionTicks(song, id), 0);
  const notes = notesBetween(song, { tick: 0, entry: 0 }, 0, length);
  const mix = song.intensity.find((i) => i.id === intensity || i.name === intensity);
  const beat = Math.round(60_000_000 / song.bpm);
  const tracks = [chunk("MTrk", [0, 0xff, 0x51, 3, (beat >> 16) & 255, (beat >> 8) & 255, beat & 255, 0, 0xff, 0x58, 4, song.beats, 2, 24, 8, 0, 0xff, 0x2f, 0])];
  let next = 0;
  for (const id of song.trackOrder) {
    const gain = song.tracks[id].gain * (mix ? (mix.gains[id] ?? 0) : 1);
    if (!gain) continue;
    const instrument = song.instruments[song.tracks[id].instrument];
    let channel = NOISE_CHANNEL;
    if (instrument.wave !== "noise") {
      if (next === NOISE_CHANNEL) next++;
      channel = next++ % 16;
    }
    const events: [number, number, number[]][] = [];
    for (const note of notes) {
      if (note.track !== id) continue;
      events.push([note.at, 1, [0x90 | channel, note.pitch, Math.max(1, Math.min(127, Math.round(note.vel * 127)))]]);
      events.push([note.at + note.len, 0, [0x80 | channel, note.pitch, 0]]);
    }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const name = [...new TextEncoder().encode(song.tracks[id].name)].slice(0, 127);
    const data = [0, 0xff, 0x03, name.length, ...name, 0, 0xc0 | channel, instrument.wave ? PROGRAMS[instrument.wave] : 0, 0, 0xb0 | channel, 7, Math.round(gain * 127)];
    let time = 0;
    for (const [at, , bytes] of events) (data.push(...variable(at - time), ...bytes), (time = at));
    data.push(0, 0xff, 0x2f, 0);
    tracks.push(chunk("MTrk", data));
  }
  return new Uint8Array([...chunk("MThd", [0, 1, 0, tracks.length, 0, TICKS_PER_BEAT]), ...tracks.flat()]);
}
