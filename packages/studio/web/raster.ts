/** Putting a high resolution frame together from its cels. */
import type { RasterArt } from "@gse/runtime/pixels";
import { fileUrl, h } from "./core.ts";

/** Cels are named by their content, so one loaded once never changes. */
const cels = new Map<string, Promise<HTMLImageElement>>();
export function cel(path: string): Promise<HTMLImageElement> {
  let found = cels.get(path);
  if (!found) {
    const image = new Image();
    image.src = fileUrl(path);
    found = image.decode().then(() => image);
    cels.set(path, found);
    found.catch(() => cels.delete(path));
  }
  return found;
}

/** The visible layers of a frame, bottom first. */
export async function flatten(art: RasterArt, frame: string): Promise<HTMLCanvasElement> {
  const canvas = h("canvas", { width: art.width, height: art.height });
  const context = canvas.getContext("2d")!;
  for (const layer of art.layerOrder) {
    const found = art.frames[frame]?.cels[layer];
    if (found && !art.layers[layer].hidden) context.drawImage(await cel(found.image), 0, 0);
  }
  return canvas;
}
