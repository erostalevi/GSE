/**
 * Plays songs on WebAudio. Notes are scheduled a little ahead on the audio clock; a
 * switch waits for the next beat, bar or section end that is not yet scheduled.
 */
import { notesBetween, secondsPerTick, spans, TICKS_PER_BEAT, type Anchor, type Instrument, type Played, type Song, type Wave } from "./song.ts";

export type MusicAt = "now" | "beat" | "bar" | "loop";

export interface MusicOptions {
  at?: MusicAt;
  /** Seconds. */
  fade?: number;
}

/** What should be playing. Scripts write it into the world; the player follows it. */
export interface MusicState {
  song: string | null;
  section: string | null;
  intensity: string | null;
  /** Counts section jumps, so asking for the same section again jumps again. */
  jumps: number;
  at: MusicAt;
  fade: number;
}

export interface MusicTarget {
  context: AudioContext;
  bus(group: "music"): AudioNode;
  buffer(key: string): AudioBuffer | undefined;
}

const MAX_VOICES = 32;
const AHEAD = 0.1;
const HIDDEN_AHEAD = 1.5;
export const sampleKey = (path: string) => `sample:${path}`;

interface Track {
  gain: GainNode;
  input: AudioNode;
  panner: StereoPannerNode | null;
}

interface Playing {
  name: string;
  song: Song;
  out: GainNode;
  tracks: Map<string, Track>;
  /** Context time of tick 0. */
  start: number;
  anchor: Anchor;
  /** A section jump that has not been reached yet. */
  next: Anchor | null;
  scheduled: number;
  /** When this song has faded out and can be dropped. */
  until: number;
  intensity: string | null;
}

interface Voice {
  end: number;
  stop(when: number): void;
}

export function createMusic(audio: MusicTarget, songs: Record<string, Song>, options: { timer?: boolean; ahead?: number } = {}) {
  const context = audio.context;
  // Many loud voices at once are held back rather than clipping.
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.ratio.value = 12;
  limiter.connect(audio.bus("music"));
  // Headroom: one voice at full would already be as loud as a file can get.
  const mix = context.createGain();
  mix.gain.value = 0.4;
  mix.connect(limiter);
  let playing: Playing[] = [];
  let voices: Voice[] = [];
  let heldAt: number | null = null;
  let applied: MusicState | null = null;
  let pulse: PeriodicWave | null = null;
  let noise: AudioBuffer | null = null;

  /** The music's own time: it stands still while held. */
  const clock = () => heldAt ?? context.currentTime;
  const current = () => playing.find((p) => p.until === Infinity);
  const timeOf = (p: Playing, tick: number) => p.start + tick * secondsPerTick(p.song);
  const tickOf = (p: Playing, time: number) => (time - p.start) / secondsPerTick(p.song);
  const ramp = (param: AudioParam, from: number, to: number, when: number, seconds: number) => {
    param.cancelScheduledValues(when);
    param.setValueAtTime(from, when);
    param.linearRampToValueAtTime(to, when + Math.max(0.005, seconds));
  };

  /** The first boundary at or after what is already scheduled. */
  function boundary(p: Playing, at: MusicAt): number {
    const from = p.scheduled;
    if (at === "now") return from;
    for (const span of spans(p.song, p.anchor, from + 1e7)) {
      if (span.start + span.ticks <= from) continue;
      if (at === "loop") return span.start + span.ticks;
      const step = at === "beat" ? TICKS_PER_BEAT : p.song.beats * TICKS_PER_BEAT;
      return span.start + Math.ceil((from - span.start) / step) * step;
    }
    return from;
  }

  const level = (song: Song, intensity: string | null, track: string) => {
    const base = song.tracks[track].gain;
    const mix = song.intensity.find((i) => i.name === intensity || i.id === intensity) ?? song.intensity[0];
    return mix ? base * (mix.gains[track] ?? 0) : base;
  };

  function addTrack(song: Song, out: AudioNode, intensity: string | null, id: string): Track {
    const gain = context.createGain();
    gain.gain.value = level(song, intensity, id);
    const pan = song.tracks[id].pan;
    let panner: StereoPannerNode | null = null;
    if (pan) {
      panner = context.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(out);
    } else gain.connect(out);
    return { gain, input: gain, panner };
  }

  function open(name: string, when: number, fade: number, section: string | null, intensity: string | null): Playing {
    const song = songs[name];
    const out = context.createGain();
    ramp(out.gain, fade > 0 ? 0 : 1, 1, when, fade);
    out.connect(mix);
    const tracks = new Map(song.trackOrder.map((id) => [id, addTrack(song, out, intensity, id)]));
    const entry = Math.max(0, song.progression.indexOf(findSection(song, section)));
    return { name, song, out, tracks, start: when, anchor: { tick: 0, entry }, next: null, scheduled: 0, until: Infinity, intensity };
  }

  /** A section by id or name, as scripts write it. */
  const findSection = (song: Song, wanted: string | null) =>
    (wanted !== null && song.progression.find((id) => id === wanted || song.sections[id].name === wanted)) || "";

  function play(name: string | null, settings: MusicOptions & { section?: string | null; intensity?: string | null } = {}) {
    const old = current();
    if (name !== null && (!Object.hasOwn(songs, name) || old?.name === name)) return;
    const fade = settings.fade ?? (settings.at === "now" ? 0.05 : 0.5);
    const when = old ? Math.max(clock(), timeOf(old, boundary(old, settings.at ?? "bar"))) : clock() + 0.03;
    if (old) {
      old.until = when + fade;
      ramp(old.out.gain, 1, 0, when, fade);
    }
    if (name !== null) playing.push(open(name, when, old ? fade : 0, settings.section ?? null, settings.intensity ?? null));
    pump();
  }

  function intensity(name: string | null, settings: MusicOptions = {}) {
    const p = current();
    if (!p) return;
    const when = Math.max(clock(), timeOf(p, boundary(p, settings.at ?? "bar")));
    for (const [id, track] of p.tracks) ramp(track.gain.gain, level(p.song, p.intensity, id), level(p.song, name, id), when, settings.fade ?? 0.5);
    p.intensity = name;
  }

  function section(name: string, settings: MusicOptions = {}) {
    const p = current();
    const entry = p ? p.song.progression.indexOf(findSection(p.song, name)) : -1;
    if (p && entry >= 0) p.next = { tick: boundary(p, settings.at ?? "bar"), entry };
  }

  function voice(p: Playing, note: Played) {
    const track = p.tracks.get(note.track)!;
    const instrument: Instrument = p.song.instruments[p.song.tracks[note.track].instrument];
    const start = Math.max(context.currentTime, timeOf(p, note.at));
    const [attack, decay, sustain, release] = instrument.env;
    const end = start + note.len * secondsPerTick(p.song);
    let source: AudioScheduledSourceNode;
    if (instrument.sample) {
      const buffer = audio.buffer(sampleKey(instrument.sample));
      if (!buffer) return;
      const player = context.createBufferSource();
      player.buffer = buffer;
      player.playbackRate.value = 2 ** ((note.pitch - instrument.root!) / 12);
      source = player;
    } else source = wave(instrument.wave!, note.pitch);

    voices = voices.filter((v) => v.end > start);
    if (voices.length >= MAX_VOICES) voices.shift()!.stop(start);

    const envelope = context.createGain();
    // The level the note has reached after `time`, so short notes release from there.
    const reached = (time: number) =>
      time < attack ? (note.vel * time) / attack : time < attack + decay ? note.vel * (1 - (1 - sustain) * ((time - attack) / decay)) : note.vel * sustain;
    const held = end - start;
    envelope.gain.setValueAtTime(attack ? 0 : note.vel, start);
    if (attack) envelope.gain.linearRampToValueAtTime(reached(Math.min(attack, held)), start + Math.min(attack, held));
    if (held > attack) envelope.gain.linearRampToValueAtTime(reached(Math.min(attack + decay, held)), start + Math.min(attack + decay, held));
    envelope.gain.setValueAtTime(reached(held), end);
    const stop = end + Math.max(0.01, release);
    envelope.gain.linearRampToValueAtTime(0, stop);
    let last: AudioNode = source;
    if (instrument.cutoff) {
      const filter = context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = instrument.cutoff;
      last.connect(filter);
      last = filter;
    }
    last.connect(envelope);
    envelope.connect(track.input);
    source.onended = () => envelope.disconnect();
    source.start(start);
    source.stop(stop);
    voices.push({ end: stop, stop: (when) => source.stop(when) });
  }

  function wave(kind: Wave, pitch: number): AudioScheduledSourceNode {
    if (kind === "noise") {
      if (!noise) {
        noise = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      }
      const source = context.createBufferSource();
      source.buffer = noise;
      source.loop = true;
      source.playbackRate.value = 2 ** ((pitch - 60) / 12);
      return source;
    }
    const source = context.createOscillator();
    source.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
    if (kind === "pulse") {
      // A square that is high a quarter of the time.
      const real = new Float32Array(32), imag = new Float32Array(32);
      for (let n = 1; n < 32; n++) {
        real[n] = Math.sin(2 * Math.PI * n * 0.25) / (n * Math.PI);
        imag[n] = (1 - Math.cos(2 * Math.PI * n * 0.25)) / (n * Math.PI);
      }
      source.setPeriodicWave((pulse ??= context.createPeriodicWave(real, imag)));
    } else source.type = kind === "saw" ? "sawtooth" : kind;
    return source;
  }

  /** Starts notes in order. More at one instant than can sound are never made at all. */
  function start(p: Playing, notes: Played[]) {
    let at = -1, together = 0;
    for (const note of notes) {
      together = note.at === at ? together + 1 : 1;
      at = note.at;
      if (together <= MAX_VOICES) voice(p, note);
    }
  }

  /** Schedules what is coming up. Runs on a timer; tests call it themselves. */
  function pump() {
    if (heldAt !== null) return;
    const now = context.currentTime;
    const ahead = options.ahead ?? (typeof document !== "undefined" && document.visibilityState === "hidden" ? HIDDEN_AHEAD : AHEAD);
    for (const p of playing) {
      const to = tickOf(p, Math.min(now + ahead, p.until));
      // After a long stall, carry on from now instead of playing everything missed at once.
      if (timeOf(p, p.scheduled) < now - 0.5) p.scheduled = tickOf(p, now);
      if (to <= p.scheduled) continue;
      if (p.next && p.next.tick < to) {
        start(p, notesBetween(p.song, p.anchor, p.scheduled, p.next.tick));
        p.scheduled = Math.max(p.scheduled, p.next.tick);
        [p.anchor, p.next] = [p.next, null];
      }
      start(p, notesBetween(p.song, p.anchor, p.scheduled, to));
      p.scheduled = to;
    }
    for (const p of playing) if (p.until <= now) p.out.disconnect();
    playing = playing.filter((p) => p.until > now);
  }

  const timer = options.timer === false ? null : setInterval(pump, 25);

  return {
    play,
    intensity,
    section,
    stop: (settings: MusicOptions = {}) => play(null, settings),
    pump,
    get song() {
      return current()?.name ?? null;
    },
    /** Takes an edited copy of the playing song without starting it over. */
    replace(name: string, song: Song) {
      songs[name] = song;
      const p = current();
      if (!p || p.name !== name) return;
      const at = timeOf(p, p.scheduled);
      p.song = song;
      p.start = at - p.scheduled * secondsPerTick(song);
      p.next = null;
      if (p.anchor.entry >= song.progression.length) p.anchor = { ...p.anchor, entry: 0 };
      for (const [id, track] of p.tracks) if (!song.tracks[id]) (track.gain.disconnect(), p.tracks.delete(id));
      for (const id of song.trackOrder) {
        const old: Track | undefined = p.tracks.get(id);
        if (!old) p.tracks.set(id, addTrack(song, p.out, p.intensity, id));
        else {
          ramp(old.gain.gain, old.gain.gain.value, level(song, p.intensity, id), context.currentTime, 0.02);
          if (old.panner) old.panner.pan.value = song.tracks[id].pan;
          else if (song.tracks[id].pan) (old.gain.disconnect(), p.tracks.set(id, addTrack(song, p.out, p.intensity, id)));
        }
      }
    },
    /** Where the music is now: the section and the ticks into it. */
    position(): { entry: number; section: string; tick: number } | null {
      const p = current();
      if (!p) return null;
      const tick = Math.max(0, tickOf(p, clock()));
      // A jump that was scheduled but not reached yet does not show.
      for (const span of spans(p.song, p.anchor, tick + 1)) {
        if (span.start + span.ticks > tick) return { entry: span.entry, section: span.section, tick: tick - span.start };
      }
      return null;
    },
    /** One note on one track, to hear what is being written. */
    audition(song: Song, track: string, pitch: number, vel = 0.8) {
      const out = context.createGain();
      out.connect(mix);
      const tracks = new Map([[track, addTrack(song, out, null, track)]]);
      tracks.get(track)!.gain.gain.value = song.tracks[track].gain;
      const p = { song, tracks, start: context.currentTime } as Playing;
      voice(p, { at: 0, len: TICKS_PER_BEAT / 2, pitch, vel, track });
    },
    /** Silences the music where it is, or carries on from there. */
    hold(on: boolean) {
      if (on === (heldAt !== null)) return;
      const now = context.currentTime;
      if (on) {
        heldAt = now;
        for (const v of voices) v.stop(now);
        voices = [];
        for (const p of playing) p.scheduled = Math.max(0, tickOf(p, now));
        limiter.disconnect();
      } else {
        const paused = now - heldAt!;
        for (const p of playing) (p.start += paused), (p.until += paused);
        heldAt = null;
        limiter.connect(audio.bus("music"));
      }
    },
    /** Makes what is heard match the desired state; cheap to call every frame. */
    follow(state: MusicState | null) {
      if (state === applied) return;
      const before = applied;
      applied = state && { ...state };
      const settings = { at: state?.at, fade: state?.fade };
      if (!state || state.song === null) return void (current() && play(null, settings));
      if (current()?.name !== state.song) return play(state.song, { ...settings, section: state.section, intensity: state.intensity });
      if (state.intensity !== before?.intensity) intensity(state.intensity, settings);
      if (state.section !== null && state.jumps !== before?.jumps) section(state.section, settings);
    },
    dispose() {
      if (timer !== null) clearInterval(timer);
      for (const v of voices) v.stop(context.currentTime);
      limiter.disconnect();
      playing = [];
      voices = [];
    },
  };
}

export type Music = ReturnType<typeof createMusic>;
