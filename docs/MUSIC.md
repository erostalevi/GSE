# Music

What is built of [MUSIC_SPEC.md](MUSIC_SPEC.md). There is no composer screen yet.

## Songs (phase M1)

**Objective.** A song format games can load safely.

**Format.** `fx/<name>.music.json`, as in spec §5. `runtime/src/song.ts` parses it, gives the
pitches of a chord and returns the notes that start in a span of time. It touches no audio.

**Decisions.** Chords are triads in Roman numerals (`I`, `vi`, `vii°`, `bVII`, `III+`);
tone 3 is the root an octave up. There are no seventh chords. Scales: major, minor,
harmonicMinor, dorian, phrygian, lydian, mixolydian. A loop starts over with each section,
and a note is cut at the section's end.

**Security.** Every count and value is bounded (spec §5 limits), ids are looked up as own
keys only, samples must be sounds under `assets/`.

**Tests.** `runtime/test/song.test.ts`.
