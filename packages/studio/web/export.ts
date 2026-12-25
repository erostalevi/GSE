/** Writing pictures out of the project, into exports/<sheet>/. */
import { frameSize, type Sheet } from "@gse/runtime/formats";
import { sheetOf, type App } from "./app.ts";
import { api, h, image, menu, picture, toast } from "./core.ts";
import { chosen, frameIndex } from "./selection.ts";

const MAX_STRIP = 16384;
const plain = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "") || "clip";

async function source(path: string): Promise<CanvasImageSource> {
  if (!path.endsWith(".art.json")) await image(path, () => {}).decode();
  const found = picture(path, () => {});
  if (!found) throw new Error(`${path} could not be read`);
  return found;
}

/** Frames side by side, `zoom` times their size, with hard pixel edges. */
async function row(sheet: Sheet, frames: number[], zoom: number): Promise<Blob> {
  const list = frames.map((i) => sheet.frames[i]);
  const width = list.reduce((sum, f) => sum + f.w * zoom, 0);
  const height = Math.max(...list.map((f) => f.h * zoom));
  if (width > MAX_STRIP || height > MAX_STRIP) throw new Error(`the picture would be over ${MAX_STRIP} pixels`);
  const canvas = h("canvas", { width, height });
  const context = canvas.getContext("2d")!;
  context.imageSmoothingEnabled = false;
  let x = 0;
  for (const frame of list) {
    context.drawImage(await source(sheet.images[frame.i]), frame.x, frame.y, frame.w, frame.h, x, 0, frame.w * zoom, frame.h * zoom);
    x += frame.w * zoom;
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("that picture cannot be saved"))), "image/png"));
}

const json = (value: unknown) => new Blob([JSON.stringify(value, null, 2) + "\n"]);

async function send(app: App, name: string, files: [string, () => Promise<Blob> | Blob][]) {
  try {
    await app.project.saving();
    for (const [file, make] of files) await api("PUT", `export?sheet=${encodeURIComponent(name)}&file=${file}`, await make());
    toast(`Exported to exports/${name}/`);
  } catch (error) {
    toast((error as Error).message, true);
  }
}

export function exportButton(app: App, name: string): HTMLButtonElement {
  const button = h("button", { class: "outline", disabled: !!app.project.overview.guest, title: app.project.overview.guest ? "Only the host can export" : "" }, "Export…");
  button.addEventListener("click", () => {
    const sheet = sheetOf(app, name);
    if (!sheet?.frames.length) return toast("There is nothing to export yet", true);
    const clipName = chosen.sheet === name ? chosen.clip : Object.keys(sheet.clips)[0];
    const clip = sheet.clips[clipName];
    const index = chosen.sheet === name ? frameIndex(app) : 0;
    const frame = sheet.frames[index];
    const at = button.getBoundingClientRect();
    menu(at.left, at.bottom, `Export ${name}`, [
      ...[1, 2, 4, 8].filter((zoom) => frame && Math.max(frame.w, frame.h) * zoom <= 4096).map((zoom) => ({
        label: `This frame at ${zoom}x`, run: () => void send(app, name, [[`frame-${index + 1}-${zoom}x.png`, () => row(sheet, [index], zoom)]]),
      })),
      ...(clip ? [{ label: `Strip of "${clipName}"`, run: () => void send(app, name, [
        [`${plain(clipName)}.png`, () => row(sheet, clip.frames, 1)],
        [`${plain(clipName)}.json`, () => json({ frameSize: [sheet.frames[clip.frames[0]].w, sheet.frames[clip.frames[0]].h], gameSize: frameSize(sheet, sheet.frames[clip.frames[0]]), fps: clip.fps, mode: clip.mode, frames: clip.frames.length })],
      ]) }] : []),
      { label: "Whole sheet", run: () => void send(app, name, [
        ...sheet.images.map((path, i): [string, () => Promise<Blob>] => [`page-${i + 1}.png`, async () => {
          const found = (await source(path)) as HTMLImageElement | HTMLCanvasElement;
          const canvas = h("canvas", { width: found.width, height: found.height });
          canvas.getContext("2d")!.drawImage(found, 0, 0);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob!), "image/png"));
        }]),
        ["sheet.json", () => json({ frames: sheet.frames.map((f) => ({ page: f.i + 1, x: f.x, y: f.y, w: f.w, h: f.h, name: f.name })), clips: sheet.clips })],
      ]) },
    ]);
  });
  return button;
}
