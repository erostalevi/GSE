# Handoff: engine work, sprite and atlas creator, music composer

For the session that builds GSE. Written 2026-12-25 by the session that planned the creators.

## Goal

Build all three plans, general for any 2D game.

| Plan | Covers |
|---|---|
| [GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md), scoped by [ENGINE_HANDOFF.md](ENGINE_HANDOFF.md) | engine work for a complete game |
| [SPRITE_CREATOR_SPEC.md](SPRITE_CREATOR_SPEC.md) | drawing, animation, atlases, high resolution art, export |
| [MUSIC_SPEC.md](MUSIC_SPEC.md) | loops, sections, progressions, intensity, MIDI, playback from scripts |

## State

- `main` is at `374854e` (general engine), on top of `c7b996e`.
- The three specs, `ENGINE_HANDOFF.md` and this file are untracked.
- `ENGINE_HANDOFF.md` reports 114 of 114 tests passing. The session writing this ran none.
- No code exists for the creators.

## Order

1. **Engine**, in the order of `ENGINE_HANDOFF.md`: W1, W11, W2, W3, W5, W6, W8, W4, W7,
   with its `samples/rooms` proof. W9 and W10 stay out.
2. **Sprites**: S1 to S6.
3. **Music**: M1 to M8. M2 needs W2.

The engine goes first because the game waits on it. This order was chosen by the planning
session; the owner can swap it.

## Owner decisions

In §12 of the sprite spec and §13 of the music spec. Two limits were picked by the planner,
not the owner: 4096 px as the largest frame, and 256 px as the point where art is stored as
PNG instead of text.

## Watch for

- **Parser lookup:** `studio/src/project.ts` picks a data parser by folder only. Fix it
  (folder and suffix, walk each folder once) before adding `.art.json` or `.music.json`.
- **No new script globals:** new features are members of `level` (`level.music.*`).
- **Shared export route:** art, MIDI and WAV export write to `exports/` through one host-only
  route. Build it once.
- **New screens** (Draw, Atlas, Music) are not in the locked Studio design. Show the owner a
  mock-up and get a yes before building each. Keep them compact and technical, with no genre
  words.
- **Raised upload limit** for art PNGs: read the sprite spec §8 before changing `collab.ts`.
- **Specs may be stale:** they were written while the engine was changing. Check the named
  functions first.

## How to work

- One item or phase at a time, each a small commit with tests and documentation (objective,
  files, decisions, diagram if useful, risks, tests run).
- Keep formats, rules, packing, scheduling and MIDI in pure code; screens and `player.ts`
  only draw, play and read input.
- Project files, imports and guest changes are untrusted input.
- Do not push or publish a release without the owner's say.

## Report back

Add here: last commit, what is done, what differs from the specs, and what was not verified
by a person (sound, painting at high resolution, Windows).

- **2026-12-25, engine:** done, last code commit `30e5f8f`. Details, differences and what is
  not verified are at the end of [ENGINE_HANDOFF.md](ENGINE_HANDOFF.md).
- **Sprites:** built (S1 to S6): Draw (pixel and high resolution, with select and move),
  Atlas, PNG conversion and export. See [STUDIO.md](STUDIO.md). Differences from the spec:
  each high resolution stroke saves at once; unused cels are set aside when a project opens;
  export writes PNG and JSON only. Checked in a browser: a game drawing a painted sprite, a
  guest joining, two strokes around a frame switch and undo. Not verified by a person:
  painting at 1024 px and above, dropping files, extrude, several atlas pages.
- **Music:** built (M1 to M8), with the composer and MIDI and WAV export. See
  [MUSIC.md](MUSIC.md). Differences: no instrument preset files; no copy between loops. Not
  verified by a person: any sound, drift, hidden windows, the system webviews, a `.mid` from
  another program.
- **Review:** an independent pass found 12 problems; all fixed, listed in STUDIO.md.
- **Install and release:** macOS only, see [IMPLEMENTATION.md](IMPLEMENTATION.md).
- **Not pushed.** The planning documents name a private game; check them before pushing.
