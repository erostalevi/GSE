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

The level, fighter, sheets and effects are JSON files; `code/objects/spring.gse` is a script.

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

Then press "Play online" in the game, or open it with `?online` (quick match),
`?online=create` (new room, the code is in the window title) or `?online=<code>`.
The match starts when two players are in. Set `multiplayer.master` in
`manifest.gse.json` before bundling. Both sides must have the same game files, or the
server refuses the connection.
