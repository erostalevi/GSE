# GSE Studio: what is built

Spec: [EDITOR_SPEC.md](EDITOR_SPEC.md). This records the implementation so far.

## Goal

A standalone visual editor (`gse studio`) over ordinary project files: `.gse` scripts, the
game file formats, a simulation that can be paused and rewound, and a local service that the
editor page talks to.

## Flow

```mermaid
flowchart LR
  files[levels, objects, sheets, fx, input JSON] --> player[runtime: runGame]
  scripts[code/*.gse] --> compile[compile + Vite plugin] --> player
  player --> world[runtime: world, fixed steps]
  ui[Studio windows] <-->|token, cookie, change events| service[studio service] <--> files
  service <--> scripts
  service -->|after trust| vite[game dev server] --> player
  cli[gse studio] --> service
  cli --> start[start window: recent, new, open] --> service
```

## Changes

| Where | What |
|---|---|
| `packages/compile` | `.gse` compiler, tunable saving, Vite plugin |
| `packages/runtime` | `formats.ts`, `world.ts`, `player.ts`; `./formats` export |
| `packages/studio` | Project operations (`project.ts`) and HTTP service (`server.ts`) |
| `packages/cli` | `gse studio [folder]`, `compile` added to synced libraries |
| `host` | `localFrames`: the Studio window may frame other ports on 127.0.0.1 |
| `samples/brawler` | Two-player fighting game made of Studio files; all its rules are scripts. Stomper art and its license |
| `scripts/set-version.mjs` | Covers `compile` |
| `packages/studio/web` | The editor page (plain TypeScript, CodeMirror, canvas), built into `ui/` |
| `packages/cli/src/commands/studio*.ts` | Start window, project templates, recent and trusted folders, windows |
| `host/src/main.rs` | `--url-env`: the address and its token are passed in the environment |
| `install.mjs` | "GSE Studio" in `~/Applications` (macOS) or the Start menu (Windows) |
| `packages/studio/src/{collab,merge}.ts` | Invites, encrypted channel, held script changes, three way merge |
| `packages/studio/src/history.ts`, `web/history.ts` | Git history, the Git server for guests, the History screen |
| `packages/runtime/src/maker.ts` | Player built levels |
| `packages/runtime/src/online.ts` | A Studio project's rules as a `@gse/net` game |
| `samples/brawler/{shared,server}` | The brawler's files, online rules and game server |

## Screens

| Screen | What it does |
|---|---|
| Start (720x480) | Recent projects, open a folder, create from Side view or Top view |
| Level | Layers, brush/rectangle/fill/eraser/picker, objects, inspector, spawns, bounds, context menu with Play from here |
| Events | What an object receives and sends; link shared functions with parameters |
| Code | Folder tree with search (name or text), tabs, up to three side by side, tunables, handlers, problems, rename with references updated |
| Play | The game in a frame: pause, step, 10 s rewind, boxes, tunable sliders, watched values |
| Sprites | Image and XML atlas import, grid slicing, clips, frame order, anchor, named boxes, onion skin |
| Input | Actions and the keys, mouse and gamepad buttons of each player |
| Sounds | Import, audition, name, volume and variation, particle presets |

## Several windows

"New window" (or Command/Ctrl-click a tab or file) opens another window on the same
project. All windows are pages of one local service, which tells each of them when files
change, so edits made in one (or in another editor) appear in the others.

- Undo and redo are per window, and skip a step if the file has changed since.
- The code editor never overwrites a file changed elsewhere without asking.
- Live tuning from a slider only reaches the game in the same window; "Write to source"
  reaches every window through hot reload.
- A save says which version it started from, and the service merges it with anything saved
  since. Two different changes to the same value, tile or lines are refused (409); the page
  says so and reloads what is on disk, so the refused change has to be made again.

## Decisions

- A script file becomes a factory; an object's values are loaded before each call and
  stored after. No reference rewriting, and lines stay where they were.
- **Differs from the spec:** file formats live in `runtime`, not a separate `editor-core`
  package, so games and Studio share one parser without an extra dependency.
- The compiler uses the TypeScript 6 JavaScript API (`ts-parser`, about 24 MB), because
  TypeScript 7 has no stable one.

## Events per object

`signal()` declares a sent event; the compiler records `emits` and `listens`, and the
service's project overview returns them per object type and per placed object (`events`).

Built in events are named `onLoad`, `onTouch`, `onOverlap` and so on (table in EDITOR_SPEC.md
section 8). All are sent by the engine, including level scripts.

A sheet clip may name an event per frame position (Sprites screen). It goes only to the
object showing that frame: its `@on("name")` functions and linked handlers.

In Play, an error from a shared handler has "Turn this handler off", which removes its
links from levels and objects; undo restores them. The code editor completes
`self.`, `level.`, the script functions, decorators and event names.

## History and Git

Studio keeps a Git repository for every project it opens and commits changes under the name
of whoever made them (`host`, the invite's name, or "outside Studio" for other editors), a
few seconds after typing pauses. "History" lists the versions, shows a file before and after,
and puts it back.

- The repository is in `~/.gse/history/<id>`, not in the project. A downloaded project can
  therefore not bring hooks or settings that make Git run a program, and a project's own
  `.git` is left alone. You can `git clone` that folder.
- Only what Studio edits is tracked (game data, `code/`, `assets/`), which is also all a
  guest can see. `src/`, `.env` and the like are never in it.
- Guests need no setup: their saves are recorded under their invite's name. Each invite is
  also a Git account: the guest's own Studio offers `git clone` with a password, and the
  traffic is carried to the host inside the invite's encrypted channel, so the host opens no
  extra port. Works while the guest's Studio is open.
- A guest can push only `guest/<name>`. Nothing changes in the project until the host
  accepts it on the History screen; it is then merged file by file, refused on a clash.
- Without Git installed there is no history and no Git access; editing still works.

```mermaid
flowchart LR
  g[guest git] --> p[guest Studio, loopback + password] -->|AES-256-GCM| h[host Studio] --> r[(history repo)]
  r -->|host accepts| f[project files]
```

A push is refused, and leaves nothing behind, if it holds anything but plain files Studio
edits, a file over the size limit, two names differing only by capitals, or code from a guest
without code access.

## Trust

"Trust and play" remembers the content of every file that can run (scripts, sources,
`package.json`, lock files, links). If one changes outside Studio, for example by
`git pull`, Play asks again and names the files. Your own edits in Studio and accepted guest
changes stay trusted. A running game is stopped as soon as such a change is seen; the game's
own reload can win that race by a moment.

## Live collaboration

"Invite" creates a code for one guest, lasting up to 72 hours. The guest pastes it in the
start window and edits the host's project through their own local Studio.

```mermaid
flowchart LR
  guestui[Guest window] <--> guest[guest service] -->|AES-256-GCM per invite| listener[host listener] <--> files[host files]
  listener -->|script changes| held[held until the host accepts] --> files
```

- The host listens on the network only while an invite exists, and only answers messages
  sealed with that invite's key. Old or repeated messages are refused.
- Guests read and write project files only. They cannot run, trust, tune, play or delete.
  Script changes need the invite to allow code, and wait for the host to review them,
  because scripts run on the host's computer. Data and asset changes apply at once.
- The host accepts exactly the version they read: if the guest changed it since, it is
  refused and shown again. Without the guest's starting point, newer work is not overwritten.
- Held changes are kept in memory only: closing Studio or revoking the invite drops them.
- Presence: who is on which screen, and their cursor on the level.
- **Differs from the spec:** merging is done on save, not with Yjs, and it works on the
  same network only; there is no relay.

## In-game level building

A game opts in with `maker: true` in `runGame`. Tab switches to building: left paints or
places, right erases, L layer, Z undo, N reset, X export, I import. Only object types
marked `placeable` ("Players: may place it" in Studio) can be added. A player's level
holds tiles and positions, never code or event links, and is checked before use.

## Online play

`worldRules(id, files)` turns a project into a `@gse/net` realtime game: the server runs
the same levels and scripts and is the only authority; clients send held buttons and draw
the state they get back. See `samples/brawler/README.md`. There is no client prediction,
and the whole world is sent, so hidden information cannot be kept from a client.

## Security (OWASP)

Covered by tests in `packages/studio/test`: loopback only; random token passed in the URL
fragment and exchanged for an HttpOnly, SameSite=Strict cookie; Host and Origin checks;
only game data, scripts and assets are writable; links out of the project are refused;
project code is installed and run only after it is trusted; 8 MB limit; JSON is parsed by
the same checks the game uses. For collaboration: a wrong key, a replayed message, script
writes without permission and held changes are tested.

Known gaps:

- Once trusted, a project's code runs with the user's full permissions. There is no sandbox.
- Trust does not cover `node_modules`, the root `dist` and `release` folders, or programs
  without a known extension that a `package.json` script might call.
- The token is in the window process's environment, readable by processes of the same user.
- The history is on the host's own disk and can be rewritten there; it is a record for the
  host, not tamper-proof evidence.
- An invite code is a bearer secret: whoever has it can join until it expires or is
  revoked. Send it privately. Refused requests are limited per address; accepted ones are not.
- Anyone who knows an invite's id (visible on the network) can make the host read a request
  of up to 90 MB before rejecting it.
- Guests can read every project file Studio knows about, including all scripts.

## Review fixes

A code and security review (two automated reviewers) found these; all are fixed.

| Problem | Fix | Test |
|---|---|---|
| A link planted as `<file>.saving` let a save write outside the project | random temporary name, created exclusively (`project.ts`) | yes |
| Accept could write content the host had not read, drop a newer change, or overwrite the host's work | content version, checks before writing (`collab.ts`) | yes |
| Same value changed on both sides was silently overwritten | refused as a conflict (`merge.ts`) | yes |
| `tune` and object code skipped the save queue | run through it (`server.ts`) | no |
| Expired invites left the listener open | a timer closes it (`collab.ts`) | no |
| A level script stopped the game drawing | the level object is not drawn (`player.ts`) | by hand |
| A script keeping an object in a variable froze the game | stored as its id (`world.ts`) | yes |
| Restart lost saved progress; online play overwrote the local save | `player.ts` | no |
| `@local` values leaked between online rooms | kept per room (`online.ts`, `world.ts`) | no |
| Presses made while waiting all fired at match start | cleared while waiting (`online.ts`) | yes |
| "Remove frame" removed the first frame; renaming broke a fighter's on-hit handler | `sprites.ts`, `code.ts` | no |

Also: a level opens fitted to the window, the online game shows the room and connection, and
the Studio Play view hides the online buttons. No new risk was accepted. Still open: the
tests marked "no" or "by hand" above should be added.

## Security review of Git and trust

A second automated review of the new code found these; all are fixed.

| Problem | Fix | Test |
|---|---|---|
| Any guest could break History, or leave a push that could not be rejected | pushes are checked on arrival and undone (`history.ts`) | yes |
| Accepting a capitals-only rename, or an oversized file, deleted the file | refused; deletions come from Git's diff only | yes |
| Restore lost edits not yet committed | they are committed first | yes |
| Trust missed nested folders, links, config files and GSE's own libraries | walked and hashed (`studioProjects.ts`) | yes |
| A running game executed code that arrived from outside | it is stopped (`server.ts`) | no |
| A guest's text could corrupt the history list; a new guest could take over an old branch; Git might be run from the project folder on Windows; unauthenticated uploads were unbounded in number | `history.ts`, `collab.ts` | no |

## Tests

- `npm test`: 112 pass (compiler, world, formats, player levels, online rules, Studio service,
  collaboration, merging and editor logic, project templates, existing suites).
- `cargo test` in `host/`: 15 pass.
- `samples/brawler`: 3 tests, type check and build pass.
- By hand in a browser: painting and undo, events and handler linking, typing through
  autosave, outside edits, rename, tunable saving, play, pause, play from here, image
  import, start window, host and guest on one machine, in-game building, an online match
  between two tabs with a real master and game server, completion,
  turning off a failing handler.
- On macOS: an install into a temporary folder, new projects from it built, and the
  installed "GSE Studio" app opened its window and connected. Two native windows together
  also connected.

## Pending and not verified

- Nothing has been run on Windows.
- No gamepad, no second computer for collaboration or online play (the macOS firewall may
  ask for permission), no clicking inside the native windows.
- CI has not run for commits that are not pushed.
- There is no release tag, so no published window host: installing compiles it with Rust.
- Studio does not create invites across the internet, and online play is for LAN or nearby
  servers.

## History on Windows

Git for Windows refuses Node's `os.devNull` (`\\.\nul`) as a config file, so History did not
start. Studio now gives Git `/dev/null`, which it accepts on every system. Tests now end on
failure instead of waiting on open servers, and a CI job stops after 30 minutes.

## A general engine (no genre rules)

**Goal.** GSE and Studio serve any 2D game. The rules of one game (moves, damage, lives, a
jump and attack controller, winning) had been built into the engine and the editor.

**Removed.** `fighters/*.fighter.json` and the Characters screen; the five fixed moves and the
run/jump/dash controller; damage percent, lives, knockback and its preview; the win rule and the
fixed score line; fixed button names; `hurt`/`hit` boxes; level `blast` bounds; events
`onHit`, `onJump`, `onAttack`, `onStrike`, `onKnockout`, `onWin`; the Arena template.

**General replacements.**

| Instead of | Now |
|---|---|
| Built in movement | The game's script, with `axis`, `pressed`, `released`, `approach` |
| Fighter | `"player": true` on any object type |
| Fixed buttons | `input/main.input.json`: your actions and each player's keys (Input screen) |
| Hurt and hit boxes | Boxes with your own tags on frames; `onOverlap(other, mine, theirs)` |
| Score line | `hud(key, text, options)` |
| Hit stop, win | `freeze(seconds)`, `level.end()` |
| Fixed gravity | Level `gravity`, and `gravity` per object type or `self.gravity` |
| Mouse games | `pointer.x/y/down` and `onClick` |
| Player tints | `self.tint` |

Templates: Side view and Top view (`templates/studio/`). The brawler sample keeps its
behaviour in `code/objects/hero.gse`.

**Files.** `runtime/src/{formats,world,player,online}.ts`, `compile/src/index.ts`,
`studio/src/project.ts`, `studio/web/*` (new `input.ts`), `cli/src/commands/studioProjects.ts`,
`templates/studio/`, `samples/brawler`.

**Risks.** Projects made before this have fighter files and `hurt`/`hit` boxes that are now
ignored; no conversion is offered, as nothing had been released. A script cannot name its own
variables like the new built ins (`axis`, `hud`, `pointer`...). Object against object solid
collision, grids and tweening are still not provided.

**Tests.** 114 unit tests and the brawler's three; by hand, a Side view project in Studio:
Input screen, drawing a tagged box, Play. Not tried: Top view in a window, online play between
two machines after the change, `onClick` in a browser.

## Release mode

**Goal.** A shipped game has no development controls.

`runGame({ debug })`, by default on only when `hot` is given (development and Studio Play).
Without it: no pause, step, rewind or box keys, no rewind history, no link to Studio, and R
restarts only after `level.end()`. Mute and the builder (`maker`) stay. The key list is pure
code in `runtime/src/system.ts`.

**Risk.** A game that does not pass `hot` in development loses the debug keys; pass
`debug: true`. **Tests.** `runtime/test/system.test.ts`.

## Camera zoom

**Goal.** Pixel art is drawn at its own size unless a game asks otherwise.

`runGame({ camera: { maxZoom, padding } })`, `maxZoom` 1 by default (it was fixed at 1.4).
The camera stays on whole pixels. The brawler keeps 1.4. **Risk.** Existing games look more
zoomed out. **Tests.** A camera case in `runtime/test/runtime.test.ts`.

## Several levels

**Goal.** A game has more than one room, title screen included.

Scripts read `level.name` and call `level.go(name, spawn?)`. Spawns may be named (Studio:
Level screen, Spawns). The current level is part of the world state, so rewind and online
play cross levels. The change happens at the end of the step, and the new level's `onLoad`
and `onStart` run before it is first drawn.

| Kept | Cleared |
|---|---|
| Player objects with their values, `Global`, `Player`, `Type`, `Group` | Other objects, `Scene` values, timers, on-screen text, freeze |

- An unknown spawn name uses the player's usual spawn; an unknown level is reported.
- A room does not remember what happened in it: keep a `Global` value and check it in `onLoad`.
- Put a spawn away from the door that leads back, or the player goes straight back.
- All players are in one level. `WorldOptions` takes `levels` and `start`; `level` alone still works.

**Risk.** Every level's pictures and sounds load at the start. **Tests.** `world.test.ts`.

## Tiles that change during play

**Goal.** A script can raise a tide, open a door or break a wall.

`level.showLayer(name, shown)`, `level.setTile(layer, column, row, tile)` (0 empties) and
`level.tileAt(layer, column, row)`. A layer may start hidden (Studio: select the layer,
"starts hidden"). The changes are world state: rewind and online play carry them, and
leaving the level forgets them (keep a saved value and apply it in `onLoad`).

**Limits.** 5000 changed tiles per level; unknown layers, cells and tiles are reported. A
body inside a tile that appears is not pushed out; the script must move it. **Tests.**
`world.test.ts`.

## Saves

**Goal.** A game resumes where the player was.

`level.checkpoint(spawn?)` records this level and spawn. `level.save.slot`,
`level.save.use(slot)` and `level.save.erase(slot)` handle other slots (erasing the one in use
starts over). `@saved` values are written when they change, at most every 2 s, and on a
checkpoint, a level change and when the window is put away. Nothing is written online,
while rewound or while building.

```mermaid
flowchart LR
  script -->|level.checkpoint| world -->|"save" output| player --> progress.ts --> createSaves --> disk[(app storage)]
```

**Decisions.** `runtime/src/progress.ts` uses the existing `createSaves` (version 1) and reads
the old `gse:state` once. A save is checked on load: damaged ones start fresh; if the level or
spawn is gone the values are kept and the game starts at the beginning; a newer version is
never overwritten. At most 10 slots. Saves are plain files a player can edit, not protected.

**Risk.** Closing a window may not report "hidden" in every webview, so up to 2 s of values
can be lost; a checkpoint is written at once. **Tests.** `progress.test.ts`, `world.test.ts`.

## Screen items and pause

**Goal.** Menus and dialogue are ordinary scripts.

- `hud(key, text, options)` also takes `box`, `sheet` and `clip`, `width` (wraps), `order`,
  `player`. With options alone, `hud(key, { box })`, it draws a box. `hud(key)` removes it.
  Positions are view pixels; `color` colors the box, and text on a box item is white.
- `level.pause(on)` / `level.paused`: physics, timers, animation and `onTick` stop for every
  object whose type lacks `whilePaused` (Studio: "runs while paused"). Input still arrives.
  It takes hold on the next step, and is world state, so it replays. A paused player sends no
  `onUse`, so the key that closes a box does not open it again.
- `pointer.screenX`, `pointer.screenY`.

`button`, `pressed`, `released` and `axis` in an object no player controls read the first
player's input, so a menu object works on its own (before, they read nothing).

**Limits.** 100 items, 500 characters each.
**Tests.** `world.test.ts`, `text.test.ts`.

## Volume from scripts

`level.volume("music" | "effects", 0 to 1)` sets a volume, and without a value reads it, for
a settings menu. It is kept per device (`gse:volume`), outside save slots. 1 is the game's
own mix (music plays at 0.35 of full scale). **Limit.** Online it is not applied: the value
is in the shared world. **Tests.** `world.test.ts`.

## Draw order and blending

**Goal.** Water and foliage in front of a character, translucency and glows.

| Addition | Where | Meaning |
|---|---|---|
| layer kind `front` | level | drawn after objects, never collides |
| `alpha` 0 to 1 | layer, object type, `self.alpha` | translucency |
| `order` -100 to 100 | object type, `self.order` | higher draws later |
| `blend: "add"` | object type | brightens what is behind |
| `speedY`, `y` | level background | vertical parallax and placement |

All optional. A click takes the object drawn on top. Studio edits layer opacity, and the
type's opacity, order and glow; `speedY` and `y` are edited in the level file. **Risk.**
Large translucent layers cost frame time; not measured in a webview. **Tests.**
`world.test.ts`.

## A gamepad for each player

With two or more players in the input map, player n reads pad n, in the browser's order
(empty slots are skipped, so unplugging one moves the later ones up). With one player, and
online, any pad works. The default second player now has pad bindings. **Risk.** Not tried
with real pads. **Tests.** `runtime.test.ts`.

## Pixel drawings (sprite creator, step S1)

**Objective.** Art kept as text in the project, which games and Studio draw without a PNG.
It is the first step of [SPRITE_CREATOR_SPEC.md](SPRITE_CREATOR_SPEC.md). There is no screen
for drawing yet: the file is written by hand.

**Format.** `art/<name>.art.json`: `kind: "pixels"`, size up to 256, a palette of
`#rrggbb[aa]` colours, up to 16 layers and 256 frames, each cell a palette name in a comma
separated row. A sheet names the file in `images`. Frame `n` sits at
`((n % 16) * width, floor(n / 16) * height)`, so adding a frame moves nothing.
New sheet fields: `scale` (art pixels per game unit, 0.05 to 64) and `smooth`.

```
art/flag.art.json -> parseArt -> rasterise -> canvas <- sheets/flag.sheet.json (frames, clips)
```

**Files.** `runtime/src/pixels.ts` (new), `formats.ts`, `player.ts`, `studio/src/project.ts`,
`studio/web/{core,level,sprites,app}.ts`, the `art` folder in each game's `shared/files.ts`,
and a flag in `samples/rooms`.

**Decisions.** Limits are checked before rows are split. Unknown cell names are refused.
Studio now picks a parser by folder and ending, reports a sheet whose picture is missing,
and defaults a sheet's `anchor` and `clips` like games do (a hand written sheet without
them crashed the sprite screen).

**Risks.** A game made before this needs `art` added to the JSON pattern in
`shared/files.ts`; the game says so when a drawing does not load. `raster` drawings are
refused until step S4. `scale` other than 1 is unit tested for sizes only, not looked at.

**Tests.** `pixels.test.ts`, `studio.test.ts`. Checked in a browser: the flag animates in the
game and shows in Studio's level and sprite screens.

## Draw screen (sprite creator, step S2)

**Objective.** Draw and animate pixel art inside Studio. Sprites tab, `Draw`.

**What it does.** New sprite (name and size), pencil, eraser, line, rect (shift fills), fill,
pick (or alt click), select and move, `mirrorX`, `mirrorY`, brush size 1 to 16, palette with
`.hex`/`.gpl` import, layers (right click: rename, hide, move, delete), frames (add,
duplicate, drag to order, right click to take out of a clip), onion skin, previews, tile
3×3, `scale` and `smooth`. `Frames` is the screen there was before.

**Files.** `studio/web/art.ts` (rules, tested), `draw.ts` (screen), `selection.ts` (chosen
sheet, clip and frame, shared by both screens), `sprites.ts`, `model.ts` (painting is now
generic over the cell type), `main.ts` and `app.ts` (a screen can add top bar controls),
`style.css`.

**Decisions.** One stroke is one save and one undo step. Frames are only ever appended to a
drawing; removing one takes it out of the clip, so it stays in the file. The top bar hides
the words "New window" under 1500 px so Play stays on screen. A colour picker sits after
the swatches, which the mock-up did not have.

**Risks.** Adding a frame changes two files, so undoing it takes two steps. A drawing keeps
at most 256 frames and there is no way yet to delete one for good. Read only guests are
stopped by the service; the tools are not greyed out. Not tried with two people drawing.

**Tests.** `art.test.ts`. By hand in a browser: new sprite, pencil, rect, mirror, fill,
layer, duplicate frame, undo.

## Atlas screen (sprite creator, step S3)

**Objective.** Pack drawings and imported PNGs into pages a game loads. Sprites tab, `Atlas`.

**What it does.** New atlas, add inputs (`+` or drop PNG files), `padding`, `extrude`,
`maxSize`, Rebuild, page view with frame outlines, "Edit drawing" from a frame. The atlas is
a sheet with an `atlas` block (recipe and a hash of what it was built from), so levels and
objects use it like any sheet. Each new input gets a clip with its frames.

```
inputs -> pack() -> assets/atlases/<name>-<page>.png
                 -> rebuilt() keeps frame numbers by name (clips, boxes, tile numbers)
Problems: hash of options + inputs != atlas.hash -> "out of date"
```

**Files.** `studio/src/pack.ts` (pure, shared by the page and the service; the spec had it
under `web/`), `studio/web/atlas.ts`, `runtime/src/formats.ts` (`atlas`, frame `name`),
`studio/src/project.ts`, `core.ts` (a replaced picture is fetched again).

**Security.** A PNG's size is read from its header before decoding, up to 4096. Inputs and
`maxSize` are validated by `parseSheet`.

**Risks.** Pages over 8 MB are refused until the upload limit is raised with high resolution
art (S4). Removing an input drops it from clips at the next rebuild; a level that paints
with a removed tile shows nothing there, with no warning. A build is several saves, so undo
does not put an atlas back in one step; rebuild instead. Pictures changed outside Studio
may show the old version until reload.

**Tests.** `pack.test.ts`. By hand in a browser: new atlas, three inputs, rebuild. Not
tried: a game drawing from a built atlas, extrude, several pages on screen, dropping files.

## High resolution painting (sprite creator, step S4)

**Objective.** Paint art up to 4096 pixels. New sprite, "New high resolution drawing".

**What it does.** Soft `brush`, hard `pencil`, eraser, line, rect, fill, pick, size,
`opacity`, `softness`, mirror, layers, frames, onion skin, zoom. Each stroke saves the
layer as `art/<name>/<frame>-<layer>-<hash>.png` and points `art/<name>.art.json` at it, so
undo and history work as for any file. The drawing's sheet is an atlas, rebuilt 1.5 s after
painting stops, so games load packed pages and never the cels. `scale` starts at 4 and
`smooth` on.

**Files.** `runtime/src/pixels.ts` (`parseRaster`, `parseDrawing`), `studio/web/{paint,raster}.ts`,
`atlas.ts`, `core.ts`, `sprites.ts`, `studio/src/{project,server,collab}.ts`.

**Security.** Files in `art/<name>/` and `assets/atlases/` may be 32 MB (others stay 8 MB).
Such a PNG is refused unless its header gives at most 4096 by 4096. A cel path must be in
the drawing's own folder. The guest channel's read limit was already larger than this, so
what an unauthenticated request can make the host read did not grow (a known gap).

**Decisions.** A new file per stroke instead of saving after a pause, so one stroke is one
undo step. Uploads no longer re-read every project file, which clashed with pending saves.

**Risks.** Old cel files are never deleted, so a painted project grows with every stroke.
Painting at 2048 px and above was not tried; encoding time and history size are unmeasured.
No selection tool here. Two people painting the same cel clash.

**Tests.** `pixels.test.ts`, `studio.test.ts`. By hand in a browser at 512 px: new drawing,
quick strokes, duplicate frame, eraser, undo. Not tried: softness by eye at large sizes,
fill, layers, a guest, a game drawing the result.

## Convert and export (sprite creator, end of S5 and S6)

**Objective.** Edit a PNG that came from outside, and take pictures out of the project.

**What it does.**
- Atlas screen: select a frame that came from a PNG, `Convert PNG to drawing`. Up to 256
  pixels and 256 colours gives a pixel drawing; anything else a high resolution one. The PNG
  stays, and the atlas keeps using it until you change its inputs.
- `Export…` (all three sprite screens): one frame at 1x to 8x, a clip as a strip with JSON,
  or the whole sheet's pages with JSON, into `exports/<sheet>/`.

**Files.** `studio/web/export.ts`, `art.ts` (`fromPixels`), `sprites.ts`, `atlas.ts`,
`studio/src/{project,server}.ts`.

**Security.** The export route takes a sheet name and a plain `.png` or `.json` file name;
the host builds the path, refuses links that leave the project and limits it to 32 MB.
Guests have no export route. Games and history do not read `exports/`.

**Risks.** Exports overwrite files of the same name. Strips over 16384 pixels are refused.
Add `exports/` to the project's `.gitignore` if you use Git yourself.

**Tests.** `studio.test.ts` (export path), `art.test.ts` (two people's edits merge or clash,
PNG conversion). By hand in a browser: whole sheet, strip, 2x frame, converting a PNG.
Not tried: a guest session end to end.

## Painting: selection and unused cels

`V` drags a box on the layer; drag inside it to move those pixels, `⌫` clears them.
Opening a project deletes cel files under `art/<name>/` that the drawing no longer uses
(`project.prune`), when no undo can still want them; Git history keeps them. A drawing that
is missing or unreadable loses nothing. Tested in `studio.test.ts` and by hand.

## Review fixes before shipping (sprites and music)

**Objective.** Close what an independent review of the sprite and music work found.

| Problem | Fix | File |
|---|---|---|
| A stroke could be saved over another frame, layer or sprite | a stroke belongs to what was loaded; no painting until it is; no switching mid-drag | `web/paint.ts`, `web/draw.ts` |
| Coming back to a frame before its save ended lost strokes | loading waits for pending saves | `web/paint.ts` |
| Atlas rebuilds filled undo and cleared redo | `project.derive`: not an undo step, applied to remembered versions too; stale atlases rebuild | `web/core.ts`, `web/atlas.ts` |
| Unused cels were deleted for good | moved to `.gse/trash`; writing a drawing that names one brings it back | `src/project.ts` |
| A guest push with a large cel was refused | the size limit depends on the path | `src/history.ts` |
| `fx/` files were listed twice | folders are walked once | `src/project.ts` |
| Switching songs while paused went silent | the music clock stands still while paused | `runtime/src/music.ts` |
| Songs did not play online | the server loads them | `runtime/src/online.ts` |
| A small song could ask for millions of notes | 20,000 per section, 100,000 per song, 32 at one instant | `runtime/src/song.ts`, `music.ts` |
| An id such as `constructor` broke playback | refused | `runtime/src/song.ts` |
| `.m4a` samples were accepted and never loaded | refused | `runtime/src/song.ts`, `web/compose.ts` |

**Tests.** New unit tests for the trash, the note limits, the ids and the pause. In a browser:
two strokes around a quick frame switch, then one undo. Not exercised: the guest push of a
large cel and songs in a real online room.

## Second pass: security and performance

**Objective.** Small fixes from an independent review; no redesign.

| Problem | Fix | File |
|---|---|---|
| A new version number left `@gse/*` pins behind, so the release would fail and npm would look for them publicly | every sibling pin follows the version | `scripts/set-version.mjs` |
| A guest could fill the host's memory with oversized files | size checked before anything is held or remembered | `src/collab.ts` |
| Six slow requests without a key locked every guest out | only bodies over 64 KB count toward the limit; 120 s request timeout | `src/collab.ts` |
| A failed read became the file's content in the editor | the previous content stays | `web/core.ts` |
| Every save fetched the whole project again | only changed files; everything after a lost connection | `web/core.ts`, `web/main.ts` |
| An animated tint kept a canvas per colour | at most 64 kept | `runtime/src/player.ts` |
| Online rooms copied the world twice per tick | once | `runtime/src/online.ts` |
| Atlas inputs were hashed on every overview | once per file version | `src/project.ts` |
| The Input screen could not open in its own window | screen list corrected | `src/server.ts` |
| A scripted key event on the window raised an error | target checked | `web/main.ts` |

**Risks and pending.** The six-slot limit still applies to large uploads, so a hostile
machine on the same network can delay a guest's large save, though no longer their other
requests. `cargo audit` is not installed, so Rust dependencies were not checked against
advisories; `npm audit` reports none.

**Tests.** A unit test for the guest size limit. By running: the version bump on a copy, and
an outside edit in a browser fetching only the changed file. Not timed: the performance
changes. Not tried: a slow-request attack against the new limit.

## Camera from scripts

**Goal.** Let a game's scripts decide what the view shows, without giving up the automatic
camera when they say nothing.

| Script | Effect |
|---|---|
| `level.camera.follow(object)` | follows that object instead of the players; `follow(null)` goes back to the players, from a fixed point too |
| `level.camera.lookAt(x, y)` | looks at a point and stays there |
| `level.camera.zoom(value)` | fixed zoom from 0.1 to 16; `zoom()` goes back to automatic |
| `level.camera.area(x, y, width, height)` | keeps the view inside a part of the level, e.g. a room; `area()` frees it |
| `level.camera.reset()` | all of the above undone |

`shake(amount)` works as before. A new level resets the camera.

```
script -> world.state.camera -> player.frame() -> camera.frame(points, ..., {zoom, area})
```

**Decisions.** The request lives in the world's state, so rewind, restart and online rooms
follow it with no extra messages. The view moves at the camera's usual smoothing; the area
holds the target and not the camera, so entering a room is a glide. If the followed object
is destroyed the view returns to the players. Level bounds still apply.

**Files.** `runtime/src/world.ts`, `runtime/src/camera.ts`, `runtime/src/player.ts`,
`studio/web/complete.ts` (editor hints).

**Risks and pending.** One camera per screen: in an online room every player sees what the
scripts ask. Smoothing and deadzone are still not adjustable from scripts.

**Tests.** `runtime/test/world.test.ts` (the calls, bad values, level change) and
`runtime/test/runtime.test.ts` (held zoom and area).
