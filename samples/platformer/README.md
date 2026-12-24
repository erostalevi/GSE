# platformer

A [GSE](https://github.com/erostalevi/gse) game.

| Command | What it does |
|---|---|
| `gse dev` | Run in a window with live reload |
| `gse bundle` | Build the app into `release/` |
| `gse sync` | Restore the GSE libraries after cloning (run before installing dependencies) |

Settings are in `manifest.gse.json`.

## This sample

Quick match joins any open room; "Create private room" gives a code for friends.
M turns sound off. Sprites use one row per player colour in `hero.png`; sounds play when
the rules `emit` an event. Art and sounds come from `node ../../scripts/make-assets.mjs`.
