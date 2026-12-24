/** The rules of a level: tiles, the hero's movement and what each tile does. No DOM. */
import { createTilemap, moveAndCollide, type Tilemap, type TileKind } from "@gse/runtime";

export const TILE = { empty: 0, ground: 1, brick: 2, plank: 3, spikes: 4, spring: 5, flag: 6, coin: 7 } as const;
export const COLUMNS = 60;
export const ROWS = 23;
export const SIZE = 16;
export const START = { x: 2 * SIZE, y: (ROWS - 3) * SIZE };

const RUN = 130;
const ACCEL = 1400;
const GRAVITY = 900;
const MAX_FALL = 380;
const JUMP = 320;
const SPRING = 480;
const COYOTE = 0.09;
const BUFFER = 0.12;

export const tileKind = (tile: number): TileKind =>
  tile === TILE.ground || tile === TILE.brick ? "solid" : tile === TILE.plank ? "oneway" : "empty";

export interface Hero {
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  ground: boolean;
  coyote: number;
  buffer: number;
  coins: number;
}

export interface Controls {
  /** -1, 0 or 1. */
  move: number;
  jumpPressed: boolean;
  jumpHeld: boolean;
  down: boolean;
}

export type PlayEvent = "jump" | "land" | "coin" | "spring" | "die" | "win";

export const spawnHero = (): Hero => ({
  ...START, w: 10, h: 17, vx: 0, vy: 0, facing: 1, ground: false, coyote: 0, buffer: 0, coins: 0,
});

/** A starting level, so there is something to play before building one. */
export function starterLevel(): Tilemap {
  const map = createTilemap(COLUMNS, ROWS, SIZE);
  for (let c = 0; c < COLUMNS; c++) {
    if ((c > 17 && c < 21) || (c > 36 && c < 40)) continue;
    map.set(c, ROWS - 1, TILE.ground);
    map.set(c, ROWS - 2, TILE.ground);
  }
  const row = (from: number, to: number, r: number, tile: number) => {
    for (let c = from; c <= to; c++) map.set(c, r, tile);
  };
  row(7, 10, 17, TILE.plank);
  row(12, 15, 14, TILE.brick);
  row(12, 15, 13, TILE.coin);
  row(24, 25, 20, TILE.spikes);
  row(29, 33, 16, TILE.plank);
  row(30, 32, 15, TILE.coin);
  map.set(35, ROWS - 3, TILE.spring);
  row(42, 47, 12, TILE.brick);
  row(43, 46, 11, TILE.coin);
  map.set(COLUMNS - 4, ROWS - 3, TILE.flag);
  return map;
}

/** Advances one step. Collected coins are removed from `map`, so play a copy of the level. */
export function step(map: Tilemap, hero: Hero, input: Controls, dt: number): PlayEvent[] {
  const events: PlayEvent[] = [];
  if (input.move) hero.facing = input.move > 0 ? 1 : -1;
  const target = input.move * RUN;
  hero.vx += Math.max(-ACCEL * dt, Math.min(ACCEL * dt, target - hero.vx));
  hero.coyote = hero.ground ? COYOTE : Math.max(0, hero.coyote - dt);
  hero.buffer = input.jumpPressed ? BUFFER : Math.max(0, hero.buffer - dt);
  if (hero.buffer > 0 && hero.coyote > 0) {
    hero.vy = -JUMP;
    hero.buffer = hero.coyote = 0;
    events.push("jump");
  }
  // Releasing early makes a shorter hop.
  if (!input.jumpHeld && hero.vy < -150 && hero.vy > -JUMP) hero.vy = -150;
  hero.vy = Math.min(MAX_FALL, hero.vy + GRAVITY * dt);

  const wasGround = hero.ground;
  const fallSpeed = hero.vy;
  const hit = moveAndCollide(map, hero, hero.vx * dt, hero.vy * dt, tileKind, input.down);
  if (hit.left || hit.right) hero.vx = 0;
  if (hit.top || hit.bottom) hero.vy = 0;
  hero.ground = hit.bottom;
  if (hero.ground && !wasGround && fallSpeed > 160) events.push("land");
  hero.x = Math.max(0, Math.min(map.width * SIZE - hero.w, hero.x));

  for (let r = Math.floor(hero.y / SIZE); r <= Math.floor((hero.y + hero.h - 0.001) / SIZE); r++) {
    for (let c = Math.floor(hero.x / SIZE); c <= Math.floor((hero.x + hero.w - 0.001) / SIZE); c++) {
      const tile = map.get(c, r);
      if (tile === TILE.coin) {
        map.set(c, r, TILE.empty);
        hero.coins++;
        events.push("coin");
      } else if (tile === TILE.flag) {
        events.push("win");
      } else if (tile === TILE.spikes && hero.y + hero.h > r * SIZE + SIZE / 2) {
        events.push("die");
      } else if (tile === TILE.spring && hero.vy >= 0 && hero.y + hero.h > r * SIZE + 7) {
        hero.vy = -SPRING;
        hero.ground = false;
        events.push("spring");
      }
    }
  }
  if (hero.y > map.height * SIZE) events.push("die");
  return events;
}
