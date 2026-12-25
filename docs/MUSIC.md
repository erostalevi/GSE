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

## MIDI files and example songs (parts of M4 and M8)

**Objective.** Bring music in from other programs and give new projects something to start
from.

**MIDI.** `studio/web/midi.ts` reads format 0 and 1 and writes format 1, as in spec §6.1.
No screen calls it yet; the composer will. Reading keeps the first tempo and meter, turns
channel 10 into noise, takes at most 16 tracks and reports what it left out. Files over
2 MB, frame timed files and damaged files are refused, and the result goes through
`parseSong`.

**Examples.** Both Studio templates start with `fx/theme.music.json`, set as the main
level's music: an intro, a looping main section and the intensities `full` and `calm`.
Written for GSE, under the repository's licence. Instrument preset files are not separate:
the songs' instruments and the MIDI presets are what there is.

**Also.** The level screen's `music` menu now lists songs.

**Tests.** `midi.test.ts`; the template test fails if a song is invalid. Not tried: a `.mid`
from another program, or opening an export in one. Nobody has heard the example songs.

## The composer (phases M3 to M7)

**Objective.** Write a whole song inside Studio. Sounds tab, `Music`.

**Layout.** Songs, loops, sections and instruments on the left; the progression across the
top; the piano roll with a velocity lane; transport and intensities below; the song, loop,
track, instrument, section and intensity settings on the right. `import .mid` at the bottom
left, `Export…` in the top bar.

| Do | How |
|---|---|
| Write notes | `B`, click or drag; drag a note to move it, its right end to resize |
| Erase, select | `E`; `V` and drag a box; `⌘A`, `⌘D` duplicates, arrows move (⇧ an octave), ⌫ deletes |
| Drums and samples | a step grid; `steps` switches between it and the piano roll |
| Chords | section `chords`: one per bar, `.` keeps the last, `IV@6` starts on beat 6 |
| Order | drag the blocks; right click for loop point, move and take out |
| Listen | space; `⟲ loop only` plays the open loop over the open section's chords |
| Export | `.mid` or `.wav` for each intensity, into `exports/<song>/` |

**Files.** `studio/web/{compose,roll,tune,wav}.ts`, `assets.ts`, `main.ts`,
`runtime/src/music.ts` (`replace`, `position`, `audition`), `studio/src/{project,server}.ts`.

**Decisions.** Every change is parsed with `parseSong` before it is saved, so the composer
cannot write a song games would refuse. A gesture is one undo step and is applied to the
notes by id, so another person's new notes survive it. WAV is rendered offline, stereo
44.1 kHz 16 bit, at most 10 minutes; games do not apply the player's volume to it.

**Security.** The export route takes a song name and a plain `.mid` or `.wav` name, builds
the path itself, refuses guests and limits `.wav` to 110 MB. A song plays at most 20,000 notes per section and 100,000 in all.

**Not done from the spec.** Instrument preset files; a song's `key` only dims notes outside
the scale and shapes chords; no copy and paste between loops; a new track also makes its
own instrument, which stays if you switch to another.

**Tests.** `tune.test.ts`. By hand in a browser with the sound off: drawing, moving,
resizing, velocity, steps, chord tones, chords, samples, progression menu, undo, delete,
MIDI import, MIDI and WAV export (the WAV was checked as data).
