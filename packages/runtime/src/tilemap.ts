/** Grid levels: collision, editing and a compact form for saving and sharing. */
export interface Tilemap {
  readonly width: number;
  readonly height: number;
  readonly tileSize: number;
  get(column: number, row: number): number;
  set(column: number, row: number, tile: number): void;
  toJSON(): LevelData;
}

export interface LevelData {
  width: number;
  height: number;
  tileSize: number;
  /** Run lengths: [tile, count, tile, count, ...], row by row. */
  tiles: number[];
}

const MAX_CELLS = 1_000_000;

export function createTilemap(width: number, height: number, tileSize: number, cells?: Uint16Array): Tilemap {
  if (![width, height, tileSize].every((n) => Number.isInteger(n) && n > 0) || width * height > MAX_CELLS) {
    throw new Error("invalid level size");
  }
  const data = cells ?? new Uint16Array(width * height);
  const inside = (c: number, r: number) => c >= 0 && r >= 0 && c < width && r < height;
  return {
    width,
    height,
    tileSize,
    get: (c, r) => (inside(c, r) ? data[r * width + c] : 0),
    set(c, r, tile) {
      if (inside(c, r)) data[r * width + c] = tile;
    },
    toJSON() {
      const tiles: number[] = [];
      for (let i = 0; i < data.length; ) {
        let end = i + 1;
        while (end < data.length && data[end] === data[i]) end++;
        tiles.push(data[i], end - i);
        i = end;
      }
      return { width, height, tileSize, tiles };
    },
  };
}

/** Reads a saved or shared level. The input is not trusted. */
export function parseTilemap(json: unknown): Tilemap {
  const level = json as Partial<LevelData> | null;
  if (!level || !Array.isArray(level.tiles)) throw new Error("not a level file");
  const { width, height, tileSize } = level as LevelData;
  // Checks the size before allocating for it.
  createTilemap(width, height, tileSize, new Uint16Array(0));
  const cells = new Uint16Array(width * height);
  let at = 0;
  for (let i = 0; i < level.tiles.length; i += 2) {
    const [tile, count] = [level.tiles[i], level.tiles[i + 1]];
    if (!Number.isInteger(tile) || tile < 0 || tile > 0xffff || !Number.isInteger(count) || count < 1 || at + count > cells.length) {
      throw new Error("the level file is damaged");
    }
    cells.fill(tile, at, (at += count));
  }
  if (at !== cells.length) throw new Error("the level file is damaged");
  return createTilemap(width, height, tileSize, cells);
}

export type TileKind = "empty" | "solid" | "oneway";

export interface Body {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Contacts {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

/**
 * Moves a body by dx, dy and stops it at tiles. "oneway" tiles only stop a body that
 * lands on them from above. Changes `body` and reports what it touched.
 */
export function moveAndCollide(
  map: Tilemap,
  body: Body,
  dx: number,
  dy: number,
  kind: (tile: number) => TileKind,
  dropThrough = false,
): Contacts {
  const size = map.tileSize;
  const contacts = { left: false, right: false, top: false, bottom: false };
  const span = (from: number, length: number) =>
    [Math.floor(from / size), Math.ceil((from + length) / size) - 1] as const;

  // Steps shorter than a tile, so fast bodies cannot pass through.
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (size / 2)));
  for (let step = 0; step < steps; step++) {
    const sx = dx / steps;
    if (sx && !contacts.left && !contacts.right) {
      body.x += sx;
      const column = sx > 0 ? Math.ceil((body.x + body.w) / size) - 1 : Math.floor(body.x / size);
      const [top, bottom] = span(body.y, body.h);
      for (let row = top; row <= bottom; row++) {
        if (kind(map.get(column, row)) !== "solid") continue;
        body.x = sx > 0 ? column * size - body.w : (column + 1) * size;
        contacts[sx > 0 ? "right" : "left"] = true;
        break;
      }
    }
    const sy = dy / steps;
    if (sy && !contacts.top && !contacts.bottom) {
      const before = body.y;
      body.y += sy;
      const row = sy > 0 ? Math.ceil((body.y + body.h) / size) - 1 : Math.floor(body.y / size);
      const [left, right] = span(body.x, body.w);
      for (let column = left; column <= right; column++) {
        const found = kind(map.get(column, row));
        const lands = found === "oneway" && sy > 0 && !dropThrough && before + body.h <= row * size + 0.001;
        if (found !== "solid" && !lands) continue;
        body.y = sy > 0 ? row * size - body.h : (row + 1) * size;
        contacts[sy > 0 ? "bottom" : "top"] = true;
        break;
      }
    }
  }
  return contacts;
}
