/**
 * What a game keeps between launches, in named slots: its `@saved` values and the last
 * checkpoint. A save is a file anyone can edit, so it is checked like any other input.
 */
import type { Level } from "./formats.ts";
import { createSaves, type SaveStore } from "./save.ts";

export interface Progress {
  /** `@saved` values, by scope and name. */
  values: Record<string, unknown>;
  level?: string;
  spawn?: string;
}

export const SLOT_NAME = /^[A-Za-z0-9_-]{1,30}$/;
const MAX_SLOTS = 10;
const MAX_SIZE = 200_000;
/** Where a single unversioned set of values used to be kept. */
const OLD = "gse:state";

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fresh = (): Progress => ({ values: {} });

/** The parts of a stored record this game can use. */
export function readProgress(data: unknown, levels: Record<string, Level>, report: (message: string) => void): Progress {
  if (!record(data) || !record(data.values) || JSON.stringify(data).length > MAX_SIZE) {
    report("the saved game is damaged, so this one starts fresh");
    return fresh();
  }
  const values = Object.fromEntries(Object.entries(data.values).filter(([key]) => /^(global|player):[\w$:]+$/.test(key)));
  if (data.level === undefined) return { values };
  // Values are kept even so: a renamed room should not cost a player everything.
  const level = typeof data.level === "string" && Object.hasOwn(levels, data.level) ? levels[data.level] : null;
  if (!level || (data.spawn !== undefined && !level.spawns.some((s) => s.name === data.spawn))) {
    report("the saved place no longer exists, so the game starts at the beginning");
    return { values };
  }
  return { values, level: data.level as string, ...(data.spawn !== undefined && { spawn: data.spawn as string }) };
}

export function createProgress(options: { store: SaveStore; levels: Record<string, Level>; report: (message: string) => void }) {
  const { store, levels, report } = options;
  const saves = createSaves<unknown>({ version: 1, store, defaults: () => null });
  /** Slots written by a newer version of the game: never overwritten. */
  const locked = new Set<string>();

  return {
    async load(slot: string): Promise<Progress> {
      try {
        let data = await saves.load(slot);
        if (data === null && slot === "main") {
          const old = await store.get(OLD);
          if (old !== null && old !== undefined) data = { values: old };
        }
        return data === null ? fresh() : readProgress(data, levels, report);
      } catch (error) {
        if (/newer version/.test((error as Error).message)) locked.add(slot);
        report((error as Error).message);
        return fresh();
      }
    },
    async write(slot: string, progress: Progress): Promise<void> {
      if (!SLOT_NAME.test(slot) || locked.has(slot)) return;
      if (JSON.stringify(progress).length > MAX_SIZE) return report("there is too much to save");
      const slots = await saves.slots();
      if (!slots.includes(slot) && slots.length >= MAX_SLOTS) return report(`at most ${MAX_SLOTS} saved games`);
      await saves.save(progress, slot);
    },
    async erase(slot: string): Promise<void> {
      if (!SLOT_NAME.test(slot)) return;
      locked.delete(slot);
      await saves.remove(slot);
      if (slot === "main") await store.remove(OLD);
    },
  };
}
