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

## Playback and script calls (phase M2)

**Objective.** A level or a script plays a song, and switches it musically.

**Use.** Set a level's `music` to `fx/theme.music.json`, or from a script:
`level.music.play("theme")`, `.intensity("full", { at: "bar", fade: 1 })`,
`.section("outro", { at: "loop" })`, `.stop()`. `at` is `now`, `beat`, `bar` (default) or
`loop` (the section's end). Hand written games use `createMusic(audio, songs)`.

**Flow.** Scripts write what should play into the world state; the player follows it every
frame, so rewind, restart and online players joining late hear the right thing.

```mermaid
flowchart LR
  script[level.music.*] --> state[world.state.music] --> player --> music[music.ts] --> limiter --> volume[music volume] --> out
```

**Files.** `runtime/src/{music,world,player,audio}.ts`, `studio/web/complete.ts`.

**Behaviour.** A level with a song keeps it going into the next level that names the same
one; a level with a sound file or nothing ends it. At most 32 voices, the oldest released
first. The mix is turned down to 0.4 before a limiter. Pausing with the debug pause silences
the music and resuming carries on; a game's own `level.pause` does not.

**Risks.** Timing drift, hidden windows and the two system webviews are untested. Nobody has
listened to it. `section` only jumps to sections that are in the progression. Studio's
level screen cannot pick a song from its menu yet.

**Tests.** `music.test.ts` (fake audio context), `music-world.test.ts`. All six waves were
rendered with the browser's offline audio, without playing.
