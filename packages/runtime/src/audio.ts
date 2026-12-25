/** Sound effects and music on WebAudio: groups, pitch, pan, looping and crossfades. */
export type Group = "sfx" | "music";

export interface PlayOptions {
  volume?: number;
  /** Playback speed; also shifts pitch. */
  rate?: number;
  /** Random change to `rate`, so repeated effects do not sound identical. */
  vary?: number;
  /** -1 left to 1 right. */
  pan?: number;
  loop?: boolean;
  group?: Group;
}

export interface Voice {
  stop(fadeSeconds?: number): void;
}

export interface AudioOptions {
  context?: AudioContext;
  /** The same sound stacked more than this many times is dropped. */
  maxVoices?: number;
  /** Events that unlock audio where the system requires a gesture. */
  unlockTarget?: EventTarget;
}

export function createAudio(options: AudioOptions = {}) {
  const context = options.context ?? new AudioContext();
  const maxVoices = options.maxVoices ?? 8;
  const master = context.createGain();
  master.connect(context.destination);
  const groups = { sfx: context.createGain(), music: context.createGain() };
  for (const node of Object.values(groups)) node.connect(master);

  const buffers = new Map<string, AudioBuffer>();
  const playing = new Map<string, number>();
  let song: { key: string; voice: Voice } | null = null;
  let muted = false;
  let masterVolume = 1;

  const target = options.unlockTarget ?? (typeof window === "undefined" ? null : window);
  const unlock = () => void (context.state === "suspended" && context.resume());
  target?.addEventListener("pointerdown", unlock);
  target?.addEventListener("keydown", unlock);

  const buffer = (key: string) => {
    const found = buffers.get(key);
    if (!found) throw new Error(`sound not loaded: ${key}`);
    return found;
  };

  function play(key: string, settings: PlayOptions = {}): Voice {
    const count = playing.get(key) ?? 0;
    if (count >= maxVoices) return { stop() {} };
    const source = context.createBufferSource();
    source.buffer = buffer(key);
    source.loop = settings.loop ?? false;
    const vary = settings.vary ?? 0;
    source.playbackRate.value = (settings.rate ?? 1) * (1 + (Math.random() * 2 - 1) * vary);
    const gain = context.createGain();
    gain.gain.value = settings.volume ?? 1;
    source.connect(gain);
    let last: AudioNode = gain;
    if (settings.pan) {
      const panner = context.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, settings.pan));
      gain.connect(panner);
      last = panner;
    }
    last.connect(groups[settings.group ?? "sfx"]);
    playing.set(key, count + 1);
    source.onended = () => {
      playing.set(key, (playing.get(key) ?? 1) - 1);
      last.disconnect();
    };
    source.start();
    return {
      stop(fadeSeconds = 0) {
        const end = context.currentTime + fadeSeconds;
        if (fadeSeconds > 0) {
          gain.gain.setValueAtTime(gain.gain.value, context.currentTime);
          gain.gain.linearRampToValueAtTime(0, end);
        }
        source.stop(end);
      },
    };
  }

  return {
    context,
    /** Decodes WAV, MP3, M4A and whatever else the system supports. */
    async load(list: Record<string, string>): Promise<void> {
      await Promise.all(
        Object.entries(list).map(async ([key, url]) => {
          const response = await fetch(url);
          if (!response.ok) throw new Error(`cannot load ${url}: ${response.status}`);
          try {
            buffers.set(key, await context.decodeAudioData(await response.arrayBuffer()));
          } catch {
            throw new Error(`cannot decode ${url}`);
          }
        }),
      );
    },
    /** Adds a sound made in code from samples between -1 and 1. */
    add(key: string, samples: Float32Array<ArrayBuffer>, sampleRate = 22050) {
      const made = context.createBuffer(1, Math.max(1, samples.length), sampleRate);
      made.copyToChannel(samples, 0);
      buffers.set(key, made);
    },
    has: (key: string) => buffers.has(key),
    /** For code that builds its own voices, such as songs. */
    buffer: (key: string) => buffers.get(key),
    bus: (group: Group): AudioNode => groups[group],
    play,
    /** Loops a track, crossfading from the current one. Calling it again with the same key does nothing. */
    music(key: string | null, fadeSeconds = 0.8) {
      if (song?.key === key) return;
      song?.voice.stop(fadeSeconds);
      song = key === null ? null : { key, voice: play(key, { loop: true, group: "music" }) };
    },
    setVolume(group: Group | "master", value: number) {
      const volume = Math.max(0, Math.min(1, value));
      if (group !== "master") return void (groups[group].gain.value = volume);
      masterVolume = volume;
      master.gain.value = muted ? 0 : volume;
    },
    set muted(value: boolean) {
      muted = value;
      master.gain.value = value ? 0 : masterVolume;
    },
    get muted() {
      return muted;
    },
    dispose() {
      target?.removeEventListener("pointerdown", unlock);
      target?.removeEventListener("keydown", unlock);
      void context.close();
    },
  };
}
