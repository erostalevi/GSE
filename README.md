# GSE (GenericScriptEngine)

Make small 2D games in JavaScript or TypeScript and ship them as **native desktop apps** for macOS and Windows.

GSE uses the webview already in the operating system instead of bundling a browser, so a finished game is a few megabytes. A shipped game loads its files from inside the app: there is no local server and no open port.

> **Status: early (0.1.0).** Tried on macOS (Apple Silicon). Windows is built and tested only in CI and has not been played on a real machine.

## Install

You need [git](https://git-scm.com) and [Node](https://nodejs.org) 22.18 or newer.

**macOS**

```bash
curl -fsSL https://raw.githubusercontent.com/erostalevi/GSE/main/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/erostalevi/GSE/main/install.ps1 | iex
```

The installer works in `~/.gse` and needs no administrator rights. It downloads the native window from the GitHub release; until a release is published it compiles it instead, which needs [Rust](https://rustup.rs).

## Quick start

```bash
gse new my-game
```

```bash
cd my-game
```

```bash
gse dev
```

`gse dev` opens the game in its own window and reloads it as you edit. Game errors appear in the terminal, Cmd/Ctrl+R reloads, and the game server restarts when `shared/` or `server/` change. When it is ready:

```bash
gse bundle
```

The app lands in `release/`. Each system's app is best built on that system.

## GSE Studio

A visual editor for levels, sprites, input, sounds and code, for any kind of 2D game.

```sh
gse studio            # start window: open or create a project
gse studio my-game    # open a project
```

The installer also adds "GSE Studio" to your applications (macOS) or Start menu (Windows).
Edit together on the same network with "Invite". See [docs/STUDIO.md](docs/STUDIO.md).

- **Sprites:** draw pixel art or paint up to 4096 pixels, with layers and frames; pack
  drawings and PNGs into atlases; export PNG and JSON.
- **Music:** a composer with loops, chords, sections and intensity levels, a built-in synth
  and your own samples, MIDI import and export, WAV export. See [docs/MUSIC.md](docs/MUSIC.md).

## Samples

[samples/](samples/) has a level maker (sprites, sound, saves, camera and mic) three small multiplayer games (rock paper scissors, truco and a platform shooter), and a brawler made in Studio with in-game level building and online play.

## Commands

| Command | What it does |
|---|---|
| `gse new [name]` | Create a project through a short wizard (`--yes` accepts defaults) |
| `gse dev [--players N]` | Run with live reload; `N` windows to try multiplayer |
| `gse bundle [--target mac\|win]` | Build the `.app` or `.exe` |
| `gse sync` | Restore GSE libraries after cloning a game (run before `npm install`) |
| `gse update` | Install the newest GSE and move the project to it |
| `gse doctor` | Check this machine |

## The manifest

Every project has a `manifest.gse.json`:

```json
{
  "name": "grovity",
  "id": "com.example.grovity",
  "title": "GS - Grovity",
  "icon": "./src/assets/icon.png",
  "version": "0.0.1",
  "engine": "0.1.0",
  "app": {
    "port": 20092,
    "view": { "width": 600, "height": 600, "resizable": false },
    "capabilities": ["storage"]
  }
}
```

`port` is used only in development. Anything not listed in `capabilities` is denied: `camera`, `microphone`, `network`, `gamepad`, `clipboard`, `storage`, `fullscreen`, `files` (open and save dialogs). With `network`, list the allowed origins in `app.network`.

## Libraries

**`@gse/runtime`**: `Vector2`/`Vector3` and math, easing, curves and sprite animation, a fixed-step loop with FPS cap, keyboard, mouse and gamepad actions, asset loading, screen scaling and render resolution, Canvas2D sprites, and native window, storage and clipboard calls.

| Module | For |
|---|---|
| `createAudio` | sound effects and looping music, volume groups, pitch and pan |
| `parseSong`, `createMusic` | songs that switch on the beat: `level.music.play("theme")` in scripts |
| `parseAseprite`, `gridFrames`, `createAnimator` | sprite sheets, named clips (loop, once, pingpong), frame events |
| `createCamera` | follow, level bounds, zoom, shake, framing several players |
| `createEffects` | particles, floating numbers, flashes |
| `createTilemap`, `moveAndCollide`, `parseTilemap` | tile levels, collision, compact level files |
| `createSaves` | save slots, versions and migrations, autosave |
| `openCamera`, `openMicrophone` | webcam pictures and loudness |
| `exportFile`, `importFile` | files the player picks, e.g. to share levels |

VSync cannot be turned off: system webviews do not offer it.

**`@gse/net`**: multiplayer with an authoritative server, for turn based and realtime games.

## Multiplayer

```bash
gse new my-online-game --template multiplayer
```

```
client  -->  master: "which servers exist?"
client  -->  probes each one, picks the fastest (or the player picks a region)
client <-->  game server: inputs up, state down
```

- Rules live in `shared/`, used by both client and server.
- Friends join with a room code, or `quickMatch` pairs players in public rooms.
- Rules can `emit` events (a hit, a jump) so clients play sounds and effects.
- `realtime` games get prediction and smoothing; `turn` games send only changes.

To play over the internet you host two things:

1. **The master**, once, for all your games. On a machine with a domain: `GSE_MASTER_KEY=<secret> MASTER_DOMAIN=master.example.com docker compose -f deploy/master/compose.yaml up -d`
   For one key per game server, set `GSE_MASTER_KEYS="scl:<secret>,mia:<secret>"` (ids match `GSE_SERVER_ID`) instead of `GSE_MASTER_KEY`; each server then registers only itself.
2. **One or more game servers**, from your game's `server/` folder. See its README. Behind a reverse proxy, set `GSE_SERVER_TRUST_PROXY=1` and do not publish the plain port.

Then set `multiplayer.master` in the game's manifest.

## Opening a shared game

Games are not signed with paid certificates.

- **macOS:** open it once, then System Settings > Privacy & Security > Open Anyway.
- **Windows:** More info > Run anyway.

## Play it on a web page

```sh
gse bundle --target web
```

This writes `release/web/<name>.js`, the whole game in one file, and an example page. On any
page:

```html
<canvas id="gse-<name>"></canvas>
<script src="<name>.js"></script>
```

- The canvas sets the size: style it with CSS as you like (by default it fills the width and
  keeps the game's shape). To use another id: `<script src="<name>.js" data-canvas="my-id">`.
- Keys go to the game only after clicking it, so the page still scrolls and forms still work.
- Saved progress stays in the browser, separate per game. Sound starts at the first click.
- Works for games made in GSE Studio and games that draw with `gameCanvas()`. A game whose
  own `index.html` holds menus or buttons needs to create them itself; the build warns.
- No window features (files, camera permissions from the manifest, native saves). Online play
  is not set up for web builds.
- Anyone can take the files out of the script, so never put secrets in a game.

## Security notes

- Anyone with a bundled game can extract its files. Never put secrets in a game.
- Keep the master registration key in the server's environment only.
- Set `GSE_SERVER_TRUST_PROXY=1` (game server) or `GSE_MASTER_TRUST_PROXY=1` (master) only behind your own reverse proxy, with the plain port unpublished; the compose file already does this for the master.
- The install command runs code from this repository; read the script first if you prefer.

## Contributing

```bash
npm ci
```

```bash
npm run build && npm test
```

```bash
cd host && cargo test && cargo build --release
```

`node spike/run.mjs` bundles a test app and reports what the webview on your machine allows.

More in [SPEC.md](SPEC.md) and [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

## License

[MIT](LICENSE)
