# Sample games

Small games built with GSE: a level maker for the engine features, two turn based and one realtime multiplayer game.

| Sample | Mode | Shows |
|---|---|---|
| [maker](maker/) | single player | Level editor: sprites, animation, sound, particles, saves, level files, camera and mic |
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
gse dev --players 2   # the maker is single player: plain "gse dev"
```

Create a room in one window and join with its code in the other. The samples use the same ports, so run one at a time.
