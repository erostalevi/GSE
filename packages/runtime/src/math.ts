export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const inverseLerp = (a: number, b: number, value: number) => (a === b ? 0 : (value - a) / (b - a));
export const remap = (value: number, from: [number, number], to: [number, number]) =>
  lerp(to[0], to[1], inverseLerp(from[0], from[1], value));
/** Moves toward a target without passing it. */
export const approach = (value: number, target: number, step: number) =>
  value < target ? Math.min(value + step, target) : Math.max(value - step, target);

/** Immutable: every operation returns a new vector. */
export class Vector2 {
  readonly x: number;
  readonly y: number;
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }
  static fromAngle(radians: number, length = 1) {
    return new Vector2(Math.cos(radians) * length, Math.sin(radians) * length);
  }
  add(o: Vector2) { return new Vector2(this.x + o.x, this.y + o.y); }
  sub(o: Vector2) { return new Vector2(this.x - o.x, this.y - o.y); }
  scale(s: number) { return new Vector2(this.x * s, this.y * s); }
  dot(o: Vector2) { return this.x * o.x + this.y * o.y; }
  cross(o: Vector2) { return this.x * o.y - this.y * o.x; }
  length() { return Math.hypot(this.x, this.y); }
  distance(o: Vector2) { return Math.hypot(this.x - o.x, this.y - o.y); }
  angle() { return Math.atan2(this.y, this.x); }
  normalize() {
    const length = this.length();
    return length === 0 ? new Vector2() : this.scale(1 / length);
  }
  rotate(radians: number) {
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    return new Vector2(this.x * cos - this.y * sin, this.x * sin + this.y * cos);
  }
  lerp(o: Vector2, t: number) { return new Vector2(lerp(this.x, o.x, t), lerp(this.y, o.y, t)); }
  equals(o: Vector2, epsilon = 1e-9) {
    return Math.abs(this.x - o.x) <= epsilon && Math.abs(this.y - o.y) <= epsilon;
  }
}

export class Vector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  add(o: Vector3) { return new Vector3(this.x + o.x, this.y + o.y, this.z + o.z); }
  sub(o: Vector3) { return new Vector3(this.x - o.x, this.y - o.y, this.z - o.z); }
  scale(s: number) { return new Vector3(this.x * s, this.y * s, this.z * s); }
  dot(o: Vector3) { return this.x * o.x + this.y * o.y + this.z * o.z; }
  cross(o: Vector3) {
    return new Vector3(
      this.y * o.z - this.z * o.y,
      this.z * o.x - this.x * o.z,
      this.x * o.y - this.y * o.x,
    );
  }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() {
    const length = this.length();
    return length === 0 ? new Vector3() : this.scale(1 / length);
  }
  lerp(o: Vector3, t: number) {
    return new Vector3(lerp(this.x, o.x, t), lerp(this.y, o.y, t), lerp(this.z, o.z, t));
  }
}

export interface Rect { x: number; y: number; width: number; height: number; }

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
export const rectContains = (r: Rect, x: number, y: number) =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
export const circlesOverlap = (a: Vector2, ra: number, b: Vector2, rb: number) => a.distance(b) < ra + rb;

/** Repeatable random numbers (mulberry32). The same seed gives the same sequence everywhere. */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, {
    range: (min: number, max: number) => lerp(min, max, next()),
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
  });
}
