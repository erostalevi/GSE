# Review and feature round (2026-12-24)

## Objective

Go over the whole project: fix what is wrong, make it faster, and add what small games
need (sprites, sound, effects, levels, saves, camera, mic, files, better multiplayer).
This is the list to check.

## Fixed

### Security and crashes

| # | Problem | Fix |
|---|---|---|
| 1 | Any client could crash a full game server with one oversized message | error listener attached first |
| 2 | One machine could fill all rooms and connections | per address limits |
| 3 | A shipped Windows game would load a `Resources/game.pak` next to its folder | bundle lookup only inside a macOS `.app` |
| 4 | Sending inputs faster than the tick rate made a player move about 1.45x faster | one input per tick on average |
| 5 | With one shared master key, any server could take over another's entry | optional key per server (`GSE_MASTER_KEYS`) |
| 6 | Master accepted guesses without limit, and IPv6 addresses escaped the limit | limit before key check, IPv6 counted by /64, capped table |
| 7 | A registration key could be sent over plain http | non-private master must be https |
| 8 | A bad master list could make clients open thousands of sockets | 32 servers, 4 addresses, 6 probes at once |
| 9 | Errors in game code (`join`, `leave`) could stop the server or leave ghost rooms | guarded and rolled back |

### Reliability

- Vanished connections are detected on both sides (ping/pong).
- Leaving while reconnecting no longer leaves a ghost player.
- Double clicking "create room" no longer orphans a room.
- Normal lag bursts no longer add up to a disconnect.
- Moving to a faster address no longer reconnects twice.
- Closing a server no longer leaves timers running.
- Damaged save data is kept as `storage.damaged` instead of being overwritten.
- Two copies of a game no longer share one temporary save file.
- A 6 MB value full of quotes now saves (the call used to hang).
- `gse update` no longer downgrades a project, and uses the new release's installer.
- Closing the terminal now stops the `gse dev` servers.
- Reinstalling a version in use fails cleanly instead of half deleting it.
- Windows installer: keeps `%VARIABLES%` in PATH, handles non-ASCII user names, stops on a failed download.
- Installer downloads every published window host, so bundling for the other system works.
- Releases run only from `main`, after tests, with an atomic push.
- Master listens on localhost by default (the container still listens on all interfaces).

### Speed

Micro-benchmark of the server's per tick work, 8 players and 200 moving objects, on an Apple Silicon Mac:
**2.20 ms before, 0.33 ms after** (copy and compare once per room, faster encoder).
Games with a `view` function (hidden information) still do this once per player.

## Added

**Runtime:** `createAudio`, sprite atlases and `createAnimator`, `createCamera`,
`createEffects`, tilemap and collision, `createSaves`, `openCamera`, `openMicrophone`,
`exportFile`/`importFile`.

**Multiplayer:** `emit`/`onEvent`, player names, `quickMatch`, live `ping`.

**Window and CLI:** `files` capability with system dialogs; game errors in the `gse dev`
terminal; Cmd/Ctrl+R reload; server restart on rule changes; player windows side by side.

**Samples:** new [maker](../samples/maker/) level editor; platformer now has sprites,
animation, particles, shake, music, positional sound, names and quick match.

**Assets:** original sprites, tiles, 10 sounds and a music loop from
`scripts/make-assets.mjs`. The sprite data is in Aseprite's export format.

**CI:** GitHub actions moved off the deprecated Node 20 versions.

## Decisions

- **No downloaded assets.** kenney.nl and opengameart.org refused automated access.
  Candidates to download by hand (check the license on the page):
  [New Platformer Pack](https://opengameart.org/content/new-platformer-pack),
  [Stomper assets](https://opengameart.org/content/stomper-platform-assets).
- **File dialogs take the path from the player only.** The game can suggest a name, never
  a folder; 10 MB limit; text files.
- **Events are effects only.** A player's own are played from prediction; others come from
  the server. Game state never depends on them.
- **Protocol 2.** Old clients and servers do not mix; redeploy servers together with games.
  The platformer's rules are version 2.

```mermaid
flowchart LR
  input[Input] --> predict[applyInput: predict]
  input --> server[Server: one input per tick]
  predict -- emit --> fx[Sound and particles]
  server -- state delta --> client[Client state]
  server -- event --> fx
```

## Files

- `packages/runtime/src/`: `audio`, `sprites`, `camera`, `fx`, `tilemap`, `save`, `media`, `files` (new), `native`, `index`
- `packages/net/src/`: `server`, `client`, `codec`, `master`, `masterMain`, `protocol`, `game`
- `host/src/`: `app`, `bridge`, `bridge.js`, `config`, `pak`, `storage`; `Cargo.toml` adds `rfd`, `pollster`
- `packages/cli/src/`: `commands/dev`, `main`, `core/hostConfig`, `adapters/install`; `packages/schema` adds `files`
- `install.mjs`, `install.ps1`, `.github/workflows/`, `deploy/master/Dockerfile`
- `samples/maker` (new), `samples/platformer`, `scripts/make-assets.mjs`

## Tests run (macOS, Apple Silicon)

| Check | Result |
|---|---|
| `npm test` (includes new engine and hardening tests), `cargo test` | pass |
| Sample tests, typecheck, build (4 games) | pass |
| New multiplayer project from the template: test, typecheck, build, `gse dev --players 2` | pass |
| Server restart on a `shared/` change; `SIGHUP` leaves no processes | pass |
| Maker in the built-in browser: animation clips, paint, undo, save across reload | pass |
| Maker camera and mic with **simulated** devices | pass |
| Maker as a native app: sounds decode, audio runs, 60 fps, 6 MB value saved | pass |
| Platformer match against a scripted bot: sprites, names, events, kills | pass |
| Real camera and microphone in the native maker, by a person | pass |

## Not verified

- **The file dialogs.** Press Export and Import in the native window.
- **How it sounds and feels.** Nothing here was listened to or played by a person.
- **Windows**, beyond CI; and CI has not run on these changes yet.
- Real network latency and packet loss.

## Found, not fixed

1. **Updates are not signed.** `gse dev`, `bundle` and `sync` now ask before installing a
   newer patch release (and never install without a terminal), but nothing verifies who
   published it. Add signed releases before the first public one.
2. No lag compensation, and rooms live in memory (a server restart ends matches).
3. `gse dev` can show a console error twice (Vite also forwards it).
4. `scripts/set-version.mjs` rewrites `package.json` files in a different layout.
5. Smash style games still need hitbox and knockback helpers, and local players on one
   keyboard work but have no helper.
6. No release is published, so installing still needs Rust.
