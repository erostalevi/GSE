import { clamp } from "./math.ts";

export interface Point {
  x: number;
  y: number;
}

export interface CameraOptions {
  /** Size of what is shown, in game pixels. */
  width: number;
  height: number;
  /** The camera never shows beyond these. */
  bounds?: { x: number; y: number; width: number; height: number };
  /** The target may move this far from the centre before the camera follows. */
  deadzone?: { width: number; height: number };
  /** Higher follows faster. 0 snaps. */
  smoothing?: number;
  zoom?: number;
  /** Keeps the camera on whole screen pixels, so pixel art is not resampled while moving. */
  pixelSnap?: boolean;
}

/** A 2D camera: follow, limits, zoom and screen shake. */
export function createCamera(options: CameraOptions) {
  let x = options.width / 2;
  let y = options.height / 2;
  let zoom = options.zoom ?? 1;
  let trauma = 0;
  let offset = { x: 0, y: 0 };

  const limit = () => {
    const b = options.bounds;
    if (!b) return;
    const halfW = options.width / zoom / 2;
    const halfH = options.height / zoom / 2;
    // A level smaller than the view stays centred.
    x = b.width <= halfW * 2 ? b.x + b.width / 2 : clamp(x, b.x + halfW, b.x + b.width - halfW);
    y = b.height <= halfH * 2 ? b.y + b.height / 2 : clamp(y, b.y + halfH, b.y + b.height - halfH);
  };

  /** The centre as drawn and clicked. */
  const at = () => (options.pixelSnap ? { x: Math.round(x * zoom) / zoom, y: Math.round(y * zoom) / zoom } : { x, y });

  const camera = {
    get x() { return x; },
    get y() { return y; },
    get zoom() { return zoom; },
    set zoom(value: number) {
      zoom = Math.max(0.05, value);
      limit();
    },
    /** New limits, e.g. for another level. */
    setBounds(bounds: CameraOptions["bounds"]) {
      options.bounds = bounds;
      limit();
    },
    lookAt(point: Point) {
      x = point.x;
      y = point.y;
      limit();
    },
    follow(target: Point, dt: number) {
      const halfW = (options.deadzone?.width ?? 0) / 2;
      const halfH = (options.deadzone?.height ?? 0) / 2;
      const wantX = target.x > x + halfW ? target.x - halfW : target.x < x - halfW ? target.x + halfW : x;
      const wantY = target.y > y + halfH ? target.y - halfH : target.y < y - halfH ? target.y + halfH : y;
      const t = options.smoothing ? 1 - Math.exp(-options.smoothing * dt) : 1;
      x += (wantX - x) * t;
      y += (wantY - y) * t;
      limit();
    },
    /** Frames every point, for games where several players share the screen. */
    frame(points: readonly Point[], padding: number, dt: number, maxZoom = 1, hold: { zoom?: number; area?: { x: number; y: number; w: number; h: number } } = {}) {
      if (points.length === 0) return;
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      const wide = Math.max(...xs) - Math.min(...xs) + padding * 2;
      const tall = Math.max(...ys) - Math.min(...ys) + padding * 2;
      const t = 1 - Math.exp(-(options.smoothing ?? 6) * dt);
      const want = hold.zoom ?? Math.min(maxZoom, options.width / wide, options.height / tall);
      zoom += (want - zoom) * t;
      // Arrive, so a whole number stays a whole number.
      if (Math.abs(want - zoom) < 0.001) zoom = want;
      // The target is kept inside the area, not the camera, so entering one is a glide.
      const inside = (value: number, from: number, size: number, half: number) =>
        size <= half * 2 ? from + size / 2 : clamp(value, from + half, from + size - half);
      let toX = (Math.max(...xs) + Math.min(...xs)) / 2;
      let toY = (Math.max(...ys) + Math.min(...ys)) / 2;
      if (hold.area) {
        toX = inside(toX, hold.area.x, hold.area.w, options.width / want / 2);
        toY = inside(toY, hold.area.y, hold.area.h, options.height / want / 2);
      }
      x += (toX - x) * t;
      y += (toY - y) * t;
      limit();
    },
    /** Adds screen shake, from 0 to 1. */
    shake(amount: number) {
      trauma = Math.min(1, trauma + amount);
    },
    update(dt: number) {
      trauma = Math.max(0, trauma - dt * 1.8);
      const power = trauma * trauma * 12;
      offset = { x: (Math.random() * 2 - 1) * power, y: (Math.random() * 2 - 1) * power };
    },
    toScreen: (point: Point) => ({
      x: (point.x - at().x) * zoom + options.width / 2,
      y: (point.y - at().y) * zoom + options.height / 2,
    }),
    toWorld: (point: Point) => ({
      x: (point.x - options.width / 2) / zoom + at().x,
      y: (point.y - options.height / 2) / zoom + at().y,
    }),
    /** Draws the scene in world coordinates. */
    draw(context: CanvasRenderingContext2D, scene: () => void) {
      context.save();
      context.translate(Math.round(options.width / 2 + offset.x), Math.round(options.height / 2 + offset.y));
      context.scale(zoom, zoom);
      context.translate(-at().x, -at().y);
      try {
        scene();
      } finally {
        context.restore();
      }
    },
  };
  limit();
  return camera;
}
