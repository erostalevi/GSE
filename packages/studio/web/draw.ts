/** The Draw screen: pixel tools, palette, layers and frames of a drawing. */
import type { Sheet } from "@gse/runtime/formats";
import { rasterise, type ArtSource } from "@gse/runtime/pixels";
import type { App, View } from "./app.ts";
import * as ops from "./art.ts";
import { ask, field, h, item, menu, plus, section, toast } from "./core.ts";
import { fill, paint, paintRect, type Cell } from "./model.ts";
import { chosen, clip, clipsSection, editSheet, frameIndex, sheet, spliceFrames } from "./selection.ts";
import { sheetPath } from "./app.ts";

const TOOLS = { KeyB: "pencil", KeyE: "eraser", KeyL: "line", KeyR: "rect", KeyG: "fill", KeyI: "pick", KeyV: "select" } as const;
type Tool = (typeof TOOLS)[keyof typeof TOOLS];

let app: App;
let tool: Tool = "pencil";
let color = "#38b764";
let size = 1;
let layer = "";
const view = { zoom: 0, panX: 0, panY: 0, grid: true, wrap: false, onion: false, mirrorX: false, mirrorY: false };
let selection: ops.Area | null = null;
/** A drag in progress; `grid` is the layer as it will be saved. */
let stroke: { start: Cell; last: Cell; before: ops.Grid; grid: ops.Grid; name: string; blank: string; move: ops.Area | null; palette: ArtSource["palette"] } | null = null;
let fitted = "";
/** Height of the frame strip lying over the bottom of the canvas. */
const STRIP = 118;
let timer: ReturnType<typeof setInterval> | undefined;

const canvas = h("canvas", { class: "fill", "aria-label": "Drawing" });

const artPath = () => ops.drawingOf(sheet(app));
const art = () => (artPath() ? app.project.data<ArtSource>(artPath()!) : undefined);
const editArt = (change: (a: ArtSource) => void) => app.project.edit<ArtSource>(artPath()!, change);
const frameId = () => {
  const data = sheet(app);
  const source = art();
  const frame = data?.frames[frameIndex(app)];
  return source && frame ? ops.artFrameOf(source, frame) : undefined;
};
const readOnly = () => !!app.project.overview.guest?.readOnly;

/** One frame as a picture; `override` stands in for the layer being painted. */
function frameCanvas(source: ArtSource, frame: string, override?: ops.Grid): HTMLCanvasElement {
  let shown = source.frames[frame];
  if (override) shown = { cels: { ...shown.cels, [layer]: { rows: override.map((row) => row.join(",")) } } };
  const { width, height, data } = rasterise({ ...source, frames: { [frame]: shown }, frameOrder: [frame] });
  const node = h("canvas", { width, height });
  node.getContext("2d")!.putImageData(new ImageData(data, width, height), 0, 0);
  return node;
}

/** Where the drawing's top left corner is on the screen, in canvas pixels. */
const origin = (source: ArtSource): [number, number] => [
  Math.round(canvas.width / 2 - (source.width * view.zoom) / 2 + view.panX),
  Math.round((canvas.height - STRIP) / 2 - (source.height * view.zoom) / 2 + view.panY),
];

function paintScreen() {
  const source = app && art();
  const frame = source && frameId();
  const rect = canvas.getBoundingClientRect();
  if (!source || !frame || !rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  if (fitted !== chosen.sheet) {
    fitted = chosen.sheet;
    view.zoom = Math.max(1, Math.floor(Math.min((rect.width - 180) / source.width, (rect.height - STRIP - 40) / source.height)));
    view.panX = view.panY = 0;
  }
  const label = document.getElementById("draw-zoom");
  if (label) label.textContent = `${view.zoom * 100}%`;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  const [left, top] = origin(source);
  const w = source.width * view.zoom;
  const h_ = source.height * view.zoom;
  // Checks, one per pixel, show what is transparent.
  context.fillStyle = "#1d1d29";
  context.fillRect(left, top, w, h_);
  if (view.zoom >= 4) {
    context.fillStyle = "#232332";
    for (let y = 0; y < source.height; y++) for (let x = y % 2; x < source.width; x += 2) context.fillRect(left + x * view.zoom, top + y * view.zoom, view.zoom, view.zoom);
  }
  const current = clip(app);
  if (view.onion && current && current.frames.length > 1) {
    const before = sheet(app)!.frames[current.frames[(chosen.position + current.frames.length - 1) % current.frames.length]];
    const id = before && ops.artFrameOf(source, before);
    if (id) {
      context.globalAlpha = 0.3;
      context.drawImage(frameCanvas(source, id), left, top, w, h_);
      context.globalAlpha = 1;
    }
  }
  // A stroke may use a colour the file does not have yet.
  const picture = stroke ? frameCanvas({ ...source, palette: { ...source.palette, ...stroke.palette } }, frame, stroke.grid) : frameCanvas(source, frame);
  if (view.wrap) {
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) context.drawImage(picture, left + x * w, top + y * h_, w, h_);
  } else context.drawImage(picture, left, top, w, h_);
  context.lineWidth = 1;
  if (view.grid && view.zoom >= 6) {
    context.strokeStyle = "#ffffff14";
    context.beginPath();
    for (let x = 0; x <= source.width; x++) context.moveTo(left + x * view.zoom + 0.5, top), context.lineTo(left + x * view.zoom + 0.5, top + h_);
    for (let y = 0; y <= source.height; y++) context.moveTo(left, top + y * view.zoom + 0.5), context.lineTo(left + w, top + y * view.zoom + 0.5);
    context.stroke();
  }
  context.strokeStyle = "#3a3a4e";
  context.strokeRect(left - 0.5, top - 0.5, w + 1, h_ + 1);
  if (selection) {
    context.strokeStyle = "#5fd0c5";
    context.setLineDash([4, 3]);
    context.strokeRect(left + selection.x * view.zoom + 0.5, top + selection.y * view.zoom + 0.5, selection.w * view.zoom, selection.h * view.zoom);
    context.setLineDash([]);
  }
}

function cellAt(event: MouseEvent, source: ArtSource): Cell {
  const rect = canvas.getBoundingClientRect();
  const [left, top] = origin(source);
  return [Math.floor((event.clientX - rect.left - left) / view.zoom), Math.floor((event.clientY - rect.top - top) / view.zoom)];
}

/** Every place a brush of the chosen size touches when centred on a cell. */
function dab(source: ArtSource, grid: ops.Grid, [x, y]: Cell, name: string) {
  const from = -Math.floor((size - 1) / 2);
  for (let dy = from; dy < from + size; dy++) {
    for (let dx = from; dx < from + size; dx++) {
      for (const cell of ops.mirrored([x + dx, y + dy], source.width, source.height, view.mirrorX, view.mirrorY)) paint(grid, cell, name);
    }
  }
}

function line(source: ArtSource, grid: ops.Grid, a: Cell, b: Cell, name: string) {
  const steps = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 1);
  for (let i = 0; i <= steps; i++) dab(source, grid, [Math.round(a[0] + ((b[0] - a[0]) * i) / steps), Math.round(a[1] + ((b[1] - a[1]) * i) / steps)], name);
}

/** The colour seen at a cell: the top visible layer that has one there. */
function pick(source: ArtSource, frame: string, [x, y]: Cell) {
  for (const id of [...source.layerOrder].reverse()) {
    if (source.layers[id].hidden) continue;
    const name = ops.readCel(source, frame, id)[y]?.[x];
    if (name !== undefined && !ops.isClear(source, name)) return void ((color = source.palette[name]), app.render());
  }
}

function drag(source: ArtSource, cell: Cell, shift: boolean) {
  const s = stroke!;
  if (tool === "pencil" || tool === "eraser") line(source, s.grid, s.last, cell, s.name);
  else if (tool === "line" || tool === "rect") {
    s.grid = s.before.map((row) => [...row]);
    if (tool === "line") line(source, s.grid, s.start, cell, s.name);
    else if (shift) {
      const area = ops.areaOf(s.start, cell);
      for (let y = area.y; y < area.y + area.h; y++) line(source, s.grid, [area.x, y], [area.x + area.w - 1, y], s.name);
    } else for (const [a, b] of ops.outline(s.start, cell)) line(source, s.grid, a, b, s.name);
  } else if (tool === "select") {
    if (s.move) {
      const [dx, dy] = [cell[0] - s.start[0], cell[1] - s.start[1]];
      s.grid = ops.moveArea(s.before, s.move, dx, dy, s.blank);
      selection = { ...s.move, x: s.move.x + dx, y: s.move.y + dy };
    } else selection = ops.areaOf(s.start, cell);
  }
  s.last = cell;
}

let panning: [number, number] | null = null;
canvas.addEventListener("pointerdown", (event) => {
  const source = art();
  const frame = frameId();
  if (!source || !frame) return;
  canvas.setPointerCapture(event.pointerId);
  if (event.button === 1) return void (panning = [event.clientX - view.panX, event.clientY - view.panY]);
  if (event.button !== 0) return;
  const cell = cellAt(event, source);
  if (tool === "pick" || event.altKey) return pick(source, frame, cell);
  if (readOnly()) return;
  if (source.layers[layer].hidden) return toast("That layer is hidden", true);
  // Names the palette may not have yet are chosen on a copy and saved with the stroke.
  const palette = { ...source, palette: { ...source.palette } };
  const blank = ops.blankName(palette);
  const name = tool === "eraser" ? blank : ops.colorName(palette, color);
  const before = ops.readCel(palette, frame, layer);
  const inSelection = selection && cell[0] >= selection.x && cell[1] >= selection.y && cell[0] < selection.x + selection.w && cell[1] < selection.y + selection.h;
  if (tool === "fill") {
    const grid = before.map((row) => [...row]);
    for (const at of ops.mirrored(cell, source.width, source.height, view.mirrorX, view.mirrorY)) fill(grid, at, name);
    return void save(frame, grid, { [name]: palette.palette[name], [blank]: palette.palette[blank] });
  }
  stroke = { start: cell, last: cell, before, grid: before.map((row) => [...row]), name, blank, move: tool === "select" && inSelection ? selection : null, palette: { [name]: palette.palette[name], [blank]: palette.palette[blank] } };
  drag(source, cell, event.shiftKey);
  paintScreen();
});

canvas.addEventListener("pointermove", (event) => {
  if (panning) {
    [view.panX, view.panY] = [event.clientX - panning[0], event.clientY - panning[1]];
    return paintScreen();
  }
  const source = art();
  if (!source) return;
  const cell = cellAt(event, source);
  const position = document.getElementById("draw-at");
  if (position) position.textContent = `x ${cell[0]}, y ${cell[1]} · ${color} · frame ${chosen.position + 1}/${clip(app)?.frames.length ?? 1} · ${source.width}×${source.height}`;
  if (!stroke) return;
  drag(source, cell, event.shiftKey);
  paintScreen();
});

function release() {
  panning = null;
  const done = stroke;
  const frame = frameId();
  stroke = null;
  if (!done || !frame) return;
  if (done.grid.some((row, y) => row.some((name, x) => name !== done.before[y][x]))) void save(frame, done.grid, done.palette);
  else paintScreen();
}
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

/** One stroke is one change of the file, so one step of undo. */
function save(frame: string, grid: ops.Grid, names: ArtSource["palette"]) {
  return editArt((a) => {
    for (const [name, code] of Object.entries(names)) a.palette[name] ??= code;
    ops.writeCel(a, frame, layer, grid);
  });
}

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) zoom(event.deltaY < 0 ? 1 : -1);
  else (view.panX -= event.deltaX), (view.panY -= event.deltaY), paintScreen();
}, { passive: false });

function zoom(direction: number) {
  view.zoom = Math.min(64, Math.max(1, direction > 0 ? Math.ceil(view.zoom * 1.25) : Math.floor(view.zoom / 1.25)));
  app.render();
}

new ResizeObserver(() => paintScreen()).observe(canvas);

export function drawKey(target: App, event: KeyboardEvent) {
  app = target;
  const source = art();
  // Switching in the middle of a drag would put the stroke in another frame.
  if (!source || stroke || event.metaKey || event.ctrlKey) return;
  const next = TOOLS[event.code as keyof typeof TOOLS];
  const count = clip(app)?.frames.length ?? 1;
  if (next) tool = next;
  else if (event.code === "BracketLeft" || event.code === "BracketRight") chosen.position = (chosen.position + (event.code === "BracketLeft" ? count - 1 : 1)) % count;
  else if (event.code === "Escape") selection = null;
  else if ((event.code === "Delete" || event.code === "Backspace") && selection && !readOnly()) {
    const frame = frameId();
    if (!frame) return;
    const copy = { ...source, palette: { ...source.palette } };
    const blank = ops.blankName(copy);
    const grid = ops.readCel(copy, frame, layer);
    paintRect(grid, [selection.x, selection.y], [selection.x + selection.w - 1, selection.y + selection.h - 1], blank);
    void save(frame, grid, { [blank]: copy.palette[blank] });
  } else return;
  event.preventDefault();
  app.render();
}

/** A new frame goes into the drawing, the sheet and after the current one in the clip. */
async function newFrame(copy: boolean) {
  const source = art()!;
  if (source.frameOrder.length >= 256) return toast("A drawing holds 256 frames", true);
  const from = copy ? frameId() : undefined;
  const n = source.frameOrder.length;
  const at = chosen.position + 1;
  const [name, playing] = [chosen.sheet, chosen.clip];
  let added: ReturnType<typeof ops.sheetFrame> | undefined;
  await editArt((a) => {
    ops.addFrame(a, from);
    added = ops.sheetFrame(a, n);
  });
  await app.project.edit<Sheet>(sheetPath(name), (s) => {
    const index = s.frames.push(added!) - 1;
    const current = (s.clips ??= {})[playing];
    if (current) spliceFrames(current, at, 0, undefined, index);
    if (chosen.sheet === name && chosen.clip === playing) chosen.position = current ? at : index;
  });
}

function strip(source: ArtSource, data: Sheet) {
  const current = clip(app);
  const shown = current ? current.frames : data.frames.map((_, i) => i);
  return h("div", { class: "strip", style: "position:absolute;left:0;right:0;bottom:0" }, shown.map((index, n) => {
    const id = data.frames[index] && ops.artFrameOf(source, data.frames[index]);
    const small = h("canvas", { width: source.width, height: source.height, style: "height:64px;max-width:96px;object-fit:contain" });
    if (id) small.getContext("2d")!.drawImage(frameCanvas(source, id), 0, 0);
    return h("button", { "aria-pressed": String(n === chosen.position), draggable: "true",
      onClick: () => ((chosen.position = n), app.render()),
      onDragstart: (e: DragEvent) => e.dataTransfer?.setData("text/plain", String(n)),
      onDragover: (e: DragEvent) => e.preventDefault(),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const from = Number(e.dataTransfer?.getData("text/plain"));
        if (current && Number.isInteger(from)) void editSheet(app, (s) => spliceFrames(s.clips[chosen.clip], n, 0, from));
      },
      onContextmenu: (e: MouseEvent) => {
        e.preventDefault();
        if (current && current.frames.length > 1) menu(e.clientX, e.clientY, `Frame ${n + 1}`, [{ label: "Remove from clip", danger: true, run: () => {
          chosen.position = 0;
          void editSheet(app, (s) => spliceFrames(s.clips[chosen.clip], n, 1));
        } }]);
      },
    }, small, String(n + 1));
  }),
  h("button", { style: "width:78px;justify-content:center", onClick: () => void newFrame(false) }, "+ frame"),
  h("button", { style: "width:78px;justify-content:center", onClick: () => void newFrame(true) }, "duplicate"));
}

/** The animation at 1x, 2x and 4x, as far as they fit. */
function previews(source: ArtSource, data: Sheet) {
  const scales = [1, 2, 4].filter((n) => n === 1 || source.width * n <= 100);
  const targets = scales.map((n) => h("canvas", { width: source.width, height: source.height, style: `width:${Math.min(256, source.width * n)}px;image-rendering:pixelated` }));
  let step = 0;
  const show = () => {
    const current = clip(app);
    const frames = current?.frames ?? [frameIndex(app)];
    const frame = data.frames[frames[step++ % frames.length]];
    const id = frame && ops.artFrameOf(source, frame);
    if (!id) return;
    const picture = frameCanvas(source, id);
    for (const target of targets) {
      const context = target.getContext("2d")!;
      context.clearRect(0, 0, source.width, source.height);
      context.drawImage(picture, 0, 0);
    }
  };
  show();
  clearInterval(timer);
  timer = setInterval(() => (targets[0].isConnected ? show() : clearInterval(timer)), 1000 / (clip(app)?.fps ?? 8));
  return h("div", { class: "row", style: "padding:8px;background:var(--well);border:1px solid var(--line);border-radius:8px;gap:16px;align-items:flex-end" }, targets);
}

function layerItem(source: ArtSource, id: string) {
  const entry = source.layers[id];
  const toggle = () => void editArt((a) => {
    if (a.layers[id].hidden) delete a.layers[id].hidden;
    else a.layers[id].hidden = true;
  });
  const node = item([h("span", { title: "Show or hide", onClick: (e: Event) => (e.stopPropagation(), toggle()) }, entry.hidden ? "○ " : "◉ "), entry.name], id === layer, () => ((layer = id), app.render()), entry.hidden ? "hidden" : undefined);
  node.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    menu(e.clientX, e.clientY, entry.name, [
      { label: "Rename", run: async () => {
        const name = await ask("Name of the layer", entry.name);
        if (name) void editArt((a) => (a.layers[id].name = name.slice(0, 40)));
      } },
      { label: entry.hidden ? "Show" : "Hide", run: toggle },
      { label: "Move up", run: () => void editArt((a) => ops.moveLayer(a, id, 1)) },
      { label: "Move down", run: () => void editArt((a) => ops.moveLayer(a, id, -1)) },
      { label: "Delete", danger: true, run: () => void editArt((a) => ops.removeLayer(a, id)) },
    ]);
  });
  return node;
}

const picker = h("input", { type: "file", accept: ".hex,.gpl,.txt", hidden: true, onChange: async () => {
  const file = picker.files?.[0];
  picker.value = "";
  if (!file) return;
  const colors = file.size < 100_000 ? ops.parsePalette(await file.text()) : [];
  if (!colors.length) return toast("No colours found in that file", true);
  if (Object.keys(art()!.palette).length + colors.length > 256) return toast("A palette holds 256 colours", true);
  void editArt((a) => { for (const code of colors) ops.colorName(a, code); });
} });

/** The Draw screen for the chosen sheet, which shows a drawing. */
export function drawView(target: App, left: Node[]): View {
  app = target;
  const source = art()!;
  const data = sheet(app)!;
  if (!source.layers[layer]) layer = source.layerOrder[source.layerOrder.length - 1];
  const toggle = (label: string, key: "grid" | "wrap" | "mirrorX" | "mirrorY") =>
    h("button", { "aria-pressed": String(view[key]), onClick: () => ((view[key] = !view[key]), app.render()) }, label);
  const tools = h("div", { class: "float tools" }, Object.entries(TOOLS).map(([code, name]) =>
    h("button", { "aria-pressed": String(tool === name), onClick: () => ((tool = name), app.render()) }, `${code.slice(3)} ${name}`)),
    toggle("mirrorX", "mirrorX"), toggle("mirrorY", "mirrorY"));
  const zoomBar = h("div", { class: "float zoom" }, h("button", { onClick: () => zoom(-1) }, "−"), h("span", { class: "mono", id: "draw-zoom" }, `${view.zoom * 100}%`), h("button", { onClick: () => zoom(1) }, "+"), toggle("grid", "grid"), toggle("tile 3×3", "wrap"));
  const swatches = Object.values(source.palette).filter((c) => !(c.length === 9 && c.endsWith("00"))).map((c) =>
    h("button", { class: "swatch", title: c, "aria-label": c, "aria-pressed": String(c === color), style: `background:${c}`, onClick: () => ((color = c), app.render()) }));
  requestAnimationFrame(paintScreen);
  return {
    left: [...left, clipsSection(app, () => app.render()),
      section("Layers", plus("New layer", async () => {
        const name = await ask("Name of the layer", `layer ${source.layerOrder.length + 1}`, "Create");
        if (name && source.layerOrder.length < 16) void editArt((a) => (layer = ops.addLayer(a, name.slice(0, 40))));
      }), [...source.layerOrder].reverse().map((id) => layerItem(source, id)))],
    main: h("div", { style: "position:absolute;inset:0" }, canvas, tools, zoomBar, strip(source, data)),
    right: [
      section("color", null,
        field("color", color, (v: string) => {
          if (/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v)) color = v.toLowerCase();
          else toast("A colour is #rrggbb", true);
          app.render();
        }),
        h("div", { class: "swatches" }, swatches,
          h("input", { type: "color", class: "swatch", value: color.slice(0, 7), title: "Choose a colour", "aria-label": "Choose a colour", onChange: (e: Event) => ((color = (e.target as HTMLInputElement).value), app.render()) })),
        h("div", { class: "row" },
          h("button", { class: "outline", onClick: () => void editArt((a) => void ops.colorName(a, color)) }, "add"),
          h("button", { class: "outline", onClick: () => picker.click() }, "import .hex / .gpl"), picker)),
      section("brush", null, field("size", size, (v: number) => ((size = Math.min(16, Math.max(1, Math.round(v)))), app.render()), { min: 1, max: 16, step: 1 })),
      section("animation", null, field("onionSkin", view.onion, (v: boolean) => ((view.onion = v), paintScreen())), previews(source, data)),
      section("game", null,
        field("scale", data.scale ?? 1, (v: number) => void editSheet(app, (s) => (v === 1 ? delete s.scale : (s.scale = Math.min(64, Math.max(0.05, v))))), { min: 0.05, max: 64 }),
        field("smooth", !!data.smooth, (v: boolean) => void editSheet(app, (s) => (v ? (s.smooth = true) : delete s.smooth)))),
    ],
    status: [h("span", { id: "draw-at" }, `${color} · frame ${chosen.position + 1}/${clip(app)?.frames.length ?? 1} · ${source.width}×${source.height}`), "B E L R G I V · [ ] frame · alt picks · shift fills a rect · right click a layer or frame"],
    stage: true,
  };
}
