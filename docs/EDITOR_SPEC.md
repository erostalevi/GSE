# GSE Studio: visual game editor (spec v0.2, draft)

## 1. Goal

Anyone who finds GSE on GitHub runs one install command and starts creating: worlds,
characters and behaviour, without having to think about how code is organised.
First proof: a small smash style fighter made with the two downloaded asset packs.

## 2. Decisions

| Topic | Decision |
|---|---|
| Editor | **Own standalone app**, not a VS Code extension. A VS Code wrapper may come later |
| Install | The install script always installs the whole toolkit, editor included |
| Depth | Visual world, coded rules. No visual scripting |
| v1 tools | Level, sprite and hitbox editors, sound and effects board, play, live tuning, frame stepping and replay, live collaboration |
| In-game building | Games can opt in to let players make levels |
| First game | Smash style fighter, art improvised from the packs |
| Level files | Own JSON, extending the runtime's tilemap format |

Not in v1: visual scripting, drawing art, parsing `.ase` binaries, Tiled import, rollback
netcode, a hosted asset or game store.

Why standalone: non coders do not need to learn VS Code, collaboration works the same for
everyone, and GSE already ships a native window to run it in.

## 3. The assets we have

| | Kenney New Platformer Pack | ansimuz Stomper |
|---|---|---|
| License | CC0 | Free to use, modify and redistribute; credit appreciated |
| Style | Smooth vector look, 64 px tiles | Pixel art, 16 px tiles, 32x21 player |
| Sheets | PNG + XML atlas | Loose PNG frames, `.ase` sources |
| Sounds | 10 `.ogg` | 8 `.wav`, music as ogg, mp3, wav |
| Character moves | idle, walk, jump, duck, climb, hit, front | run, jump, fall, duck, roll, wall |

Neither has attack frames: moves reuse roll, duck and hit poses with effect sprites. The
fighter uses Stomper (pixel art); Kenney is the second import test. Only the files a game
uses are copied into it, with the pack's license. The zips stay out of git.

## 4. Install and run

`install.sh` / `install.ps1` install the CLI, window, libraries **and Studio**, and add a
"GSE Studio" entry to Applications or the Start menu. `gse studio [folder]` opens it too.
`gse update` updates everything together. An install that cannot provide Studio fails.

For this to work for strangers, releases must be published: today the installer compiles
the window with Rust when there is no release.

## 5. Architecture

```mermaid
flowchart TB
  ui[Studio window: canvas editors and code editor]
  server[Studio service on this machine: files, undo, compile, play, collaboration]
  core[editor-core: formats, validation, edit commands]
  runtime[runtime: loaders, rendering, combat]
  ui <-- local websocket with a session token --> server
  server --> core
  ui --> core
  ui --> runtime
  server --> files[(Game folder)]
  server --> game[Running game]
  guest[Collaborator's Studio] <-- invite, encrypted --> server
```

| Piece | Responsibility |
|---|---|
| `packages/editor-core` | Schemas, parsing, every edit as a pure command. No DOM. Unit tested |
| `packages/studio` | The app: web UI in a GSE window plus the local service |
| `packages/compile` | Turns object code into runnable rules (section 8), for Vite and for Node |
| `packages/runtime` | Draws and simulates. The editor uses the same code as the game |
| `samples/brawler` | The proof game. It never imports editor code |

The code editor is embedded (CodeMirror), with completion and errors in plain language.
"Open in my editor" is always there; files are ordinary files.

## 6. Files

JSON, `"format": 1`, stable key order, paths relative to the game. Tile layers are stored
**one row per line**, so two people's changes merge in git. Loaders treat files as
untrusted: sizes, counts and paths are checked.

| File | Holds |
|---|---|
| `*.sheet.json` | images (grid, XML atlas or loose frames), clips, timing, frame events, anchor, hit and hurt boxes |
| `*.level.json` | layers, placed objects, properties, spawn points, camera and blast bounds, backgrounds, event links |
| `*.object.json` | object type: sheet, size, properties, code file, whether players may place it |
| `*.fighter.json` | movement values and moves |
| `*.fx.json` | named sounds and particle presets |

A move, timed in game ticks so art can change without changing balance:

```json
{ "clip": "jab", "startup": 4, "active": 3, "recovery": 9,
  "damage": 4, "knockback": { "base": 120, "growth": 2.2, "angle": 40 },
  "hitstop": 4, "sound": "hit", "effect": "spark" }
```

## 7. The editors

- **Assets:** import a PNG, folder of frames or XML atlas; sounds; search.
- **Sprites and hitboxes:** slice or order frames, make clips, timing, preview, onion skin,
  anchor, draw and copy hurt and hit boxes per frame.
- **Levels:** layers, brush, rectangle, fill, eraser, picker, objects, properties, spawns,
  bounds, problems list. Left click an object: Properties, Events, Object code, Duplicate,
  Delete. Right click anywhere: **Play from here**.
- **Fighters:** movement and moves, a startup, active and recovery timeline, knockback
  preview at 0%, 60% and 120%.
- **Sounds and effects:** audition, volume and variation, particle presets.

## 8. Code

### 8.0 GSE script

Game code is **GSE script** (`*.gse`): TypeScript, plus decorators on top-level variables,
constants and functions. Plain JavaScript is valid too.

No fork of TypeScript is needed. Its parser already reads a decorator in that position and
only rejects it at a later check (tried with 6.0.3 on variables and functions: no syntax errors). `packages/compile`
reads the decorators, blanks them out keeping every line and column, and applies what they
mean. Completion and type errors then come from the ordinary TypeScript language service,
pointing at the right places.

The cost: other editors and `tsc` do not understand `.gse` until they have a plugin.

### 8.1 No scope to think about

An object's file is plain functions named after events, and plain variables. **Every
object automatically has its own copy of the variables.**

```ts
// code/objects/crate.gse
let hits = 0; // each crate counts its own

@shared("Scene")
let broken = 0; // one count for the whole level

function onHit(attack) {
  hits++;
  shake(self);
  if (hits >= 3) {
    broken++;
    destroy(self);
  }
}
```

There is no `this`, `ctx` or export to learn: `self`, `level`, `emit`, `random`, `time`,
`destroy` and `after` are simply available, with completion.

| Declaration | One value per | Lasts |
|---|---|---|
| `let` or `@shared("Object")` | object (default) | while the object exists |
| `@shared("Type")` | object type, e.g. all crates | the level |
| `@shared("Group", "doors")` | named group of objects | the level |
| `@shared("Player")` | player | the match |
| `@shared("Scene")` | level | the level |
| `@shared("Global")` | game | until the game closes, across levels |
| `const` | the same fixed value everywhere | |

`@saved` can be added to `Player` or `Global` to keep a value between launches (kept on
that player's machine). Files that use the same name and scope see the same value; a
conflicting type or starting value is listed as a problem.

`after(2, explode)` calls later, and works with pause, replay and online.

`packages/compile` rewrites each variable into saved game state before the game runs, so
pause, rewind, replay, hot reload and online play work without the author doing anything.
State holds numbers, text, true or false, lists and simple records, not functions; renaming
a variable resets it; code does not touch the screen or network directly (sounds and
effects go through `emit`). Studio labels each variable with its scope.

### 8.2 Events panel

Lists what an object reacts to: the built in events below, plus custom ones. Each event can run reusable functions from `code/shared/`,
with parameters as form fields and object references picked by clicking the target.
"New handler" writes a typed stub; "Go to code" jumps to it. Levels (`onStart`, `onWin`),
animation frames and moves use the same panel.

**What each object sends and receives.** The panel is built from the object's own code, so
it shows that object's events rather than a fixed list.

- **Receives:** a function named after a built in event, or `@on("unlock", "Unlock")` for
  a custom one. Built in events are offered when the object can get them: `onTouch`, `onLeft`
  and `onHit` need a body or a fighter.
- **Sends:** declared as `@event("Door opened") const opened = signal();` and sent with
  `opened.emit(data)`. A misspelled name is listed as a problem. A plain `emit("creak")`
  also shows up, by its name.
- A handler linked to a sent event on one object runs only when **that** object sends it.
  `@on("opened")` in code hears it from any object.

**Built in events** (the value each function gets is in brackets):

| Event | When | Offered to |
|---|---|---|
| `onLoad` | the object appears | all |
| `onStart` | the level begins, after every `onLoad` | all |
| `onTick` | every step, 60 a second | all |
| `onDestroy` | it is removed | all |
| `onWin(player)` | someone wins, or a script calls `level.win(player)` | all |
| `onTouch(other)`, `onLeft(other)` | another object starts or stops overlapping | objects with a body |
| `onUse(player)` | a player presses use (E, right Shift, pad Y) on it | objects with a body |
| `onHit(info)` | it is struck or damaged | objects with a body |
| `onLand`, `onBump(side)` | it lands, or runs into a wall | moving objects |
| `onJump`, `onAttack(move)`, `onStrike(target)`, `onKnockout(stocks)` | a fighter jumps, attacks, lands a hit, loses a stock | fighters |
| `onAnimationEnd(clip)` | a clip that plays once finishes | objects with a sheet |
| `onOutOfBounds` | it leaves the level | non fighters with a body |

The level's own script gets `onLoad`, `onStart`, `onTick`, `onWin` and custom events.

### 8.3 Object code

"Add object code" writes the file with a stub for every event, links it and opens it. The
link is to the **file**: deleting a function detaches it, adding it back attaches it, and
the object is never edited. A misspelled event name is listed as a problem. It applies to
this object, or to every object of the type. All that apply run: type, object, then panel
handlers.

Level files hold only names and values, never code.

### 8.4 Tunable values

```ts
@tunable("Jump height", 100, 600)
const JUMP = 320;

const Style = { walk: "walk", fly: "fly" } as const;

@tunable("Movement", Style)
let movement = Style.walk;
```

`@tunable("Label", min?, max?, default?)`, or `@tunable("Label", Choices, default?)`.
Numbers get a slider, true or false a switch, choices a menu (an object or a union type;
`enum` also works, since the file is compiled). The declared value is the current one;
`default` is what "Reset" returns to. Dragging changes the running game at once; **Save**
writes the new value into the line of code. A tunable may also be `@shared`. A wrong
decorator is listed as a problem. Online, the server picks up saved values when it
restarts.

### 8.5 Other decorators

```ts
@every(0.5)
function spark() { emit("spark", self); }

@cooldown(2) @on("button:jump")
function jump() { self.vy = -320; }

@watch("HP")
let hp = 100;

@local
let glow = 0;
```

| Decorator | On | Does |
|---|---|---|
| `@every(seconds)` | function | runs on that interval, for each object that has the file |
| `@cooldown(seconds)` | function | calls are ignored until the time has passed |
| `@on("button:name")`, `@on("event")` | function | runs on an input action or a custom event |
| `@watch("Label")` | variable | shown live in the debug view and in replay |
| `@synced` | variable | shared with every player through the server. The default, written for clarity |
| `@local` | variable | only on this screen, for effects. Not sent, saved or replayed, and rules that read it are reported |

Timers count game ticks, so they pause, rewind and replay with everything else. For
`@on("button:...")` the object must belong to a player.



Play runs the game inside Studio or in a GSE window, reloading on save and keeping state.
**Play from here** starts with the character at the clicked point.

Pause, step one tick, and scrub back through the last 10 seconds, with boxes, states and
variables shown. It records inputs and periodic state snapshots, so replay is exact as long
as rules use `random` and `time`. Edited code can be replayed against the same inputs.

## 10. Live collaboration

"Invite" gives a link; others join from their Studio and see each other's cursors. Levels,
sprites and code are shared documents that merge concurrent edits (Yjs). The host's disk is
the only copy that is saved.

**Guests who can edit code can run code on the host's computer**, because Play executes it.
So: guests start with levels and art only; code editing is granted per person; the host
approves before running changed code from a guest; `package.json`, build configuration and
server files are never writable by guests; invites expire and can be revoked.

Same network works directly. Over the internet it needs a small relay, hosted like the
master server.

## 11. In-game building

For games that opt in: a `maker` module gives players a palette of the objects marked
placeable, paint and place tools, undo, test, save and share. Player levels are data only,
with size and count limits: they cannot add or change code.

## 12. Runtime additions

Loaders for sheets and levels; event dispatch in a fixed order; `combat` (hitbox against
hurtbox, one hit per move per target, percent, knockback, hitstun, hitstop, blast zones,
stocks); snapshots and input recording; local players (two on a keyboard, or gamepads);
`maker`. Knockback: `speed = (base + growth * percent) / weight`.

## 13. The proof game

Two to four fighters on an arena with platforms; jab, side, up, down and air attacks,
double jump, dash, recovery; percent damage, knockback, three stocks. Local first, then
online on the existing server. Without rollback, online hits will feel latency.

## 14. Security

- The Studio service listens on this machine only, needs a random token per session, and
  checks the request origin. It confines all paths to the game folder.
- Opening someone else's project asks for trust before Play; editing needs none.
- Imported XML and JSON are size limited; XML entities are not expanded.
- No telemetry. Network use: local service, collaboration when started, updates.

## 15. Testing

Unit tests for `editor-core`, `compile` (the riskiest part), `combat`, replay determinism
and collaboration permissions; the editors driven in a browser; installer checked on macOS
and Windows in CI; a person for how it feels.

## 16. Milestones

| # | Deliverable | Done when |
|---|---|---|
| 0 | Spikes | GSE window runs Studio with audio and gamepad; the compiler handles the examples, with correct error positions |
| 1 | Formats and loaders | both packs load in a game |
| 2 | Studio shell and installer | the install command yields a Studio that opens a project |
| 3 | Sprite and hitbox editor | boxes show in the game's debug view |
| 4 | Level editor, events, object code | an arena with working objects |
| 5 | Combat and brawler | two local players can knock each other out |
| 6 | Play, play from here, tunables | change jump height while playing and save it |
| 7 | Stepping and replay | scrub back over a hit |
| 8 | Sounds and effects board | hit effects changed without code |
| 9 | Collaboration | two Studios edit one level; guest limits hold |
| 10 | In-game building | the brawler lets players make an arena |
| 11 | Online brawler and first release | a stranger can install and play |

## 17. Risks

- This is a large build; milestones 0 to 6 are usable on their own.
- GSE script is its own dialect: unclear compile errors would hurt beginners, and outside
  tools need a plugin to read it.
- No attack art, so the fighter will look improvised.
- Updates are unsigned (see [REVIEW.md](REVIEW.md)); settle this before the first release.
- WebKit's ogg support depends on the macOS version; convert on import if needed.

## 18. Open questions (defaults used unless changed)

| Question | Default |
|---|---|
| Should the installer also install Node and git when missing? | Yes, private copies under `~/.gse`, checksum verified |
| Editor UI | plain TypeScript, canvas and CodeMirror; no UI framework |
| Relay for internet collaboration | after the same-network version works |
| Players in the first fighter | up to 4, two on one keyboard |
