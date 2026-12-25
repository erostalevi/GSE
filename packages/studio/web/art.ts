/** Editing rules for pixel drawings. No page code, so they can be tested. */
import type { Sheet } from "@gse/runtime/formats";
import { artFrameAt, type ArtSource } from "@gse/runtime/pixels";
import type { Cell } from "./model.ts";

export type Grid = string[][];
export interface Area { x: number; y: number; w: number; h: number }

export const DEFAULT_PALETTE = ["#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070", "#38b764", "#257179",
  "#29366f", "#3b5dc9", "#41a6f6", "#73eff7", "#f4f4f4", "#94b0c2", "#566c86", "#333c57"];

/** Random, so two people adding a frame or a colour at once do not collide. */
export function newId(taken: object): string {
  for (;;) {
    const id = "k" + Math.random().toString(36).slice(2, 6);
    if (!Object.hasOwn(taken, id)) return id;
  }
}

export function newArt(width: number, height: number): ArtSource {
  const palette: ArtSource["palette"] = { "0": "#00000000" };
  for (const color of DEFAULT_PALETTE) palette[newId(palette)] = color;
  const layer = newId({});
  const frame = newId({});
  return { format: 1, kind: "pixels", width, height, palette, layers: { [layer]: { name: "base" } }, layerOrder: [layer], frames: { [frame]: { cels: {} } }, frameOrder: [frame] };
}

export const isClear = (art: ArtSource, name: string) => art.palette[name].length === 9 && art.palette[name].endsWith("00");

/** The palette name for a colour, adding it when it is new. */
export function colorName(art: ArtSource, color: string): string {
  const code = color.toLowerCase();
  const found = Object.keys(art.palette).find((name) => art.palette[name].toLowerCase() === code);
  if (found !== undefined) return found;
  const name = newId(art.palette);
  art.palette[name] = code;
  return name;
}

/** The name that erases. */
export const blankName = (art: ArtSource) => Object.keys(art.palette).find((name) => isClear(art, name)) ?? colorName(art, "#00000000");

export function readCel(art: ArtSource, frame: string, layer: string): Grid {
  const rows = art.frames[frame]?.cels[layer]?.rows;
  if (rows) return rows.map((row) => row.split(","));
  const blank = blankName(art);
  return Array.from({ length: art.height }, () => Array<string>(art.width).fill(blank));
}

/** An empty cel is not stored. */
export function writeCel(art: ArtSource, frame: string, layer: string, grid: Grid): void {
  const cels = art.frames[frame].cels;
  if (grid.every((row) => row.every((name) => isClear(art, name)))) delete cels[layer];
  else cels[layer] = { rows: grid.map((row) => row.join(",")) };
}

/** Frames are only added at the end: their place is their number elsewhere. */
export function addFrame(art: ArtSource, copyOf?: string): string {
  const id = newId(art.frames);
  art.frames[id] = copyOf ? structuredClone(art.frames[copyOf]) : { cels: {} };
  art.frameOrder.push(id);
  return id;
}

export function addLayer(art: ArtSource, name: string): string {
  const id = newId(art.layers);
  art.layers[id] = { name };
  art.layerOrder.push(id);
  return id;
}

export function removeLayer(art: ArtSource, id: string): void {
  if (art.layerOrder.length < 2) return;
  delete art.layers[id];
  art.layerOrder = art.layerOrder.filter((layer) => layer !== id);
  for (const frame of Object.values(art.frames)) delete frame.cels[id];
}

/** `by` 1 is one step up, towards the front. */
export function moveLayer(art: ArtSource, id: string, by: number): void {
  const from = art.layerOrder.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= art.layerOrder.length) return;
  art.layerOrder.splice(to, 0, ...art.layerOrder.splice(from, 1));
}

/** The point and its reflections. */
export function mirrored([x, y]: Cell, width: number, height: number, mirrorX: boolean, mirrorY: boolean): Cell[] {
  const across: Cell[] = mirrorX ? [[x, y], [width - 1 - x, y]] : [[x, y]];
  return mirrorY ? [...across, ...across.map(([a, b]): Cell => [a, height - 1 - b])] : across;
}

export function outline(a: Cell, b: Cell): [Cell, Cell][] {
  return [[a, [b[0], a[1]]], [[b[0], a[1]], b], [b, [a[0], b[1]]], [[a[0], b[1]], a]];
}

export const areaOf = ([ax, ay]: Cell, [bx, by]: Cell): Area => ({ x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx) + 1, h: Math.abs(ay - by) + 1 });

/** A copy of the grid with the area carried elsewhere; what leaves the frame is lost. */
export function moveArea(grid: Grid, area: Area, dx: number, dy: number, blank: string): Grid {
  const out = grid.map((row) => [...row]);
  const cells: [number, number, string][] = [];
  for (let y = area.y; y < area.y + area.h; y++) {
    for (let x = area.x; x < area.x + area.w; x++) {
      if (grid[y]?.[x] === undefined) continue;
      cells.push([x + dx, y + dy, grid[y][x]]);
      out[y][x] = blank;
    }
  }
  for (const [x, y, name] of cells) if (out[y]?.[x] !== undefined) out[y][x] = name;
  return out;
}

/** Colours of a `.hex` (one per line) or GIMP `.gpl` palette file. */
export function parsePalette(source: string): string[] {
  const gimp = source.startsWith("GIMP Palette");
  const found = source.split(/\r?\n/).flatMap((line) => {
    if (!gimp) {
      const hex = /^\s*#?([0-9a-f]{6}(?:[0-9a-f]{2})?)\s*$/i.exec(line)?.[1];
      return hex ? [`#${hex.toLowerCase()}`] : [];
    }
    const parts = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s|$)/.exec(line)?.slice(1).map(Number);
    return parts && parts.every((n) => n < 256) ? ["#" + parts.map((n) => n.toString(16).padStart(2, "0")).join("")] : [];
  });
  return [...new Set(found)].slice(0, 255);
}

/** The path of the drawing a sheet shows, when it is one. */
export const drawingOf = (sheet: Sheet | undefined) => (sheet?.images.length === 1 && sheet.images[0].endsWith(".art.json") ? sheet.images[0] : undefined);

export const sheetFrame = (art: ArtSource, n: number) => {
  const [x, y] = artFrameAt(art, n);
  return { i: 0, x, y, w: art.width, h: art.height };
};

/** Which drawing frame a sheet frame shows. */
export const artFrameOf = (art: ArtSource, frame: { x: number; y: number }) =>
  art.frameOrder.find((_, n) => {
    const [x, y] = artFrameAt(art, n);
    return x === frame.x && y === frame.y;
  });

export function drawingSheet(path: string, art: ArtSource): Sheet {
  return {
    format: 1, images: [path], frames: art.frameOrder.map((_, n) => sheetFrame(art, n)),
    clips: { idle: { frames: [0], fps: 8, mode: "loop" } }, anchor: [0.5, 1],
  };
}

/** A pixel drawing of one frame from RGBA pixels, or null when it has too many colours or is too large. */
export function fromPixels(width: number, height: number, data: ArrayLike<number>): ArtSource | null {
  if (width > 256 || height > 256) return null;
  const art = newArt(width, height);
  art.palette = { "0": "#00000000" };
  const names = new Map<string, string>([["#00000000", "0"]]);
  const grid: Grid = [];
  for (let y = 0; y < height; y++) {
    grid.push([]);
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const [r, g, b, a] = [data[at], data[at + 1], data[at + 2], data[at + 3]].map((n) => n.toString(16).padStart(2, "0"));
      const code = a === "00" ? "#00000000" : `#${r}${g}${b}${a === "ff" ? "" : a}`;
      let name = names.get(code);
      if (name === undefined) {
        if (names.size >= 256) return null;
        name = newId(art.palette);
        art.palette[name] = code;
        names.set(code, name);
      }
      grid[y].push(name);
    }
  }
  writeCel(art, art.frameOrder[0], art.layerOrder[0], grid);
  return art;
}
