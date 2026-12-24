# GSE Studio: what is built

Spec: [EDITOR_SPEC.md](EDITOR_SPEC.md). This records the implementation so far.

## Goal

The base under the editor: `.gse` scripts, the game file formats, a simulation that can be
paused and rewound, a sample fighter game, and the local service the editor page will use.
**The editor's screens are not built yet**; they are being designed first.

## Flow

```mermaid
flowchart LR
  files[levels, objects, fighters, sheets, fx JSON] --> player[runtime: runGame]
  scripts[code/*.gse] --> compile[compile + Vite plugin] --> player
  player --> world[runtime: world, fixed steps]
  ui[Studio page, not built] <-->|token, cookie| service[studio service] <--> files
  service <--> scripts
  service -->|after trust| vite[game dev server] --> player
  cli[gse studio] --> service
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
- The token is visible in the window process's arguments to other processes of this user.
- No audit log of changes made through Studio.

## Tests

- `npm test`: 73 pass (compiler, world, formats, Studio service, existing suites).
- `cargo test` in `host/`: 15 pass.
- `samples/brawler`: 3 tests, type check and build pass; played in a browser (spring block,
  pause, hit boxes, watched value). Hits and knockouts are covered by tests only.
- Not run: the brawler in the native window or on Windows, a gamepad, CI for these commits.

## Pending

Editor screens (level, sprite and hitbox, events, code, play, sound board); creating and
opening projects from Studio; installer app entry; collaboration; in-game level building;
online brawler. `gse studio` serves no page until the screens exist.
