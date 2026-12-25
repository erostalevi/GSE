/** Packing frames into atlas pages. Pure: sizes in, pages and places out. */
import type { AtlasBuild, Sheet, SheetClip, SheetFrame } from "@gse/runtime/formats";

export interface Piece {
  /** Stays the same across builds, so clips, boxes and tile numbers keep their frame. */
  name: string;
  w: number;
  h: number;
}
export interface Place extends Piece {
  page: number;
  x: number;
  y: number;
}
export interface Packed {
  pages: { w: number; h: number }[];
  places: Place[];
}

/**
 * Rows of falling height. The same pieces always give the same layout. `extrude` is the
 * room kept around a piece for its repeated edge, `padding` the empty pixels between.
 */
export function pack(pieces: readonly Piece[], { padding, extrude, maxSize }: Pick<AtlasBuild, "padding" | "extrude" | "maxSize">): Packed {
  const edge = extrude * 2;
  const order = [...pieces].sort((a, b) => b.h - a.h || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const tooBig = order.find((p) => p.w + edge > maxSize || p.h + edge > maxSize);
  if (tooBig) throw new Error(`${tooBig.name} is ${tooBig.w}×${tooBig.h}, too large for a ${maxSize} page`);
  // Wide enough for the widest piece and roughly square for the lot.
  const area = order.reduce((sum, p) => sum + (p.w + edge + padding) * (p.h + edge + padding), 0);
  const widest = Math.max(1, ...order.map((p) => p.w + edge));
  let width = 1;
  while (width < maxSize && (width < widest || width * width < area)) width *= 2;
  width = Math.min(width, maxSize);

  const pages: Packed["pages"] = [];
  const places: Place[] = [];
  let x = 0, y = 0, row = 0;
  for (const piece of order) {
    const w = piece.w + edge, h = piece.h + edge;
    if (!pages.length) pages.push({ w: 0, h: 0 });
    if (x + w > width) (x = 0), (y += row + padding), (row = 0);
    if (y + h > maxSize) (x = 0), (y = 0), (row = 0), pages.push({ w: 0, h: 0 });
    places.push({ ...piece, page: pages.length - 1, x: x + extrude, y: y + extrude });
    const page = pages[pages.length - 1];
    page.w = Math.max(page.w, x + w);
    page.h = Math.max(page.h, y + h);
    x += w + padding;
    row = Math.max(row, h);
  }
  return { pages, places };
}

/** What a removed piece leaves: its number stays taken until a new piece uses it. */
const blank = (): SheetFrame => ({ i: 0, x: 0, y: 0, w: 1, h: 1 });

/**
 * The sheet after a build. Frames keep their index by name; `clips` is what to add for
 * inputs that are new to the atlas, as lists of piece names.
 */
export function rebuilt(sheet: Sheet, packed: Packed, images: string[], clips: Record<string, string[]> = {}): Sheet {
  const places = new Map(packed.places.map((p) => [p.name, p]));
  const frames: (SheetFrame | null)[] = sheet.frames.map((frame) => {
    const place = frame.name ? places.get(frame.name) : undefined;
    if (!place) return null;
    places.delete(place.name);
    return { ...frame, i: place.page, x: place.x, y: place.y, w: place.w, h: place.h };
  });
  const gone = new Set(frames.flatMap((f, i) => (f ? [] : [i])));
  // New pieces take freed numbers first, in the order they were given.
  const free = [...gone];
  const index = new Map(frames.flatMap((f, i) => (f ? [[f.name!, i] as const] : [])));
  const added = new Set<number>();
  for (const place of [...places.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    const at = free.shift() ?? frames.length;
    frames[at] = { i: place.page, x: place.x, y: place.y, w: place.w, h: place.h, name: place.name };
    index.set(place.name, at);
    added.add(at);
  }

  const kept: Record<string, SheetClip> = {};
  for (const [name, clip] of Object.entries(sheet.clips ?? {})) {
    const left = clip.frames.map((frame, n) => ({ frame, event: clip.events?.[n] })).filter((item) => !gone.has(item.frame));
    if (!left.length) continue;
    const events = Object.fromEntries(left.flatMap((item, n) => (item.event ? [[String(n), item.event]] : [])));
    kept[name] = { fps: clip.fps, mode: clip.mode, frames: left.map((item) => item.frame), ...(Object.keys(events).length && { events }) };
  }
  for (const [name, pieces] of Object.entries(clips)) {
    const list = pieces.flatMap((piece) => (added.has(index.get(piece) ?? -1) ? [index.get(piece)!] : []));
    if (list.length && !kept[name]) kept[name] = { frames: list, fps: 8, mode: "loop" };
  }
  return { ...sheet, images, frames: images.length ? frames.map((f) => f ?? blank()) : [], clips: images.length ? kept : {} };
}

/** The clips that would lose frames if these pieces left the atlas. */
export function clipsUsing(sheet: Sheet, gone: (name: string) => boolean): string[] {
  return Object.entries(sheet.clips ?? {}).filter(([, clip]) => clip.frames.some((i) => gone(sheet.frames[i]?.name ?? ""))).map(([name]) => name);
}

/** What the build depended on; hashed to tell whether the pages are out of date. */
export const buildKey = (atlas: AtlasBuild, digests: readonly string[]) =>
  [atlas.padding, atlas.extrude, atlas.maxSize, ...atlas.inputs.map((path, i) => `${path}:${digests[i]}`).sort()].join("\n");

/** The name of an input, used for its frames and clip. */
export const inputName = (path: string) => path.replace(/^art\/(.+)\.art\.json$/, "$1").replace(/^assets\/(.+)\.(png|jpe?g)$/i, "$1");

export const pagePath = (atlas: string, page: number) => `assets/atlases/${atlas}-${page + 1}.png`;
