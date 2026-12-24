/** Editing rules for levels and names. No page code, so they can be tested. */
import { launch, type Fighter, type Level, type Move, type PlacedObject } from "@gse/runtime/formats";

export type Cell = [number, number];

export const readLayer = (rows: readonly string[]): number[][] => rows.map((row) => row.split(",").map(Number));
export const writeLayer = (grid: number[][]): string[] => grid.map((row) => row.join(","));

const inside = (grid: number[][], [x, y]: Cell) => y >= 0 && y < grid.length && x >= 0 && x < grid[0].length;

export function paint(grid: number[][], cell: Cell, tile: number): void {
  if (inside(grid, cell)) grid[cell[1]][cell[0]] = tile;
}

export function paintRect(grid: number[][], a: Cell, b: Cell, tile: number): void {
  for (let y = Math.min(a[1], b[1]); y <= Math.max(a[1], b[1]); y++) {
    for (let x = Math.min(a[0], b[0]); x <= Math.max(a[0], b[0]); x++) paint(grid, [x, y], tile);
  }
}

/** Replaces the connected area that has the same tile as the start. */
export function fill(grid: number[][], start: Cell, tile: number): void {
  if (!inside(grid, start)) return;
  const from = grid[start[1]][start[0]];
  if (from === tile) return;
  const queue: Cell[] = [start];
  while (queue.length) {
    const [x, y] = queue.pop()!;
    if (!inside(grid, [x, y]) || grid[y][x] !== from) continue;
    grid[y][x] = tile;
    queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
}

export function uniqueName(base: string, taken: readonly string[]): string {
  const root = base.replace(/[-_]\d+$/, "");
  for (let n = 1; ; n++) if (!taken.includes(`${root}-${n}`)) return `${root}-${n}`;
}

export function placeObject(level: Level, type: string, x: number, y: number): PlacedObject {
  const id = uniqueName(type.replaceAll("/", "-"), level.objects.map((o) => o.id));
  const object = { id, type, x: Math.round(x), y: Math.round(y) };
  level.objects.push(object);
  return object;
}

export function duplicateObject(level: Level, id: string, offset: number): PlacedObject | null {
  const found = level.objects.find((o) => o.id === id);
  if (!found) return null;
  const copy = { ...structuredClone(found), id: uniqueName(found.id, level.objects.map((o) => o.id)), x: found.x + offset };
  level.objects.push(copy);
  return copy;
}

export function newLevel(tileset: string, width = 40, height = 22): Level {
  const empty = Array.from({ length: height }, () => Array(width).fill(0));
  return {
    format: 1, width, height, tileSize: 16, color: "#10121f", backgrounds: [], tileset,
    layers: [{ name: "ground", kind: "solid", rows: writeLayer(empty) }],
    objects: [], spawns: [{ x: 64, y: 64 }, { x: 128, y: 64 }],
  };
}

/**
 * Points everything in a level or object file at a script's new name. Names are
 * relative to code/ without ".gse", e.g. "objects/spring". Returns true if changed.
 */
export function renameScript(data: unknown, from: string, to: string): boolean {
  let changed = false;
  const shared = (name: string) => (name.startsWith("shared/") ? `${name.slice("shared/".length)}.` : null);
  const before = shared(from);
  const after = shared(to);
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if (key === "code" && value === from) (record[key] = to), (changed = true);
      else if (key === "handler" && before && after && typeof value === "string" && value.startsWith(before) && !value.slice(before.length).includes(".")) {
        record[key] = after + value.slice(before.length);
        changed = true;
      } else walk(value);
    }
  };
  walk(data);
  return changed;
}

/** Paints every cell between two points, so a quick drag leaves no gaps. */
export function paintLine(grid: number[][], [ax, ay]: Cell, [bx, by]: Cell, tile: number) {
  const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
  for (let i = 0; i <= steps; i++) paint(grid, [Math.round(ax + ((bx - ax) * i) / steps), Math.round(ay + ((by - ay) * i) / steps)], tile);
}

/**
 * Where a hit at `percent` damage carries a target, while it cannot act: the same rules as
 * the game, without walls. Offsets from where it was hit, one point per tick.
 */
export function knockbackPath(move: Pick<Move, "knockback" | "damage">, target: Pick<Fighter, "weight" | "gravity" | "fall">, percent: number): [number, number][] {
  const dt = 1 / 60;
  let { vx, vy, stun } = launch(move, target.weight, percent + move.damage);
  const path: [number, number][] = [[0, 0]];
  let x = 0;
  let y = 0;
  for (let tick = 0; tick < stun; tick++) {
    vx = vx > 0 ? Math.max(0, vx - 200 * dt) : Math.min(0, vx + 200 * dt);
    vy = Math.min(vy + target.gravity * dt, target.fall);
    x += vx * dt;
    y += vy * dt;
    path.push([x, y]);
  }
  return path;
}
