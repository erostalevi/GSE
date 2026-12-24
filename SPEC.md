# GSE (GenericScriptEngine): spec v0.4

*This is the design. What was built, tested and changed is in [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md).*

CLI and framework for small 2D JavaScript games: develop with web tech, ship as a lightweight desktop app for macOS and Windows.

Items marked **(proposed)** are suggestions, not agreed decisions. Open questions are in section 13.

**Decided (2026-12-23)**
- Host: our own Rust binary on `wry` + `tao`, prebuilt by us.
- Shipped games are static files. No server code and no open port in the bundle.
- GSE is installed and updated from a public GitHub repository, with a one-line installer in the README. No package registry.
- Multiplayer is designed from the start, with a starter server project, for both fast and slow paced games.
- Games name one master server in the manifest. It returns the game server list; the client probes it and picks the best. Players can also pick from the list.
- The repository is public at `github.com/erostalevi/GSE` under the MIT license.
- "Engine" in the wizard means the Node version.
- Audience: the author and friends. No paid signing or notarization in v1.
- Rendering: a thin Canvas2D layer; other libraries stay usable.
- GSE is written in TypeScript; the wizard offers TS or JS projects.

## 1. Goals and non-goals

**Goals**
- `gse new`, `gse dev`, `gse bundle` cover the whole cycle.
- Small output. Use the operating system's webview instead of shipping a browser.
- The person making a game needs only Node. No native toolchain.
- A runtime library with native features and game utilities.
- A standard way to build multiplayer games, with a simple server to start from.

**Non-goals for v1 (proposed)**
- Linux, mobile and web targets.
- 3D, physics engine, visual editor.
- Auto-update of shipped games, store publishing.
- Accounts, matchmaking, public lobbies, managed server hosting.

## 2. Architecture

The native window ("host") is compiled once per platform by GSE's own CI and attached to each GSE release (see section 4). `gse bundle` copies the prebuilt host and attaches the game to it, so nothing is compiled on the developer's machine.

```mermaid
flowchart LR
  subgraph project[Game project]
    M[manifest.gse.json]
    S[source and assets]
  end
  CLI[gse CLI] --> M
  S -->|build| D[dist: static files]
  H[prebuilt host per platform] --> B
  D --> B[bundle step] 
  CLI --> B
  B --> MAC[Name.app]
  B --> WIN[Name.exe]
```

Host: a small Rust binary on `wry` + `tao` (the libraries under Tauri), using WKWebView on macOS and WebView2 on Windows.

| Package | Role |
|---|---|
| `cli` | `new`, `dev`, `bundle`, manifest validation |
| `runtime` | library the game imports |
| `net` | multiplayer: client, server and message protocol |
| `host` | native window, one build per platform and arch |
| `schema` | manifest JSON Schema, shared by CLI and host |
| `templates` | starter projects |

The CLI keeps manifest and project rules in a core layer with no dependency on the filesystem, process spawning or the host.

## 3. CLI

### `gse new [name]`
Wizard: name, title, app identifier, package manager (npm / pnpm / yarn / bun), Node version, TS or JS template, single player or multiplayer, window size, capabilities, git init. Flags for every answer so it can run without prompts. Ends with dependencies installed and a game that runs.

### `gse dev`
1. Validate the manifest.
2. Run the project's `serve` script and wait for `app.port`. Fail clearly if the port is taken.
3. Open the host window on `http://localhost:<port>`, devtools enabled.
4. Code reload comes from the dev server (Vite HMR in the templates). A manifest change restarts the window.
5. Closing the window stops the server.

### `gse bundle [--target mac|win]`
1. Validate the manifest and icon.
2. Run the project's `build` script, producing `dist/`.
3. Generate platform icons from the source image.
4. Assemble `.app` (macOS) or `.exe` (Windows) in `release/`.

### `gse sync` and `gse update`
`sync` puts the project's GSE packages in place. `update` moves to a newer GSE version (see section 4).

### Later
`gse doctor` (environment check).

## 4. Installation and updates (proposed)

Users need git and Node. The README gives one command per system:

macOS (`sh`):

```bash
curl -fsSL https://raw.githubusercontent.com/erostalevi/GSE/main/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/erostalevi/GSE/main/install.ps1 | iex
```

The script checks for git and Node, clones the latest release tag, builds GSE, puts `gse` on the PATH and downloads the host binary for this machine. It needs no administrator rights, and running it again repairs or updates the install.

Anyone who controls the GitHub account controls what these commands run. Protect the account with two-factor authentication and protect release tags.

```
~/.gse/
  repo/              clone of the GSE repository
  versions/0.1.0/    built packages and host binaries for one git tag
```

**Linking projects.** `gse new` copies the packages for the project's version into `.gse/packages/` (ignored by git), and `package.json` points to them with relative `file:` paths. This works the same on every package manager and avoids paths that only exist on one machine. After cloning a game, run `gse sync` before installing dependencies.

**Updates**
- A release is a git tag. `engine` in the manifest records the version a project uses.
- The CLI checks for new tags at most once a day and keeps working offline.
- Patch releases are offered when a command needs GSE and installed only after a yes; without a terminal nothing is installed. Minor and major releases are offered with `gse update`, since they may break a game.
- Old versions stay installed, so older projects keep building.

**Host binaries** are not stored in git. The installer downloads them from GitHub Releases and checks them against checksums committed in the tag.

## 5. Runtime loading: no open port in the shipped game

`serve` and `app.port` are used **in development only**. A shipped game loads its files from inside the app through a private scheme (`gse://app/`). No server runs, so there is nothing to open in a browser.

In development the port is an ordinary localhost port that a browser can reach. The server must bind to `127.0.0.1` only.

## 6. Manifest

Your sample, plus proposed additions:

```json
{
  "name": "grovity",
  "id": "cl.example.grovity",
  "title": "GS - Grovity",
  "icon": "./src/assets/icon.jpg",
  "version": "0.0.1",
  "engine": "0.0.1",
  "build": { "outDir": "dist" },
  "app": {
    "port": 20092,
    "view": {
      "width": 600, "height": 600,
      "min-width": 599, "min-height": 599,
      "max-width": 601, "max-height": 601,
      "resizable": false,
      "fullscreen": false
    },
    "capabilities": ["network"]
  },
  "multiplayer": {
    "master": "https://master.example.com",
    "allow-custom-server": false
  }
}
```

- `id`: needed for the macOS bundle and to keep save data in a stable folder.
- `engine`: GSE version the project targets. The CLI refuses incompatible ones.
- When `resizable` is false, min and max can be omitted.
- Sizes are logical pixels, so HiDPI screens render more physical pixels.
- Unknown fields are errors, to catch typos.
- `multiplayer` is only for multiplayer games. Only the master address is fixed at build time; game servers can change without a new bundle.

**Capabilities** (denied unless listed): `camera`, `microphone`, `network` (with a list of allowed origins), `gamepad`, `clipboard`, `storage`, `fullscreen`, `files`. Allowed origins go in `app.network`.

## 7. Security (proposed)

- The native bridge exposes a fixed list of commands. The host checks each call's arguments and capability; the JavaScript side is not trusted.
- Bridge available only to the app's own origin. Navigation to other origins is blocked or opened in the system browser.
- Content Security Policy generated from the manifest, so `network` is enforced. Exception: games with `multiplayer.master` may connect to any `ws` or `wss` address, because server addresses are not known at build time.
- No general filesystem or process execution API. `storage` is limited to the app's data folder.
- Devtools disabled in shipped builds.
- Bundled files can be extracted by anyone who has the app. Games must not contain secrets.

## 8. Runtime library

| Module | Contents |
|---|---|
| `math` | Vector2, Vector3, rect, clamp, lerp, seeded random |
| `anim` | easing, curves, tweens, sprite sheet stepping |
| `loop` | fixed-step update, delta time, FPS cap, pause on focus loss |
| `assets` | loading with progress, images, audio, JSON |
| `input` | keyboard, mouse, gamepad, action mapping |
| `screen` | render resolution, scaling mode, fullscreen |
| `native` | window title and size, quit, storage, clipboard |
| `draw` | thin Canvas2D layer: sprites, sprite animation, camera, scaling |

`native` calls fail predictably when run in a plain browser, so utilities stay testable.

**VSync limit:** a system webview draws in step with the display and gives no switch to turn VSync off. `screen` can cap FPS below the refresh rate and set render resolution; it cannot uncap.

## 9. Multiplayer (proposed)

**Model: authoritative server over WebSocket.** The server runs the game state. Clients send input and draw what the server reports.

```mermaid
sequenceDiagram
  participant A as Player A
  participant S as Game server
  participant B as Player B
  A->>S: create room
  S-->>A: room code
  B->>S: join with code
  loop every tick
    A->>S: input
    B->>S: input
    S->>S: update shared simulation
    S-->>A: state snapshot
    S-->>B: state snapshot
  end
```

| Alternative | Why not the default |
|---|---|
| Peer to peer (WebRTC) | Needs signaling and often a relay server anyway; one player's machine decides the state |
| Lockstep | Every client must compute identical results, which is hard to guarantee across two webviews |
| Relay only | Simple, but the clients disagree on game state |

**Project layout** (`gse new`, multiplayer template):

```
src/       the game window (manifest.gse.json is at the project root)
server/    Node game server using `ws`
shared/    rules, state and message types
```

`shared/` is the game's domain: plain code with no DOM, Node or network dependency, used by both sides and unit tested on its own. `src/` and `server/` are adapters around it.

### Game pace

The game declares its mode in `shared/`; the wizard asks which to start from.

| | `realtime` (fast) | `turn` (slow) |
|---|---|---|
| Updates | fixed tick, 30 or 60 per second | only when something changes |
| State sent | binary, changes only | full or changed state |
| Client smoothing | prediction of own player with server correction, interpolation of others | none needed |
| Later | lag compensation for hit detection | turns that survive a server restart |

WebSocket delivers everything in order, so one lost packet delays those behind it. Fast games may stutter on poor connections. The transport sits behind an interface in `net`, so a datagram transport (WebTransport or WebRTC) can be added without changing game code. It is not in v1.

### Master server

One small HTTPS service that knows which game servers exist. It ships in the GSE repository with a Dockerfile, is deployed once and can serve all your games. It carries no game traffic.

```mermaid
sequenceDiagram
  participant S as Game server
  participant M as Master
  participant C as Client
  S->>M: register and heartbeat (with key)
  C->>M: list servers for this game and version
  M-->>C: servers, names, addresses
  C->>S: probe
  C->>S: connect to the best one
```

- Game servers register themselves and send a heartbeat. A server that stops is removed from the list.
- Registration needs a secret key kept in the server's environment. The code is public, so without it anyone could add a server. The key never goes into the game.
- The client keeps the last list it received and uses it if the master is down. A first launch with no master shows an error.
- The list decides where players connect, so the master is HTTPS only. The client accepts `ws://` only for local network addresses.

Each listed server has an id, a name (the region) and the addresses that reach it:

```json
{
  "servers": [
    { "id": "scl", "name": "Santiago", "urls": ["wss://scl.example.com", "ws://192.168.1.20:20100"] },
    { "id": "mia", "name": "Miami", "urls": ["wss://mia.example.com"] }
  ]
}
```

### Server selection

Each listed entry is **one server**. Its `urls` are different ways to reach that same server. Rooms and game state are not shared between entries. The client refreshes the list at start and when the region menu opens.

1. At start, probe every address a few times. Score by median round trip, jitter and failures.
2. Pick the best address of the best server, unless the player chose a server.
3. Keep probing at intervals, at a low rate during matches.
4. Switch only when another address is clearly better for several checks in a row, to avoid flapping.

| Switch | When | Effect |
|---|---|---|
| Another address of the same server | any time, including mid match | reconnects with a session token; the game continues |
| Another server | only outside a room | new lobby |

If the current server is unreachable on every address, the match is lost and the player is offered another server. Room codes carry the server id, so a friend who joins by code lands on the right server.

**Region menu.** `net` exposes the server list with live latency and status, a way to select one or return to automatic, and events when the choice changes. The template includes a "select your region" menu built on it, and the player's choice is remembered.

### What else `net` provides
- Rooms with join codes.
- Protocol version check on connect, so an old build fails with a clear message.
- Reconnect after a short drop.

### Server safety
Validate every message against its schema, limit message size and rate, never accept state from a client, use unguessable room codes and session tokens. No accounts and no personal data.

### Running it
- `gse dev` also starts a local master and game server and uses them in place of the deployed ones. `gse dev --players 2` opens two windows.
- A server runs on any machine with Node. The template includes a Dockerfile.
- Servers reached over the internet should use `wss://`, which needs a domain and a certificate. `ws://` is for the local network.

## 10. Risks to test first

| Risk | Why it matters |
|---|---|
| Camera and mic under `gse://` in WKWebView and WebView2 | They require a secure context |
| Frame rate on 120 Hz Macs | WKWebView may cap below the display rate |
| Gamepad, pointer lock, audio autoplay | Behaviour differs between the two webviews |
| WebView2 missing on some Windows 10 machines | The bundle may need to detect or install it |
| Unsigned apps | Friends see a warning on first launch. macOS: allow in System Settings, Privacy & Security. Windows: "More info", "Run anyway". Apple Silicon also needs at least an ad-hoc signature |
| Delay and stutter of fast games over WebSocket | Decides how soon a datagram transport is needed. Test with simulated packet loss |
| Connecting from `gse://` to a server without TLS (`ws://`) | A webview may block it; LAN play depends on it |
| Building for one OS from the other | Signing and macOS file permissions may require building on the target OS |

## 11. Milestones (proposed)

0. **Spike:** bare host on both platforms, loading embedded files and opening a WebSocket. Test the risks in section 10.
1. Manifest schema, `gse new`, one template.
2. `gse dev`.
3. `gse bundle`, unsigned.
4. Runtime library: `loop`, `math`, `anim`, `assets`, `input`, `screen`, `draw`.
5. Native bridge and capabilities.
6. Multiplayer, `turn` mode: master server, rooms, server template, server selection and region menu.
7. Multiplayer, `realtime` mode: tick, prediction, interpolation.
8. Installer, README, updates, CI releases. Paid signing and notarization only if games go public.

Tests: unit tests for manifest rules and runtime math/loop; a smoke test that bundles the template and launches it on each OS.

## 12. Decision record

| Decision | Alternatives rejected | Reason |
|---|---|---|
| Install from public GitHub with a one-line script | npm registry, private repository | Nothing to publish and no credentials for friends |
| Master server returns the server list | Addresses in the manifest | Servers can change without rebuilding games. Cost: one more service to host |
| Authoritative WebSocket server | Peer to peer, lockstep, relay only (section 9) | **Proposed**; serves both fast and slow games, with limits for fast ones |
| Own Rust host | Tauri (bundling needs Rust), Electron (roughly 100 MB or more), Neutralinojs (less native control) | Small output; game developers need only Node. Cost: we maintain Rust code and per-platform builds |
| No paid signing in v1 | Apple and Windows signing from the start | Only friends receive the games; they can allow the app once |
| Static bundles only | Bundling a Node server | Small output, no open port. Online features call external servers |
| Thin 2D layer | No renderer; wrapping PixiJS | Useful out of the box without a heavy dependency |
| TypeScript source, TS and JS templates | TS only; JS only | Types for the library, choice for game developers |

## 13. Open questions

1. Where will the master server be hosted? It needs a stable domain with HTTPS. Not needed until milestone 6.
