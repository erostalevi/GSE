/** The level editor: layers, objects, the canvas and the inspector. */
import { frameSize, type Level, type ObjectType, type PlacedObject, type Sheet } from "@gse/runtime/formats";
import { currentLevel, editLevel, levelPath, openScript, selectedObject, sheetOf, typeOf, typePath, type App, type View } from "./app.ts";
import { api, askName, choose, field, h, image, item, menu, picture as sheetPicture, plus, section, toast } from "./core.ts";
import { eventsPanel } from "./events.ts";
import { setCursor, status as collab } from "./invite.ts";
import { duplicateObject, fill, newLevel, paint, paintLine, paintRect, placeObject, readLayer, writeLayer, type Cell } from "./model.ts";

const TOOLS = ["Select", "Brush", "Rectangle", "Fill", "Eraser", "Picker"] as const;
const KEYS = ["V", "B", "R", "G", "E", "I"];

let tool: (typeof TOOLS)[number] = "Select";
let layer = -1; // -1 is the objects layer
let palette: "Objects" | "Tiles" = "Objects";
let tile = 1;
let placing: string | null = null;
let zoom = 2;
let pan: [number, number] = [70, 30];
/** The level the view was last fitted to. */
let fitted = "";
let grid = true;
let clipboard: PlacedObject | null = null;
let pointer: [number, number] = [0, 0];
/** Changes of the gesture in progress, saved as one step on release. */
let stroke: { grid: number[][]; from: Cell; last: Cell } | null = null;
let drag: { id: string; dx: number; dy: number; x: number; y: number; moved: boolean } | null = null;
let panning: { x: number; y: number } | null = null;

const canvas = h("canvas", { class: "fill", tabindex: "0", "aria-label": "Level" });
let app: App;

export function levelKey(event: KeyboardEvent) {
  const object = selectedObject(app);
  const index = KEYS.indexOf(event.key.toUpperCase());
  const command = event.metaKey || event.ctrlKey;
  if (command && event.key === "d" && object) return (event.preventDefault(), duplicate(object.id));
  if (command && event.key === "c" && object) clipboard = structuredClone(object);
  if (command && event.key === "v") return pasteAt(pointer);
  if (command) return;
  if (index >= 0) return ((tool = TOOLS[index]), app.render());
  if ((event.key === "Backspace" || event.key === "Delete") && object) removeObject(object.id);
  if (event.key === "Escape") (app.selected = null), (placing = null), app.render();
  if (event.key === "p") (app.panel = "properties"), app.render();
}

function removeObject(id: string) {
  app.selected = null;
  void editLevel(app, (l) => (l.objects = l.objects.filter((o) => o.id !== id)));
}

function duplicate(id: string) {
  void editLevel(app, (l) => (app.selected = duplicateObject(l, id, l.tileSize)?.id ?? null));
}

function pasteAt([x, y]: [number, number]) {
  if (!clipboard) return;
  void editLevel(app, (l) => {
    const copy = placeObject(l, clipboard!.type, x, y);
    Object.assign(copy, { ...structuredClone(clipboard!), id: copy.id, x: copy.x, y: copy.y });
    app.selected = copy.id;
  });
}

const snap = (value: number, size: number, free: boolean) => (free ? Math.round(value) : Math.round(value / (size / 2)) * (size / 2));

/** The sheet frame an object shows while standing. */
function picture(type: ObjectType | undefined): { sheet: Sheet; frame: Sheet["frames"][number] } | null {
  const sheet = sheetOf(app, type?.sheet);
  if (!sheet) return null;
  const clip = sheet.clips[type!.clip ?? "idle"] ?? Object.values(sheet.clips)[0];
  const frame = sheet.frames[clip?.frames[0] ?? 0];
  return frame ? { sheet, frame } : null;
}

export function drawFrame(context: CanvasRenderingContext2D, sheet: Sheet, frame: Sheet["frames"][number], x: number, y: number, ready: () => void) {
  const source = sheetPicture(sheet.images[frame.i], ready);
  if (!source) return;
  const smoothing = context.imageSmoothingEnabled;
  if (sheet.smooth) context.imageSmoothingEnabled = true;
  context.drawImage(source, frame.x, frame.y, frame.w, frame.h, x, y, ...frameSize(sheet, frame));
  context.imageSmoothingEnabled = smoothing;
}

/** A small picture of an object type, for lists. */
export function thumbnail(target: App, typeName: string): HTMLCanvasElement {
  app = target;
  const node = h("canvas", { width: 32, height: 32 });
  const found = picture(typeOf(app, typeName));
  if (!found) return node;
  [node.width, node.height] = frameSize(found.sheet, found.frame);
  const paintIt = () => drawFrame(node.getContext("2d")!, found.sheet, found.frame, 0, 0, paintIt);
  paintIt();
  return node;
}

function bounds(object: PlacedObject) {
  const type = typeOf(app, object.type);
  return { x: object.x, y: object.y, w: type?.w ?? 16, h: type?.h ?? 16 };
}

const hit = (level: Level, [x, y]: [number, number]) =>
  [...level.objects].reverse().find((o) => {
    const b = bounds(o);
    return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
  });

function draw() {
  const level = app && currentLevel(app);
  const rect = canvas.getBoundingClientRect();
  if (!level || !rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  const size = level.tileSize;
  const width = level.width * size;
  const height = level.height * size;
  if (fitted !== app.level) {
    // Show the whole level when it is opened; the tools sit on the left.
    fitted = app.level;
    zoom = Math.min(4, Math.max(0.25, Math.min((rect.width - 140) / width, (rect.height - 100) / height)));
    pan = [120 + (rect.width - 140 - width * zoom) / 2, (rect.height - height * zoom) / 2];
    const label = document.getElementById("zoom");
    if (label) label.textContent = `${Math.round(zoom * 100)}%`;
  }
  context.translate(pan[0], pan[1]);
  context.scale(zoom, zoom);
  context.fillStyle = level.color;
  context.fillRect(0, 0, width, height);
  for (const background of level.backgrounds) {
    const source = image(background.image, draw);
    if (!source.complete || !source.naturalWidth) continue;
    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    for (let x = 0; x < width; x += source.width) context.drawImage(source, x, height - source.height);
    context.restore();
  }
  const tiles = sheetOf(app, level.tileset);
  const drawLayer = (front: boolean) => level.layers.forEach((l, index) => {
    if ((l.kind === "front") !== front) return;
    const cells = stroke && index === layer ? stroke.grid : readLayer(l.rows);
    context.globalAlpha = (l.alpha ?? 1) * (layer >= 0 && index !== layer ? 0.45 : 1);
    cells.forEach((row, y) => row.forEach((value, x) => {
      const frame = value ? tiles?.frames[value - 1] : undefined;
      if (frame) drawFrame(context, tiles!, frame, x * size, y * size, draw);
    }));
    context.globalAlpha = 1;
  });
  drawLayer(false);

  if (grid && zoom >= 1) {
    context.strokeStyle = "rgba(255,255,255,0.07)";
    context.lineWidth = 1 / zoom;
    context.beginPath();
    for (let x = 0; x <= width; x += size) context.moveTo(x, 0), context.lineTo(x, height);
    for (let y = 0; y <= height; y += size) context.moveTo(0, y), context.lineTo(width, y);
    context.stroke();
  }

  for (const object of level.objects) {
    const b = bounds(object);
    const at = drag?.id === object.id ? { ...b, x: drag.x, y: drag.y } : b;
    const found = picture(typeOf(app, object.type));
    if (found) {
      const { sheet, frame } = found;
      drawFrame(context, sheet, frame, Math.round(at.x + at.w / 2 - frameSize(sheet, frame)[0] * sheet.anchor[0]), Math.round(at.y + at.h - frameSize(sheet, frame)[1] * sheet.anchor[1]), draw);
    } else {
      context.fillStyle = typeOf(app, object.type) ? "#8d99ae" : "#ff7a70";
      context.fillRect(at.x, at.y, at.w, at.h);
    }
    if (object.id === app.selected) {
      context.strokeStyle = "#5fd0c5";
      context.lineWidth = 2 / zoom;
      context.strokeRect(at.x, at.y, at.w, at.h);
    }
  }

  drawLayer(true);
  context.lineWidth = 1 / zoom;
  context.setLineDash([6 / zoom, 4 / zoom]);
  context.strokeStyle = "#6f8cff";
  context.strokeRect(0, 0, width, height);
  context.setLineDash([]);
  context.font = `bold ${11 / zoom}px Inter, sans-serif`;
  context.textAlign = "center";
  level.spawns.forEach((spawn, n) => {
    const label = `spawn:p${n + 1}`;
    const w = context.measureText(label).width + 10 / zoom;
    context.fillStyle = "#ececf4";
    context.beginPath();
    context.roundRect(spawn.x - w / 2, spawn.y - 8 / zoom, w, 16 / zoom, 8 / zoom);
    context.fill();
    context.fillStyle = "#14141c";
    context.fillText(label, spawn.x, spawn.y + 4 / zoom);
  });

  // Where the others are pointing in this level.
  for (const peer of collab.peers) {
    if (peer.screen !== "Level" || peer.level !== app.level || peer.x === undefined || peer.y === undefined) continue;
    context.fillStyle = "#6f8cff";
    context.beginPath();
    context.moveTo(peer.x, peer.y);
    context.lineTo(peer.x + 10 / zoom, peer.y + 4 / zoom);
    context.lineTo(peer.x + 4 / zoom, peer.y + 10 / zoom);
    context.fill();
    context.textAlign = "left";
    context.fillText(peer.name, peer.x + 10 / zoom, peer.y + 18 / zoom);
  }
}

function world(event: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  return [(event.clientX - rect.left - pan[0]) / zoom, (event.clientY - rect.top - pan[1]) / zoom];
}
const cellOf = (level: Level, [x, y]: [number, number]): Cell => [Math.floor(x / level.tileSize), Math.floor(y / level.tileSize)];

function objectMenu(x: number, y: number, object: PlacedObject) {
  const count = Object.values(object.events ?? {}).flat().length;
  menu(x, y, `${object.id}  ·  ${object.type}`, [
    { label: "Properties", key: "P", run: () => ((app.panel = "properties"), app.render()) },
    { label: "Events", note: String(count || ""), run: () => ((app.panel = "events"), app.render()) },
    { label: object.code ? "Script" : "Add script", note: ".gse", run: () => void addScript({ level: app.level, id: object.id }) },
    { label: "Duplicate", key: "⌘D", run: () => duplicate(object.id) },
    { label: "Delete", key: "⌫", danger: true, run: () => removeObject(object.id) },
  ]);
}

export async function addScript(target: { level: string; id: string } | { type: string }) {
  try {
    await app.project.saving();
    const { path } = await api<{ path: string }>("POST", "object-code", target);
    await app.project.load();
    openScript(app, path);
  } catch (error) {
    toast((error as Error).message, true);
  }
}

canvas.addEventListener("pointerdown", (event) => {
  const level = currentLevel(app);
  if (!level) return;
  canvas.focus();
  canvas.setPointerCapture(event.pointerId);
  const at = world(event);
  if (event.button === 1 || (event.button === 0 && event.altKey)) return void (panning = { x: event.clientX - pan[0], y: event.clientY - pan[1] });
  if (event.button !== 0) return;
  const cell = cellOf(level, at);
  if (placing) {
    const type = typeOf(app, placing);
    void editLevel(app, (l) => (app.selected = placeObject(l, placing!, snap(at[0] - (type?.w ?? 16) / 2, l.tileSize, event.shiftKey), snap(at[1] - (type?.h ?? 16) / 2, l.tileSize, event.shiftKey)).id));
    if (!event.shiftKey) placing = null;
    return app.render();
  }
  if (layer >= 0 && tool !== "Select") {
    const cells = readLayer(level.layers[layer].rows);
    if (tool === "Picker") {
      const found = cells[cell[1]]?.[cell[0]];
      if (found) (tile = found), (tool = "Brush"), app.render();
      return;
    }
    stroke = { grid: cells, from: cell, last: cell };
    if (tool === "Fill") fill(stroke.grid, cell, tile);
    else if (tool !== "Rectangle") paint(stroke.grid, cell, tool === "Eraser" ? 0 : tile);
    return draw();
  }
  const found = hit(level, at);
  if (found) {
    app.selected = found.id;
    drag = { id: found.id, dx: at[0] - found.x, dy: at[1] - found.y, x: found.x, y: found.y, moved: false };
  } else {
    app.selected = null;
    panning = { x: event.clientX - pan[0], y: event.clientY - pan[1] };
  }
  app.render();
});

canvas.addEventListener("pointermove", (event) => {
  const level = currentLevel(app);
  if (!level) return;
  pointer = world(event);
  setCursor(...pointer);
  const status = document.getElementById("cursor");
  if (status) status.textContent = `x ${Math.round(pointer[0])} y ${Math.round(pointer[1])}`;
  if (panning) pan = [event.clientX - panning.x, event.clientY - panning.y];
  else if (drag) {
    drag.x = snap(pointer[0] - drag.dx, level.tileSize, event.shiftKey);
    drag.y = snap(pointer[1] - drag.dy, level.tileSize, event.shiftKey);
    drag.moved = true;
  } else if (stroke && tool !== "Fill") {
    const cell = cellOf(level, pointer);
    if (tool === "Rectangle") {
      stroke.grid = readLayer(level.layers[layer].rows);
      paintRect(stroke.grid, stroke.from, cell, tile);
    } else {
      paintLine(stroke.grid, stroke.last, cell, tool === "Eraser" ? 0 : tile);
      stroke.last = cell;
    }
  } else return;
  draw();
});

canvas.addEventListener("pointerup", (event) => {
  panning = null;
  if (stroke) {
    const rows = writeLayer(stroke.grid);
    void editLevel(app, (l) => (l.layers[layer].rows = rows)).then(() => undefined);
    stroke = null;
    draw();
  }
  if (drag) {
    const { id, x, y, moved } = drag;
    drag = null;
    if (moved) void editLevel(app, (l) => Object.assign(l.objects.find((o) => o.id === id)!, { x, y }));
    else {
      const object = selectedObject(app);
      if (object) objectMenu(event.clientX + 8, event.clientY - 40, object);
    }
  }
});

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  const level = currentLevel(app);
  if (!level) return;
  const [x, y] = world(event).map(Math.round) as [number, number];
  menu(event.clientX, event.clientY, null, [
    { label: "Play from here", run: () => ((app.playAt = [x, y]), app.go("Play")) },
    ...level.spawns.slice(0, 4).map((_, n) => ({ label: `Set spawn p${n + 1}`, run: () => void editLevel(app, (l) => (l.spawns[n] = { ...l.spawns[n], x, y })) })),
    ...(level.spawns.length < 4 ? [{ label: "Add spawn", run: () => void editLevel(app, (l) => l.spawns.push({ x, y })) }] : []),
    ...(clipboard ? [{ label: "Paste", key: "⌘V", run: () => pasteAt([x, y]) }] : []),
  ]);
});

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (event.ctrlKey || event.metaKey) zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1, event);
  else pan = [pan[0] - event.deltaX, pan[1] - event.deltaY];
  draw();
}, { passive: false });

function zoomBy(factor: number, at?: MouseEvent) {
  const rect = canvas.getBoundingClientRect();
  const x = at ? at.clientX - rect.left : rect.width / 2;
  const y = at ? at.clientY - rect.top : rect.height / 2;
  const next = Math.min(8, Math.max(0.25, zoom * factor));
  pan = [x - ((x - pan[0]) / zoom) * next, y - ((y - pan[1]) / zoom) * next];
  zoom = next;
  const label = document.getElementById("zoom");
  if (label) label.textContent = `${Math.round(zoom * 100)}%`;
}

new ResizeObserver(() => draw()).observe(canvas);

async function createLevel() {
  const name = await askName("Name of the new level");
  if (!name) return;
  if (app.project.text(levelPath(name)) !== undefined) return toast("That level exists already", true);
  const tileset = currentLevel(app)?.tileset ?? app.project.list("sheets", ".sheet.json")[0] ?? "tiles";
  await app.project.create(levelPath(name), newLevel(tileset));
  app.level = name;
  app.selected = null;
  app.render();
}

async function createLayer() {
  const name = await askName("Name of the new layer");
  if (!name) return;
  const kind = await askName("Kind: solid, oneway, decor, background or front", "decor");
  if (kind !== "solid" && kind !== "oneway" && kind !== "decor" && kind !== "background" && kind !== "front") return kind && toast("Not a layer kind", true);
  void editLevel(app, (l) => l.layers.push({ name, kind, rows: writeLayer(Array.from({ length: l.height }, () => Array(l.width).fill(0))) }));
}

/** "New object": a type made from a sheet, ready to place. */
async function createType() {
  const name = await askName("Name of the new object");
  if (!name) return;
  if (app.project.text(typePath(name)) !== undefined) return toast("That object exists already", true);
  const sheet = app.project.list("sheets", ".sheet.json")[0];
  const size = sheet ? sheetOf(app, sheet)?.frames[0] : undefined;
  await app.project.create(typePath(name), {
    format: 1, ...(sheet && { sheet }), w: size?.w ?? 16, h: size?.h ?? 16, body: "sensor", props: {}, placeable: true,
  });
}

function paletteSection(level: Level) {
  const tabs = h("div", { class: "tabs" }, (["Objects", "Tiles"] as const).map((name) =>
    h("button", { "aria-pressed": String(palette === name), onClick: () => {
      palette = name;
      if (name === "Tiles") (layer = Math.max(0, layer)), (tool = "Brush"), (placing = null);
      else (layer = -1), (tool = "Select");
      app.render();
    } }, name)));
  if (palette === "Objects") {
    return [tabs, h("div", { class: "palette" }, app.project.list("objects", ".object.json").map((name) =>
      h("button", { "aria-pressed": String(placing === name), onClick: () => ((placing = placing === name ? null : name), (tool = "Select"), (layer = -1), app.render()) },
        thumbnail(app, name), name))),
      h("div", { class: "row" }, h("span", { class: "dim" }, "click, then click the level"), h("span", { class: "grow" }), plus("New object", () => void createType()))];
  }
  const sheet = sheetOf(app, level.tileset);
  const sheetNames = app.project.list("sheets", ".sheet.json");
  const tilesCanvas = h("canvas", { class: "tiles" });
  if (sheet) {
    const source = sheetPicture(sheet.images[0], () => app.render());
    if (source) {
      tilesCanvas.width = source.width;
      tilesCanvas.height = source.height;
      const context = tilesCanvas.getContext("2d")!;
      context.drawImage(source, 0, 0);
      const chosen = sheet.frames[tile - 1];
      context.strokeStyle = "#5fd0c5";
      if (chosen) context.strokeRect(chosen.x + 0.5, chosen.y + 0.5, chosen.w - 1, chosen.h - 1);
      tilesCanvas.addEventListener("click", (event) => {
        const rect = tilesCanvas.getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width) * source.width;
        const y = ((event.clientY - rect.top) / rect.height) * source.height;
        const index = sheet.frames.findIndex((f) => x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
        if (index >= 0) (tile = index + 1), (tool = "Brush"), app.render();
      });
    }
  }
  return [tabs, choose("tileset", level.tileset, sheetNames, (v) => void editLevel(app, (l) => (l.tileset = v))), tilesCanvas];
}

function inspector(object: PlacedObject): Node[] {
  const type = typeOf(app, object.type);
  const props = { ...type?.props, ...object.props };
  const set = (change: (o: PlacedObject) => void) => void editLevel(app, (l) => change(l.objects.find((o) => o.id === object.id)!));
  const count = app.project.overview.events;
  const events = count[`${app.level}/${object.id}`] ?? count[object.type];
  return [
    h("div", {}, h("h3", {}, object.type), h("div", { class: "dim" }, `id ${object.id}`)),
    section("Properties", plus("New property", async () => {
      const name = await askName("Property name");
      if (name) set((o) => (o.props = { ...o.props, [name]: 0 }));
    }),
      field("x", object.x, (v) => set((o) => (o.x = v))),
      field("y", object.y, (v) => set((o) => (o.y = v))),
      Object.entries(props).map(([name, value]) => field(name, value, (v) => set((o) => (o.props = { ...o.props, [name]: v }))))),
    section("Events", null,
      events?.listens.filter((e) => e.handled).map((e) => h("div", { class: "mono" }, h("span", { class: "dot on" }), e.label)),
      h("button", { class: "outline", onClick: () => ((app.panel = "events"), app.render()) }, "Open events")),
    section(`Type: ${object.type}`, null,
      h("label", { class: "field" }, h("span", {}, "player controls it"), h("input", {
        type: "checkbox", checked: !!type?.player, onChange: () => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.player ? delete t.player : (t.player = true))),
      })),
      h("label", { class: "field" }, h("span", {}, "placeable in game"), h("input", {
        type: "checkbox", checked: !!type?.placeable, onChange: () => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.placeable ? delete t.placeable : (t.placeable = true))),
      })),
      field("opacity", type?.alpha ?? 1, (v: number) => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.alpha = Math.max(0, Math.min(1, v)))), { min: 0, max: 1 }),
      field("draw order", type?.order ?? 0, (v: number) => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.order = Math.max(-100, Math.min(100, v)))), { min: -100, max: 100 }),
      h("label", { class: "field" }, h("span", {}, "glows (additive)"), h("input", {
        type: "checkbox", checked: type?.blend === "add", onChange: () => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.blend ? delete t.blend : (t.blend = "add"))),
      })),
      h("label", { class: "field" }, h("span", {}, "runs while paused"), h("input", {
        type: "checkbox", checked: !!type?.whilePaused, onChange: () => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.whilePaused ? delete t.whilePaused : (t.whilePaused = true))),
      })),
      choose("body", type?.body ?? "sensor", ["none", "sensor", "dynamic"], (v) => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.body = v as ObjectType["body"]))),
      field("gravity scale", type?.gravity ?? 1, (v) => void app.project.edit<ObjectType>(typePath(object.type), (t) => (t.gravity = v)), { min: -10, max: 10 })),
    section("Script", null,
      object.code ? h("div", { class: "mono" }, `code/${object.code}.gse`) : h("div", { class: "dim" }, type?.code ? `type: code/${type.code}.gse` : "none"),
      h("button", { class: "outline", onClick: () => void addScript({ level: app.level, id: object.id }) }, object.code ? "Open script" : "Add script for this object"),
      h("button", { class: "outline", onClick: () => void addScript({ type: object.type }) }, `Script for every ${object.type}`)),
  ];
}

export function levelView(target: App): View {
  app = target;
  const names = app.project.list("levels", ".level.json");
  if (!names.includes(app.level)) app.level = names[0] ?? "";
  const level = currentLevel(app);
  if (!level) {
    return { main: h("div", { class: "center" }, h("h1", {}, "No level yet"), h("button", { class: "primary", onClick: () => void createLevel() }, "New level")) };
  }
  if (layer >= level.layers.length) layer = -1;
  const layers = [
    item("Objects", layer < 0, () => ((layer = -1), (palette = "Objects"), (tool = "Select"), app.render())),
    ...level.layers.map((l, n) => item(`Tiles: ${l.name}`, layer === n, () => ((layer = n), (palette = "Tiles"), (tool = "Brush"), (placing = null), app.render()), l.kind)),
  ];
  const tools = h("div", { class: "float tools" }, TOOLS.map((name, n) =>
    h("button", { "aria-pressed": String(tool === name), title: `${name} (${KEYS[n]})`, disabled: layer < 0 && name !== "Select", onClick: () => ((tool = name), app.render()) }, name)));
  const zoomBar = h("div", { class: "float zoom" },
    h("button", { "aria-label": "Zoom out", onClick: () => (zoomBy(1 / 1.25), draw()) }, "−"),
    h("span", { id: "zoom", class: "mono" }, `${Math.round(zoom * 100)}%`),
    h("button", { "aria-label": "Zoom in", onClick: () => (zoomBy(1.25), draw()) }, "+"),
    h("button", { "aria-pressed": String(grid), onClick: () => ((grid = !grid), app.render()) }, "Grid"));
  requestAnimationFrame(draw);
  const object = selectedObject(app);
  return {
    stage: true,
    left: [
      section("Levels", plus("New level", () => void createLevel()), names.map((n) => item(n, n === app.level, () => ((app.level = n), (app.selected = null), app.render())))),
      section("Layers", plus("New layer", () => void createLayer()), layers),
      h("section", { class: "bottom" }, paletteSection(level)),
    ],
    main: h("div", {}, canvas, tools, zoomBar),
    right: object ? (app.panel === "events" ? eventsPanel(app, object) : inspector(object)) : [
      section("Level", null,
        field("width", level.width, (v) => resize(v, level.height), { min: 1, max: 2000 }),
        field("height", level.height, (v) => resize(level.width, v), { min: 1, max: 2000 }),
        field("color", level.color, (v) => void editLevel(app, (l) => (l.color = v))),
        choose("music", level.music ?? "", ["", ...app.project.overview.files.filter((f) => /\.(ogg|mp3|wav|music\.json)$/.test(f))], (v) => void editLevel(app, (l) => (v ? (l.music = v) : delete l.music))),
        field("gravity", level.gravity ?? 900, (v) => void editLevel(app, (l) => (l.gravity = v)), { min: -10000, max: 10000 }),
        h("button", { class: "outline", onClick: () => void addLevelScript() }, level.code ? "Open level script" : "Add level script")),
      ...(layer >= 0 ? [section(`Layer: ${level.layers[layer].name}`, null,
        field("opacity", level.layers[layer].alpha ?? 1, (v: number) => void editLevel(app, (at) => {
          const alpha = Math.max(0, Math.min(1, v));
          if (alpha === 1) delete at.layers[layer].alpha;
          else at.layers[layer].alpha = alpha;
        }), { min: 0, max: 1 }),
        field("starts hidden", !!level.layers[layer].hidden, (v: boolean) => void editLevel(app, (at) => {
          if (v) at.layers[layer].hidden = true;
          else delete at.layers[layer].hidden;
        })))] : []),
      ...(level.spawns.length ? [section("Spawns", null, level.spawns.map((spawn, n) =>
        field(`p${n + 1} name`, spawn.name ?? "", (v: string) => void editLevel(app, (at) => {
          // Only names the file format accepts.
          const name = v.replace(/[^A-Za-z0-9_ .-]/g, "").slice(0, 40);
          if (name) at.spawns[n].name = name;
          else delete at.spawns[n].name;
        }))))] : []),
    ],
    status: ["drag empty space to pan · right click: play from here", h("span", { id: "cursor" }), `grid ${level.tileSize}px`],
  };
}

async function addLevelScript() {
  const level = currentLevel(app)!;
  const code = level.code ?? `levels/${app.level}`;
  const path = `code/${code}.gse`;
  if (app.project.text(path) === undefined) await app.project.create(path, `// Rules for the whole level.\n\nfunction onStart() {}\n`);
  if (!level.code) await editLevel(app, (l) => (l.code = code));
  openScript(app, path);
}

function resize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > 250_000) return toast("Not a usable size", true);
  void editLevel(app, (level) => {
    for (const l of level.layers) {
      const old = readLayer(l.rows);
      l.rows = writeLayer(Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => old[y]?.[x] ?? 0)));
    }
    level.width = width;
    level.height = height;
  });
}
