/** Choosing among addresses by latency. Pure: probing happens elsewhere. */
export interface Probe {
  /** Round trips in ms of the replies that arrived. */
  samples: number[];
  sent: number;
}

/** Lower is better. Median, plus a penalty for jitter and lost replies. */
export function score({ samples, sent }: Probe): number {
  if (samples.length === 0 || sent === 0) return Infinity;
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const jitter = samples.reduce((sum, s) => sum + Math.abs(s - median), 0) / samples.length;
  return median + 2 * jitter + 500 * (1 - samples.length / sent);
}

export interface Hysteresis {
  /** A candidate must be better by at least this many ms... */
  marginMs: number;
  /** ...and this share of the current score... */
  marginRatio: number;
  /** ...for this many checks in a row. */
  rounds: number;
}

export const DEFAULT_HYSTERESIS: Hysteresis = { marginMs: 30, marginRatio: 0.25, rounds: 3 };

/** Remembers past checks so that noise does not make the client flap. */
export function createChooser(rules: Hysteresis = DEFAULT_HYSTERESIS) {
  let current: string | null = null;
  let challenger: string | null = null;
  let wins = 0;
  return {
    get current() {
      return current;
    },
    reset(to: string | null = null) {
      current = to;
      challenger = null;
      wins = 0;
    },
    /** Takes the latest scores per key and returns the key to use, or null if none answers. */
    update(scores: ReadonlyMap<string, number>): string | null {
      let best: string | null = null;
      for (const [key, value] of scores) {
        if (value !== Infinity && (best === null || value < scores.get(best)!)) best = key;
      }
      const now = current === null ? Infinity : (scores.get(current) ?? Infinity);
      if (now === Infinity) {
        this.reset(best);
        return current;
      }
      const margin = Math.max(rules.marginMs, now * rules.marginRatio);
      if (best === null || best === current || scores.get(best)! > now - margin) {
        challenger = null;
        wins = 0;
        return current;
      }
      wins = best === challenger ? wins + 1 : 1;
      challenger = best;
      if (wins >= rules.rounds) this.reset(best);
      return current;
    },
  };
}
