/**
 * Three-way merges, so two people (or two windows) saving the same file both keep their
 * work. `base` is what the writer started from, `mine` what they save and `theirs` what is
 * on disk now. Returns null when the changes cannot be put together.
 */
export function mergeFile(path: string, base: string, mine: string, theirs: string): string | null {
  if (theirs === base || mine === theirs) return mine;
  if (mine === base) return theirs;
  if (!path.endsWith(".json")) return mergeLines(base, mine, theirs);
  try {
    const merged = mergeValue(JSON.parse(base), JSON.parse(mine), JSON.parse(theirs));
    return JSON.stringify(merged, null, 2) + "\n";
  } catch {
    return null;
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const hasIds = (v: unknown[]) => v.every((item) => isRecord(item) && typeof item.id === "string");

/** Both changed the same thing, so neither may be picked silently. */
class Clash extends Error {}

/** Throws when both changed one value differently. */
export function mergeValue(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(mine, theirs) || same(theirs, base)) return mine;
  if (same(mine, base)) return theirs;
  if (isRecord(mine) && isRecord(theirs)) {
    const old = isRecord(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      // A key missing on one side was removed there, or added on the other.
      if (!(key in mine) && key in old && same(old[key], theirs[key])) continue;
      if (!(key in theirs) && key in old && same(old[key], mine[key])) continue;
      out[key] = key in mine && key in theirs ? mergeValue(old[key], mine[key], theirs[key]) : (key in mine ? mine[key] : theirs[key]);
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const old = Array.isArray(base) ? base : [];
    if (hasIds(mine) && hasIds(theirs) && hasIds(old)) return mergeById(old as Item[], mine as Item[], theirs as Item[]);
    if (mine.length === theirs.length && mine.length === old.length) return mine.map((item, i) => mergeValue(old[i], item, theirs[i]));
    throw new Clash();
  }
  // A row of tiles: merge cell by cell, so painting different places both stay.
  if (typeof base === "string" && typeof mine === "string" && typeof theirs === "string" && base.includes(",")) {
    const [b, m, t] = [base.split(","), mine.split(","), theirs.split(",")];
    if (b.length === m.length && b.length === t.length) {
      return m.map((cell, i) => {
        if (cell === b[i]) return t[i];
        if (t[i] !== b[i] && t[i] !== cell) throw new Clash();
        return cell;
      }).join(",");
    }
  }
  throw new Clash();
}

type Item = Record<string, unknown> & { id: string };

function mergeById(base: Item[], mine: Item[], theirs: Item[]): Item[] {
  const old = new Map(base.map((item) => [item.id, item]));
  const ours = new Map(mine.map((item) => [item.id, item]));
  const other = new Set(theirs.map((item) => item.id));
  const out: Item[] = [];
  for (const item of theirs) {
    const local = ours.get(item.id);
    if (local) out.push(mergeValue(old.get(item.id), local, item) as Item);
    // Deleted here: gone, unless they changed it in the meantime.
    else if (!old.has(item.id) || !same(old.get(item.id), item)) out.push(item);
  }
  for (const item of mine) {
    if (!other.has(item.id) && (!old.has(item.id) || !same(old.get(item.id), item))) out.push(item);
  }
  return out;
}

/** For each line of `base`, the line of `other` it corresponds to, or -1. */
function matches(base: string[], other: string[]): number[] {
  const table = Array.from({ length: base.length + 1 }, () => new Int32Array(other.length + 1));
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = other.length - 1; j >= 0; j--) {
      table[i][j] = base[i] === other[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const found = new Array<number>(base.length).fill(-1);
  for (let i = 0, j = 0; i < base.length && j < other.length; ) {
    if (base[i] === other[j]) found[i++] = j++;
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return found;
}

const MAX_LINES = 4000;

export function mergeLines(base: string, mine: string, theirs: string): string | null {
  const [b, m, t] = [base.split("\n"), mine.split("\n"), theirs.split("\n")];
  if (Math.max(b.length, m.length, t.length) > MAX_LINES) return null;
  const inMine = matches(b, m);
  const inTheirs = matches(b, t);
  const out: string[] = [];
  let [i, j, k] = [0, 0, 0];
  while (true) {
    // The next line all three still share.
    let anchor = i;
    while (anchor < b.length && !(inMine[anchor] >= j && inTheirs[anchor] >= k)) anchor++;
    const endM = anchor < b.length ? inMine[anchor] : m.length;
    const endT = anchor < b.length ? inTheirs[anchor] : t.length;
    const [old, ours, other] = [b.slice(i, anchor), m.slice(j, endM), t.slice(k, endT)].map((part) => part.join("\n"));
    const size = [anchor - i, endM - j, endT - k];
    if (size[1] === size[0] && ours === old) out.push(...t.slice(k, endT));
    else if ((size[2] === size[0] && other === old) || (size[1] === size[2] && ours === other)) out.push(...m.slice(j, endM));
    else return null;
    if (anchor >= b.length) return out.join("\n");
    out.push(b[anchor]);
    [i, j, k] = [anchor + 1, endM + 1, endT + 1];
  }
}
