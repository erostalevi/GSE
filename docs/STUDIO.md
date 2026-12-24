# GSE Studio: what is built

Spec: [EDITOR_SPEC.md](EDITOR_SPEC.md). This records the implementation so far.

## Goal

A standalone visual editor (`gse studio`) over ordinary project files: `.gse` scripts, the
game file formats, a simulation that can be paused and rewound, and a local service that the
editor page talks to.

## Flow

```mermaid
flowchart LR
  files[levels, objects, fighters, sheets, fx JSON] --> player[runtime: runGame]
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
| `samples/brawler` | Two-player fighter made of Studio files, with Stomper art and its license |
| `scripts/set-version.mjs` | Covers `compile` |
| `packages/studio/web` | The editor page (plain TypeScript, CodeMirror, canvas), built into `ui/` |
| `packages/cli/src/commands/studio*.ts` | Start window, project templates, recent and trusted folders, windows |
| `host/src/main.rs` | `--url-env`: the address and its token are passed in the environment |
| `install.mjs` | "GSE Studio" in `~/Applications` (macOS) or the Start menu (Windows) |

## Screens

| Screen | What it does |
|---|---|
| Start (720x480) | Recent projects, open a folder, create from Starter or Arena |
| Level | Layers, brush/rectangle/fill/eraser/picker, objects, inspector, spawns, bounds, context menu with Play from here |
| Events | What an object receives and sends; link shared functions with parameters |
| Code | Folder tree with search (name or text), tabs, up to three side by side, tunables, handlers, problems, rename with references updated |
| Play | The game in a frame: pause, step, 10 s rewind, boxes, tunable sliders, watched values |
| Sprites | Image and XML atlas import, grid slicing, clips, frame order, anchor, hurt and hit boxes, onion skin |
| Characters | Movement values, animations, actions with timing, combat values, sound and effect |
| Sounds | Import, audition, name, volume and variation, particle presets |

## Several windows

"New window" (or Command/Ctrl-click a tab or file) opens another window on the same
project. All windows are pages of one local service, which tells each of them when files
change, so edits made in one (or in another editor) appear in the others.

- Undo and redo are per window, and skip a step if the file has changed since.
- The code editor never overwrites a file changed elsewhere without asking.
- Live tuning from a slider only reaches the game in the same window; "Write to source"
  reaches every window through hot reload.
- Two windows changing the same JSON file within a fraction of a second: the last wins.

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

Built in events are named `onLoad`, `onTouch`, `onHit` and so on (table in EDITOR_SPEC.md
section 8). All are sent by the engine, including level scripts. Not yet: animation frame
events, and moves' own `onHit`.

## Security (OWASP)

Covered by tests in `packages/studio/test`: loopback only; random token passed in the URL
fragment and exchanged for an HttpOnly, SameSite=Strict cookie; Host and Origin checks;
only game data, scripts and assets are writable; links out of the project are refused;
project code is installed and run only after it is trusted; 8 MB limit; JSON is parsed by
the same checks the game uses.

Known gaps:

- Once trusted, a project's code runs with the user's full permissions. There is no sandbox.
- Trust is per folder and is not asked again when the folder's content changes.
- The token is in the window process's environment, readable by processes of the same user.
- No audit log of changes made through Studio.

## Tests

- `npm test`: 77 pass (compiler, world, formats, Studio service and editor logic, project
  templates, existing suites).
- `cargo test` in `host/`: 15 pass.
- `samples/brawler`: 3 tests, type check and build pass.
- By hand in a browser: painting and undo, events and handler linking, typing through
  autosave, outside edits, rename, tunable saving, play, pause, play from here, image
  import, start window. On macOS, two native windows were opened and both connected.
- Not run: any of it on Windows, the installer's app entry, a gamepad, clicking inside the
  native windows, CI for these commits.

## Pending

Live collaboration, in-game level building, online brawler, animation frame events, moves'
own `onHit`, knockback preview, turning off a failing handler from the editor.
