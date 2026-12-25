/**
 * Running inside someone else's web page (`gse bundle --target web`): the game draws into
 * a canvas the page provides and leaves the rest of the page alone.
 */
export interface Embed {
  name: string;
  canvas: HTMLCanvasElement;
}

let current: Embed | null = null;

/** Called by the web build before the game starts. The canvas is `gse-<name>` unless given. */
export function embed(name: string, id = `gse-${name}`): void {
  const canvas = document.getElementById(id);
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error(`add <canvas id="${id}"></canvas> to the page`);
  // Keys reach the game only while it is clicked into, so the page keeps scrolling and typing.
  canvas.tabIndex = canvas.tabIndex < 0 ? 0 : canvas.tabIndex;
  canvas.addEventListener("pointerdown", () => canvas.focus({ preventScroll: true }));
  current = { name, canvas };
}

export const embedded = () => current;

/** The canvas to draw on: the page's when embedded, otherwise the one with this id. */
export function gameCanvas(id = "game"): HTMLCanvasElement {
  return current?.canvas ?? (document.getElementById(id) as HTMLCanvasElement | null) ?? document.body.appendChild(document.createElement("canvas"));
}

/** Looks that the page's own CSS can override, since `:where` weighs nothing. */
export function embedStyle(canvas: HTMLCanvasElement, width: number, height: number, pixelArt: boolean): void {
  const style = document.createElement("style");
  style.textContent = `:where(#${CSS.escape(canvas.id)}){display:block;width:100%;aspect-ratio:${width}/${height};object-fit:contain;outline:none;touch-action:none;image-rendering:${pixelArt ? "pixelated" : "auto"}}`;
  document.head.prepend(style);
}
