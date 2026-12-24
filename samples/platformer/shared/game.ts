/**
 * Platform shooter. `applyInput` moves your own player, so the client can predict it:
 * it must depend only on the state, the input and dt. `tick` runs bullets and respawns.
 */
import { defineGame, type GameContext } from "@gse/net";
import { overlaps, SOLIDS, SPAWNS, touchesSolid, type Box } from "./level.ts";

export const KEY = { left: 1, right: 2, up: 4, down: 8, dash: 16, fire: 32 } as const;

export const PLAYER = { w: 12, h: 18, health: 3 };
const RUN = 150;
const GROUND_ACCEL = 1800;
const AIR_ACCEL = 1100;
const GRAVITY = 900;
const MAX_FALL = 380;
const FAST_FALL = 520;
const JUMP = 330;
const DOUBLE_JUMP = 290;
const WALL_SLIDE = 70;
const WALL_JUMP = { x: 190, y: 310, lock: 0.14 };
const COYOTE = 0.09;
const BUFFER = 0.12;
const DASH = { speed: 430, time: 0.14, cooldown: 0.4 };
const FIRE_COOLDOWN = 0.22;
const BULLET = { speed: 520, size: 4, life: 1.4 };
const RESPAWN = 2;

export interface Input {
  keys: number;
  /** Radians. */
  aim: number;
}

export interface Player {
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  facing: 1 | -1;
  color: number;
  health: number;
  score: number;
  /** Seconds left until back in the game; 0 while alive. */
  dead: number;
  keys: number;
  ground: boolean;
  /** -1 or 1 while touching a wall in the air. */
  wall: number;
  coyote: number;
  buffer: number;
  airJump: boolean;
  airDash: boolean;
  dash: number;
  dashCooldown: number;
  fireCooldown: number;
  lock: number;
  shots: number;
}

export interface Bullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  owner: string;
  life: number;
}

export interface State {
  players: Record<string, Player>;
  bullets: Record<string, Bullet>;
  spawns: number;
}

export const body = (p: { x: number; y: number }): Box => ({ x: p.x, y: p.y, w: PLAYER.w, h: PLAYER.h });
const down = (value: number) => Math.max(0, value);
const approach = (value: number, target: number, step: number) =>
  value < target ? Math.min(value + step, target) : Math.max(value - step, target);

/** Moves one axis in small steps and stops at solids. Returns true when blocked. */
function move(p: Player, axis: "x" | "y", distance: number): boolean {
  const steps = Math.ceil(Math.abs(distance) / 4);
  for (let i = 0; i < steps; i++) {
    const before = p[axis];
    p[axis] += distance / steps;
    const solid = SOLIDS.find((s) => overlaps(body(p), s));
    if (!solid) continue;
    if (axis === "x") p.x = distance > 0 ? solid.x - PLAYER.w : solid.x + solid.w;
    else p.y = distance > 0 ? solid.y - PLAYER.h : solid.y + solid.h;
    if (touchesSolid(body(p))) p[axis] = before;
    return true;
  }
  return false;
}

function spawn(state: State, p: Player) {
  const at = SPAWNS[state.spawns++ % SPAWNS.length];
  Object.assign(p, {
    x: at.x, y: at.y, vx: 0, vy: 0, ground: false, wall: 0, coyote: 0, buffer: 0,
    airJump: true, airDash: true, dash: 0, dashCooldown: 0, fireCooldown: 0, lock: 0,
  });
}

function steer(state: State, id: string, { keys, aim }: Input, dt: number, context?: GameContext) {
  const p = state.players[id];
  if (!p) return;
  const pressed = keys & ~p.keys;
  const released = p.keys & ~keys;
  p.keys = keys;
  p.aim = aim;
  if (p.dead > 0) return;
  // Sounds and effects on the clients; the rules never depend on them.
  const happened = (name: string) => context?.emit(name, { x: p.x + PLAYER.w / 2, y: p.y + PLAYER.h / 2, id });

  const direction = (keys & KEY.right ? 1 : 0) - (keys & KEY.left ? 1 : 0);
  p.facing = Math.cos(aim) >= 0 ? 1 : -1;
  p.coyote = p.ground ? COYOTE : down(p.coyote - dt);
  p.buffer = pressed & KEY.up ? BUFFER : down(p.buffer - dt);
  p.dashCooldown = down(p.dashCooldown - dt);
  p.fireCooldown = down(p.fireCooldown - dt);
  p.lock = down(p.lock - dt);

  if (keys & KEY.fire && p.fireCooldown === 0) {
    p.fireCooldown = FIRE_COOLDOWN;
    happened("shoot");
    state.bullets[`${id}-${p.shots++}`] = {
      x: p.x + PLAYER.w / 2, y: p.y + PLAYER.h / 2,
      vx: Math.cos(aim) * BULLET.speed, vy: Math.sin(aim) * BULLET.speed,
      owner: id, life: BULLET.life,
    };
  }

  if (pressed & KEY.dash && p.dashCooldown === 0 && (p.ground || p.airDash)) {
    let dx = direction;
    const dy = (keys & KEY.down ? 1 : 0) - (keys & KEY.up ? 1 : 0);
    if (!dx && !dy) dx = p.facing;
    const length = Math.hypot(dx, dy);
    p.vx = (dx / length) * DASH.speed;
    p.vy = (dy / length) * DASH.speed;
    p.dash = DASH.time;
    happened("dash");
    p.dashCooldown = DASH.cooldown;
    if (!p.ground) p.airDash = false;
    p.buffer = 0;
  }

  if (p.dash > 0) {
    p.dash = down(p.dash - dt);
    // Keep some momentum when the dash ends.
    if (p.dash === 0) {
      p.vx *= 0.4;
      p.vy *= 0.4;
    }
  } else {
    if (p.lock === 0) {
      p.vx = approach(p.vx, direction * RUN, (p.ground ? GROUND_ACCEL : AIR_ACCEL) * dt);
    }
    const sliding = p.wall !== 0 && direction === p.wall && p.vy > 0;
    const fall = sliding ? WALL_SLIDE : keys & KEY.down ? FAST_FALL : MAX_FALL;
    p.vy = Math.min(fall, p.vy + GRAVITY * (keys & KEY.down && !p.ground ? 1.8 : 1) * dt);

    if (p.buffer > 0) {
      if (p.coyote > 0) {
        p.vy = -JUMP;
        p.buffer = p.coyote = 0;
        happened("jump");
      } else if (p.wall !== 0) {
        p.vx = -p.wall * WALL_JUMP.x;
        p.vy = -WALL_JUMP.y;
        p.lock = WALL_JUMP.lock;
        p.airDash = p.airJump = true;
        p.buffer = 0;
        happened("jump");
      } else if (p.airJump && pressed & KEY.up) {
        p.vy = -DOUBLE_JUMP;
        p.airJump = false;
        p.buffer = 0;
        happened("jump");
      }
    }
    // A short tap gives a short hop.
    if (released & KEY.up && p.vy < 0 && p.lock === 0) p.vy *= 0.5;
  }

  if (move(p, "x", p.vx * dt)) p.vx = 0;
  const falling = p.vy > 0;
  const blocked = move(p, "y", p.vy * dt);
  if (blocked) p.vy = 0;
  p.ground = (blocked && falling) || touchesSolid({ ...body(p), y: p.y + 1 });
  const touching = (side: number) => touchesSolid({ ...body(p), x: p.x + side });
  p.wall = p.ground ? 0 : touching(-1) ? -1 : touching(1) ? 1 : 0;
  if (p.ground) p.airJump = p.airDash = true;
}

function advanceBullets(state: State, dt: number, context?: GameContext) {
  for (const [key, bullet] of Object.entries(state.bullets)) {
    bullet.life -= dt;
    const steps = Math.ceil((BULLET.speed * dt) / 4);
    for (let i = 0; i < steps && bullet.life > 0; i++) {
      bullet.x += (bullet.vx * dt) / steps;
      bullet.y += (bullet.vy * dt) / steps;
      const shape = { x: bullet.x - 2, y: bullet.y - 2, w: BULLET.size, h: BULLET.size };
      if (touchesSolid(shape)) bullet.life = 0;
      for (const [id, target] of Object.entries(state.players)) {
        // Dashing through a bullet dodges it.
        if (bullet.life <= 0 || id === bullet.owner || target.dead > 0 || target.dash > 0) continue;
        if (!overlaps(shape, body(target))) continue;
        bullet.life = 0;
        const at = { x: target.x + PLAYER.w / 2, y: target.y + PLAYER.h / 2, id };
        context?.emit(target.health > 1 ? "hit" : "die", at);
        if (--target.health > 0) continue;
        const shooter = state.players[bullet.owner];
        if (shooter) shooter.score++;
        target.dead = RESPAWN;
        // Move now, while hidden, so nobody sees a slide to the spawn point.
        spawn(state, target);
      }
    }
    if (bullet.life <= 0) delete state.bullets[key];
  }
}

export const game = defineGame<State, Input>({
  id: "platformer",
  version: "2",
  mode: "realtime",
  tickRate: 60,
  maxPlayers: 8,
  setup: () => ({ players: {}, bullets: {}, spawns: 0 }),
  join(state, id) {
    const used = new Set(Object.values(state.players).map((p) => p.color));
    const color = [0, 1, 2, 3, 4, 5, 6, 7].find((c) => !used.has(c)) ?? 0;
    const player = {
      aim: 0, facing: 1, color, health: PLAYER.health, score: 0, dead: 0, keys: 0, shots: 0,
    } as Player;
    spawn(state, player);
    state.players[id] = player;
  },
  leave(state, id) {
    delete state.players[id];
  },
  parseInput(raw) {
    const input = raw as Partial<Input> | null;
    if (!input || !Number.isInteger(input.keys) || input.keys! < 0 || input.keys! > 63) return null;
    return Number.isFinite(input.aim) ? { keys: input.keys!, aim: input.aim! } : null;
  },
  applyInput: steer,
  tick(state, dt, context) {
    for (const player of Object.values(state.players)) {
      if (player.dead === 0) continue;
      player.dead = down(player.dead - dt);
      if (player.dead === 0) player.health = PLAYER.health;
    }
    advanceBullets(state, dt, context);
  },
});
