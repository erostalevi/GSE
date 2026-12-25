/**
 * The Draw screen for high resolution drawings: soft brush over PNG cels. Each stroke
 * saves a new cel file, so history and undo keep working; the sheet's atlas is then rebuilt.
 */
import type { Sheet } from "@gse/runtime/formats";
import type { RasterArt } from "@gse/runtime/pixels";
import type { App, View } from "./app.ts";
import * as ops from "./art.ts";
import { sheetPath } from "./app.ts";
import { buildAtlas } from "./atlas.ts";
import { ask, field, h, item, menu, plus, section, toast } from "./core.ts";
import { cel, flatten } from "./raster.ts";
import { chosen, clip, clipsSection, editSheet, frameIndex, sheet, spliceFrames } from "./selection.ts";

const TOOLS = { KeyB: "brush", KeyN: "pencil", KeyE: "eraser", KeyL: "line", KeyR: "rect", KeyG: "fill", KeyI: "pick", KeyV: "select" } as const;
type Tool = (typeof TOOLS)[keyof typeof TOOLS];

let app: App;
let tool: Tool = "brush";
let color = "#38b764";
let size = 24;
let opacity = 100;
let softness = 30;
let layer = "";
const view = { zoom: 0, panX: 0, panY: 0, onion: false, mirrorX: false, mirrorY: false };
let fitted = "";
const STRIP = 118;
/** A rectangle of the layer, and how far it has been dragged. */
let area: { x: number; y: number; w: number; h: number } | null = null;
let dragging: { from: [number, number]; dx: number; dy: number; moving: boolean } | null = null;

const canvas = h("canvas", { class: "fill", "aria-label": "Painting" });
/** The layer being painted, what is below and above it, and the stroke in progress. */
let held: { key: string; sheet: string; drawing: string; frame: string; layer: string; path: string | undefined; work: HTMLCanvasElement; below: HTMLCanvasElement; above: HTMLCanvasElement; rest: string } | null = null;
let stroke: { start: [number, number]; last: [number, number]; pixels: HTMLCanvasElement; erase: boolean } | null = null;
/** Saves on their way, by what they paint. */
const pending = new Map<string, number>();
let holding = 0;
const rebuilds = new Map<string, ReturnType<typeof setTimeout>>();
const tried = new Map<string, string>();

export const rasterOf = (target: App, data: Sheet | undefined): string | undefined => {
  const input = data?.atlas?.inputs.length === 1 ? data.atlas.inputs[0] : undefined;
  return input?.endsWith(".art.json") && target.project.data<RasterArt>(input)?.kind === "raster" ? input : undefined;
};
const artPath = () => rasterOf(app, sheet(app))!;
const art = () => app.project.data<RasterArt>(artPath())!;
const editArt = (change: (a: RasterArt) => void) => app.project.edit<RasterArt>(artPath(), change);
/** Sheet frames of a packed drawing are named `<drawing>/<number>`. */
const artFrame = (source: RasterArt, index: number) => {
  const name = sheet(app)?.frames[index]?.name;
  return name ? source.frameOrder[Number(name.slice(name.lastIndexOf("/") + 1)) - 1] : undefined;
};
const frameId = () => artFrame(art(), frameIndex(app));
const blank = (source: RasterArt) => h("canvas", { width: source.width, height: source.height });

const chosenKey = () => (rasterOf(app, sheet(app)) ? `${artPath()}:${frameId()}:${layer}` : "");
/** Whether the screen shows what is chosen; painting waits until it does. */
const ready = () => !!held && held.key === chosenKey();

/** Loads the layers of the current frame, unless what is on screen already matches the files. */
async function hold() {
  // Coming back to something still being written: the files are behind, so wait for them.
  if (held?.key !== chosenKey() && pending.has(chosenKey())) await saves;
  const turn = ++holding;
  if (!rasterOf(app, sheet(app))) return;
  const source = art();
  const frame = frameId();
  if (!frame) return;
  const key = chosenKey();
  const [name, drawing, painted] = [chosen.sheet, artPath(), layer];
  const path = source.frames[frame].cels[layer]?.image;
  const rest = JSON.stringify([source.layerOrder, source.layers, source.frames[frame]]);
  // While a save is on its way the files are behind the screen, not ahead of it.
  if (held?.key === key && (pending.has(key) || (held.path === path && held.rest === rest))) return;
  const work = blank(source);
  if (path) work.getContext("2d")!.drawImage(await cel(path), 0, 0);
  const part = async (ids: string[]) => {
    const target = blank(source);
    for (const id of ids) {
      const found = source.frames[frame].cels[id];
      if (found && !source.layers[id].hidden) target.getContext("2d")!.drawImage(await cel(found.image), 0, 0);
    }
    return target;
  };
  const at = source.layerOrder.indexOf(layer);
  const [below, above] = [await part(source.layerOrder.slice(0, at)), await part(source.layerOrder.slice(at + 1))];
  // Something else was chosen, or loaded, while the pictures were decoding.
  if (turn !== holding || key !== chosenKey()) return;
  if (held?.key !== key) area = null;
  held = { key, sheet: name, drawing, frame, layer: painted, path, work, below, above, rest };
  paintScreen();
}

/** The painted layer with the stroke in progress on it. */
function current(): HTMLCanvasElement {
  if (area && dragging?.moving) return moved(area, dragging.dx, dragging.dy);
  if (!stroke) return held!.work;
  const out = h("canvas", { width: held!.work.width, height: held!.work.height });
  const context = out.getContext("2d")!;
  context.drawImage(held!.work, 0, 0);
  context.globalAlpha = tool === "pencil" ? 1 : opacity / 100;
  context.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
  context.drawImage(stroke.pixels, 0, 0);
  return out;
}

/** The layer with the selected pixels taken elsewhere, or dropped when `dx` is null. */
function moved(of: NonNullable<typeof area>, dx: number | null, dy = 0): HTMLCanvasElement {
  const out = h("canvas", { width: held!.work.width, height: held!.work.height });
  const context = out.getContext("2d")!;
  context.drawImage(held!.work, 0, 0);
  context.clearRect(of.x, of.y, of.w, of.h);
  if (dx !== null) context.drawImage(held!.work, of.x, of.y, of.w, of.h, of.x + dx, of.y + dy, of.w, of.h);
  return out;
}

function keepLayer(picture: HTMLCanvasElement) {
  const context = held!.work.getContext("2d")!;
  context.clearRect(0, 0, held!.work.width, held!.work.height);
  context.drawImage(picture, 0, 0);
  paintScreen();
  save();
}

const origin = (source: RasterArt): [number, number] => [
  (canvas.width - source.width * view.zoom) / 2 + view.panX,
  (canvas.height - STRIP - source.height * view.zoom) / 2 + view.panY,
];

let onionPicture: { key: string; picture: HTMLCanvasElement } | null = null;
function paintScreen() {
  if (!app || !held || !rasterOf(app, sheet(app))) return;
  const source = art();
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  if (!ready()) return;
  if (fitted !== chosen.sheet) {
    fitted = chosen.sheet;
    view.zoom = Math.min((rect.width - 180) / source.width, (rect.height - STRIP - 40) / source.height);
    view.panX = view.panY = 0;
  }
  const label = document.getElementById("paint-zoom");
  if (label) label.textContent = `${Math.round(view.zoom * 100)}%`;
  const context = canvas.getContext("2d")!;
  const [left, top] = origin(source);
  const w = source.width * view.zoom, ht = source.height * view.zoom;
  context.fillStyle = "#232332";
  context.fillRect(left, top, w, ht);
  const clipped = clip(app);
  if (view.onion && clipped && clipped.frames.length > 1) {
    const id = artFrame(source, clipped.frames[(chosen.position + clipped.frames.length - 1) % clipped.frames.length]);
    const key = id ? JSON.stringify(source.frames[id]) : "";
    if (id && onionPicture?.key !== key) void flatten(source, id).then((picture) => ((onionPicture = { key, picture }), paintScreen()));
    else if (onionPicture) {
      context.globalAlpha = 0.3;
      context.drawImage(onionPicture.picture, left, top, w, ht);
      context.globalAlpha = 1;
    }
  }
  context.drawImage(held.below, left, top, w, ht);
  if (!source.layers[layer].hidden) context.drawImage(current(), left, top, w, ht);
  context.drawImage(held.above, left, top, w, ht);
  if (area) {
    context.setLineDash([6, 4]);
    context.strokeStyle = "#ffb03a";
    context.strokeRect(left + (area.x + (dragging?.moving ? dragging.dx : 0)) * view.zoom, top + (area.y + (dragging?.moving ? dragging.dy : 0)) * view.zoom, area.w * view.zoom, area.h * view.zoom);
    context.setLineDash([]);
  }
  context.strokeStyle = "#3a3a4e";
  context.strokeRect(left - 0.5, top - 0.5, w + 1, ht + 1);
}

function at(event: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  const [left, top] = origin(art());
  return [(event.clientX - rect.left - left) / view.zoom, (event.clientY - rect.top - top) / view.zoom];
}

const places = ([x, y]: [number, number]): [number, number][] => {
  const { width, height } = held!.work;
  const across: [number, number][] = view.mirrorX ? [[x, y], [width - x, y]] : [[x, y]];
  return view.mirrorY ? [...across, ...across.map(([a, b]): [number, number] => [a, height - b])] : across;
};

/** One round dab; soft brushes fade from the middle out, the pencil is hard edged. */
function dab(context: CanvasRenderingContext2D, point: [number, number]) {
  for (const [x, y] of places(point)) {
    const radius = Math.max(0.5, size / 2);
    if (tool === "pencil" || !softness) context.fillStyle = color;
    else {
      const gradient = context.createRadialGradient(x, y, radius * (1 - softness / 100), x, y, radius);
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, `${color.slice(0, 7)}00`);
      context.fillStyle = gradient;
    }
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }
}

function line(context: CanvasRenderingContext2D, a: [number, number], b: [number, number]) {
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.max(1, size / 8)));
  for (let i = 0; i <= steps; i++) dab(context, [a[0] + ((b[0] - a[0]) * i) / steps, a[1] + ((b[1] - a[1]) * i) / steps]);
}

function drag(point: [number, number], shift: boolean) {
  const s = stroke!;
  const context = s.pixels.getContext("2d")!;
  if (tool === "line" || tool === "rect") {
    context.clearRect(0, 0, s.pixels.width, s.pixels.height);
    const [a, b] = [s.start, point];
    if (tool === "line") line(context, a, b);
    else if (shift) {
      context.fillStyle = color;
      context.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
    } else for (const [from, to] of ops.outline(a, b)) line(context, from, to);
  } else line(context, s.last, point);
  s.last = point;
}

/** Replaces the area of one colour around a point, on the layer only. */
function floodFill(target: HTMLCanvasElement, [px, py]: [number, number]) {
  const context = target.getContext("2d")!;
  const { width, height } = target;
  const [x0, y0] = [Math.floor(px), Math.floor(py)];
  if (x0 < 0 || y0 < 0 || x0 >= width || y0 >= height) return;
  const picture = context.getImageData(0, 0, width, height);
  const pixels = new Uint32Array(picture.data.buffer);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const next = ((Math.round(opacity * 2.55) << 24) | (b << 16) | (g << 8) | r) >>> 0;
  const from = pixels[y0 * width + x0];
  if (from === next) return;
  const queue = [y0 * width + x0];
  pixels[queue[0]] = next;
  while (queue.length) {
    const i = queue.pop()!;
    const x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j >= 0 && j < pixels.length && pixels[j] === from) (pixels[j] = next), queue.push(j);
    }
  }
  context.putImageData(picture, 0, 0);
}

let saves: Promise<unknown> = Promise.resolve();
/** Strokes are written one after another, to what they were painted on. */
function save() {
  const target = held;
  if (!target) return;
  pending.set(target.key, (pending.get(target.key) ?? 0) + 1);
  saves = saves.then(() => write(target)).then((file) => {
    const drawn = app.project.data<RasterArt>(target.drawing)!;
    target.path = file;
    target.rest = JSON.stringify([drawn.layerOrder, drawn.layers, drawn.frames[target.frame]]);
  }).catch((error: Error) => toast(error.message, true)).finally(() => {
    const left = pending.get(target.key)! - 1;
    if (left) pending.set(target.key, left);
    else pending.delete(target.key);
  });
}

/** Writes the layer as a new cel file and points the drawing at it. */
async function write({ drawing, frame, layer: painted, work, sheet: name }: NonNullable<typeof held>): Promise<string> {
  const folder = drawing.slice("art/".length, -".art.json".length);
  const blob = await new Promise<Blob | null>((resolve) => work.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("that picture cannot be saved");
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].slice(0, 4).map((n) => n.toString(16).padStart(2, "0")).join("");
  const file = `art/${folder}/${frame}-${painted}-${digest}.png`;
  if (!app.project.overview.files.includes(file)) await app.project.upload(file, blob);
  await app.project.edit<RasterArt>(drawing, (a) => {
    // The frame may have been removed while its picture was being written.
    if (a.frames[frame]) a.frames[frame].cels[painted] = { image: file };
  });
  scheduleBuild(name);
  return file;
}

/** Rebuilds the pages games load, a moment after a sheet's drawing stops changing. */
function scheduleBuild(name: string) {
  clearTimeout(rebuilds.get(name));
  rebuilds.set(name, setTimeout(() => {
    rebuilds.delete(name);
    void buildAtlas(app, name).catch((error: Error) => toast(error.message, true));
  }, 1500));
}

let panning: [number, number] | null = null;
canvas.addEventListener("pointerdown", (event) => {
  if (!held || !ready()) return;
  canvas.setPointerCapture(event.pointerId);
  if (event.button === 1) return void (panning = [event.clientX - view.panX, event.clientY - view.panY]);
  if (event.button !== 0) return;
  const point = at(event);
  if (tool === "pick" || event.altKey) {
    const seen = blank(art()).getContext("2d")!;
    for (const part of [held.below, held.work, held.above]) seen.drawImage(part, 0, 0);
    const [r, g, b, a] = seen.getImageData(point[0], point[1], 1, 1).data;
    if (a) (color = "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")), app.render();
    return;
  }
  if (app.project.overview.guest?.readOnly) return;
  if (tool === "select") {
    const inside = !!area && point[0] >= area.x && point[0] < area.x + area.w && point[1] >= area.y && point[1] < area.y + area.h;
    dragging = { from: point, dx: 0, dy: 0, moving: inside };
    if (!inside) area = null;
    return paintScreen();
  }
  if (art().layers[layer].hidden) return toast("That layer is hidden", true);
  if (tool === "fill") {
    floodFill(held.work, point);
    paintScreen();
    return save();
  }
  stroke = { start: point, last: point, pixels: blank(art()), erase: tool === "eraser" };
  drag(point, event.shiftKey);
  paintScreen();
});
canvas.addEventListener("pointermove", (event) => {
  if (panning) {
    [view.panX, view.panY] = [event.clientX - panning[0], event.clientY - panning[1]];
    return paintScreen();
  }
  if (dragging) {
    const to = at(event);
    if (dragging.moving) [dragging.dx, dragging.dy] = [Math.round(to[0] - dragging.from[0]), Math.round(to[1] - dragging.from[1])];
    else {
      const { width, height } = held!.work;
      const clamp = (n: number, most: number) => Math.max(0, Math.min(most, Math.round(n)));
      const [x0, x1] = [clamp(dragging.from[0], width), clamp(to[0], width)].sort((a, b) => a - b);
      const [y0, y1] = [clamp(dragging.from[1], height), clamp(to[1], height)].sort((a, b) => a - b);
      area = x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
    }
    return paintScreen();
  }
  if (!stroke) return;
  drag(at(event), event.shiftKey);
  paintScreen();
});
function release() {
  panning = null;
  if (dragging && held) {
    const { moving, dx, dy } = dragging;
    dragging = null;
    if (!moving || !area || (!dx && !dy)) return paintScreen();
    const picture = moved(area, dx, dy);
    area = { ...area, x: area.x + dx, y: area.y + dy };
    return keepLayer(picture);
  }
  if (!stroke || !held) return;
  if (!ready()) return void (stroke = null);
  const merged = current();
  stroke = null;
  const context = held.work.getContext("2d")!;
  context.clearRect(0, 0, held.work.width, held.work.height);
  context.drawImage(merged, 0, 0);
  paintScreen();
  save();
}
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);
canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) view.zoom *= event.deltaY < 0 ? 1.1 : 1 / 1.1;
  else (view.panX -= event.deltaX), (view.panY -= event.deltaY);
  paintScreen();
}, { passive: false });
new ResizeObserver(() => paintScreen()).observe(canvas);

export function paintKey(target: App, event: KeyboardEvent) {
  app = target;
  // Switching in the middle of a drag would put the pixels somewhere else.
  if (event.metaKey || event.ctrlKey || stroke || dragging) return;
  const next = TOOLS[event.code as keyof typeof TOOLS];
  const count = clip(app)?.frames.length ?? 1;
  if (area && ready() && (event.code === "Delete" || event.code === "Backspace") && !app.project.overview.guest?.readOnly) return (event.preventDefault(), keepLayer(moved(area, null)));
  if (event.code === "Escape") return ((area = null), paintScreen());
  if (next) (tool = next), next !== "select" && (area = null);
  else if (event.code === "BracketLeft" || event.code === "BracketRight") chosen.position = (chosen.position + (event.code === "BracketLeft" ? count - 1 : 1)) % count;
  else return;
  event.preventDefault();
  app.render();
}

async function newFrame(copy: boolean) {
  const source = art();
  if (source.frameOrder.length >= 256) return toast("A drawing holds 256 frames", true);
  const from = copy ? frameId() : undefined;
  const number = source.frameOrder.length + 1;
  const [name, playingName] = [chosen.sheet, chosen.clip];
  const position = chosen.position + 1;
  await editArt((a) => {
    const id = ops.newId(a.frames);
    a.frames[id] = from ? structuredClone(a.frames[from]) : { cels: {} };
    a.frameOrder.push(id);
  });
  await buildAtlas(app, name);
  await app.project.edit<Sheet>(sheetPath(name), (s) => {
    const index = s.frames.findIndex((f) => f.name?.endsWith(`/${number}`));
    const playing = s.clips?.[playingName];
    if (!playing || index < 0) return;
    spliceFrames(playing, position, 0, undefined, index);
    if (chosen.sheet === name && chosen.clip === playingName) chosen.position = position;
  });
}

function thumbnail(source: RasterArt, index: number, style: string) {
  const node = h("canvas", { width: 96, height: Math.max(1, Math.round((96 * source.height) / source.width)), style });
  const id = artFrame(source, index);
  if (id) void flatten(source, id).then((picture) => node.getContext("2d")!.drawImage(picture, 0, 0, node.width, node.height));
  return node;
}

function strip(source: RasterArt) {
  const playing = clip(app);
  const shown = playing ? playing.frames : (sheet(app)?.frames ?? []).map((_, i) => i);
  return h("div", { class: "strip", style: "position:absolute;left:0;right:0;bottom:0" }, shown.map((index, n) => {
    const button = h("button", { "aria-pressed": String(n === chosen.position), onClick: () => ((chosen.position = n), app.render()) },
      thumbnail(source, index, "height:64px;max-width:96px;object-fit:contain"), String(n + 1));
    button.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (playing && playing.frames.length > 1) menu(e.clientX, e.clientY, `Frame ${n + 1}`, [{ label: "Remove from clip", danger: true, run: () => {
        chosen.position = 0;
        void editSheet(app, (s) => spliceFrames(s.clips[chosen.clip], n, 1));
      } }]);
    });
    return button;
  }),
  h("button", { style: "width:78px;justify-content:center", onClick: () => void newFrame(false) }, "+ frame"),
  h("button", { style: "width:78px;justify-content:center", onClick: () => void newFrame(true) }, "duplicate"));
}

function layerItem(source: RasterArt, id: string) {
  const entry = source.layers[id];
  const name = chosen.sheet;
  const toggle = () => void editArt((a) => {
    if (a.layers[id].hidden) delete a.layers[id].hidden;
    else a.layers[id].hidden = true;
  }).then(() => scheduleBuild(name));
  const node = item([h("span", { onClick: (e: Event) => (e.stopPropagation(), toggle()) }, entry.hidden ? "○ " : "◉ "), entry.name], id === layer, () => ((layer = id), app.render()), entry.hidden ? "hidden" : undefined);
  const move = (by: number) => void editArt((a) => {
    const from = a.layerOrder.indexOf(id);
    if (from + by >= 0 && from + by < a.layerOrder.length) a.layerOrder.splice(from + by, 0, ...a.layerOrder.splice(from, 1));
  }).then(() => scheduleBuild(name));
  node.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    menu(e.clientX, e.clientY, entry.name, [
      { label: "Rename", run: async () => {
        const name = await ask("Name of the layer", entry.name);
        if (name) void editArt((a) => (a.layers[id].name = name.slice(0, 40)));
      } },
      { label: entry.hidden ? "Show" : "Hide", run: toggle },
      { label: "Move up", run: () => move(1) },
      { label: "Move down", run: () => move(-1) },
      { label: "Delete", danger: true, run: () => void editArt((a) => {
        if (a.layerOrder.length < 2) return;
        delete a.layers[id];
        a.layerOrder = a.layerOrder.filter((l) => l !== id);
        for (const frame of Object.values(a.frames)) delete frame.cels[id];
      }).then(() => scheduleBuild(name)) },
    ]);
  });
  return node;
}

export function paintView(target: App, left: Node[]): View {
  app = target;
  const source = art();
  const data = sheet(app)!;
  if (!source.layers[layer]) layer = source.layerOrder[source.layerOrder.length - 1];
  const press = (label: string, on: boolean, run: () => void) => h("button", { "aria-pressed": String(on), onClick: () => (run(), app.render()) }, label);
  const tools = h("div", { class: "float tools" }, Object.entries(TOOLS).map(([code, name]) => press(`${code.slice(3)} ${name}`, tool === name, () => (tool = name))),
    press("mirrorX", view.mirrorX, () => (view.mirrorX = !view.mirrorX)), press("mirrorY", view.mirrorY, () => (view.mirrorY = !view.mirrorY)));
  const zoomBar = h("div", { class: "float zoom" }, h("button", { onClick: () => ((view.zoom /= 1.25), paintScreen()) }, "−"), h("span", { class: "mono", id: "paint-zoom" }, ""),
    h("button", { onClick: () => ((view.zoom *= 1.25), paintScreen()) }, "+"), h("button", { onClick: () => ((fitted = ""), paintScreen()) }, "fit"));
  const slider = (label: string, value: number, change: (v: number) => void) =>
    h("label", { class: "field" }, h("span", {}, label), h("input", { type: "range", min: 0, max: 100, value, onChange: (e: Event) => change(Number((e.target as HTMLInputElement).value)) }));
  requestAnimationFrame(() => void hold().then(paintScreen).catch((error: Error) => toast(error.message, true)));
  const version = app.project.text(artPath())!;
  const stale = app.project.overview.problems.some((p) => p.file === sheetPath(chosen.sheet) && p.message.includes("out of date"));
  if (stale && !app.project.overview.guest?.readOnly && !pending.size && !rebuilds.has(chosen.sheet) && tried.get(chosen.sheet) !== version) {
    tried.set(chosen.sheet, version);
    scheduleBuild(chosen.sheet);
  }
  return {
    left: [...left, clipsSection(app, () => app.render()),
      section("Layers", plus("New layer", async () => {
        const name = await ask("Name of the layer", `layer ${source.layerOrder.length + 1}`, "Create");
        if (name && source.layerOrder.length < 16) void editArt((a) => {
          layer = ops.newId(a.layers);
          a.layers[layer] = { name: name.slice(0, 40) };
          a.layerOrder.push(layer);
        });
      }), [...source.layerOrder].reverse().map((id) => layerItem(source, id)))],
    main: h("div", { style: "position:absolute;inset:0" }, canvas, tools, zoomBar, strip(source)),
    right: [
      section("color", null,
        field("color", color, (v: string) => {
          if (/^#[0-9a-f]{6}$/i.test(v)) color = v.toLowerCase();
          else toast("A colour is #rrggbb", true);
          app.render();
        }),
        h("div", { class: "swatches" }, ops.DEFAULT_PALETTE.map((c) => h("button", { class: "swatch", title: c, "aria-label": c, "aria-pressed": String(c === color), style: `background:${c}`, onClick: () => ((color = c), app.render()) })),
          h("input", { type: "color", class: "swatch", value: color, "aria-label": "Choose a colour", onChange: (e: Event) => ((color = (e.target as HTMLInputElement).value), app.render()) }))),
      section("brush", null,
        field("size", size, (v: number) => ((size = Math.min(1024, Math.max(1, Math.round(v)))), app.render()), { min: 1, max: 1024, step: 1 }),
        slider("opacity", opacity, (v) => (opacity = v)),
        slider("softness", softness, (v) => (softness = v))),
      section("animation", null, field("onionSkin", view.onion, (v: boolean) => ((view.onion = v), paintScreen())), thumbnail(source, frameIndex(app), "width:96px")),
      section("game", null,
        field("scale", data.scale ?? 1, (v: number) => void editSheet(app, (s) => (v === 1 ? delete s.scale : (s.scale = Math.min(64, Math.max(0.05, v))))), { min: 0.05, max: 64 }),
        field("smooth", !!data.smooth, (v: boolean) => void editSheet(app, (s) => (v ? (s.smooth = true) : delete s.smooth)))),
    ],
    status: [`frame ${chosen.position + 1}/${clip(app)?.frames.length ?? 1} · ${source.width}×${source.height}`, "B N E L R G I V · [ ] frame · alt picks · shift fills a rect · V: drag a box, drag it to move, ⌫ clears"],
    stage: true,
  };
}
