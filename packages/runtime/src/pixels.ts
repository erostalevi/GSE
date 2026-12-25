/**
 * Pixel art kept as text (`art/<name>.art.json`), drawn into a picture at load time.
 * Pure, and like the other formats it treats the file as untrusted.
 */
import { FormatError, checks } from "./formats.ts";

export interface ArtSource {
  format: 1;
  kind: "pixels";
  width: number;
  height: number;
  /** Names a cell may use, each a `#rrggbb` or `#rrggbbaa` colour. */
  palette: Record<string, string>;
  layers: Record<string, { name: string; hidden?: boolean }>;
  /** Bottom first. */
  layerOrder: string[];
  frames: Record<string, { cels: Record<string, { rows: string[] }> }>;
  /** Only ever added to: a frame's place here is its number in sheets and tile layers. */
  frameOrder: string[];
}

export const MAX_ART_SIZE = 256;
const MAX_ART_CELLS = 1_000_000;
/** Frames per row of the picture, so adding one never moves the others. */
export const ART_COLUMNS = 16;

const { object, list, int, text, key } = checks;
const COLOR = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;

export function parseArt(value: unknown, where = "art"): ArtSource {
  const fail = (what: string): never => {
    throw new FormatError(`${where}: ${what}`);
  };
  const data = object(value, where);
  if (data.format !== 1) fail(`unsupported format: ${String(data.format)}`);
  if (data.kind !== "pixels") fail(`unsupported kind: ${String(data.kind)}`);
  const width = int(data.width, `${where}.width`, 1, MAX_ART_SIZE);
  const height = int(data.height, `${where}.height`, 1, MAX_ART_SIZE);

  const named = (v: unknown, at: string, max: number) => {
    const found = Object.entries(object(v ?? {}, at));
    if (found.length > max) fail(`at most ${max} in ${at.slice(where.length + 1)}`);
    return new Map(found.map(([id, item]) => [key(id, at), item]));
  };
  /** The order must name each entry exactly once. */
  const order = (v: unknown, of: Map<string, unknown>, at: string) => {
    const ids = list(v, at, of.size).map((id) => text(id, at, 40));
    if (ids.length !== of.size || new Set(ids).size !== of.size || ids.some((id) => !of.has(id))) fail(`${at.slice(where.length + 1)} must name each one once`);
    return ids;
  };

  const palette: ArtSource["palette"] = {};
  for (const [id, color] of named(data.palette, `${where}.palette`, 256)) {
    const code = text(color, `${where}.palette`, 9);
    if (!COLOR.test(code)) fail(`not a colour: ${code}`);
    palette[id] = code;
  }
  const layers: ArtSource["layers"] = {};
  const layerMap = named(data.layers, `${where}.layers`, 16);
  for (const [id, item] of layerMap) {
    const layer = object(item, `${where}.layers.${id}`);
    layers[id] = { name: text(layer.name ?? id, `${where}.layers.${id}`, 40), ...(layer.hidden === true && { hidden: true }) };
  }
  const frameMap = named(data.frames, `${where}.frames`, 256);
  if (!frameMap.size) fail("needs at least one frame");

  // Counted before any row is split, so a huge file is refused early.
  let cells = 0;
  const frames: ArtSource["frames"] = {};
  for (const [id, item] of frameMap) {
    const cels: ArtSource["frames"][string]["cels"] = {};
    for (const [layer, cel] of named(object(item, `${where}.frames.${id}`).cels, `${where}.frames.${id}.cels`, 16)) {
      const at = `${where}.frames.${id}.cels.${layer}`;
      if (!layerMap.has(layer)) fail(`${at}: there is no such layer`);
      cells += width * height;
      if (cells > MAX_ART_CELLS) fail("too many cells");
      const rows = list(object(cel, at).rows, at, height).map((row) => text(row, at, width * 17));
      if (rows.length !== height) fail(`${at} needs ${height} rows`);
      for (const [n, row] of rows.entries()) {
        const names = row.split(",");
        if (names.length !== width) fail(`${at} row ${n + 1} needs ${width} cells`);
        const unknown = names.find((name) => !Object.hasOwn(palette, name));
        if (unknown !== undefined) fail(`${at} row ${n + 1}: "${unknown.slice(0, 16)}" is not in the palette`);
      }
      cels[layer] = { rows };
    }
    frames[id] = { cels };
  }

  return {
    format: 1, kind: "pixels", width, height, palette, layers, frames,
    layerOrder: order(data.layerOrder, layerMap, `${where}.layerOrder`),
    frameOrder: order(data.frameOrder, frameMap, `${where}.frameOrder`),
  };
}

/** Where frame `n` sits in the picture. */
export const artFrameAt = (art: ArtSource, n: number): [number, number] => [(n % ART_COLUMNS) * art.width, Math.floor(n / ART_COLUMNS) * art.height];

export const artPictureSize = (art: ArtSource): [number, number] =>
  [Math.min(art.frameOrder.length, ART_COLUMNS) * art.width, Math.ceil(art.frameOrder.length / ART_COLUMNS) * art.height];

/** All frames as RGBA pixels: visible layers, bottom first, blended. */
export function rasterise(art: ArtSource): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const [width, height] = artPictureSize(art);
  const data = new Uint8ClampedArray(width * height * 4);
  const colors = new Map(Object.entries(art.palette).map(([name, code]) => [name, [1, 3, 5, 7].map((i) => (i < code.length ? parseInt(code.slice(i, i + 2), 16) : 255))]));
  art.frameOrder.forEach((frame, n) => {
    const [left, top] = artFrameAt(art, n);
    for (const layer of art.layerOrder) {
      if (art.layers[layer].hidden) continue;
      art.frames[frame].cels[layer]?.rows.forEach((row, y) =>
        row.split(",").forEach((name, x) => {
          const [r, g, b, a] = colors.get(name)!;
          if (!a) return;
          const i = ((top + y) * width + left + x) * 4;
          const over = a / 255;
          const under = (data[i + 3] / 255) * (1 - over);
          const total = over + under;
          data[i] = (r * over + data[i] * under) / total;
          data[i + 1] = (g * over + data[i + 1] * under) / total;
          data[i + 2] = (b * over + data[i + 2] * under) / total;
          data[i + 3] = total * 255;
        }),
      );
    }
  });
  return { width, height, data };
}
