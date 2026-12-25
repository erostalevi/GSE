/** Sheets and animations: frames, timing, anchor, named boxes and image import. */
import { frameSize, gridSheet, looseSheet, tagColor, xmlSheet, type BoxTuple, type Sheet } from "@gse/runtime/formats";
import { sheetOf, sheetPath, type App, type View } from "./app.ts";
import { ask, askName, choose, field, h, image, item, plus, section, toast } from "./core.ts";
import { drawFrame } from "./level.ts";

const MODES = ["Move", "Box", "Anchor"] as const;
let app: App;
let sheetName = "";
let clipName = "";
let position = 0;
let mode: (typeof MODES)[number] = "Box";
let tag = "body";
let playing = false;
let onion = false;
let dragging: [number, number] | null = null;
let preview: BoxTuple | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
const SCALE = 10;

const canvas = h("canvas", { class: "fill", "aria-label": "Frame" });

const sheet = () => sheetOf(app, sheetName);
const clip = () => sheet()?.clips[clipName];
const frameIndex = () => clip()?.frames[position] ?? clip()?.frames[0] ?? position;
const edit = (change: (s: Sheet) => void) => void app.project.edit<Sheet>(sheetPath(sheetName), change);

/** Where the anchor is drawn, in canvas pixels. */
const origin = (): [number, number] => [canvas.width / 2, canvas.height * 0.7];

function draw() {
  const data = app && sheet();
  const rect = canvas.getBoundingClientRect();
  if (!data || !rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  const frame = data.frames[frameIndex()];
  if (!frame) return;
  const [ox, oy] = origin();
  const [width, height] = frameSize(data, frame);
  const ax = Math.round(width * data.anchor[0]);
  const ay = Math.round(height * data.anchor[1]);
  context.translate(ox, oy);
  context.scale(SCALE, SCALE);
  const frames = clip()?.frames ?? [];
  if (onion && frames.length > 1) {
    const before = data.frames[frames[(position + frames.length - 1) % frames.length]];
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

/** Pixel position relative to the anchor. */
function local(event: MouseEvent): [number, number] {
  const rect = canvas.getBoundingClientRect();
  const [ox, oy] = origin();
  return [Math.round((event.clientX - rect.left - ox) / SCALE), Math.round((event.clientY - rect.top - oy) / SCALE)];
}
const boxFrom = ([ax, ay]: [number, number], [bx, by]: [number, number]): BoxTuple => [Math.min(ax, bx), Math.min(ay, by), Math.abs(ax - bx), Math.abs(ay - by)];

canvas.addEventListener("pointerdown", (event) => {
  if (mode === "Move") return;
  if (mode === "Anchor") {
    const data = sheet()!;
    const frame = data.frames[frameIndex()];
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
  edit((s) => setBox(s, frameIndex(), tag, box[2] < 1 || box[3] < 1 ? null : box));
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
  const current = clip();
  if (playing && current) {
    timer = setInterval(() => {
      if (app.tab !== "Sprites") return clearInterval(timer);
      position = (position + 1) % (clip()?.frames.length || 1);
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
    sheetName = name;
    clipName = "";
    app.render();
  } catch (error) {
    toast((error as Error).message, true);
  }
}

const picker = h("input", { type: "file", multiple: true, accept: ".png,.jpg,.jpeg,.xml", hidden: true, onChange: () => {
  void importFiles([...(picker.files ?? [])]);
  picker.value = "";
} });

/** Moves frame events along when frames are moved or removed. */
function spliceFrames(clip: Sheet["clips"][string], at: number, remove: number, insertFrom?: number) {
  const items = clip.frames.map((frame, i) => ({ frame, event: clip.events?.[i] }));
  if (insertFrom === undefined) items.splice(at, remove);
  else items.splice(at, 0, ...items.splice(insertFrom, 1));
  clip.frames = items.map((i) => i.frame);
  const events = Object.fromEntries(items.flatMap((item, i) => (item.event ? [[String(i), item.event]] : [])));
  if (Object.keys(events).length) clip.events = events;
  else delete clip.events;
}

function strip(data: Sheet) {
  const current = clip();
  const shownFrames = current ? current.frames : data.frames.map((_, i) => i);
  const buttons = shownFrames.map((index, n) => {
    const frame = data.frames[index];
    const [width, height] = frameSize(data, frame);
    const small = h("canvas", { width, height });
    const paint = () => drawFrame(small.getContext("2d")!, data, frame, 0, 0, paint);
    paint();
    return h("button", { "aria-pressed": String(n === position), draggable: "true",
      onClick: () => ((position = n), app.render()),
      onDragstart: (e: DragEvent) => e.dataTransfer?.setData("text/plain", String(n)),
      onDragover: (e: DragEvent) => e.preventDefault(),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        const from = Number(e.dataTransfer?.getData("text/plain"));
        if (current && Number.isInteger(from)) edit((s) => spliceFrames(s.clips[clipName], n, 0, from));
      },
    }, small, String(n + 1));
  });
  return h("div", { class: "strip" }, buttons, current && plus("Add frame", () => {
    const choice = Number(prompt(`Frame number to add (1 to ${data.frames.length})`, String(frameIndex() + 2)));
    if (Number.isInteger(choice) && choice >= 1 && choice <= data.frames.length) edit((s) => s.clips[clipName].frames.push(choice - 1));
  }), current && current.frames.length > 1 && h("button", { onClick: () => {
    const at = position;
    position = 0;
    edit((s) => spliceFrames(s.clips[clipName], at, 1));
  } }, "Remove frame"));
}

export function spritesView(target: App): View {
  app = target;
  const sheets = app.project.list("sheets", ".sheet.json");
  if (!sheets.includes(sheetName)) sheetName = sheets[0] ?? "";
  const data = sheet();
  const clips = Object.keys(data?.clips ?? {});
  if (!clips.includes(clipName)) clipName = clips[0] ?? "";
  if (position >= (clip()?.frames.length ?? data?.frames.length ?? 1)) position = 0;
  const left = [
    section("Sprites", plus("Import images", () => picker.click()), picker,
      sheets.map((name) => item(name, name === sheetName, () => ((sheetName = name), (clipName = ""), (position = 0), app.render()), `clips ${Object.keys(sheetOf(app, name)?.clips ?? {}).length}`))),
    section("Clips", plus("New animation", async () => {
      const name = await askName("Name of the new animation");
      if (name) (clipName = name), edit((s) => (s.clips[name] = { frames: [frameIndex()], fps: 10, mode: "loop" }));
    }), clips.map((name) => item(name, name === clipName, () => ((clipName = name), (position = 0), play(), app.render()), `${data!.clips[name].frames.length} fr`))),
  ];
  if (!data) {
    return { left, main: h("div", { class: "center" }, h("h1", {}, "No sprites yet"), h("div", { class: "dim" }, "Import PNG images, a sprite sheet, or a pack with its XML atlas."), h("button", { class: "primary", onClick: () => picker.click() }, "Import images")) };
  }
  const current = clip();
  const frame = data.frames[frameIndex()];
  const tools = h("div", { class: "float tools" }, MODES.map((m) => h("button", { "aria-pressed": String(mode === m), onClick: () => ((mode = m), app.render()) }, m)),
    h("button", { onClick: () => ((playing = !playing), play(), app.render()) }, playing ? "Stop" : "Play"));
  const tags = [...new Set(["body", tag, ...data.frames.flatMap((f) => f.boxes?.map((b) => b.tag) ?? [])])];
  const chosen = frame?.boxes?.find((b) => b.tag === tag)?.box;
  const boxSection = () => section("Boxes · frame", plus("New tag", async () => {
    const name = await askName("Name of the new tag");
    if (name && /^[A-Za-z0-9_-]+$/.test(name)) (tag = name), (mode = "Box"), app.render();
  }),
    tags.map((name) => item(name, name === tag, () => ((tag = name), (mode = "Box"), app.render()), frame?.boxes?.some((b) => b.tag === name) ? "●" : "")),
    !chosen && h("div", { class: "dim" }, `Pick Box and drag on the frame.`),
    chosen && ["x", "y", "w", "h"].map((label, n) => field(label, chosen[n], (v) => edit((s) => {
      const next = [...chosen] as BoxTuple;
      next[n] = v;
      setBox(s, frameIndex(), tag, next);
    }))),
    chosen && current && h("button", { class: "outline", onClick: () => edit((s) => { for (const i of s.clips[clipName].frames) setBox(s, i, tag, chosen); }) }, "Apply to all frames"));
  requestAnimationFrame(draw);
  return {
    left,
    main: h("div", { class: "code" }, h("div", { class: "editor", style: "position:relative" }, canvas, tools), strip(data)),
    right: [
      current ? section("Clip", null,
        field("fps", current.fps, (v) => (edit((s) => (s.clips[clipName].fps = v)), setTimeout(play, 50)), { min: 0.1, max: 120 }),
        choose("mode", current.mode, ["loop", "once", "pingpong"], (v) => edit((s) => (s.clips[clipName].mode = v as "loop"))),
        field(`event on frame ${position + 1}`, current.events?.[position] ?? "", (v) => edit((s) => {
          const events = { ...s.clips[clipName].events };
          const name = String(v).trim();
          if (/^[A-Za-z_]\w*$/.test(name)) events[position] = name;
          else delete events[position];
          if (Object.keys(events).length) s.clips[clipName].events = events;
          else delete s.clips[clipName].events;
        })),
        h("label", { class: "field" }, h("span", {}, "Onion skin"), h("input", { type: "checkbox", checked: onion, onChange: () => ((onion = !onion), draw()) }))) : h("div", { class: "dim" }, "Add an animation with +."),
      boxSection(),
    ],
    status: ['boxes are per frame · onOverlap(other, mine, theirs) · click without dragging to clear'],
    stage: true,
  };
}
