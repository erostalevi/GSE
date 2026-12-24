# Implementation of GSE 0.1.0

## Objective
First working version of the design in [SPEC.md](../SPEC.md): CLI, native window, runtime library, multiplayer, templates and installers.

## Files

| Path | Contents |
|---|---|
| `host/` | Rust window: custom protocol, game archive, native bridge, icons |
| `packages/schema/` | manifest rules (pure) |
| `packages/cli/src/core/` | versions, host config, archive, plist, project generation (pure) |
| `packages/cli/src/adapters/`, `commands/` | filesystem, processes, installs; `new`, `dev`, `bundle` |
| `packages/runtime/` | game utilities and native calls |
| `packages/net/` | protocol, game server, master, client, server selection |
| `templates/` | single player and multiplayer starters |
| `samples/` | jokenpo, truco and platformer games; CI tests and builds them |
| `install.sh`, `install.ps1`, `install.mjs` | installation |
| `deploy/master/`, `.github/workflows/`, `spike/` | deployment, CI, release, webview checks |

## Flow

```mermaid
flowchart LR
  M[manifest.gse.json] --> S[schema: validate]
  S --> C[cli core: host config + CSP]
  C -->|dev| H1[host loads 127.0.0.1:port]
  C -->|bundle| P[game.pak = build output + config]
  P --> MAC[.app: Resources/game.pak]
  P --> WIN[.exe: appended to the host]
```

## Technical decisions
- **The host trusts nothing from JavaScript.** Commands are a fixed list checked against capabilities in Rust; only the app's own origin reaches the bridge; a packaged game ignores command line arguments.
- **No server in shipped games.** Files are served from the archive over `gse://` (`http://gse.localhost` on Windows) with a Content Security Policy built from the manifest.
- **One TypeScript source for templates.** JavaScript projects are produced by stripping types.
- **Libraries are copied into each project** (`.gse/packages`) and referenced by relative `file:` paths.
- **Turn games send JSON deltas, realtime games binary deltas**; client input is always size-limited JSON.

## Differences from the spec
- `notifications` capability: not implemented, so not offered.
- Allowed origins are listed in `app.network`.
- Multiplayer projects keep the manifest at the root, with `src/` (client), `server/` and `shared/`.
- Release checksums are committed by the release workflow before it tags.

## Tests run (2026-12-23, macOS 27.3 arm64)
- `npm test`: 31 tests (manifest, CLI core, runtime, protocol, and master + server + client over localhost).
- `cargo test`: 11 tests (bridge permissions, archive parsing, storage limits, origins, ranges, icons).
- `gse new` and `gse bundle` of a single player game: 2.1 MB app, ad-hoc signed.
- `gse dev --players 2` of a multiplayer game: both windows fetched the server list; a manifest edit restarted them; no process left after stopping.
- `spike/run.mjs` in a packaged app:

| Check | Result |
|---|---|
| Secure context under `gse://` | yes |
| Camera/mic API | present only when the capability is granted |
| `ws://` to localhost from `gse://` | works |
| Unlisted origin | blocked |
| Audio from the archive and blobs, WebAudio, WASM | work |
| Frame rate | 30 fps with macOS Low Power Mode on; not measured without it |

## CI results (GitHub Actions, first push)
Both jobs passed: tests, host build, bundling a multiplayer game and the spike in a packaged app.

| Check | macOS runner | Windows runner |
|---|---|---|
| Origin, secure context | `gse://app`, yes | `http://gse.localhost`, yes |
| `ws://` localhost, unlisted origin blocked, archive audio, WASM, bridge | pass | pass |
| Frame rate | 60 fps | 65 fps |
| Camera/mic API without the capability | absent | present; the native permission handler denies it |

Runners have no real camera or display, so capture and frame rate still need a real machine.

## Fix after first use
Game key bindings called `preventDefault` on keys typed into text fields, so room codes with bound letters could not be typed. `createInput` now ignores key presses from inputs, text areas, selects and editable elements (covered by a test).

## Later round

See [REVIEW.md](REVIEW.md) for the review, fixes and features of 2026-12-24.

## Risks and pending
- Windows: passes in CI but has not been used by a person; the `.exe` icon and version details were not inspected.
- Real camera/microphone capture, gamepad and pointer lock need a person to try them.
- Realtime play was only tested on localhost, without latency or packet loss.
- Multiplayer over the internet (TLS, real master and servers) not deployed or tested.
- `gse update` needs published releases to be exercised.
- Network limits are not enforced in `gse dev` (the dev server sets no policy); they are in bundles.
- Room codes and session tokens live in memory: a server restart ends its matches.
- No independent security review yet.
