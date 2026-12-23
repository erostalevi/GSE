/** Only what changed between two JSON-like values. */
export type Patch =
  | ["=", unknown]
  | ["o", [string, Patch][], string[]]
  | ["a", [number, Patch][]];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function diff(before: unknown, after: unknown): Patch | null {
  if (Object.is(before, after)) return null;
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    const changes: [number, Patch][] = [];
    after.forEach((item, i) => {
      const patch = diff(before[i], item);
      if (patch) changes.push([i, patch]);
    });
    return changes.length ? ["a", changes] : null;
  }
  if (isObject(before) && isObject(after)) {
    const changes: [string, Patch][] = [];
    for (const key of Object.keys(after)) {
      const patch: Patch | null = Object.hasOwn(before, key) ? diff(before[key], after[key]) : ["=", after[key]];
      if (patch) changes.push([key, patch]);
    }
    const removed = Object.keys(before).filter((key) => !Object.hasOwn(after, key));
    return changes.length || removed.length ? ["o", changes, removed] : null;
  }
  return ["=", after];
}

export function applyPatch(before: unknown, patch: Patch): unknown {
  if (patch[0] === "=") return patch[1];
  if (patch[0] === "a") {
    const list = [...(before as unknown[])];
    for (const [i, change] of patch[1]) list[i] = applyPatch(list[i], change);
    return list;
  }
  const entries = new Map(Object.entries(before as Record<string, unknown>));
  for (const [key, change] of patch[1]) entries.set(key, applyPatch(entries.get(key), change));
  for (const key of patch[2]) entries.delete(key);
  return Object.fromEntries(entries);
}

/** Blends numbers between two snapshots. Everything else takes the newer value. */
export function interpolate(a: unknown, b: unknown, t: number): unknown {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * t;
  if (Array.isArray(a) && Array.isArray(b)) return b.map((item, i) => (i < a.length ? interpolate(a[i], item, t) : item));
  if (isObject(a) && isObject(b)) {
    return Object.fromEntries(
      Object.entries(b).map(([k, v]) => [k, Object.hasOwn(a, k) ? interpolate(a[k], v, t) : v]),
    );
  }
  return b;
}
