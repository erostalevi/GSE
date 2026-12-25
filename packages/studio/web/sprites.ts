/** Sheets and animations: frames, timing, anchor, named boxes and image import. */
import { frameSize, gridSheet, looseSheet, tagColor, xmlSheet, type BoxTuple, type Sheet } from "@gse/runtime/formats";
import { MAX_ART_SIZE, MAX_RASTER_SIZE } from "@gse/runtime/pixels";
import { sheetOf, sheetPath, type App, type View } from "./app.ts";
import { drawingOf, drawingSheet, fromPixels, newArt, newId } from "./art.ts";
import { atlasView, buildAtlas, currentAtlas } from "./atlas.ts";
import { exportButton as button } from "./export.ts";
import { paintKey, paintView, rasterOf } from "./paint.ts";
import { ask, askName, choose as select, field, fileUrl, h, item, menu, plus, section, toast } from "./core.ts";
import { drawKey, drawView } from "./draw.ts";
import { drawFrame } from "./level.ts";
import { choose, chosen, clip, clipsSection, editSheet, frameIndex, settle, sheet, spliceFrames } from "./selection.ts";

const MODES = ["Move", "Box", "Anchor"] as const;
let app: App;
let mode: (typeof MODES)[number] = "Box";
let tag = "body";
let playing = false;
let onion = false;
let dragging: [number, number] | null = null;
let preview: BoxTuple | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const SCALE = 10;

const canvas = h("canvas", { class: "fill", "aria-label": "Frame" });

const edit = (change: (s: Sheet) => void) => void editSheet(app, change);

/** Where the anchor is drawn, in canvas pixels. */
const origin = (): [number, number] => [canvas.width / 2, canvas.height * 0.7];

function draw() {
  const data = app && sheet(app);
  const rect = canvas.getBoundingClientRect();
  if (!data || !rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  const frame = data.frames[frameIndex(app)];
  if (!frame) return;
  const [ox, oy] = origin();
  const [width, height] = frameSize(data, frame);
  const ax = Math.round(width * data.anchor[0]);
  const ay = Math.round(height * data.anchor[1]);
  context.translate(ox, oy);
  context.scale(SCALE, SCALE);
  const frames = clip(app)?.frames ?? [];
  if (onion && frames.length > 1) {
    const before = data.frames[frames[(chosen.position + frames.length - 1) % frames.length]];
    context.globalAlpha = 0.3;
    const [w, h] = frameSize(data, before);
    drawFrame(context, data, before, -Math.round(w * data.anchor[0]), -Math.round(h * data.anchor[1]), draw);
    context.globalAlpha = 1;
  }
  drawFrame(context, data, frame, -ax, -ay, draw);
  context.lineWidth = 1 / SCALE;
  context.strokeStyle = "#2c2c3b";
  context.strokeRect(-ax, -ay, width, height);
  const box = (name: string, [x, y, w, h]: BoxTuple) => {
    context.strokeStyle = context.fillStyle = tagColor(name);
    context.globalAlpha = name === tag ? 0.3 : 0.12;
    context.fillRect(x, y, w, h);
    context.globalAlpha = 1;
    context.strokeRect(x, y, w, h);
  };
  for (const item of frame.boxes ?? []) box(item.tag, item.box);
  if (preview) box(tag, preview);
  context.strokeStyle = "#ffb03a";
  context.beginPath();
  context.moveTo(-1.5, 0), context.lineTo(1.5, 0), context.moveTo(0, -1.5), context.lineTo(0, 1.5);
  context.stroke();
}

/** Pixel chosen.position relative to the anchor. */
function local(event: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  const [ox, oy] = origin();
  return [Math.round((event.clientX - rect.left - ox) / SCALE), Math.round((event.clientY - rect.top - oy) / SCALE)];
}
const boxFrom = ([ax, ay]: [number, number], [bx, by]: [number, number]): BoxTuple => [Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)];

canvas.addEventListener("pointerdown", (event) => {
  if (mode === "Move") return;
  if (mode === "Anchor") {
    const data = sheet(app)!;
    const frame = data.frames[frameIndex(app)];
    const [x, y] = local(event);
    return edit((s) => (s.anchor = [
      Math.round((data.anchor[0] + x / frameSize(data, frame)[0]) * 100) / 100,
      Math.round((data.anchor[1] + y / frameSize(data, frame)[1]) * 100) / 100,
    ]));
  }
  canvas.setPointerCapture(event.pointerId);
  dragging = local(event);
});
canvas.addEventListener("pointermove", (event) => {
  if (!dragging) return;
  preview = boxFrom(dragging, local(event));
  draw();
});
canvas.addEventListener("pointerup", (event) => {
  if (!dragging) return;
  const box = boxFrom(dragging, local(event));
  dragging = null;
  preview = null;
  // A click without dragging removes the box with this tag.
  edit((s) => setBox(s, frameIndex(app), tag, box[2] < 1 || box[3] < 1 ? null : box));
});

/** A frame has at most one box of each tag here; null removes it. */
function setBox(s: Sheet, index: number, name: string, box: BoxTuple | null) {
  const frame = s.frames[index];
  const others = (frame.boxes ?? []).filter((b) => b.tag !== name);
  frame.boxes = box ? [...others, { tag: name, box: [...box] as BoxTuple }] : others;
  if (!frame.boxes.length) delete frame.boxes;
}
new ResizeObserver(() => draw()).observe(canvas);

function play() {
  clearInterval(timer);
  const current = clip(app);
  if (playing && current) {
    timer = setInterval(() => {
      if (app.tab !== "Sprites") return clearInterval(timer);
      chosen.position = (chosen.position + 1) % (clip(app)?.frames.length || 1);
      draw();
    }, 1000 / current.fps);
  }
}

// ---- import ----

const dimensions = async (file: File) => {
  const bitmap = await createImageBitmap(file);
  return { width: bitmap.width, height: bitmap.height };
};
const clean = (name: string) => name.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^[^A-Za-z0-9]+/, "");

async function importFiles(files: File[]) {
  const images = files.filter((f) => /\.(png|jpe?g)$/i.test(f.name));
  const atlas = files.find((f) => /\.xml$/i.test(f.name));
  if (!images.length) return toast("Choose PNG images (and an XML atlas, if the pack has one)", true);
  const name = await askName("Name of the new sprite sheet", clean(images[0].name).replace(/[_-]?\d*\.\w+$/, "") || "sprites");
  if (!name) return;
  if (app.project.text(sheetPath(name)) !== undefined) return toast("That sheet exists already", true);
  try {
    let data: Sheet;
    if (atlas) {
      const path = `assets/${name}/${clean(images[0].name)}`;
      await app.project.upload(path, images[0]);
      data = xmlSheet(await atlas.text(), path);
    } else if (images.length === 1) {
      const size = await dimensions(images[0]);
      const cell = await ask("Cell size in pixels, e.g. 16 or 32x21 (the whole image if empty)", "", "Slice");
      if (cell === null) return;
      const path = `assets/${name}/${clean(images[0].name)}`;
      await app.project.upload(path, images[0]);
      const [w, h = w] = cell ? cell.split("x").map(Number) : [size.width, size.height];
      data = gridSheet(path, size.width, size.height, w, h);
      data.clips.idle = { frames: [0], fps: 10, mode: "loop" };
    } else {
      const list = [];
      for (const file of images) {
        const path = `assets/${name}/${clean(file.name)}`;
        await app.project.upload(path, file);
        list.push({ path, ...(await dimensions(file)) });
      }
      data = looseSheet(list);
    }
    await app.project.create(sheetPath(name), data);
    chosen.sheet = name;
    chosen.clip = "";
    app.render();
  } catch (error) {
    toast((error as Error).message, true);
  }
}

const picker = h("input", { type: "file", multiple: true, accept: ".png,.jpg,.jpeg,.xml", hidden: true, onChange: () => {
  void importFiles([...(picker.files ?? [])]);
  picker.value = "";
} });

function strip(data: Sheet) {
  const current = clip(app);
  const shownFrames = current ? current.frames : data.frames.map((_, i) => i);
  const buttons = shownFrames.map((index, n) => {
    const frame = data.frames[index];
    const [width, height] = frameSize(data, frame);
    const small = h("canvas", { width, height });
    const paint = () => drawFrame(small.getContext("2d")!, data, frame, 0, 0, paint);
    paint();
    return h("button", { "aria-pressed": String(n === chosen.position), draggable: "true",
      onClick: () => ((chosen.position = n), app.render()),
      onDragstart: (e: DragEvent) => e.dataTransfer?.setData("text/plain", String(n)),
      onDragover: (e: DragEvent) => e.preventDefault(),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const from = Number(e.dataTransfer?.getData("text/plain"));
        if (current && Number.isInteger(from)) edit((s) => spliceFrames(s.clips[chosen.clip], n, 0, from));
      },
    }, small, String(n + 1));
  });
  return h("div", { class: "strip" }, buttons, current && plus("Add frame", () => {
    const choice = Number(prompt(`Frame number to add (1 to ${data.frames.length})`, String(frameIndex(app) + 2)));
    if (Number.isInteger(choice) && choice >= 1 && choice <= data.frames.length) edit((s) => s.clips[chosen.clip].frames.push(choice - 1));
  }), current && current.frames.length > 1 && h("button", { onClick: () => {
    const at = chosen.position;
    chosen.position = 0;
    edit((s) => spliceFrames(s.clips[chosen.clip], at, 1));
  } }, "Remove frame"));
}

const MODE_TABS = ["Draw", "Frames", "Atlas"] as const;
let screen: (typeof MODE_TABS)[number] = "Draw";

/** A painting: PNG cels, packed into an atlas games load. */
async function newPainting() {
  const name = await askName("Name of the new sprite");
  if (!name) return;
  if (app.project.text(sheetPath(name)) !== undefined || app.project.text(`art/${name}.art.json`) !== undefined) return toast("That sprite exists already", true);
  const cell = await ask("Size in pixels, e.g. 512, 1024 or 1024x2048", "1024", "Create");
  if (cell === null) return;
  const [width, height = width] = cell.split("x").map(Number);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_RASTER_SIZE)) return toast(`A size is 1 to ${MAX_RASTER_SIZE}`, true);
  await createPainting(name, width, height);
}

/** The drawing, its atlas sheet and first build; `picture` becomes the first layer. */
async function createPainting(name: string, width: number, height: number, picture?: Blob) {
  const path = `art/${name}.art.json`;
  const [layer, frame] = [newId({}), newId({})];
  const cels: Record<string, { image: string }> = {};
  if (picture) {
    cels[layer] = { image: `art/${name}/${frame}-${layer}.png` };
    await app.project.upload(cels[layer].image, picture);
  }
  if (!(await app.project.create(path, { format: 1, kind: "raster", width, height, layers: { [layer]: { name: "base" } }, layerOrder: [layer], frames: { [frame]: { cels } }, frameOrder: [frame] }))) return;
  await app.project.create(sheetPath(name), { format: 1, images: [], frames: [], clips: {}, anchor: [0.5, 1], scale: 4, smooth: true, atlas: { padding: 2, extrude: 1, maxSize: 4096, inputs: [path] } });
  try {
    await buildAtlas(app, name);
    await app.project.edit<Sheet>(sheetPath(name), (s) => (s.clips = { idle: { frames: [0], fps: 8, mode: "loop" } }));
  } catch (error) {
    toast((error as Error).message, true);
  }
  choose(name);
  screen = "Draw";
  app.render();
}

/** A PNG becomes a drawing that can be edited; the PNG stays where it was. */
async function convert(input: string) {
  const name = await askName("Name of the new drawing", clean(input.split("/").pop()!).replace(/\.\w+$/, ""));
  if (!name) return;
  const path = `art/${name}.art.json`;
  if (app.project.text(sheetPath(name)) !== undefined || app.project.text(path) !== undefined) return toast("That sprite exists already", true);
  try {
    const bytes = await (await fetch(fileUrl(input))).blob();
    const bitmap = await createImageBitmap(bytes);
    if (bitmap.width > MAX_RASTER_SIZE || bitmap.height > MAX_RASTER_SIZE) return toast(`A drawing is at most ${MAX_RASTER_SIZE} pixels`, true);
    const context = h("canvas", { width: bitmap.width, height: bitmap.height }).getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const art = bitmap.width <= MAX_ART_SIZE && bitmap.height <= MAX_ART_SIZE ? fromPixels(bitmap.width, bitmap.height, context.getImageData(0, 0, bitmap.width, bitmap.height).data) : null;
    if (!art) return await createPainting(name, bitmap.width, bitmap.height, await new Promise<Blob>((resolve) => context.canvas.toBlob((b) => resolve(b!), "image/png")));
    if (await app.project.create(path, art)) await app.project.create(sheetPath(name), drawingSheet(path, art));
    choose(name);
    screen = "Draw";
    app.render();
  } catch (error) {
    toast((error as Error).message, true);
  }
}

const newChoices = () => [{ label: "New pixel drawing", run: () => void newDrawing() }, { label: "New high resolution drawing", run: () => void newPainting() }];
const offerNew = () => {
  const at = document.activeElement!.getBoundingClientRect();
  menu(at.left, at.bottom, null, newChoices());
};

async function newDrawing() {
  const name = await askName("Name of the new sprite");
  if (!name) return;
  if (app.project.text(sheetPath(name)) !== undefined || app.project.text(`art/${name}.art.json`) !== undefined) return toast("That sprite exists already", true);
  const cell = await ask("Size in pixels, e.g. 16 or 32x48", "16", "Create");
  if (cell === null) return;
  const [w, h = w] = cell.split("x").map(Number);
  if (![w, h].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_ART_SIZE)) return toast(`A size is 1 to ${MAX_ART_SIZE}`, true);
  const art = newArt(w, h);
  if (await app.project.create(`art/${name}.art.json`, art)) await app.project.create(sheetPath(name), drawingSheet(`art/${name}.art.json`, art));
  choose(name);
  screen = "Draw";
  app.render();
}

export function spriteKey(event: KeyboardEvent) {
  if (!app || screen !== "Draw") return;
  if (rasterOf(app, sheet(app))) paintKey(app, event);
  else drawKey(app, event);
}

export function spritesView(target: App): View {
  app = target;
  const sheets = settle(app);
  const data = sheet(app);
  const clips = Object.keys(data?.clips ?? {});
  const list = section("Sprites", plus("New sprite", () => {
    const at = document.activeElement!.getBoundingClientRect();
    menu(at.left, at.bottom, null, [...newChoices(), { label: "Import images", run: () => picker.click() }]);
  }), picker, sheets.map((name) => {
    const frame = drawingOf(sheetOf(app, name)) ? sheetOf(app, name)!.frames[0] : undefined;
    const painting = rasterOf(app, sheetOf(app, name));
    return item(name, name === chosen.sheet, () => (choose(name), app.render()), painting ? `${app.project.data<{ width: number }>(painting)!.width} raster` : frame ? `${frame.w}×${frame.h}` : `clips ${Object.keys(sheetOf(app, name)?.clips ?? {}).length}`);
  }));
  const tabs = h("div", { class: "tabs modes" }, MODE_TABS.map((m) => h("button", { "aria-pressed": String(screen === m), onClick: () => ((screen = m), app.render()) }, m)));
  if (screen === "Atlas") {
    return { ...atlasView(app, (path) => {
      const found = app.project.list("sheets", ".sheet.json").find((n) => drawingOf(sheetOf(app, n)) === path || rasterOf(app, sheetOf(app, n)) === path);
      if (!found) return toast("No sheet shows that drawing on its own", true);
      choose(found);
      screen = "Draw";
      app.render();
    }, (path) => void convert(path)), header: [tabs, button(app, screen === "Atlas" ? currentAtlas() : chosen.sheet)] };
  }
  const header = [
    tabs,
    h("button", { class: "outline", onClick: offerNew }, "New sprite"),
    button(app, chosen.sheet),
  ];
  if (screen === "Draw" && rasterOf(app, data)) return { ...paintView(app, [list]), header };
  if (screen === "Draw" && data && drawingOf(data) && app.project.data(drawingOf(data)!)) return { ...drawView(app, [list]), header };
  const left = [list, clipsSection(app, () => (play(), app.render()))];
  if (!data) {
    return { header, left, main: h("div", { class: "center" }, h("h1", {}, "No sprites yet"), h("div", { class: "dim" }, "Draw one, or import PNG images, a sprite sheet, or a pack with its XML atlas."), h("button", { class: "primary", onClick: offerNew }, "New sprite"), h("button", { class: "primary", onClick: () => picker.click() }, "Import images")) };
  }
  const current = clip(app);
  const frame = data.frames[frameIndex(app)];
  const tools = h("div", { class: "float tools" }, MODES.map((m) => h("button", { "aria-pressed": String(mode === m), onClick: () => ((mode = m), app.render()) }, m)),
    h("button", { onClick: () => ((playing = !playing), play(), app.render()) }, playing ? "Stop" : "Play"));
  const tags = [...new Set(["body", tag, ...data.frames.flatMap((f) => f.boxes?.map((b) => b.tag) ?? [])])];
  const boxed = frame?.boxes?.find((b) => b.tag === tag)?.box;
  const boxSection = () => section("Boxes · frame", plus("New tag", async () => {
    const name = await askName("Name of the new tag");
    if (name && /^[A-Za-z0-9_-]+$/.test(name)) (tag = name), (mode = "Box"), app.render();
  }),
    tags.map((name) => item(name, name === tag, () => ((tag = name), (mode = "Box"), app.render()), frame?.boxes?.some((b) => b.tag === name) ? "●" : "")),
    !boxed && h("div", { class: "dim" }, `Pick Box and drag on the frame.`),
    boxed && ["x", "y", "w", "h"].map((label, n) => field(label, boxed[n], (v) => edit((s) => {
      const next = [...boxed] as BoxTuple;
      next[n] = v;
      setBox(s, frameIndex(app), tag, next);
    }))),
    boxed && current && h("button", { class: "outline", onClick: () => edit((s) => { for (const i of s.clips[chosen.clip].frames) setBox(s, i, tag, boxed); }) }, "Apply to all frames"));
  if (screen === "Draw") return { header, left, main: h("div", { class: "center" }, h("h1", {}, "This sprite is made of PNG images"), h("div", { class: "dim" }, "Frames shows its animations, anchor and boxes."), h("button", { class: "primary", onClick: () => ((screen = "Frames"), app.render()) }, "Frames")) };
  requestAnimationFrame(draw);
  return {
    header,
    left,
    main: h("div", { class: "code" }, h("div", { class: "editor", style: "position:relative" }, canvas, tools), strip(data)),
    right: [
      current ? section("Clip", null,
        field("fps", current.fps, (v) => (edit((s) => (s.clips[chosen.clip].fps = v)), setTimeout(play, 50)), { min: 0.1, max: 120 }),
        select("mode", current.mode, ["loop", "once", "pingpong"], (v) => edit((s) => (s.clips[chosen.clip].mode = v as "loop"))),
        field(`event on frame ${chosen.position + 1}`, current.events?.[chosen.position] ?? "", (v) => edit((s) => {
          const events = { ...s.clips[chosen.clip].events };
          const name = String(v).trim();
          if (/^[A-Za-z_]\w*$/.test(name)) events[chosen.position] = name;
          else delete events[chosen.position];
          if (Object.keys(events).length) s.clips[chosen.clip].events = events;
          else delete s.clips[chosen.clip].events;
        })),
        h("label", { class: "field" }, h("span", {}, "Onion skin"), h("input", { type: "checkbox", checked: onion, onChange: () => ((onion = !onion), draw()) }))) : h("div", { class: "dim" }, "Add an animation with +."),
      boxSection(),
    ],
    status: ['boxes are per frame · onOverlap(other, mine, theirs) · click without dragging to clear'],
    stage: true,
  };
}
