/** Which sheet, animation and frame the sprite screens show. */
import type { Sheet } from "@gse/runtime/formats";
import { sheetOf, sheetPath, type App } from "./app.ts";
import { askName, item, plus, section } from "./core.ts";

export const chosen = { sheet: "", clip: "", position: 0 };

export const sheet = (app: App) => sheetOf(app, chosen.sheet);
export const clip = (app: App) => sheet(app)?.clips[chosen.clip];
export const frameIndex = (app: App) => clip(app)?.frames[chosen.position] ?? clip(app)?.frames[0] ?? chosen.position;
export const editSheet = (app: App, change: (s: Sheet) => void) => app.project.edit<Sheet>(sheetPath(chosen.sheet), (s) => ((s.clips ??= {}), change(s)));

export function choose(name: string) {
  Object.assign(chosen, { sheet: name, clip: "", position: 0 });
}

/** Keeps the choice pointing at things that exist. */
export function settle(app: App): string[] {
  const sheets = app.project.list("sheets", ".sheet.json");
  if (!sheets.includes(chosen.sheet)) choose(sheets[0] ?? "");
  const clips = Object.keys(sheet(app)?.clips ?? {});
  if (!clips.includes(chosen.clip)) chosen.clip = clips[0] ?? "";
  if (chosen.position >= (clip(app)?.frames.length ?? sheet(app)?.frames.length ?? 1)) chosen.position = 0;
  return sheets;
}

export function clipsSection(app: App, changed: () => void) {
  const clips = Object.entries(sheet(app)?.clips ?? {});
  return section("Clips", plus("New animation", async () => {
    const name = await askName("Name of the new animation");
    if (!name) return;
    const first = frameIndex(app);
    Object.assign(chosen, { clip: name, position: 0 });
    void editSheet(app, (s) => (s.clips[name] = { frames: [first], fps: 8, mode: "loop" }));
  }), clips.map(([name, c]) => item(name, name === chosen.clip, () => {
    Object.assign(chosen, { clip: name, position: 0 });
    changed();
  }, `${c.frames.length} f · ${c.fps} fps`)));
}

/** Moves frame events along when frames are added, moved or removed. */
export function spliceFrames(clip: Sheet["clips"][string], at: number, remove: number, insertFrom?: number, add?: number) {
  const items = clip.frames.map((frame, i) => ({ frame, event: clip.events?.[i] }));
  if (add !== undefined) items.splice(at, 0, { frame: add, event: undefined });
  else if (insertFrom === undefined) items.splice(at, remove);
  else items.splice(at, 0, ...items.splice(insertFrom, 1));
  clip.frames = items.map((i) => i.frame);
  const events = Object.fromEntries(items.flatMap((item, i) => (item.event ? [[String(i), item.event]] : [])));
  if (Object.keys(events).length) clip.events = events;
  else delete clip.events;
}
