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
| `GSE_SERVER_TRUST_PROXY` | `1` behind a reverse proxy, to read each player's address from `X-Forwarded-For` |

For `wss://`, put the server behind a reverse proxy with a certificate (Caddy, nginx). Then:

- Set `GSE_SERVER_TRUST_PROXY=1`. Without it every player appears to come from the proxy and they all share one set of limits.
- Do not publish the plain port (20100): only the proxy may reach it, or players can forge their address. Use a private container network, or bind it locally (`GSE_SERVER_HOST=127.0.0.1`, or `docker run -p 127.0.0.1:20100:20100`).
- The proxy must add the caller's address to `X-Forwarded-For` (Caddy does; in nginx set `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`).

Leave `GSE_SERVER_TRUST_PROXY` unset when players connect directly.
