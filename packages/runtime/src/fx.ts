/** Particles, floating text and screen flashes. */
export interface Burst {
  count?: number;
  color?: string | readonly string[];
  speed?: [number, number];
  life?: [number, number];
  size?: [number, number];
  /** Radians; default is every direction. */
  angle?: [number, number];
  gravity?: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
  gravity: number;
  text?: string;
}

const between = ([min, max]: [number, number]) => min + Math.random() * (max - min);

export function createEffects(maxParticles = 1000) {
  const particles: Particle[] = [];
  let flash: { color: string; time: number; length: number } | null = null;

  const add = (particle: Particle) => {
    if (particles.length >= maxParticles) particles.shift();
    particles.push(particle);
  };

  return {
    get count() {
      return particles.length;
    },
    burst(x: number, y: number, burst: Burst = {}) {
      const colors = typeof burst.color === "string" ? [burst.color] : (burst.color ?? ["#fff"]);
      for (let i = 0; i < (burst.count ?? 12); i++) {
        const angle = between(burst.angle ?? [0, Math.PI * 2]);
        const speed = between(burst.speed ?? [30, 120]);
        add({
          x, y, age: 0,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: between(burst.life ?? [0.25, 0.6]),
          size: between(burst.size ?? [1, 3]),
          color: colors[Math.floor(Math.random() * colors.length)],
          gravity: burst.gravity ?? 0,
        });
      }
    },
    /** Rising text, such as damage numbers. */
    text(x: number, y: number, text: string, color = "#fff", life = 0.8) {
      add({ x, y, vx: 0, vy: -25, age: 0, life, size: 10, color, gravity: 0, text });
    },
    flash(color = "#fff", seconds = 0.15) {
      flash = { color, time: seconds, length: seconds };
    },
    update(dt: number) {
      let kept = 0;
      for (const p of particles) {
        p.age += dt;
        if (p.age >= p.life) continue;
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        particles[kept++] = p;
      }
      particles.length = kept;
      if (flash && (flash.time -= dt) <= 0) flash = null;
    },
    /** Draw inside the camera. */
    draw(context: CanvasRenderingContext2D) {
      context.save();
      for (const p of particles) {
        context.globalAlpha = 1 - p.age / p.life;
        context.fillStyle = p.color;
        if (p.text) {
          context.font = `bold ${p.size}px sans-serif`;
          context.textAlign = "center";
          context.fillText(p.text, p.x, p.y);
        } else {
          context.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
        }
      }
      context.restore();
    },
    /** Draw last, outside the camera. */
    drawFlash(context: CanvasRenderingContext2D, width: number, height: number) {
      if (!flash) return;
      context.save();
      context.globalAlpha = (flash.time / flash.length) * 0.6;
      context.fillStyle = flash.color;
      context.fillRect(0, 0, width, height);
      context.restore();
    },
  };
}
