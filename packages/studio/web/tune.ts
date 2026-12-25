/** Changes to a song made by the composer. Pure: each edits the song it is given. */
import { isChord, TICKS_PER_BEAT, type Instrument, type Song, type SongNote } from "@gse/runtime/song";

export function newId(prefix: string, taken: object = {}): string {
  for (;;) {
    const id = prefix + [...crypto.getRandomValues(new Uint8Array(4))].map((n) => (n % 36).toString(36)).join("");
    if (!Object.hasOwn(taken, id)) return id;
  }
}

export const synth = (name: string, wave: Instrument["wave"] = "square"): Instrument => ({ name, wave, env: [0.01, 0.1, 0.6, 0.12] });

export function newSong(): Song {
  return {
    format: 1, bpm: 112, beats: 4, key: "C", scale: "major",
    instruments: { i1: synth("lead") },
    tracks: { t1: { name: "melody", instrument: "i1", gain: 0.8, pan: 0 } },
    trackOrder: ["t1"],
    loops: { l1: { name: "riff", track: "t1", bars: 2, follow: "none", notes: [] } },
    sections: { s1: { name: "main", bars: 4, loops: { l1: true }, chords: {} } },
    progression: ["s1"],
    loopFrom: 0,
    intensity: [{ id: "full", name: "full", gains: { t1: 1 } }],
  };
}

export const loopTicks = (song: Song, loop: string) => song.loops[loop].bars * song.beats * TICKS_PER_BEAT;

/** Keeps every note and chord inside its loop or section after something got shorter. */
export function trim(song: Song) {
  for (const [id, loop] of Object.entries(song.loops)) {
    const length = loopTicks(song, id);
    loop.notes = loop.notes.filter((n) => n.at < length);
    for (const note of loop.notes) note.len = Math.max(1, Math.min(note.len, length));
  }
  for (const section of Object.values(song.sections)) {
    for (const beat of Object.keys(section.chords)) if (Number(beat) >= section.bars * song.beats) delete section.chords[beat];
  }
}

export function addTrack(song: Song, name: string, wave: Instrument["wave"] = "triangle"): string {
  const instrument = newId("i", song.instruments);
  song.instruments[instrument] = synth(name, wave);
  const id = newId("t", song.tracks);
  song.tracks[id] = { name, instrument, gain: 0.8, pan: 0 };
  song.trackOrder.push(id);
  for (const mix of song.intensity) mix.gains[id] = 1;
  return id;
}

export function removeLoop(song: Song, id: string) {
  delete song.loops[id];
  for (const section of Object.values(song.sections)) delete section.loops[id];
}

/** A track goes with its loops. */
export function removeTrack(song: Song, id: string) {
  for (const [loop, data] of Object.entries(song.loops)) if (data.track === id) removeLoop(song, loop);
  delete song.tracks[id];
  song.trackOrder = song.trackOrder.filter((t) => t !== id);
  for (const mix of song.intensity) delete mix.gains[id];
}

/** Returns false for an instrument a track still plays. */
export function removeInstrument(song: Song, id: string): boolean {
  if (Object.values(song.tracks).some((t) => t.instrument === id)) return false;
  delete song.instruments[id];
  return true;
}

export function removeEntry(song: Song, entry: number) {
  song.progression.splice(entry, 1);
  if (entry < song.loopFrom) song.loopFrom--;
  song.loopFrom = Math.max(0, Math.min(song.loopFrom, song.progression.length - 1));
}

export function removeSection(song: Song, id: string) {
  for (let i = song.progression.length - 1; i >= 0; i--) if (song.progression[i] === id) removeEntry(song, i);
  delete song.sections[id];
}

export function moveEntry(song: Song, from: number, to: number) {
  if (to < 0 || to >= song.progression.length) return;
  song.progression.splice(to, 0, ...song.progression.splice(from, 1));
}

/** One word per bar; `.` holds the chord before; `IV@6` puts one on a beat. */
export function chordText(song: Song, section: string): string {
  const { chords, bars } = song.sections[section];
  const beats = Object.keys(chords).map(Number).sort((a, b) => a - b);
  if (!beats.length) return "";
  if (beats.every((b) => b % song.beats === 0)) return Array.from({ length: bars }, (_, bar) => chords[String(bar * song.beats)] ?? ".").join(" ").replace(/( \.)+$/, "");
  return beats.map((b) => `${chords[String(b)]}@${b}`).join(" ");
}

/** Returns what is wrong, or null after changing the section. */
export function setChords(song: Song, section: string, text: string): string | null {
  const target = song.sections[section];
  const chords: Record<string, string> = {};
  const words = text.split(/\s+/).filter(Boolean);
  for (const [i, word] of words.entries()) {
    if (word === ".") continue;
    const [name, at] = word.split("@");
    const beat = at === undefined ? i * song.beats : Number(at);
    if (!isChord(name)) return `"${name}" is not a chord; try I, vi, V, bVII or vii°`;
    if (!Number.isInteger(beat) || beat < 0 || beat >= target.bars * song.beats) return `"${word}" is past the end of the section`;
    chords[String(beat)] = name;
  }
  target.chords = chords;
  return null;
}

export const copyNotes = (notes: readonly SongNote[], by: number, length: number): SongNote[] =>
  notes.filter((n) => n.at + by < length).map((n) => ({ ...n, id: newId("n"), at: n.at + by }));
