# GSE: engine work for a complete game (spec v0.1, draft)

Status: plan only, nothing built. Companions: [SPRITE_CREATOR_SPEC.md](SPRITE_CREATOR_SPEC.md),
[MUSIC_SPEC.md](MUSIC_SPEC.md).

Written on 2026-12-25 and updated for commit `374854e`, which moved game mechanics from the
engine into scripts.

General purpose: nothing here may assume a kind of 2D game. The game that prompted it
(a private exploration platformer) is only the reason for the order.

## 1. Goal

A Studio game can have several rooms, change its map while it runs, be saved and resumed, show
menus and dialogue, and be shipped without development controls.

## 2. What no longer needs engine work

The refactor leaves these to `.gse` scripts, using `dt`, `pressed`, `gravity`,
`send`, `onOverlap`, `hud`, `freeze` and `input/*.input.json`:

coyote time and jump buffering, any combat (hits, knock back, thresholds), swimming and
buoyancy (with a sensor object for the water), note or combo sequences, difficulty settings and
adaptive assists, dialogue *logic*.

## 3. Work items

| # | Item | Why | Priority | Size |
|---|---|---|---|---|
| W0 | Finish the refactor | everything builds on it | **done** | |
| W1 | Release mode | shipped games expose debug keys | before sharing a game | S |
| W2 | Several levels | rooms, title screen | first playable | L |
| W3 | Change tiles while running | tides, doors, breakable walls | first playable | M |
| W4 | Draw order and blending | water, foreground, glow | first playable | M |
| W5 | Saves | resume where you were | first playable | M |
| W6 | Screen interface and pause | menus, dialogue | first playable | M |
| W7 | Gamepads per player | local two player | two player | S |
| W8 | Sound volume from scripts | settings menu | first playable | S |
| W9 | Touch controls | phones, web | later | M |
| W10 | Online prediction | play beyond a LAN | later, decide first | L |
| W11 | Camera zoom control | pixel art is scaled unevenly | first playable | S |

Size is relative: S small, M medium, L large. Not measured.

Order: **W1, W11, W2, W3, W5, W6, W8, W4, W7**, then W9 and W10. W2 goes before music phase M2,
since changing level must change music.

```mermaid
flowchart LR
  W0 --> W11
  W0 --> W1
  W0 --> W2 --> W5
  W0 --> W3
  W2 --> W6 --> W8
  W0 --> W4
  W0 --> W7 --> W9
  W2 --> W10
```

### Rule for new script features

Add members to `level`, not new global built-ins. A new global breaks any script that already
uses the name (`compile` rejects it: "is built in"). Each member needs: `world.ts`
(`builtins`), `studio/web/complete.ts` (`MEMBERS.level`), and a test.

---

## W0. Finish the refactor: done

Committed as `374854e` and described in [STUDIO.md](STUDIO.md) ("A general engine"). On that
commit `npm test` passes, 114 of 114. `cargo test` and the sample builds were not rerun here.

Small leftover: `samples/README.md` line 8 still says the brawler has a "fighter".

## W1. Release mode

**Problem.** `runtime/src/player.ts` always listens for pause (P), step (O), rewind
(`[` `]`), hit boxes (B) and restart (R), in shipped apps and web builds too. It also clones
the whole world 60 times a second to keep 10 seconds of history.

**Design.**

- `GameFiles.debug?: boolean`, default `!!files.hot`. The brawler and Studio projects already pass
  `hot: import.meta.hot`, which is undefined in a build (new Studio projects copy the brawler's
  `src/main.ts`).
- Without `debug`: no pause, step, rewind, box or restart keys; no history; the `message`
  listener for Studio and its 200 ms report are not installed.
- R still restarts when `world.state.ended` is true. Mute (M) stays.
- Level building keys stay under `maker`.

**Files.** `runtime/src/player.ts`; samples that do not pass `hot`.

**Tests.** Extract "which system keys are active" into a pure function and test both modes. By
hand: a bundled app ignores P, `[`, B and R; Studio Play still has them.

## W2. Several levels

**Problem.** `runGame` picks one level and `createWorld` takes one `Level`. Scripts cannot
change it.

**Script API.**

```ts
level.name                     // "orchard-3"
level.go("orchard-4", "west")  // level, optional spawn name
```

**Design: the current level is part of the world state**, so rewind, replay and online play
work across levels without a new protocol.

- `WorldOptions`: `levels: Record<string, Level>` and `start: string`. Keep `level` as a
  shorthand for one level, so existing tests and games work.
- `WorldState.level: string`. `level.go` records a request; it is applied at the **end of the
  step**, after `drain()`, never in the middle of a script.
- `restore()` rebuilds the tile map when `state.level` differs from the one built.
- On a change:

| Kept | Cleared |
|---|---|
| player objects (props, data, facing) placed at the spawn, velocity 0 | all other objects |
| `Global`, `Player`, `Type`, `Group` shared values | `Scene` shared values (keys `scene:`) |
| seed, tick | timers, queue, hud, freeze, touching, overlapping, `@local` of removed objects |

- `level.spawns[n]` gains an optional `name`. Unknown spawn: first spawn.
- Unknown level: `complain()` and stay.
- A room's memory is the game's job: an object that stays gone checks a `Global` value in
  `onLoad` and destroys itself. Say so in the docs.
- All players are in the same level. Split rooms are out of scope.

**Files.**

| File | Change |
|---|---|
| `runtime/src/formats.ts` | spawn `name` |
| `runtime/src/world.ts` | `levels`, `state.level`, `level.go`, map built per level |
| `runtime/src/player.ts` | load images, sounds and music of all levels at start; when `state.level` changes, redraw `layers`, reset camera bounds and snap, change music; `maker` board and storage key per level |
| `runtime/src/online.ts` | pass `levels` |
| `studio/web/level.ts`, `model.ts` | name a spawn |
| `studio/src/project.ts` | no change to parsing |

**Cost.** Loading everything at start is simple and fine for small games. Revisit if load time
passes about two seconds.

**Tests.** Kept and cleared values; spawn placement; two `go` calls in one step (the last
wins); snapshot in level A restored while in level B; unknown names; online rules across a
change.

## W3. Change tiles while running

**Problem.** `createWorld` builds the collision map once, and `player.ts` draws layers from the
level file. Scripts cannot change either.

**Script API.**

```ts
level.showLayer("high-water", true)          // draw it and collide with it, or neither
level.setTile("walls", column, row, 0)       // 0 empties
level.tileAt("walls", column, row)
```

A tide is then two layers toggled by one script. No water simulation.

**Design.**

- `WorldState.tiles: { hidden: string[]; changed: Record<layer, Record<cell, tile>> }` and a
  `tileStamp` string that is a hash of `level` plus `tiles`.
- The map is rebuilt only when the stamp differs from the built one. A content hash, not a
  counter: online, one world serves every room in turn.
- `player.ts` redraws a layer only when its stamp changes.
- A layer may start hidden: `Layer.hidden?: boolean`.
- Limits: 5,000 changed cells per level; `showLayer` and `setTile` on an unknown layer or cell
  report once and do nothing. Tile numbers are checked against the tileset.
- A body inside a tile that appears is not pushed out. Document it; the game moves the object.
- W2 clears tile changes on a level change.

**Files.** `formats.ts` (`hidden`), `world.ts`, `player.ts` (`drawLayers`), `studio/web/level.ts`
(a "starts hidden" toggle), `complete.ts`.

**Tests.** Falling through a hidden layer and landing on a shown one; rewind restores the map;
two online rooms with different tides; limits.

## W4. Draw order and blending

**Problem.** `render()` draws all tile layers, then all objects in creation order. Nothing can
be in front of a character, and nothing can glow.

**Design.**

| Addition | Where | Meaning |
|---|---|---|
| layer kind `front` | `Layer.kind` | drawn after objects, never collides |
| `alpha` 0 to 1 | layer, object type, `self.alpha` | translucency |
| `order` -100 to 100 | object type, `self.order` | higher draws later; ties keep creation order |
| `blend: "add"` | object type | drawn with `lighter`, for glows |
| `speedY`, `y` | background | vertical parallax and placement |

All optional, so existing files load unchanged. `onClick` must use the same order to find the
top object (`uses()` in `world.ts`).

**Files.** `formats.ts`, `world.ts`, `player.ts`, `maker.ts` (player levels keep `front`
layers), `studio/web/level.ts`.

**Tests.** Parse limits; sorted order is stable; click picks the top one. By hand: a water
layer over a character in the macOS and Windows webviews, checking frame rate.

## W5. Saves

**Problem.** `player.ts` stores only `@saved` `Player` and `Global` values, in one unversioned
key (`gse:state`). The level and position are lost. `runtime/src/save.ts` (`createSaves`,
slots, versions, migration) exists and is not used.

**Script API.**

```ts
level.checkpoint("bell-2")   // resume in this level at this spawn
level.save.slot              // "main"
level.save.use("slot-2")     // switch slot and reload
level.save.erase("slot-2")
```

**Design.**

- Record: `{ values, level, spawn }`, written through `createSaves` with `version: 1`.
- `migrate` from 0 reads the old `gse:state` once.
- Written on `checkpoint`, when saved values change (at most every 2 s, as now), and flushed on
  level change and on `visibilitychange`.
- Never written while online, rewound or building.
- A save is untrusted on load: check size, shape, that the level and spawn exist; otherwise
  start fresh and report. A save from a newer version is kept, not overwritten.
- Slot names match `^[A-Za-z0-9_-]{1,30}$`; at most 10.

**Tests.** Old record migrates; damaged and newer records; unknown level; erase.

## W6. Screen interface and pause

**Problem.** `hud()` draws single lines of text. No boxes, images or wrapping, no pause a
script can set (`freeze` stops at 5 s), and `pointer` is in world coordinates.

**Design.** Extend `hud`, keeping today's calls working:

```ts
hud("panel", { box: [16, 140, 352, 60], color: "#0d1b2acc" });
hud("face",  { sheet: "heron", clip: "talk", x: 24, y: 148 });
hud("line",  "A long sentence...", { x: 56, y: 156, width: 300, align: "left" });

level.pause(true);
pointer.screenX; pointer.screenY;
```

- Items draw in the order first set; optional `order`. Optional `player` limits an item to one
  player's screen (matters online).
- `width` wraps at spaces. Wrapping is done in `player.ts`, since it needs text measuring.
- `level.pause`: physics, timers, animation and `onTick` stop for every object except those
  whose type has `whilePaused: true` (the menu or dialogue object). Input still arrives. It is
  world state, so it replays.
- Dialogue boxes and menus are then ordinary scripts. Ship one of each in a template.
- A title screen is a level (W2) with a menu object. No engine concept.
- Limits: 100 items (as now), 500 characters per item.

**Files.** `formats.ts` (`whilePaused`), `world.ts`, `player.ts`, `compile` (the `hud`
overload needs no compiler change), `complete.ts`, a template.

**Tests.** Old `hud` calls unchanged; paused world keeps only `whilePaused` objects running;
timers resume with the time they had left; wrap function on long words.

## W7. Gamepads per player

**Problem.** `createInput.poll()` merges every gamepad into one set of `Pad*` codes, so two
pads move the same player.

**Design.** When the input map has two or more players, player `n` reads pad `n` (in browser
index order). With one player, any pad works, and the online client always uses "any".
`createInput` takes `padFor?: (action) => number | undefined`. Add `Pad*` codes to the second
player of `DEFAULT_INPUT` only after this works.

Remapping keys inside a shipped game is out of scope.

**Tests.** Fake `gamepads()` with two pads; one player with the second pad; pad unplugged.

## W8. Sound volume from scripts

`level.volume("music" | "effects", 0..1)` writes `state.settings`; `player.ts` applies it with
`audio.setVolume`, and it is stored per device, outside save slots. Difficulty needs nothing:
it is a `@saved @shared("Global")` variable. Coordinate with the music spec's `audio.ts`
change.

## W9. Touch controls (later)

Show on-screen buttons on the first touch, generated from the input map's actions (direction
pad plus up to four buttons), with several fingers at once. `player.ts` tracks one pointer
today. Choose the layout with the user before building.

## W10. Online prediction (later, decide first)

`worldRules` sends the whole world and predicts nothing, so your own character waits a round
trip. The world is deterministic and can snapshot and restore, so a client could restore the
server state and step it again with its unacknowledged inputs. That needs a `predict` hook in
`@gse/net`, since `applyInput` alone does not advance the world. Measure real delay between two
machines first; if the game is LAN or same screen only, drop this.

## W11. Camera zoom control

**Problem.** `frame()` in `player.ts` calls `camera.frame(players, 90, dt, 1.4)`. With one
player the camera zooms in to 1.4, so a 384 px wide view shows about 274 px and pixel art is
drawn at a fractional scale. A game cannot change it.

**Design.** `GameFiles.camera?: { maxZoom?: number; padding?: number }`, defaulting to
`maxZoom: 1`. When the view is pixel art, keep the camera position on whole pixels. Script
control of the camera is not needed yet.

**Note.** The new default changes how existing games look; the brawler sets `maxZoom: 1.4` to
keep its framing.

**Files.** `runtime/src/player.ts`, `camera.ts`, `samples/brawler/src/main.ts`.

**Tests.** `camera.frame` with one point stays at `maxZoom`; by hand, tiles stay crisp while
walking.

---

## 4. Security (OWASP)

| Risk | Control |
|---|---|
| Hostile level, save or player level (huge counts, `__proto__`, bad names) | `formats.ts` checks and the limits above, before allocating; level and layer names matched against own keys only |
| Path escape through a level name | `level.go` only looks up already loaded levels; no path is built from it |
| Debug control of a shipped game | W1 removes the message listener |
| Untrusted projects | New members run no new host capability; Play still needs trust |
| Online | State is still server authoritative; `level.go`, tiles and pause happen on the server. Clients send only buttons and pointer |
| Error messages and logs | Report names, not file contents |

No new dependencies, network access, secrets or personal data.

## 5. Documentation

Each item adds its own section to `docs/IMPLEMENTATION.md` or `docs/STUDIO.md`: objective,
files, decisions, diagram if it helps, risks, tests run.

## 6. Risks

- The refactor and the sprite and music specs touch the same files (`formats.ts`, `world.ts`,
  `player.ts`, `project.ts`). Do one item at a time.
- World state grows with W2, W3 and W6 and is sent whole online. Measure the snapshot size.
- Nothing here has been run on Windows, and no person has played on it. That check is not an
  engine change, but it should happen before sharing a game.
- Scripts have no way to load data files, so dialogue text lives in `.gse`. Fine at first; a
  text or data format may be wanted later.

## 7. Open questions

| # | Question | Recommended |
|---|---|---|
| 1 | Are levels loaded all at once? | Yes, for now |
| 2 | Are old `fighters/` projects supported? | No, nothing is released |
| 3 | Is online play needed for the first game? | No; drop W10 for now |
| 4 | Are phones a target? | Not yet; W9 waits |
| 5 | Should tides be layer toggles rather than simulated water? | Yes |
