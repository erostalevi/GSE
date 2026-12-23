# Game server

It registers with the master every few seconds. Set:

| Variable | Meaning |
|---|---|
| `GSE_SERVER_ID` | Short unique id, e.g. `scl`. Room codes start with it |
| `GSE_SERVER_NAME` | Region name shown to players |
| `GSE_SERVER_URLS` | Addresses players use, comma separated: `wss://...`, or `ws://` on a local network |
| `GSE_SERVER_PORT` | Port to listen on (20100) |
| `GSE_MASTER_URL` | Master server, `https://...` |
| `GSE_MASTER_KEY` | Registration key. Keep it in the environment, never in the game or in git |

For `wss://`, put the server behind a reverse proxy with a certificate (Caddy, nginx).
