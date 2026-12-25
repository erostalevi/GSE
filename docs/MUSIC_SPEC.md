# GSE Studio: music composer (spec v0.2)

Status: plan only, nothing built. Owner decisions of 2026-12-25 are in §13.
Companions: [SPRITE_CREATOR_SPEC.md](SPRITE_CREATOR_SPEC.md), [GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md).
General purpose: nothing here may assume a kind of 2D game or a style of music.

## 1. Goal

Write music inside Studio from loops, arrange it into sections with chord progressions, give
it intensity levels, and switch all of that from game code while it plays.

## 2. Terms

| Term | Means |
|---|---|
| **Intensity** | named mixes of one song (e.g. calm, busy, full) that fade as the game asks. This is what "levels" in the request means; `level` already means a game level |
| Track gain | the volume of one track |
| Chord progression | the chords under a section, which loops can follow |
| Section progression | the order sections play in |

Music per game level uses each level file's `music` field.

## 3. Scope of the first version

| In | Left out |
|---|---|
| Piano roll and step grid for loops, 4/4 or N/4 | Recording from microphone or MIDI device |
| Built-in synth: square, pulse, triangle, saw, sine, noise, with envelope and low-pass | Effects chains, reverb, automation curves |
| Sampled instruments from the project's `wav`/`ogg`/`mp3` | Sample editing, sound fonts |
| Sections, progression with a loop point, chord track | Tempo or meter changes inside a song |
| Intensity levels with fades | Stingers and generative music |
| Switching on beat, bar or loop end | Beat events that drive game rules |
| **MIDI import and export** | A live MIDI keyboard (the macOS webview has no Web MIDI) |
| Play in Studio, WAV export | MP3/OGG export |
| Example songs and instrument presets in the templates | |

Ready made audio files keep working as they do today.

## 4. Fit with the code

```mermaid
flowchart LR
  file[fx/*.music.json] --> model[runtime/song.ts<br>pure: parse, schedule]
  model --> synth[runtime/music.ts<br>WebAudio adapter]
  audio[runtime/audio.ts<br>music group, volume, mute] --> synth
  script[.gse: level.music.play] --> state[world state: music] --> player[runtime/player.ts] --> synth
  ui[studio/web/compose.ts] --> model
  ui --> synth
  midi[studio/web/midi.ts<br>pure: read, write] <--> ui
  ui -->|save| svc[studio/project.ts] --> file
```

| File | Change |
|---|---|
| `runtime/src/song.ts` (new, pure) | `Song` type, `parseSong`, chord to pitches, `notesBetween(song, transport, from, to)`. No WebAudio |
| `runtime/src/music.ts` (new) | `createMusic(audio, songs)`: schedules ahead on `audio.context`, voices, fades, quantised switches |
| `runtime/src/audio.ts` | Expose the `music` group node so synth voices obey volume and mute. `music(key)` for files stays |
| `runtime/src/formats.ts` | Share the check helpers |
| `runtime/src/player.ts` | Load songs with `byName(files.json, "fx", "music", parseSong)`, preload their samples, follow the world's music state; `level.music` ending in `.music.json` plays a song |
| `runtime/src/world.ts` | `music` in `WorldState`; a `music` member on the script's `level` |
| `studio/web/midi.ts` (new, pure) | Standard MIDI File reader and writer |
| `templates/studio/*` | An example song and presets |
| `studio/src/project.ts` | `DATA` entry for `.music.json`; report missing songs, samples, sections |
| `studio/web/compose.ts` (new) | Composer screen with the `core.ts` helpers |
| `studio/web/assets.ts` | Sounds screen gets Files / Music modes |
| `studio/web/complete.ts` | `level.music` in `MEMBERS.level` |

**Fix needed first:** `project.ts` picks a parser by folder alone (`check`, `overview`), so a
second format in `fx/` would be read as effects. Match folder **and** suffix, and walk each
folder once. The sprite creator needs the same fix for `sheets/`.

Songs sit in `fx/`, which games already glob (`shared/files.ts`), and samples under
`assets/`, so existing projects need no change beyond `gse update`.

## 5. File format `fx/<name>.music.json`

```json
{
  "format": 1,
  "bpm": 112, "beats": 4, "key": "C", "scale": "major",
  "instruments": {
    "i7ka": { "name": "lead", "wave": "square", "env": [0.01, 0.1, 0.6, 0.15], "cutoff": 4000 },
    "i2mq": { "name": "hit", "sample": "assets/sounds/hit.wav", "root": 60 }
  },
  "tracks": { "t1": { "name": "melody", "instrument": "i7ka", "gain": 0.8, "pan": 0 } },
  "trackOrder": ["t1"],
  "loops": {
    "l9": {
      "name": "riff", "track": "t1", "bars": 2, "follow": "none",
      "notes": [
        { "id": "n4f9a2", "at": 0, "len": 48, "pitch": 60, "vel": 0.8 }
      ]
    }
  },
  "sections": {
    "s1": { "name": "main", "bars": 8, "loops": { "l9": true }, "chords": { "0": "I", "16": "vi" } }
  },
  "progression": ["s1"],
  "loopFrom": 0,
  "intensity": [
    { "id": "calm", "name": "calm", "gains": { "t1": 0.4 } },
    { "id": "full", "name": "full", "gains": { "t1": 1 } }
  ]
}
```

- Time is in ticks, 96 per beat. `chords` keys are beats from the section start.
- `follow: "chord"`: a note's `pitch` is a chord tone (0 root, 1 third, 2 fifth, 3 next
  octave), so one loop follows any progression. Otherwise it is a MIDI note number.
- A track missing from an intensity's `gains` is silent at that intensity.
- A sectionless preview of one loop is a Studio feature, not stored.

**Merging** (with today's `mergeValue`):

- Notes are a list with random `id`s, so both sides' notes are kept; the same note edited two
  ways is refused. Each short note stays on one line (`stringify`).
- Instruments, tracks, loops, sections, chords and a section's loops are objects, so they
  merge per key. Ids are random.
- `progression` and `trackOrder` are ordered lists: two different edits of the same list are
  refused rather than guessed.
- The merge-by-id path keeps the other side's order and drops yours without saying so. That
  is harmless for notes (sorted by `at` when played) and for intensity (order only affects
  display).

**Limits** (`parseSong`): bpm 20 to 300, beats 1 to 12, 16 tracks, 32 instruments, 128 loops
of 1 to 64 bars, 2,000 notes per loop and 20,000 per song, 32 sections, 64 progression
entries, 8 intensity levels, pitch 0 to 127.

## 6. Runtime playback and switching

Per the rule in [GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md), no new global: a global named
`music` would break a script that already uses the name. The calls hang off `level`.

From a script:

```ts
function onStart() { level.music.play("theme"); }
function onTouch(other) { level.music.intensity("full", { at: "bar", fade: 1 }); }
function onWin() { level.music.section("outro", { at: "loop" }); }
```

| Call | Does |
|---|---|
| `level.music.play(song, { at, fade })` | Starts or crossfades to a song; the same song again does nothing |
| `level.music.intensity(name, { at, fade })` | Changes the track mix |
| `level.music.section(name, { at })` | Jumps to a section, then continues the progression |
| `level.music.stop({ fade })` | Stops |

`at` is `"now"`, `"beat"`, `"bar"` (default) or `"loop"`.

- A call only writes **desired state** into the world (`song`, `section`, `intensity`, a
  change counter). The player compares it with what is playing. So rewind, replay, restart
  and online players joining late get the right music, and rules never depend on audio.
- Code cannot read the musical position. That keeps games deterministic.
- Timing comes from the audio clock: a timer about every 25 ms schedules 0.1 s ahead, and
  about 1.5 s ahead when the page is hidden (browsers slow timers there). A switch waits for
  what is already scheduled.
- At most 32 voices; the oldest is released first.
- Pausing in Play silences the music; resuming continues it.
- Hand written games: `createMusic(audio, songs)` with the same methods.

Several levels are planned ([GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md) W2). The music
state must carry over a level change, so the same song keeps playing and a different
`level.music` crossfades. Build W2 before phase M2, or revisit M2 after it.

### 6.1 MIDI

| | Behaviour |
|---|---|
| Import | `.mid` read in the page (format 0 or 1). Each MIDI track becomes a track and a loop (split past 64 bars or 2,000 notes) in one new section. Ticks are rescaled to 96 per beat, the program picks a preset, channel 10 becomes noise. Only the first tempo and meter are kept, and Studio says what it dropped |
| Export | The progression unrolled into a format 1 file, chord-following loops resolved, one intensity chosen by the user, waves mapped to General MIDI programs |
| Not carried | synth settings, samples, intensity levels, chord names |

The `.mid` itself is not stored in the project. Exports (MIDI and WAV) go to
`exports/<song>/` by the host-only route described in the sprite spec.

## 7. UI

Under the **Sounds** tab, modes `Files` and `Music`, so the locked top bar is unchanged. There
is no artboard for this screen; it needs the owner's approval before building.

| Area | Content |
|---|---|
| Left | songs +, loops +, sections +, instruments +, `import .mid` |
| Centre top | progression bar: section blocks with chords; drag to order, `loopFrom` marker |
| Centre | piano roll (step grid for noise and samples): `B` draw, `E` erase, `V` select; drag length; velocity lane; `snap` |
| Right | `bpm`, `beats`, `key`, `scale`; track `gain`, `pan`; instrument `wave`, `env`, `cutoff`; intensity gains |
| Bottom of centre | play, stop, `loop`, intensity buttons `calm full`, position `bar:beat` |
| Header row | `export`: `.mid`, `.wav` |
| Footer | hint left; `level.music.play("theme")` right |

Notes outside `scale` are dimmed, not blocked. Undo is per gesture: one `edit` per drag, on
release.

## 8. Security (OWASP)

| Risk | Control |
|---|---|
| Hostile song (huge counts, extreme values, `__proto__`) | `parseSong` with the `formats.ts` rules and the limits above, checked before anything is scheduled |
| Ear or CPU damage: many loud voices | Voice cap, gains clamped 0 to 1, a limiter (`DynamicsCompressorNode`) on the music group |
| Sample path escape | `safePath`; samples are read only from the project's bundled assets |
| Hostile or broken `.mid` | 2 MB cap, every length checked against the buffer, event and track counts bounded, SMPTE timing refused; the result goes through `parseSong` |
| Large or broken samples | Existing `MAX_BYTES`; decode errors reported, song still plays without that instrument |
| Script injection via names | Names are shown as text nodes only |
| Guests | Songs are data: "levels and art" guests may edit; read-only guests are refused by `mayWrite`. Studio playback is local to each person |
| Untrusted projects | Editing and previewing run no project code, so need no trust |
| Online | Clients receive only names in world state; no client can send music commands |

No new network access, secrets or personal data. Sample licences are the author's job: keep
the licence file beside imported sounds.

## 9. Dependencies

None: WebAudio (oscillators, gain, filter, `OfflineAudioContext` for export), a small WAV
writer and our own MIDI reader and writer. [Tone.js](https://tonejs.github.io) (MIT) was considered; its size is not worth it
for this scope.

## 10. Testing

| Level | Cases |
|---|---|
| Unit, `song` | parse limits and bad input; scheduling across loop and section ends; chords per key; `at` quantising; no note twice or missed between windows |
| Unit, world | music state survives snapshot and restore; same call twice; a script with its own `music` variable still compiles |
| Unit, `midi` | round trip of notes and tempo; running status; rescaling; truncated and hostile files |
| Unit, merge | notes added on both sides; same note two ways; progression clash |
| Unit, player | with a fake `AudioContext`: fades, voice cap, mute |
| Service | accepted, refused when invalid; effects and songs in `fx/` parsed by their own parser |
| Online | a late joiner gets the current song and intensity |
| By hand (needs ears) | drift over 10 minutes, hidden window, macOS and Windows webviews, web bundle before the first click |

## 11. Phases

Size: S under a day of focused work, M 1 to 3 days, L 3 to 6 days. Estimates, not measured.

| # | Deliverable | Done when | Size |
|---|---|---|---|
| M1 | `song.ts`, format, parser fix in `project.ts` | a hand written song schedules correctly in tests | M |
| M2 | `music.ts` synth and playback, `level.music` | a level plays a song | M |
| M3 | Composer: songs, loops, piano roll, preview | a loop is written and heard | L |
| M4 | **MIDI import and export** | a `.mid` from another program plays, and an export opens there | M |
| M5 | Sections, progression, chords | a song with a loop point plays through | M |
| M6 | Intensity, script calls, world state, completion | a script changes the mix on the bar | M |
| M7 | Sampled instruments, step grid, WAV export | a drum track from project samples | M |
| M8 | Example songs and presets in the templates | a new project has music to start from | S |

All are part of the first version.

## 12. Risks

- The synth sets how good the music can sound: simple, chip-like timbres without samples.
- Timing in system webviews is untested; try M2 on both systems early.
- The studio and runtime are being edited now: check the named functions before starting.
- Older projects need `gse update` before their game can read songs.

## 13. Owner decisions (2026-12-25)

| Topic | Decision |
|---|---|
| "Levels" | Intensity layers, plus track gains and per level `music` |
| Progressions | Both chord and section |
| Sound source | Built-in synth first, samples after |
| Code name | `intensity` |
| Place in Studio | A mode of the Sounds tab |
| MIDI | Import and export are a core feature |
| Examples | Ship songs and presets with templates, written for GSE, under the repo's MIT licence |
