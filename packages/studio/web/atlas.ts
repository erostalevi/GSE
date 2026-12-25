/** The Atlas screen: pick drawings and PNGs, pack them into pages a game loads. */
import type { Sheet } from "@gse/runtime/formats";
import { artFrameAt, parseDrawing, rasterise } from "@gse/runtime/pixels";
import { buildKey, clipsUsing, inputName, pack, pagePath, rebuilt, type Piece } from "../src/pack.ts";
import { sheetOf, sheetPath, type App, type View } from "./app.ts";
import { flatten } from "./raster.ts";
import { api, askName, choose, field, fileUrl, h, image, item, menu, plus, section, toast } from "./core.ts";

const MAX_PAGE_BYTES = 32 * 1024 * 1024;
const MAX_SOURCE = 4096;

let app: App;
let name = "";
let page = 0;
let zoom = 0;
let outlines = true;
let frame = -1;
let building = false;

const canvas = h("canvas", { class: "fill", "aria-label": "Atlas page" });
const atlasSheet = () => sheetOf(app, name) as Sheet;
const edit = (change: (s: Sheet) => void) => app.project.edit<Sheet>(sheetPath(name), change);
const atlasNames = () => app.project.list("sheets", ".sheet.json").filter((n) => sheetOf(app, n)?.atlas);
const clean = (file: string) => file.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^[^A-Za-z0-9]+/, "");

interface Source extends Piece { picture: CanvasImageSource; x: number; y: number }

/** Width and height from a PNG's header, so a huge one is refused before it is decoded. */
function pngSize(bytes: ArrayBuffer): [number, number] | null {
  const view = new DataView(bytes);
  return view.byteLength > 24 && view.getUint32(0) === 0x89504e47 ? [view.getUint32(16), view.getUint32(20)] : null;
}

async function load(input: string): Promise<{ bytes: ArrayBuffer; sources: Source[] }> {
  const response = await fetch(fileUrl(input));
  if (!response.ok) throw new Error(`${input} is missing`);
  const bytes = await response.arrayBuffer();
  const label = inputName(input);
  if (input.endsWith(".art.json")) {
    const art = parseDrawing(JSON.parse(new TextDecoder().decode(bytes)), input);
    if (art.kind === "raster") {
      const sources: Source[] = [];
      for (const [n, frame] of art.frameOrder.entries()) sources.push({ name: `${label}/${n + 1}`, w: art.width, h: art.height, picture: await flatten(art, frame), x: 0, y: 0 });
      return { bytes, sources };
    }
    const { width, height, data } = rasterise(art);
    const picture = h("canvas", { width, height });
    picture.getContext("2d")!.putImageData(new ImageData(data, width, height), 0, 0);
    return { bytes, sources: art.frameOrder.map((_, n) => {
      const [x, y] = artFrameAt(art, n);
      return { name: `${label}/${n + 1}`, w: art.width, h: art.height, picture, x, y };
    }) };
  }
  const size = pngSize(bytes);
  if (size && size.some((n) => n > MAX_SOURCE)) throw new Error(`${input} is larger than ${MAX_SOURCE} pixels`);
  const picture = await createImageBitmap(new Blob([bytes]));
  if (picture.width > MAX_SOURCE || picture.height > MAX_SOURCE) throw new Error(`${input} is larger than ${MAX_SOURCE} pixels`);
  return { bytes, sources: [{ name: label, w: picture.width, h: picture.height, picture, x: 0, y: 0 }] };
}

const hex = async (data: BufferSource) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function build(name: string) {
  const atlasSheet = () => sheetOf(app, name) as Sheet;
  const edit = (change: (s: Sheet) => void) => app.project.edit<Sheet>(sheetPath(name), change);
  const sheet = atlasSheet();
  const options = sheet.atlas!;
  const loaded = await Promise.all(options.inputs.map(load));
  const sources = new Map(loaded.flatMap((l) => l.sources).map((s) => [s.name, s]));
  const packed = pack([...sources.values()].map(({ name: id, w, h: height }) => ({ name: id, w, h: height })), options);

  const images: string[] = [];
  for (const [n, size] of packed.pages.entries()) {
    const target = h("canvas", { width: size.w, height: size.h });
    const context = target.getContext("2d")!;
    context.imageSmoothingEnabled = false;
    for (const place of packed.places.filter((p) => p.page === n)) {
      const s = sources.get(place.name)!;
      const e = options.extrude;
      // Edges first, stretched outwards, then the piece itself over the middle.
      if (e) {
        for (const [sx, dx, sw, dw] of [[0, -e, 1, e], [0, 0, s.w, s.w], [s.w - 1, s.w, 1, e]]) {
          for (const [sy, dy, sh, dh] of [[0, -e, 1, e], [0, 0, s.h, s.h], [s.h - 1, s.h, 1, e]]) {
            context.drawImage(s.picture, s.x + sx, s.y + sy, sw, sh, place.x + dx, place.y + dy, dw, dh);
          }
        }
      } else context.drawImage(s.picture, s.x, s.y, s.w, s.h, place.x, place.y, s.w, s.h);
    }
    const blob = await new Promise<Blob | null>((resolve) => target.toBlob(resolve, "image/png"));
    if (!blob || blob.size > MAX_PAGE_BYTES) throw new Error("a page is over 32 MB; lower maxSize");
    const path = pagePath(name, n);
    await app.project.upload(path, blob);
    images.push(path);
  }
  const old = sheet.images.filter((path) => path.startsWith(`assets/atlases/${name}-`) && !images.includes(path));

  // New inputs get a clip with their frames.
  const present = new Set(sheet.frames.map((f) => f.name));
  const clips = Object.fromEntries(loaded.flatMap((l, i) => (l.sources.some((s) => present.has(s.name)) ? [] : [[clean(inputName(options.inputs[i]).split("/").pop()!), l.sources.map((s) => s.name)]])));
  const digests = await Promise.all(loaded.map((l) => hex(l.bytes)));
  // Of the options the pages were built with, so a change made meanwhile still shows as stale.
  const hash = await hex(new TextEncoder().encode(buildKey(options, digests)));
  await app.project.derive<Sheet>(sheetPath(name), (s) => {
    // A version from before this was an atlas has nothing to rebuild.
    if (!s.atlas) return;
    Object.assign(s, rebuilt({ ...s, clips: s.clips ?? {} }, packed, images, clips));
    s.atlas!.hash = hash;
  });
  for (const path of old) await api("DELETE", `file?path=${encodeURIComponent(path)}`);
  zoom = 0;
}

let queue: Promise<unknown> = Promise.resolve();
/** Builds a sheet's pages, one build at a time. */
export function buildAtlas(target: App, sheetName: string): Promise<void> {
  app = target;
  const next = queue.then(() => build(sheetName));
  queue = next.catch(() => {});
  return next;
}

async function run() {
  if (building) return;
  building = true;
  app.render();
  try {
    await buildAtlas(app, name);
  } catch (error) {
    toast((error as Error).message, true);
  }
  building = false;
  app.render();
}

function paintPage() {
  const sheet = app && sheetOf(app, name);
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  canvas.width = rect.width;
  canvas.height = rect.height;
  const context = canvas.getContext("2d")!;
  const path = sheet?.images[page];
  if (!path) return;
  const source = image(path, paintPage);
  if (!source.complete || !source.naturalWidth) return;
  if (!zoom) zoom = Math.min(16, Math.max(0.125, Math.min((rect.width - 40) / source.width, (rect.height - 100) / source.height)));
  const [left, top] = origin(source);
  context.imageSmoothingEnabled = false;
  context.fillStyle = "#111118";
  context.fillRect(left, top, source.width * zoom, source.height * zoom);
  context.drawImage(source, left, top, source.width * zoom, source.height * zoom);
  context.strokeStyle = "#3a3a4e";
  context.strokeRect(left - 0.5, top - 0.5, source.width * zoom + 1, source.height * zoom + 1);
  const label = document.getElementById("atlas-zoom");
  if (label) label.textContent = `${Math.round(zoom * 100)}%`;
  sheet!.frames.forEach((f, i) => {
    if (!f.name || f.i !== page || (!outlines && i !== frame)) return;
    context.strokeStyle = i === frame ? "#5fd0c5" : "#6f8cff66";
    context.strokeRect(left + f.x * zoom + 0.5, top + f.y * zoom + 0.5, f.w * zoom - 1, f.h * zoom - 1);
  });
}
const origin = (source: HTMLImageElement): [number, number] => [Math.round((canvas.width - source.width * zoom) / 2), Math.round((canvas.height - source.height * zoom) / 2) + 20];

canvas.addEventListener("click", (event) => {
  const sheet = sheetOf(app, name);
  const path = sheet?.images[page];
  if (!sheet || !path) return;
  const source = image(path, paintPage);
  const rect = canvas.getBoundingClientRect();
  const [left, top] = origin(source);
  const x = (event.clientX - rect.left - left) / zoom;
  const y = (event.clientY - rect.top - top) / zoom;
  frame = sheet.frames.findIndex((f) => f.name && f.i === page && x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
  app.render();
});
new ResizeObserver(() => paintPage()).observe(canvas);

async function newAtlas() {
  const wanted = await askName("Name of the new atlas");
  if (!wanted) return;
  if (app.project.text(sheetPath(wanted)) !== undefined) return toast("A sheet with that name exists already", true);
  await app.project.create(sheetPath(wanted), { format: 1, images: [], frames: [], clips: {}, anchor: [0.5, 1], atlas: { padding: 1, extrude: 0, maxSize: 2048, inputs: [] } });
  [name, page, zoom, frame] = [wanted, 0, 0, -1];
  app.render();
}

const addInput = (path: string) => edit((s) => void (s.atlas!.inputs.includes(path) || s.atlas!.inputs.push(path)));

async function dropped(files: File[]) {
  const images = files.filter((f) => /\.png$/i.test(f.name));
  if (!images.length) return toast("Drop PNG files", true);
  for (const file of images) {
    const path = `assets/${name}/${clean(file.name)}`;
    if (app.project.overview.files.includes(path)) {
      toast(`${path} exists already`, true);
      continue;
    }
    try {
      await app.project.upload(path, file);
      await addInput(path);
    } catch (error) {
      toast((error as Error).message, true);
    }
  }
}

function inputMenu(x: number, y: number) {
  const taken = atlasSheet().atlas!.inputs;
  const choices = app.project.overview.files.filter((f) => (/^art\/.+\.art\.json$/.test(f) || (/^assets\/.+\.(png|jpe?g)$/i.test(f) && !f.startsWith("assets/atlases/"))) && !taken.includes(f));
  if (!choices.length) return toast("Every drawing and picture is in this atlas already");
  menu(x, y, "Add input", choices.slice(0, 40).map((path) => ({ label: path, run: () => void addInput(path) })));
}

export const currentAtlas = () => name;

/** The Atlas screen. `editDrawing` opens the drawing a frame came from. */
export function atlasView(target: App, editDrawing: (path: string) => void, convert: (path: string) => void): View {
  app = target;
  const names = atlasNames();
  if (!names.includes(name)) [name, page, zoom, frame] = [names[0] ?? "", 0, 0, -1];
  const list = section("Atlases", plus("New atlas", () => void newAtlas()), names.map((n) => {
    const pages = sheetOf(app, n)!.images.length;
    return item(n, n === name, () => (([name, page, zoom, frame] = [n, 0, 0, -1]), app.render()), `${pages} page${pages === 1 ? "" : "s"}`);
  }));
  if (!name) {
    return { left: [list], main: h("div", { class: "center" }, h("h1", {}, "No atlases yet"), h("div", { class: "dim" }, "An atlas packs drawings and PNG images into pages a game loads."), h("button", { class: "primary", onClick: () => void newAtlas() }, "New atlas")) };
  }
  const sheet = atlasSheet();
  const options = sheet.atlas!;
  const stale = app.project.overview.problems.some((p) => p.file === sheetPath(name) && p.message.includes("out of date"));
  const area = sheet.images.length ? sheet.frames.reduce((sum, f) => sum + (f.name ? f.w * f.h : 0), 0) : 0;
  const sizes = sheet.images.map((path) => image(path, () => app.render()));
  const total = sizes.reduce((sum, s) => sum + s.naturalWidth * s.naturalHeight, 0);
  if (page >= sheet.images.length) page = 0;
  if (frame >= sheet.frames.length || !sheet.frames[frame]?.name) frame = -1;

  const inputs = section("Inputs", plus("Add input", () => {
    const at = document.activeElement!.getBoundingClientRect();
    inputMenu(at.left, at.bottom);
  }), options.inputs.map((path) => {
    const label = inputName(path);
    const mine = (n: string) => n === label || n.startsWith(`${label}/`);
    const node = item(path, false, () => {
      const at = sheet.frames.findIndex((f) => f.name && mine(f.name));
      if (at >= 0) (frame = at), (page = sheet.frames[at].i), app.render();
    }, path.endsWith(".art.json") ? `${sheet.frames.filter((f) => f.name && mine(f.name)).length || "–"} f` : undefined);
    node.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const used = clipsUsing(sheet, mine);
      menu(e.clientX, e.clientY, path, [{ label: "Remove from atlas", note: used.length ? `in ${used.length} clip${used.length === 1 ? "" : "s"}` : "", danger: true,
        run: () => void edit((s) => (s.atlas!.inputs = s.atlas!.inputs.filter((p) => p !== path))) }]);
    });
    return node;
  }), !options.inputs.length && h("div", { class: "dim" }, "Add with + or drop PNG files on the page."));

  const main = h("div", { style: "position:absolute;inset:0" }, canvas,
    !sheet.images.length && h("div", { class: "center dim", style: "position:absolute;inset:0;pointer-events:none" }, options.inputs.length ? "Press Rebuild to make the pages." : "Add drawings or drop PNG files here."),
    sheet.images.length > 0 && h("div", { class: "float", style: "left:12px;top:12px" }, sheet.images.map((_, n) => h("button", { "aria-pressed": String(n === page), onClick: () => (([page, zoom] = [n, 0]), app.render()) }, `page ${n + 1}`))),
    h("div", { class: "float zoom" }, h("button", { onClick: () => ((zoom /= 1.5), paintPage()) }, "−"), h("span", { class: "mono", id: "atlas-zoom" }, ""), h("button", { onClick: () => ((zoom *= 1.5), paintPage()) }, "+"),
      h("button", { "aria-pressed": String(outlines), onClick: () => ((outlines = !outlines), app.render()) }, "outlines")));
  main.addEventListener("dragover", (e) => e.preventDefault());
  main.addEventListener("drop", (e) => {
    e.preventDefault();
    void dropped([...(e.dataTransfer?.files ?? [])]);
  });

  const picked = sheet.frames[frame];
  const drawing = picked && options.inputs.find((p) => p.endsWith(".art.json") && picked.name!.startsWith(`${inputName(p)}/`));
  const png = picked && options.inputs.find((p) => !p.endsWith(".art.json") && picked.name === inputName(p));
  const value = (text: string) => h("span", { class: "mono" }, text);
  const row = (label: string, text: string) => h("div", { class: "field" }, h("span", {}, label), value(text));
  requestAnimationFrame(paintPage);
  return {
    left: [list, inputs],
    main,
    right: [
      section("packing", null,
        field("padding", options.padding, (v: number) => void edit((s) => (s.atlas!.padding = Math.min(16, Math.max(0, Math.round(v))))), { min: 0, max: 16, step: 1 }),
        field("extrude", options.extrude, (v: number) => void edit((s) => (s.atlas!.extrude = Math.min(8, Math.max(0, Math.round(v))))), { min: 0, max: 8, step: 1 }),
        choose("maxSize", String(options.maxSize), ["256", "512", "1024", "2048", "4096"], (v) => void edit((s) => (s.atlas!.maxSize = Number(v))))),
      section("result", null,
        row("pages", String(sheet.images.length)),
        row("waste", total ? `${Math.max(0, Math.round((1 - area / total) * 100))} %` : "–"),
        row("memory", total ? `${(total * 4 / 1048576).toFixed(total * 4 < 1048576 ? 2 : 0)} MB` : "–"),
        h("div", { class: "card" }, stale && h("span", { style: "color:var(--play)" }, "stale: inputs or packing changed after the last build"),
          h("button", { class: stale ? "primary" : "outline", disabled: building || !!app.project.overview.guest?.readOnly, onClick: () => void run() }, building ? "Building…" : "Rebuild"))),
      picked && section("frame", null,
        row("name", picked.name!),
        row("size", `${picked.w}×${picked.h} · page ${picked.i + 1}`),
        drawing && h("button", { class: "outline", onClick: () => editDrawing(drawing) }, "Edit drawing"),
        png && h("button", { class: "outline", onClick: () => convert(png) }, "Convert PNG to drawing")),
    ].filter(Boolean) as Node[],
    status: [`${sheet.images.length} page${sheet.images.length === 1 ? "" : "s"}${stale ? " · stale" : ""}`, "drop PNG files here to add them · right click an input to remove it"],
    stage: true,
  };
}
