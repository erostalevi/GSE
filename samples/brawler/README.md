# Brawler

Two to four fighters on platforms: hit to raise the other player's percent, then knock them
off the arena. Three stocks each.

| | Player 1 | Player 2 |
|---|---|---|
| Move | A D | Arrows |
| Jump (twice) | Space | / |
| Attack (with a direction) | F or click | . |
| Dash | G or Shift | , |
| Use | E | Right Shift |

P pause · O one step · [ ] rewind and forward (hold dash for a second at a time) · B boxes ·
R restart · M mute. Gamepad: A jump, X attack, B dash.

The level, sheets, effects and input actions are JSON files. All the fighting rules (moves,
damage, lives, winning) are this game's own script, `code/objects/hero.gse`: the engine knows
nothing about them. The hit areas are the boxes tagged `hit` and `hurt` on the animation
frames.

Art, sounds and music: Stomper by Luis Zuno (@ansimuz), see `assets/LICENSE-stomper.txt`.

## Play online

The server is the authority: it runs the same levels, objects and scripts, clients send
the buttons they hold and draw the state they get back. There is no client prediction, so
input lag equals the round trip; it is meant for a LAN or nearby servers.

```
GSE_MASTER_KEY=<long random secret> npm run serve:master
```

```
GSE_MASTER_URL=http://127.0.0.1:20090 GSE_MASTER_KEY=<same secret> npm run serve:server
```

Then use the buttons at the top right: "Quick match", "New room" or "Join" with a room
code (the page also accepts `?online`, `?online=create` and `?online=<code>`). The room
code is shown at the top of the game. `gse dev --players 2` starts both servers and two
windows for you.
The match starts when two players are in. Set `multiplayer.master` in
`manifest.gse.json` before bundling. Both sides must have the same game files, or the
server refuses the connection.
