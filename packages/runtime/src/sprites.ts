/** Sprite sheets and atlases, and named animation clips with frame events. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Seconds, when the atlas file gives one. */
  duration?: number;
}

export interface Clip {
  frames: readonly number[];
  fps?: number;
  mode?: "loop" | "once" | "pingpong";
  /** Frame position in the clip to event name, e.g. footstep or hit. */
  events?: Record<number, string>;
}

export interface Atlas {
  frames: Frame[];
  clips: Record<string, Clip>;
}

/** Equal cells, left to right then top to bottom. */
export function gridFrames(imageWidth: number, imageHeight: number, w: number, h: number): Frame[] {
  const frames: Frame[] = [];
  for (let y = 0; y + h <= imageHeight; y += h) {
    for (let x = 0; x + w <= imageWidth; x += w) frames.push({ x, y, w, h });
  }
  return frames;
}

/** Reads an Aseprite JSON export (array or hash). Tags become clips. */
export function parseAseprite(json: unknown): Atlas {
  const data = json as {
    frames?: unknown;
    meta?: { frameTags?: { name: string; from: number; to: number; direction?: string }[] };
  };
  const list = Array.isArray(data?.frames) ? data.frames : Object.values((data?.frames as object) ?? {});
  const frames = list.map((entry: any): Frame => {
    const { x, y, w, h } = entry?.frame ?? {};
    if (![x, y, w, h].every(Number.isFinite)) throw new Error("atlas frame without a position and size");
    return { x, y, w, h, duration: entry.duration ? entry.duration / 1000 : undefined };
  });
  if (frames.length === 0) throw new Error("the atlas has no frames");
  const clips: Record<string, Clip> = {};
  for (const tag of data.meta?.frameTags ?? []) {
    let indices = Array.from({ length: tag.to - tag.from + 1 }, (_, i) => tag.from + i);
    if (tag.direction === "reverse") indices = indices.reverse();
    clips[tag.name] = { frames: indices, mode: tag.direction === "pingpong" ? "pingpong" : "loop" };
  }
  return { frames, clips };
}

export function createAnimator<N extends string>(
  atlas: { frames: readonly Frame[]; clips: Record<N, Clip> },
  initial: NoInfer<N>,
  onEvent: (name: string) => void = () => {},
) {
  let name = initial;
  let step = 0;
  let time = 0;
  let speed = 1;
  let done = false;

  const clip = () => atlas.clips[name];
  const order = () => {
    const { frames, mode } = clip();
    return mode === "pingpong" && frames.length > 2 ? [...frames, ...frames.slice(1, -1).reverse()] : frames;
  };
  const length = (index: number) => {
    const { fps } = clip();
    return fps ? 1 / fps : (atlas.frames[index]?.duration ?? 0.1);
  };
  const fire = () => {
    const event = clip().events?.[step];
    if (event) onEvent(event);
  };
  const play = (next: N, restart = false) => {
    if (!atlas.clips[next]) throw new Error(`unknown clip: ${next}`);
    if (next === name && !restart) return;
    name = next;
    step = 0;
    time = 0;
    done = false;
    fire();
  };
  play(initial, true);

  return {
    play,
    update(dt: number) {
      if (done) return;
      time += dt * speed;
      // Bounded, so a long stall cannot spin here.
      for (let guard = 0; guard < 240; guard++) {
        const frames = order();
        const wait = length(frames[step % frames.length]);
        if (time < wait) return;
        time -= wait;
        if (step + 1 >= frames.length) {
          if (clip().mode === "once") {
            done = true;
            return;
          }
          step = 0;
        } else {
          step++;
        }
        fire();
      }
      time = 0;
    },
    get clip() {
      return name;
    },
    get frame(): Frame {
      const frames = order();
      return atlas.frames[frames[step % frames.length]];
    },
    get done() {
      return done;
    },
    set speed(value: number) {
      speed = Math.max(0, value);
    },
  };
}
