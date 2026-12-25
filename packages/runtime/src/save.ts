/** Save files: named slots, a data version with migrations, and delayed autosave. */
import { embedded } from "./embed.ts";
import { isNative, storage } from "./native.ts";

export interface SaveStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
  remove(key: string): Promise<unknown>;
  keys(): Promise<string[]>;
}

/** The app's data folder in a GSE window; localStorage in a plain browser. */
export function defaultStore(): SaveStore {
  if (isNative()) return storage;
  // Several games may share one web site, so each keeps to its own keys.
  const own = embedded() ? `gse:${embedded()!.name}:` : "";
  return {
    async get(key) {
      const text = localStorage.getItem(own + key);
      return text === null ? null : JSON.parse(text);
    },
    async set(key, value) {
      localStorage.setItem(own + key, JSON.stringify(value));
    },
    async remove(key) {
      localStorage.removeItem(own + key);
    },
    async keys() {
      return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(own)).map((k) => k.slice(own.length));
    },
  };
}

export interface SaveOptions<T> {
  /** Raise when the shape of the data changes, and handle the old one in `migrate`. */
  version: number;
  defaults: () => T;
  migrate?: (data: unknown, from: number) => T;
  store?: SaveStore;
  autosaveMs?: number;
}

const PREFIX = "save:";

export function createSaves<T>(options: SaveOptions<T>) {
  const store = options.store ?? defaultStore();
  const pending = new Map<string, { data: T; timer: ReturnType<typeof setTimeout> }>();
  let queue: Promise<unknown> = Promise.resolve();

  const write = (slot: string, data: T) => {
    const record = { version: options.version, savedAt: new Date().toISOString(), data };
    // One write at a time, in order; a failure does not block the next.
    const done = queue.then(() => store.set(PREFIX + slot, record));
    queue = done.catch(() => {});
    return done.then(() => {});
  };

  return {
    async load(slot = "main"): Promise<T> {
      const record = (await store.get(PREFIX + slot)) as { version?: number; data?: unknown } | null;
      if (!record || record.data === undefined) return options.defaults();
      const from = record.version ?? 0;
      if (from === options.version) return record.data as T;
      if (from > options.version) throw new Error("this save was made by a newer version of the game");
      if (!options.migrate) return options.defaults();
      return options.migrate(record.data, from);
    },
    save(data: T, slot = "main"): Promise<void> {
      clearTimeout(pending.get(slot)?.timer);
      pending.delete(slot);
      return write(slot, structuredClone(data));
    },
    /** Call as often as you like; writes at most once per interval, with the latest data. */
    autosave(data: T, slot = "main", onError: (error: unknown) => void = console.error) {
      const waiting = pending.get(slot);
      if (waiting) return void (waiting.data = data);
      const entry = {
        data,
        timer: setTimeout(() => {
          pending.delete(slot);
          write(slot, structuredClone(entry.data)).catch(onError);
        }, options.autosaveMs ?? 2000),
      };
      pending.set(slot, entry);
    },
    /** Writes what autosave still holds. Call before quitting. */
    async flush(): Promise<void> {
      const waiting = [...pending];
      pending.clear();
      await Promise.all(waiting.map(([slot, { data, timer }]) => (clearTimeout(timer), write(slot, structuredClone(data)))));
      await queue;
    },
    async slots(): Promise<string[]> {
      return (await store.keys()).filter((k) => k.startsWith(PREFIX)).map((k) => k.slice(PREFIX.length));
    },
    async remove(slot: string): Promise<void> {
      await store.remove(PREFIX + slot);
    },
  };
}
