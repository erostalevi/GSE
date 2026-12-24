/**
 * In-game building, for games that opt in: players paint tiles and place the objects
 * marked `placeable`. A player's level is data only (tile numbers, object types and
 * positions), so it can be shared without ever bringing code along.
 */
import { parseLevel, parseRows, type Level, type ObjectType } from "./formats.ts";

export interface PlayerLevel {
  format: 1;
  layers: Record<string, string[]>;
  objects: { id?: string; type: string; x: number; y: number }[];
}

export const MAX_OBJECTS = 500;

export function toPlayerLevel(level: Level): PlayerLevel {
  return {
    format: 1,
    layers: Object.fromEntries(level.layers.map((l) => [l.name, [...l.rows]])),
    objects: level.objects.map((o) => ({ id: o.id, type: o.type, x: o.x, y: o.y })),
  };
}

/**
 * The author's level with a player's changes on it. Anything the player file says beyond
 * tiles and positions is ignored; objects the author did not place must be `placeable`.
 */
export function applyPlayerLevel(base: Level, data: unknown, types: Record<string, ObjectType>, tiles: number): Level {
  const input = data as PlayerLevel | null;
  if (input?.format !== 1 || typeof input.layers !== "object" || !input.layers || !Array.isArray(input.objects)) {
    throw new Error("this is not a player level");
  }
  if (input.objects.length > MAX_OBJECTS) throw new Error(`a level holds at most ${MAX_OBJECTS} objects`);
  const layers = base.layers.map((layer) => {
    const rows = Object.hasOwn(input.layers, layer.name) ? input.layers[layer.name] : layer.rows;
    if (!Array.isArray(rows) || rows.length !== base.height || rows.some((r) => typeof r !== "string" || r.length > base.width * 6)) {
      throw new Error(`the layer "${layer.name}" does not fit this level`);
    }
    if (parseRows(rows, base.width, base.height, layer.name).some((tile) => tile > tiles)) throw new Error("there is no such tile");
    return { ...layer, rows };
  });
  const authored = new Map(base.objects.map((o) => [o.id, o]));
  const used = new Set<string>();
  const inside = (value: unknown, max: number) => typeof value === "number" && Number.isFinite(value) && value >= -max && value <= max * 2;
  let next = 0;
  const objects = input.objects.map((o) => {
    if (!o || !inside(o.x, base.width * base.tileSize) || !inside(o.y, base.height * base.tileSize)) throw new Error("an object is outside the level");
    const original = typeof o.id === "string" ? authored.get(o.id) : undefined;
    if (original && original.type === o.type && !used.has(original.id)) {
      used.add(original.id);
      return { ...original, x: o.x, y: o.y };
    }
    if (!Object.hasOwn(types, o.type) || !types[o.type].placeable) throw new Error(`players cannot place "${String(o.type)}"`);
    let id = "";
    while (!id || authored.has(id)) id = `made-${++next}`;
    return { id, type: o.type, x: o.x, y: o.y };
  });
  return parseLevel({ ...base, layers, objects }, "player level");
}
