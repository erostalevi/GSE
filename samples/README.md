# Sample games

Small multiplayer games built with GSE. Two to read for turn based play, one for realtime.

| Sample | Mode | Shows |
|---|---|---|
| [jokenpo](jokenpo/) | turn | The smallest game: hidden picks with `view` |
| [truco](truco/) | turn | Cards, hidden hands and a set of legal actions shared by server and client |
| [platformer](platformer/) | realtime | Prediction, smoothing, mouse aim, dashes and wall jumps |

In each one, `shared/` holds the rules, `src/` the window and `server/` the game server.

## Run one

With GSE installed, from the sample's folder:

```bash
gse sync
```

```bash
npm install
```

```bash
gse dev --players 2
```

Create a room in one window and join with its code in the other. The samples use the same ports, so run one at a time.
