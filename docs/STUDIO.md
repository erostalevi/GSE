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
| `packages/studio/src/{collab,merge}.ts` | Invites, encrypted channel, held script changes, three way merge |
| `packages/runtime/src/maker.ts` | Player built levels |
| `packages/runtime/src/online.ts` | A Studio project's rules as a `@gse/net` game |
| `samples/brawler/{shared,server}` | The brawler's files, online rules and game server |

## Screens

| Screen | What it does |
|---|---|
| Start (720x480) | Recent projects, open a folder, create from Starter or Arena |
| Level | Layers, brush/rectangle/fill/eraser/picker, objects, inspector, spawns, bounds, context menu with Play from here |
| Events | What an object receives and sends; link shared functions with parameters |
| Code | Folder tree with search (name or text), tabs, up to three side by side, tunables, handlers, problems, rename with references updated |
| Play | The game in a frame: pause, step, 10 s rewind, boxes, tunable sliders, watched values |
| Sprites | Image and XML atlas import, grid slicing, clips, frame order, anchor, hurt and hit boxes, onion skin |
| Characters | Movement values, animations, actions with timing, combat values, sound, effect, on hit handler, knockback preview at 0, 60 and 120% |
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

Built in events are named `onLoad`, `onTouch`, `onHit` and so on (table in EDITOR_SPEC.md
section 8). All are sent by the engine, including level scripts.

A sheet clip may name an event per frame position (Sprites screen). It goes only to the
object showing that frame: its `@on("name")` functions and linked handlers. An action may
link shared handlers that run on whatever it hits (`moves.<name>.onHit`).

In Play, an error from a shared handler has "Turn this handler off", which removes its
links from levels, objects and actions; undo restores them. The code editor completes
`self.`, `level.`, the script functions, decorators and event names.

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
- Trust is per folder and is not asked again when the folder's content changes.
- The token is in the window process's environment, readable by processes of the same user.
- No audit log of changes made through Studio, by the host or a guest.
- An invite code is a bearer secret: whoever has it can join until it expires or is
  revoked. Send it privately. There is no request rate limit on the collaboration listener.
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

## Tests

- `npm test`: 95 pass (compiler, world, formats, player levels, online rules, Studio service,
  collaboration, merging and editor logic, project templates, existing suites).
- `cargo test` in `host/`: 15 pass.
- `samples/brawler`: 3 tests, type check and build pass.
- By hand in a browser: painting and undo, events and handler linking, typing through
  autosave, outside edits, rename, tunable saving, play, pause, play from here, image
  import, start window, host and guest on one machine, in-game building, an online match
  between two tabs with a real master and game server, completion, knockback preview,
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
