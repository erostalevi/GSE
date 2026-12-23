import { clamp, lerp } from "./math.ts";

export type Easing = (t: number) => number;

export const easing = {
  linear: (t: number) => t,
  inQuad: (t: number) => t * t,
  outQuad: (t: number) => t * (2 - t),
  inOutQuad: (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  inCubic: (t: number) => t ** 3,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outBack: (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  outElastic: (t: number) =>
    t === 0 || t === 1 ? t : 2 ** (-10 * t) * Math.sin(((t * 10 - 0.75) * 2 * Math.PI) / 3) + 1,
} satisfies Record<string, Easing>;

export function tween(from: number, to: number, seconds: number, ease: Easing = easing.linear) {
  let time = 0;
  return {
    get value() {
      return lerp(from, to, ease(seconds <= 0 ? 1 : clamp(time / seconds, 0, 1)));
    },
    get done() {
      return time >= seconds;
    },
    update(dt: number) {
      time += dt;
      return this.value;
    },
  };
}

export interface Keyframe { time: number; value: number; ease?: Easing; }

/** Value over time through keyframes. `ease` applies to the segment that ends at its key. */
export function curve(keys: readonly Keyframe[]) {
  if (keys.length === 0) throw new Error("a curve needs at least one key");
  const sorted = [...keys].sort((a, b) => a.time - b.time);
  return (time: number): number => {
    const next = sorted.findIndex((k) => k.time >= time);
    if (next === 0) return sorted[0].value;
    if (next === -1) return sorted[sorted.length - 1].value;
    const a = sorted[next - 1];
    const b = sorted[next];
    return lerp(a.value, b.value, (b.ease ?? easing.linear)((time - a.time) / (b.time - a.time)));
  };
}

export const cubicBezier = (p0: number, p1: number, p2: number, p3: number, t: number) => {
  const u = 1 - t;
  return u ** 3 * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t ** 3 * p3;
};

/** Smooth path segment from p1 to p2 (Catmull-Rom). */
export const catmullRom = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3);

/** Steps through sprite sheet frames at a fixed rate, independent of the display rate. */
export function spriteAnimation(frames: readonly number[], fps: number, loop = true) {
  if (frames.length === 0 || fps <= 0) throw new Error("an animation needs frames and a positive fps");
  let time = 0;
  const index = () => {
    const step = Math.floor(time * fps);
    return loop ? step % frames.length : Math.min(step, frames.length - 1);
  };
  return {
    get frame() {
      return frames[index()];
    },
    get done() {
      return !loop && time * fps >= frames.length;
    },
    update(dt: number) {
      time += dt;
    },
    reset() {
      time = 0;
    },
  };
}
