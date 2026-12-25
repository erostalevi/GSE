/**
 * Songs: `fx/<name>.music.json`. Parsing, chords and which notes fall in a span of time.
 * Pure: playing them is music.ts's job. Songs are untrusted files, so every count and
 * value is bounded here before anything is scheduled.
 */
import { checks, FormatError, safePath } from "./formats.ts";

export const TICKS_PER_BEAT = 96;
const MAX_SECTION_NOTES = 20_000;
const MAX_SONG_NOTES = 100_000;

export const WAVES = ["square", "pulse", "triangle", "saw", "sine", "noise"] as const;
export type Wave = (typeof WAVES)[number];

export interface Instrument {
  name: string;
  wave?: Wave;
  /** Attack, decay, sustain level, release; times in seconds. */
  env: [number, number, number, number];
  /** Low-pass filter in Hz. */
  cutoff?: number;
  /** A sound file to play instead of a wave, and the note it was recorded at. */
  sample?: string;
  root?: number;
}

export interface SongNote {
  id: string;
  at: number;
  len: number;
  /** A MIDI note, or a chord tone when the loop follows chords. */
  pitch: number;
  vel: number;
}

export interface SongLoop {
  name: string;
  track: string;
  bars: number;
  follow: "none" | "chord";
  notes: SongNote[];
}

export interface Song {
  format: 1;
  bpm: number;
  beats: number;
  key: string;
  scale: string;
  instruments: Record<string, Instrument>;
  tracks: Record<string, { name: string; instrument: string; gain: number; pan: number }>;
  trackOrder: string[];
  loops: Record<string, SongLoop>;
  sections: Record<string, { name: string; bars: number; loops: Record<string, true>; chords: Record<string, string> }>;
  progression: string[];
  /** Where in the progression playing starts over from. */
  loopFrom: number;
  intensity: { id: string; name: string; gains: Record<string, number> }[];
}

const KEYS: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };
export const SCALES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
};
const NUMERAL = /^([b#]?)(VII|VI|V|IV|III|II|I|vii|vi|v|iv|iii|ii|i)(°|dim|\+)?$/;
const DEGREES: Record<string, number> = { i: 0, ii: 1, iii: 2, iv: 3, v: 4, vi: 5, vii: 6 };

export const isChord = (name: string) => NUMERAL.test(name);

/** The root, third and fifth of a chord as MIDI notes, around middle C. */
export function chordPitches(key: string, scale: string, numeral: string): [number, number, number] {
  const found = NUMERAL.exec(numeral);
  if (!found) throw new FormatError(`not a chord: ${numeral}`);
  const [, accidental, roman, quality] = found;
  const root = 60 + KEYS[key] + SCALES[scale][DEGREES[roman.toLowerCase()]] + (accidental === "#" ? 1 : accidental === "b" ? -1 : 0);
  const minor = roman === roman.toLowerCase();
  const third = quality === "°" || quality === "dim" ? 3 : quality === "+" ? 4 : minor ? 3 : 4;
  const fifth = quality === "°" || quality === "dim" ? 6 : quality === "+" ? 8 : 7;
  return [root, root + third, root + fifth];
}

export function parseSong(value: unknown, where = "song"): Song {
  const { object, list, num, int, text, key } = checks;
  const fail = (what: string): never => {
    throw new FormatError(`${where}: ${what}`);
  };
  const data = object(value, where);
  if (data.format !== 1) fail(`unsupported format: ${String(data.format)}`);
  const table = <T>(v: unknown, what: string, max: number, read: (item: Record<string, unknown>, at: string, id: string) => T): Record<string, T> => {
    const found = Object.entries(object(v ?? {}, `${where}.${what}`));
    if (found.length > max) fail(`at most ${max} ${what}`);
    return Object.fromEntries(found.map(([id, item]) => [key(id, where), read(object(item, `${where}.${what}.${id}`), `${where}.${what}.${id}`, id)]));
  };
  const label = (item: Record<string, unknown>, id: string, at: string) => text(item.name ?? id, at, 40);
  /** One of the ids in a table, never something from Object.prototype. */
  const ref = (v: unknown, of: object, what: string) => {
    const id = text(v, where, 40);
    return Object.hasOwn(of, id) ? id : fail(`there is no ${what} ${id}`);
  };

  const bpm = num(data.bpm, `${where}.bpm`, 20, 300);
  const beats = int(data.beats ?? 4, `${where}.beats`, 1, 12);
  const tonic = text(data.key ?? "C", `${where}.key`, 3);
  if (!Object.hasOwn(KEYS, tonic)) fail(`unknown key ${tonic}`);
  const scale = text(data.scale ?? "major", `${where}.scale`, 20);
  if (!Object.hasOwn(SCALES, scale)) fail(`unknown scale ${scale}`);

  const instruments = table<Instrument>(data.instruments, "instruments", 32, (item, at, id) => {
    const env = list(item.env ?? [0.01, 0.1, 0.7, 0.1], `${at}.env`, 4);
    if (env.length !== 4) fail("env is [attack, decay, sustain, release]");
    const out: Instrument = { name: label(item, id, at), env: env.map((n, i) => num(n, `${at}.env`, 0, i === 2 ? 1 : 5)) as Instrument["env"] };
    if (item.cutoff !== undefined) out.cutoff = num(item.cutoff, `${at}.cutoff`, 50, 20000);
    if (item.sample !== undefined) {
      out.sample = safePath(item.sample, `${at}.sample`);
      if (!/^assets\/.+\.(wav|ogg|mp3)$/i.test(out.sample)) fail("a sample is a sound under assets/");
      out.root = int(item.root ?? 60, `${at}.root`, 0, 127);
    } else {
      if (!WAVES.includes(item.wave as Wave)) fail(`wave is one of ${WAVES.join(", ")}`);
      out.wave = item.wave as Wave;
    }
    return out;
  });
  const tracks = table(data.tracks, "tracks", 16, (item, at, id) => ({
    name: label(item, id, at),
    instrument: ref(item.instrument, instruments, "instrument"),
    gain: num(item.gain ?? 1, `${at}.gain`, 0, 1),
    pan: num(item.pan ?? 0, `${at}.pan`, -1, 1),
  }));
  let total = 0;
  const loops = table<SongLoop>(data.loops, "loops", 128, (item, at, id) => {
    const bars = int(item.bars, `${at}.bars`, 1, 64);
    const follow = item.follow === "chord" ? "chord" : (item.follow ?? "none") === "none" ? "none" : fail(`follow is "none" or "chord"`);
    const length = bars * beats * TICKS_PER_BEAT;
    const notes = list(item.notes ?? [], `${at}.notes`, 2000).map((entry) => {
      const note = object(entry, at);
      return {
        id: text(note.id, at, 40),
        at: int(note.at, `${at}.notes.at`, 0, length - 1),
        len: int(note.len, `${at}.notes.len`, 1, length),
        pitch: int(note.pitch, `${at}.notes.pitch`, 0, 127),
        vel: num(note.vel ?? 0.8, `${at}.notes.vel`, 0, 1),
      };
    });
    if ((total += notes.length) > 20000) fail("at most 20000 notes in a song");
    return { name: label(item, id, at), track: ref(item.track, tracks, "track"), bars, follow, notes: notes.sort((a, b) => a.at - b.at) };
  });
  const sections = table(data.sections, "sections", 32, (item, at, id) => {
    const bars = int(item.bars, `${at}.bars`, 1, 64);
    return {
      name: label(item, id, at),
      bars,
      loops: Object.fromEntries(Object.keys(object(item.loops ?? {}, `${at}.loops`)).map((loop) => [ref(loop, loops, "loop"), true as const])),
      chords: Object.fromEntries(Object.entries(object(item.chords ?? {}, `${at}.chords`)).map(([beat, chord]) => {
        const name = text(chord, `${at}.chords`, 8);
        if (!/^(0|[1-9]\d{0,2})$/.test(beat) || Number(beat) >= bars * beats) fail(`chord beat ${beat} is outside the section`);
        return [beat, isChord(name) ? name : fail(`not a chord: ${name}`)];
      })),
    };
  });
  const order = list(data.trackOrder ?? Object.keys(tracks), `${where}.trackOrder`, 16).map((id) => ref(id, tracks, "track"));
  if (order.length !== Object.keys(tracks).length || new Set(order).size !== order.length) fail("trackOrder must name each track once");
  const progression = list(data.progression ?? [], `${where}.progression`, 64).map((id) => ref(id, sections, "section"));
  const intensity = list(data.intensity ?? [], `${where}.intensity`, 8).map((entry) => {
    const item = object(entry, `${where}.intensity`);
    const gains = object(item.gains ?? {}, `${where}.intensity.gains`);
    return {
      id: key(text(item.id, where, 40), where),
      name: text(item.name ?? item.id, where, 40),
      gains: Object.fromEntries(Object.entries(gains).map(([track, gain]) => [ref(track, tracks, "track"), num(gain, `${where}.intensity.gains`, 0, 1)])),
    };
  });
  // Loops repeat to fill their sections, so a small file could ask for millions of notes.
  const filled = (section: string) => Object.keys(sections[section].loops).reduce((sum, id) => {
    const loop = loops[id];
    return sum + loop.notes.length * Math.ceil(sections[section].bars / loop.bars);
  }, 0);
  if (Object.keys(sections).some((id) => filled(id) > MAX_SECTION_NOTES)) fail(`a section plays at most ${MAX_SECTION_NOTES} notes`);
  if (progression.reduce((sum, id) => sum + filled(id), 0) > MAX_SONG_NOTES) fail(`a song plays at most ${MAX_SONG_NOTES} notes`);
  // Ids are used as keys of plain objects, where these mean something already.
  for (const id of [...Object.keys(instruments), ...Object.keys(tracks), ...Object.keys(loops), ...Object.keys(sections)]) {
    if (id in Object.prototype) fail(`"${id}" cannot be an id`);
  }
  return {
    format: 1, bpm, beats, key: tonic, scale, instruments, tracks, trackOrder: order, loops, sections, progression,
    loopFrom: int(data.loopFrom ?? 0, `${where}.loopFrom`, 0, Math.max(0, progression.length - 1)), intensity,
  };
}

export const sectionTicks = (song: Song, id: string) => song.sections[id].bars * song.beats * TICKS_PER_BEAT;
export const secondsPerTick = (song: Song) => 60 / song.bpm / TICKS_PER_BEAT;

/** Where the timeline is anchored: the progression entry that starts at this tick. */
export interface Anchor {
  tick: number;
  entry: number;
}

export interface Span {
  entry: number;
  section: string;
  /** Absolute tick the section started at. */
  start: number;
  ticks: number;
}

/** The sections from the anchor on, in playing order, until `to`. */
export function* spans(song: Song, anchor: Anchor, to: number): Generator<Span> {
  if (!song.progression.length) return;
  let entry = anchor.entry % song.progression.length;
  for (let start = anchor.tick; start < to; ) {
    const section = song.progression[entry];
    const ticks = sectionTicks(song, section);
    yield { entry, section, start, ticks };
    start += ticks;
    entry = entry + 1 < song.progression.length ? entry + 1 : song.loopFrom;
  }
}

export interface Played {
  /** Absolute tick. */
  at: number;
  len: number;
  pitch: number;
  vel: number;
  track: string;
}

function chordAt(song: Song, section: string, beat: number): string {
  const chords = song.sections[section].chords;
  let found = -1;
  for (const key of Object.keys(chords)) if (Number(key) <= beat && Number(key) > found) found = Number(key);
  return found < 0 ? "I" : chords[String(found)];
}

/** The notes starting in [from, to), so that adjoining spans miss and repeat nothing. */
export function notesBetween(song: Song, anchor: Anchor, from: number, to: number): Played[] {
  const out: Played[] = [];
  for (const span of spans(song, anchor, to)) {
    if (span.start + span.ticks <= from) continue;
    for (const id of Object.keys(song.sections[span.section].loops)) {
      const loop = song.loops[id];
      const length = loop.bars * song.beats * TICKS_PER_BEAT;
      // The loop repeats to fill the section, starting over with it.
      for (let repeat = Math.max(0, Math.floor((from - span.start) / length)); repeat * length < span.ticks; repeat++) {
        const base = span.start + repeat * length;
        if (base >= to) break;
        for (const note of loop.notes) {
          const offset = repeat * length + note.at;
          const at = span.start + offset;
          if (at < from || at >= to || offset >= span.ticks) continue;
          let pitch = note.pitch;
          if (loop.follow === "chord") {
            const tones = chordPitches(song.key, song.scale, chordAt(song, span.section, Math.floor(offset / TICKS_PER_BEAT)));
            pitch = Math.min(127, tones[note.pitch % 3] + 12 * Math.floor(note.pitch / 3));
          }
          out.push({ at, len: Math.min(note.len, span.ticks - offset), pitch, vel: note.vel, track: loop.track });
        }
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
