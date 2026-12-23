export type ScaleMode = "fit" | "integer" | "stretch";

export interface Viewport { x: number; y: number; width: number; height: number; scaleX: number; scaleY: number; }

/** Where a game of a given size lands inside the window. */
export function computeViewport(
  game: { width: number; height: number },
  window: { width: number; height: number },
  mode: ScaleMode,
): Viewport {
  let scaleX = window.width / game.width;
  let scaleY = window.height / game.height;
  if (mode !== "stretch") {
    let scale = Math.min(scaleX, scaleY);
    if (mode === "integer") scale = Math.max(1, Math.floor(scale));
    scaleX = scaleY = scale;
  }
  const width = game.width * scaleX;
  const height = game.height * scaleY;
  return { x: (window.width - width) / 2, y: (window.height - height) / 2, width, height, scaleX, scaleY };
}

export interface ScreenOptions {
  /** Size the game is written for. Drawing uses these coordinates. */
  width: number;
  height: number;
  mode?: ScaleMode;
  /** Render resolution multiplier. Lower is faster and blurrier. */
  resolution?: number;
  /** Keep hard pixel edges. */
  pixelArt?: boolean;
}

export function createScreen(canvas: HTMLCanvasElement, options: ScreenOptions) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("this window cannot draw 2D");
  let resolution = options.resolution ?? 1;
  let viewport = computeViewport(options, options, "fit");

  const resize = () => {
    viewport = computeViewport(options, { width: innerWidth, height: innerHeight }, options.mode ?? "fit");
    const ratio = (devicePixelRatio || 1) * resolution;
    canvas.width = Math.round(viewport.width * ratio);
    canvas.height = Math.round(viewport.height * ratio);
    Object.assign(canvas.style, {
      position: "absolute",
      left: `${viewport.x}px`,
      top: `${viewport.y}px`,
      width: `${viewport.width}px`,
      height: `${viewport.height}px`,
      imageRendering: options.pixelArt ? "pixelated" : "auto",
    });
    context.setTransform(canvas.width / options.width, 0, 0, canvas.height / options.height, 0, 0);
    context.imageSmoothingEnabled = !options.pixelArt;
  };
  addEventListener("resize", resize);
  resize();

  return {
    context,
    width: options.width,
    height: options.height,
    clear(color?: string) {
      if (color) {
        context.fillStyle = color;
        context.fillRect(0, 0, options.width, options.height);
      } else {
        context.clearRect(0, 0, options.width, options.height);
      }
    },
    setResolution(value: number) {
      resolution = Math.max(0.1, value);
      resize();
    },
    /** Window pixels (as in `input.pointer`) to game coordinates. */
    toGame: (x: number, y: number) => ({
      x: (x - viewport.x) / viewport.scaleX,
      y: (y - viewport.y) / viewport.scaleY,
    }),
    dispose: () => removeEventListener("resize", resize),
  };
}
