export interface Scheduler {
  request(callback: (timeMs: number) => void): number;
  cancel(handle: number): void;
}

export interface LoopOptions {
  /** Game logic, always called with the same `dt` in seconds. */
  update(dt: number): void;
  /** `alpha` (0 to 1) is how far we are into the next update, for smoothing. */
  render?(alpha: number): void;
  updatesPerSecond?: number;
  /** Caps drawing. It can only lower the display rate: VSync cannot be turned off. */
  maxFps?: number;
  /** Stop while the window is hidden. */
  pauseWhenHidden?: boolean;
  scheduler?: Scheduler;
}

const MAX_FRAME = 0.25;

export function createLoop(options: LoopOptions) {
  const step = 1 / (options.updatesPerSecond ?? 60);
  const scheduler = options.scheduler ?? {
    request: (cb) => requestAnimationFrame(cb),
    cancel: (handle) => cancelAnimationFrame(handle),
  };
  let handle: number | null = null;
  let last: number | null = null;
  let lastDraw = -Infinity;
  let pending = 0;
  let fps = 0;
  let maxFps = options.maxFps;

  const frame = (now: number) => {
    handle = scheduler.request(frame);
    if (maxFps && now - lastDraw < 1000 / maxFps - 1) return;
    lastDraw = now;
    // A long stall must not turn into hundreds of catch-up updates.
    const elapsed = last === null ? 0 : Math.min((now - last) / 1000, MAX_FRAME);
    last = now;
    if (elapsed > 0) fps = fps === 0 ? 1 / elapsed : fps * 0.9 + 0.1 / elapsed;
    pending += elapsed;
    while (pending >= step - 1e-9) {
      options.update(step);
      pending -= step;
    }
    options.render?.(Math.max(0, pending / step));
  };

  const loop = {
    get fps() {
      return fps;
    },
    get running() {
      return handle !== null;
    },
    setMaxFps(value: number | undefined) {
      maxFps = value;
    },
    start() {
      if (handle !== null) return;
      last = null;
      handle = scheduler.request(frame);
    },
    stop() {
      if (handle !== null) scheduler.cancel(handle);
      handle = null;
    },
  };

  if ((options.pauseWhenHidden ?? true) && typeof document !== "undefined") {
    let resume = false;
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        resume = loop.running;
        loop.stop();
      } else if (resume) {
        loop.start();
      }
    });
  }
  return loop;
}
