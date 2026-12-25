# Handoff: engine work before building the game

For the session that works on GSE. Written 2026-12-25 by the session that designs the game.

## Goal

Make GSE able to carry a small exploration platformer (rooms, tides, saves, dialogue), so the
game can then be built **as a GSE project, with no engine changes**. Everything added must
stay general: nothing in the engine may know about this game.

## Read first

1. [GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md): the work items W1 to W11, with design, files and tests.
2. [STUDIO.md](STUDIO.md), "A general engine": the refactor this builds on.
3. [SPRITE_CREATOR_SPEC.md](SPRITE_CREATOR_SPEC.md) and [MUSIC_SPEC.md](MUSIC_SPEC.md): separate
   plans that touch the same files. **Not needed for the game to start.**

## State on 2026-12-25, about 04:30

- `main` is 2 commits ahead of `origin/main`, not pushed. Last: `374854e` (general engine).
- These three specs and this file were untracked.
- `npm test`: 114 of 114 pass. `cargo test` and the sample builds were not run by this session.

## Scope

| Order | Item | Needed for the game |
|---|---|---|
| 1 | W1 release mode | before anyone else plays |
| 2 | W11 camera zoom | art looks right |
| 3 | W2 several levels | yes |
| 4 | W3 tiles at run time (tides) | yes |
| 5 | W5 saves | yes |
| 6 | W6 screen interface and pause | yes |
| 7 | W8 volume from scripts | yes |
| 8 | W4 draw order and blending | yes |
| 9 | W7 gamepads per player | before two player |

**Out of scope:** W9 (touch) and W10 (online prediction). This is the game session's
recommendation; the owner has not confirmed it, so ask if it matters.

## How to work

- One item at a time, each a small commit with its tests and a documentation section
  (objective, files, decisions, diagram if useful, risks, tests run).
- New script features are members of `level`, not new globals.
- Keep rules in pure code (`world.ts`, `formats.ts`); `player.ts` only draws and reads input.
- Game files, saves and level names are untrusted input (spec section 4).
- Do not push or publish a release without the owner's say.

## Ready for the game when

A new sample, `samples/rooms`, shows all of this and passes its test, typecheck and build.
It is the proof, and the starting point for the game.

- [ ] Two rooms, walking between them in both directions, landing on a named spawn.
- [ ] A bell that switches a tide: one layer appears, another goes, collision included.
- [ ] A water layer drawn in front of the player, translucent, and one glowing object.
- [ ] A checkpoint: quit, reopen, resume in that room at that spot, tide as the script set it
      (the script stores the tide in a saved value).
- [ ] A dialogue box with wrapped text that pauses the world, written in `.gse`.
- [ ] A menu that changes music volume and a saved difficulty value.
- [ ] Sharp pixels at 384x216.
- [ ] The bundled app ignores pause, rewind, box and restart keys.
- [ ] `npm test` and `cargo test` pass, and the macOS bundle opens and plays.

Say which boxes were checked by a person and which only by tests. Windows stays unverified
unless someone plays it there.

## When you finish, report back

In this file, add: the last commit, the final names and signatures of the new script members,
anything designed differently from the spec, and what was not verified. The game session
starts from that.

---

## Report (2026-12-25)

All nine items in scope are done (W1, W11, W2, W3, W5, W6, W8, W4, W7), with `samples/rooms`.
Last code commit: `30e5f8f`. None of them are pushed or released. W9 and W10 were left out.

### Script members added

```ts
level.name
level.go(name: string, spawn?: string)
level.checkpoint(spawn?: string)
level.save.slot            // "main" unless changed
level.save.use(slot: string)
level.save.erase(slot: string)
level.showLayer(name: string, shown = true)
level.setTile(layer: string, column: number, row: number, tile: number)   // 0 empties
level.tileAt(layer: string, column: number, row: number): number
level.paused
level.pause(on = true)
level.volume(group: "music" | "effects", value?: number): number

hud(key, text, { x, y, size, color, align, box: [x, y, w, h], sheet, clip, width, order, player })
hud(key, { box })          // a box or picture alone; hud(key) removes
pointer.screenX, pointer.screenY
self.alpha, self.order
```

File formats: spawn `name`; layer `hidden`, `alpha`, kind `front`; background `speedY`, `y`;
object type `whilePaused`, `alpha`, `order`, `blend: "add"`. `runGame` takes `debug` and
`camera: { maxZoom, padding }`.

### Different from the spec

- A save whose level or spawn no longer exists keeps its values and starts at the beginning,
  instead of starting fresh.
- The old `gse:state` record is read directly, not through `migrate`.
- Objects no player controls read the first player's buttons, so a menu object works. Before,
  they read nothing.
- A paused player sends no `onUse`, so the key that closes a dialogue does not reopen it.
- `level.volume` also reads the value. It is not applied online.
- Dialogue and menu ship in `samples/rooms`, not in a Studio template.
- The default zoom is 1; the brawler keeps 1.4.

### Ready checklist: how each was checked

No person has checked any of these.

| Box | Unit tests | Seen in a browser by the building session |
|---|---|---|
| Two rooms, both ways, named spawns | yes | one way only (house to garden) |
| Bell switches the tide, collision included | yes | yes |
| Water in front, translucent; glowing object | parsing and order | yes |
| Checkpoint: reopen and resume | yes | yes (page reload, not the app) |
| Dialogue pauses the world, wrapped | yes | yes |
| Menu: volume and saved difficulty | yes | yes (the volume was not listened to) |
| Sharp pixels at 384x216 | camera test | looked right |
| Shipped build ignores debug keys | key list only | not pressed in the built app |
| `npm test` (128), `cargo test` (15), sample builds | pass | |
| macOS bundle opens and plays | | process started and stayed up; window not seen or played |

### Not verified

Windows; real gamepads; the sound of anything; frame rate with large translucent layers; the
new Studio fields (spawn names, layer opacity and hidden, type options) in a Studio window;
online play with levels, pause or screen items.
