/** A song played into memory and written as a WAV file, without making a sound. */
import { createMusic, sampleKey } from "@gse/runtime/music";
import { secondsPerTick, sectionTicks, type Song } from "@gse/runtime/song";

export const MAX_SECONDS = 600;
const RATE = 44100;

/** 16 bit PCM. */
export function encodeWav(channels: Float32Array[], rate: number): Uint8Array<ArrayBuffer> {
  const frames = channels[0].length;
  const size = frames * channels.length * 2;
  const out = new Uint8Array(44 + size);
  const view = new DataView(out.buffer);
  const word = (at: number, text: string) => [...text].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels.length * 2, true);
  view.setUint16(32, channels.length * 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, size, true);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (const channel of channels) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, channel[i])) * 32767), true);
      at += 2;
    }
  }
  return out;
}

/** The progression once through, at one intensity. */
export async function renderSong(song: Song, intensity: string | null, sample: (path: string) => AudioBuffer | undefined): Promise<Uint8Array<ArrayBuffer>> {
  const ticks = song.progression.reduce((sum, id) => sum + sectionTicks(song, id), 0);
  if (!ticks) throw new Error("add a section to the progression first");
  const spt = secondsPerTick(song);
  if (ticks * spt > MAX_SECONDS) throw new Error("that song is over 10 minutes");
  const tail = Math.max(0.5, ...Object.values(song.instruments).map((i) => i.env[3] + 0.1));
  const context = new OfflineAudioContext(2, Math.ceil((ticks * spt + tail) * RATE), RATE);
  const paths = new Map(Object.values(song.instruments).flatMap((i) => (i.sample ? [[sampleKey(i.sample), i.sample] as const] : [])));
  // Everything is scheduled at once, stopping just short of the repeat.
  const music = createMusic({ context: context as unknown as AudioContext, bus: () => context.destination, buffer: (key) => sample(paths.get(key)!) }, { song }, { timer: false, ahead: 0.03 + (ticks - 0.5) * spt });
  music.play("song", { intensity });
  const rendered = await context.startRendering();
  return encodeWav([rendered.getChannelData(0), rendered.getChannelData(1)], RATE);
}
