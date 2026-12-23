/** The arena, in game pixels. */
export const WIDTH = 640;
export const HEIGHT = 360;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const SOLIDS: Box[] = [
  // floor, ceiling, side walls
  { x: 0, y: 344, w: 640, h: 16 },
  { x: 0, y: 0, w: 640, h: 8 },
  { x: 0, y: 0, w: 8, h: 360 },
  { x: 632, y: 0, w: 8, h: 360 },
  // platforms
  { x: 60, y: 284, w: 110, h: 12 },
  { x: 470, y: 284, w: 110, h: 12 },
  { x: 260, y: 232, w: 120, h: 12 },
  { x: 8, y: 178, w: 100, h: 12 },
  { x: 532, y: 178, w: 100, h: 12 },
  { x: 170, y: 122, w: 90, h: 12 },
  { x: 380, y: 122, w: 90, h: 12 },
  // pillars to wall jump from
  { x: 200, y: 284, w: 16, h: 60 },
  { x: 424, y: 284, w: 16, h: 60 },
  { x: 312, y: 60, w: 16, h: 110 },
];

export const SPAWNS = [
  { x: 30, y: 320 }, { x: 598, y: 320 }, { x: 30, y: 154 }, { x: 598, y: 154 },
  { x: 290, y: 208 }, { x: 200, y: 98 }, { x: 420, y: 98 }, { x: 320, y: 320 },
];

export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const touchesSolid = (box: Box) => SOLIDS.some((solid) => overlaps(box, solid));
