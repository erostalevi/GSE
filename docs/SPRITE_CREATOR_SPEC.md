# GSE Studio: sprite and atlas creator (spec v0.2)

Status: plan only, nothing built. Owner decisions of 2026-12-25 are in §12.
Companions: [MUSIC_SPEC.md](MUSIC_SPEC.md), [GAME_SUPPORT_SPEC.md](GAME_SUPPORT_SPEC.md).

This reverses one "not in v1" item of [EDITOR_SPEC.md](EDITOR_SPEC.md) (drawing art).
General purpose: nothing here may assume a kind of 2D game.

Written while the engine was being edited. Check the named functions before starting.

## 1. Goal

Draw, animate, pack and export 2D art inside Studio, pixel art first and high resolution art
too, and use it in levels, object types and code without another program.

## 2. Scope of the first version

| In | Left out |
|---|---|
| Pixel tools: pencil, eraser, line, rectangle, fill, picker, select and move, mirror X/Y | Vector drawing, gradients |
| High resolution tools: round brush with size, opacity and soft edge; smooth zoom | Pen pressure, brush textures |
| Palette per drawing, import from `.hex` or `.gpl` | Palette cycling, runtime palette swap |
| Layers: add, order, hide | Blend modes, layer opacity, groups |
| Animation frames: add, duplicate, order, onion skin, preview | Bone or tween animation |
| Tile preview (3x3 wrap) | Autotiling rules |
| **Atlas packing** of drawings and imported PNGs, with several pages | Rotated or polygon-trimmed packing |
| **Export**: frame, clip strip, atlas pages with their metadata | `.ase` binaries, GIF |
| Clips, timing, anchor, tagged boxes (already built) | Per-frame anchor |

## 3. Two kinds of drawing

One editor, one file type (`art/<name>.art.json`), two ways of storing the picture:

| | `pixels` | `raster` |
|---|---|---|
| For | pixel art | high resolution art |
| Size per frame | 1 to 256 | 1 to 4096 |
| Stored as | text rows in the JSON | one PNG per frame and layer in `art/<name>/` |
| Two people | merge pixel by pixel | merge per frame and layer; the same one painted twice is refused |
| Game loads | the JSON, drawn at load time | a packed atlas built by Studio |

The split exists because text does not scale: one 1024×1024 layer is about a million cells,
several MB, rewritten on every stroke. Raster drawings still have the hard edged pencil.
A pixel drawing can be converted to raster; the reverse only when it fits the limits.

```mermaid
flowchart LR
  art[art/*.art.json] --> rast[runtime/pixels.ts<br>pure: parse, rasterise]
  cels[art/name/*.png<br>raster cels] --> build[studio/web/pack.ts<br>flatten + pack]
  imp[imported PNGs] --> build
  art --> build --> atlas[assets/atlases/*.png]
  sheet[sheets/*.sheet.json] --> player[runtime/player.ts]
  atlas --> player
  rast -->|pixels kind| player
```

## 4. Fit with the code

| File | Change |
|---|---|
| `runtime/src/pixels.ts` (new, pure) | `ArtSource` type, `parseArt` (same `FormatError` checks as `formats.ts`), `rasterise(art, frame)` for the `pixels` kind |
| `runtime/src/formats.ts` | `images` entries may name a `.art.json`; export the check helpers; new sheet fields `scale`, `smooth`, `atlas`; optional frame `name` |
| `runtime/src/player.ts` | Rasterise pixel art to a canvas; draw frames at `frame.w / scale`; smoothing per sheet |
| `studio/src/project.ts` | New data entry `art/*.art.json`; `art/**/*.png` as assets; missing source and stale atlas in Problems. See the fix below |
| `studio/web/draw.ts` (new) | The editor screen, built with `h`, `field`, `choose`, `item`, `section`, `plus`, `menu` from `core.ts` |
| `studio/web/model.ts` | Reuse `paintLine`, `paintRect`, `fill`; add mirror and move. Testable without a page |
| `studio/web/sprites.ts` | Mode switch Draw / Frames / Atlas; `spliceFrames` for order changes |
| `studio/web/level.ts` | `drawFrame` applies `scale` and `smooth`, resolves pixel art |
| `studio/web/core.ts` | `image()` caches by path for ever: invalidate when a file changes |
| `studio/web/pack.ts` (new, pure) | Packer: sizes in, pages and positions out |
| `samples/*/shared/files.ts`, `templates/studio` | Add `art` to the JSON glob (pixel art only; cels are never bundled) |

**Fix needed first:** `check` and `overview` pick a parser by folder alone. Match folder and
suffix before adding formats (the music composer needs this in `fx/`).

Raster cels live in `art/`, not `assets/`, so the game never bundles the sources. An older
project needs the `art` glob line and `gse update`; Studio says so when it is missing.

### 4.1 High resolution in the game

Today a frame is drawn at its pixel size in game units, so a 1024 px sprite would be 1024
units wide. Two new sheet fields fix that:

| Field | Default | Does |
|---|---|---|
| `scale` | 1 | art pixels per game unit: `4` draws a 1024 px frame 256 units wide |
| `smooth` | false | filtered scaling instead of hard pixel edges |

The canvas already renders at the window's resolution (`screen.ts`), so the detail shows.
Anchor is a fraction and boxes are in game units, so neither changes meaning. Tiles are
already scaled to `tileSize`. Backgrounds keep their native size in this version.

## 5. File formats

### 5.1 Drawing `art/<name>.art.json`

```json
{
  "format": 1,
  "kind": "pixels",
  "width": 16,
  "height": 16,
  "palette": { "0": "#00000000", "k7": "#1a1c2c", "m2": "#ef7d57" },
  "layers": { "a9f3": { "name": "base" }, "c02e": { "name": "shade", "hidden": true } },
  "layerOrder": ["a9f3", "c02e"],
  "frames": {
    "p4k1": { "cels": { "a9f3": { "rows": ["0,0,k7,k7,...", "..."] } } }
  },
  "frameOrder": ["p4k1"]
}
```

A `raster` drawing has no palette requirement and its cels name files:
`"a9f3": { "image": "art/hero/p4k1-a9f3-8c1d2e.png" }`. The last part is a hash of the
content, so saving makes a new file, an edit is one changed line, and two different paintings
of one cel clash instead of overwriting each other.

- One pixel row per line, comma separated, so `mergeValue` merges different pixels and
  refuses one pixel painted two ways, as level tiles do today.
- Palette, layers and frames are keyed by short **random** ids, so two people adding one at
  once do not collide. Order is a separate list; do not rely on the merge-by-id path for
  order, as it silently drops one side's.
- Adding frames on both sides changes `frameOrder` twice and is refused (409). If that
  happens often, teach `mergeValue` to union lists of unique strings.

Limits (`parseArt`): 256 palette colours, 16 layers, 256 frames. `pixels`: 256×256 and
1,000,000 cells in total. `raster`: 4096×4096, and each PNG at most 32 MB.

### 5.2 Sheet

Each drawing has a `sheets/<name>.sheet.json`, which holds clips, boxes, anchor, `scale`
and `smooth`, as sheets do today.

**Frame indices are identity.** Clips store them, and level rows store tileset frame + 1.
So `frameOrder` is append-only and nothing is renumbered: animation order lives in the clip,
deleting a used frame is refused with the list of users, and deleting an unused one blanks
its slot, which the next new frame takes.

### 5.3 Atlas

The recipe is kept with its output, in the sheet:

```json
"atlas": { "padding": 1, "extrude": 0, "maxSize": 4096, "inputs": ["art/hero.art.json", "assets/props/crate.png"] }
```

- Output `assets/atlases/<name>-<page>.png`, listed in `images`; a frame's `i` is its page.
- Shelf packing by height, inputs sorted by name: the same inputs give the same layout.
  About 60 lines, no dependency. A frame that fits no page is an error.
- Pages are derived. After a merge or conflict, "Rebuild" regenerates them; never hand-merge.
  Studio stores a hash of the inputs and marks a stale atlas in Problems.
- Frames are matched by `name`, so repacking keeps clips, boxes and tile numbers.
- `raster` drawings are built automatically a moment after painting stops.

`parseSheet` must validate `atlas`, `scale` and `smooth`, or games would ignore them.

### 5.4 Export

An Export button writes, on request:

| Export | Result |
|---|---|
| Frame | one PNG, layers flattened, at 1x to 8x for pixel art |
| Clip | a horizontal strip PNG and a JSON with frame size and fps |
| Sheet | the atlas pages and a JSON with frames and clips |

Files go to `exports/<name>/` in the project through a new host-only route, with the folder
shown afterwards. That folder is never loaded by games or tracked by Studio history. Guests
cannot export in this version.

## 6. How games and levels consume it

- Object types: `"sheet"` and `"clip"`, as today. Tile layers: `"tileset"`, as today.
- Code: nothing new. `self.play("walk")` and frame events work unchanged.
- Hand written games: `parseArt` and `rasterise` are exported.
- Online play: no change. The server needs frames and boxes, never pixels.
- Loading: `player.ts` loads every sheet up front. A 4096×4096 page is about 64 MB of
  memory once decoded, so Problems warns when a project passes 256 MB.

## 7. UI

Same shell (top bar 52, left 232, right 296, footer 28), with Draw and Atlas modes inside the
**Sprites** tab. The locked design has no artboard for them, so they need one before
building.

| Area | Draw | Atlas |
|---|---|---|
| Left | Sprites +, Clips +, Layers + | Sprites, inputs + |
| Centre | Zoomable canvas; floating tools (`B E L R G I V`, `mirrorX`, `mirrorY`); frame strip below | Packed pages with frame outlines |
| Right | `color`, swatches, brush `size` `opacity` `softness` (raster), `onionSkin`, preview 1x and 3x wrap, `scale`, `smooth` | `padding`, `extrude`, `maxSize`, waste %, Rebuild |
| Footer | `x,y · color · frame 3/8 · 1024×1024` | `2 pages · stale` |

New sprite asks `kind` and size, with presets 16, 32, 64 (pixels) and 512, 1024, 2048
(raster). Export sits in the screen's header row. Drawing shortcuts apply while the canvas
has focus.

Saving and undo: a pixel stroke is one `edit` on pointer up, so one undo step. Raster strokes
are undone inside the editor from the changed rectangles, and the cel is encoded and saved
when painting pauses, because encoding a large PNG on every stroke would stall. Superseded
cel files are removed when the screen closes; history keeps them.

## 8. Security (OWASP)

| Risk | Control |
|---|---|
| Hostile file (huge grid, bad colour, `__proto__` key, path escape) | `parseArt` with the `num`/`int`/`key`/`safePath` rules; limits checked **before** allocating; cel paths must be under `art/<name>/` |
| Image bombs | Read width and height from the PNG header and refuse above 4096 before decoding |
| Larger uploads | The 32 MB limit is only for PNGs under `art/` and `assets/atlases/`; other files stay at `MAX_BYTES`. The collaboration message limit (`collab.ts`) follows it, which also raises what an unauthenticated request can make the host read (a known gap in [STUDIO.md](STUDIO.md)): check the invite before reading the body |
| Writing outside the project | `kindOf`, `locate`, atomic `store`; the export route accepts a sheet name only and builds the path itself |
| Injection through names | Names reach the DOM only as text nodes (`h`); colours must match the hex pattern |
| Guests | Art is data: "levels and art" guests may draw. Read-only guests are refused by `mayWrite`; the screen also disables tools |
| Untrusted projects | Art runs no code, so editing needs no trust. Play still does |
| Imported art licences | Copy the pack's licence next to the files |

A guest can paint over art. History is the recovery, and it is not tamper-proof. No new
secrets, network access or personal data.

## 9. Dependencies

None. Canvas2D (`toBlob`, `createImageBitmap`) and our own packer.

## 10. Testing

| Level | Cases |
|---|---|
| Unit, `runtime` | parse limits and bad input; rasterise layers and transparency; `scale` and `smooth` |
| Unit, Studio model | mirror, move, packer (no overlap, padding, pages, determinism, too large) |
| Unit, merge | different pixels merge; same pixel clashes; same raster cel clashes, different cels merge |
| Service | `.art.json` checked; read-only guest refused; oversize refused; export cannot leave its folder |
| Game | pixel art and a built atlas render in Play and in a web bundle |
| By hand | draw at 16 px and 2048 px, undo, animate, tileset, export, two windows, macOS and Windows |

## 11. Phases

All are part of the first version. Size: S under a day of focused work, M 1 to 3 days,
L 3 to 6 days. Estimates, not measured.

| # | Deliverable | Done when | Size |
|---|---|---|---|
| S1 | Parser fix, `pixels.ts`, format, player and project support | a hand written drawing animates in a game | M |
| S2 | Draw screen for pixel art: tools, palette, frames | a new animated sprite is placed in a level | L |
| S3 | Atlas packer, pages, rebuild, stale warning | imported PNGs pack and clips still play | M |
| S4 | Raster kind: brush, cels, auto build, `scale`, `smooth` | a 1024 px animation plays at the right size | L |
| S5 | Layers, mirror, selection, onion skin, tile preview, PNG conversion | a tileset is drawn and painted with | M |
| S6 | Export, palette import, guest and merge tests | tests above pass | M |

### Risks

- Raster history grows the Git repository quickly; measure in S4. A push from a guest is
  capped at 64 MB (`MAX_GIT`).
- Painting at 4096 px in system webviews is untested.
- Undo keeps whole file copies (200 steps): large pixel drawings use memory.

## 12. Owner decisions (2026-12-25)

| Topic | Decision |
|---|---|
| Style | Mostly pixel art, high resolution art supported too |
| Storage | Drawings without a PNG copy in the project are fine; export must exist |
| Size | 1024×1024 or more for high resolution (planned: up to 4096) |
| Imported PNGs | Editable: "Convert to drawing" (`pixels` when small enough, else `raster`), the PNG is kept |
| Atlases | In the first version |
| UI | Draw and Atlas modes inside the Sprites tab |
