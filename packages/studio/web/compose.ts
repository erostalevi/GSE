/** The composer: songs, loops, sections and instruments around the piano roll. */
import { stringify } from "@gse/runtime/formats";
import { createMusic, sampleKey, type Music } from "@gse/runtime/music";
import { parseSong, SCALES, TICKS_PER_BEAT, WAVES, type Song, type SongNote, type Wave } from "@gse/runtime/song";
import type { App, View } from "./app.ts";
import { api, ask, askName, choose, field, fileUrl, h, item, menu, plus, section, toast, type Choice } from "./core.ts";
import { MAX_MIDI_BYTES, readMidi, writeMidi } from "./midi.ts";
import { attach, canvas, draw, duplicate, nudge, removeSelected, rollView, selectAll, selected, stepRows, velocity, zoom } from "./roll.ts";
import * as tune from "./tune.ts";
import { renderSong } from "./wav.ts";

const SUFFIX = ".music.json";
const KEYS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const SNAPS: [string, number][] = [["1/4", 96], ["1/8", 48], ["1/16", 24], ["1/32", 12], ["1/8 triplet", 32]];

const state = { song: "", loop: "", section: "", instrument: "", intensity: "", tool: "draw" as "draw" | "erase" | "select", snap: 48, loopOnly: false };
let app: App;

const songPath = (name = state.song) => `fx/${name}${SUFFIX}`;
const readOnly = () => !!app.project.overview.guest?.readOnly;

const cache = new Map<string, { source: string; song: Song | null; error: string }>();
function load(name: string) {
  const source = app.project.text(songPath(name)) ?? "";
  let found = cache.get(name);
  if (found?.source !== source) {
    try {
      found = { source, song: parseSong(JSON.parse(source), songPath(name)), error: "" };
    } catch (error) {
      found = { source, song: null, error: (error as Error).message };
    }
    cache.set(name, found);
  }
  return found;
}
const current = (): Song | null => (state.song ? load(state.song).song : null);

/** One undo step. A change that would make the song invalid is refused, with the reason. */
function edit(change: (song: Song) => void | string | null): boolean {
  const song = current();
  if (!song || readOnly()) return false;
  const next = structuredClone(song);
  const refused = change(next);
  try {
    if (typeof refused === "string") throw new Error(refused);
    parseSong(structuredClone(next), songPath());
  } catch (error) {
    toast((error as Error).message.replace(`${songPath()}: `, ""), true);
    app.render();
    return false;
  }
  void app.project.write(songPath(), stringify(next) + "\n");
  return true;
}

// ---- playing ----

let audio: AudioContext | null = null;
let player: Music | null = null;
let playingSource: string | null = null;
const buffers = new Map<string, AudioBuffer>();
let frame = 0;

function context(): AudioContext {
  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume();
  return audio;
}

async function loadSamples(song: Song) {
  await Promise.all(Object.values(song.instruments).map(async ({ sample }) => {
    if (!sample || buffers.has(sample)) return;
    try {
      buffers.set(sample, await context().decodeAudioData(await (await fetch(fileUrl(sample))).arrayBuffer()));
    } catch {
      toast(`${sample} cannot be played here`, true);
    }
  }));
}

const engine = (): Music => {
  const made = context();
  player ??= createMusic({ context: made, bus: () => made.destination, buffer: (key) => buffers.get(key.slice(sampleKey("").length)) }, {});
  return player;
};

/** What is heard: the whole song, or only the open loop over the open section's chords. */
function preview(song: Song): Song {
  const loop = song.loops[state.loop];
  if (!state.loopOnly || !loop) return { ...song, progression: fromSelected(song), loopFrom: rotatedLoop(song) };
  const chords = loop.follow === "chord" ? (song.sections[state.section]?.chords ?? {}) : {};
  const inside = Object.fromEntries(Object.entries(chords).filter(([beat]) => Number(beat) < loop.bars * song.beats));
  return { ...song, sections: { preview: { name: "preview", bars: loop.bars, loops: { [state.loop]: true }, chords: inside } }, progression: ["preview"], loopFrom: 0 };
}

// Play starts at the selected section; the order is otherwise the song's.
let startEntry = 0;
const fromSelected = (song: Song) => [...song.progression.slice(startEntry), ...song.progression.slice(Math.min(song.loopFrom, startEntry), startEntry)];
const rotatedLoop = (song: Song) => (startEntry <= song.loopFrom ? song.loopFrom - startEntry : song.progression.length - startEntry);

export function stopPreview() {
  if (!player?.song) return;
  player.dispose();
  player = null;
  playingSource = null;
  cancelAnimationFrame(frame);
}

async function play() {
  const song = current();
  if (!song) return;
  stopPreview();
  await loadSamples(song);
  const heard = preview(song);
  if (!heard.progression.length) return toast("Add a section to the progression first", true);
  engine().replace("preview", heard);
  engine().play("preview", { at: "now", intensity: state.intensity });
  playingSource = load(state.song).source;
  app.render();
  tick();
}

function toggle() {
  if (player?.song) (stopPreview(), app.render(), draw());
  else void play();
}

function tick() {
  draw();
  const position = player?.position();
  const song = current();
  const label = document.getElementById("music-position");
  if (label && song) label.textContent = position ? `bar ${Math.floor(position.tick / (song.beats * TICKS_PER_BEAT)) + 1} : ${Math.floor((position.tick % (song.beats * TICKS_PER_BEAT)) / TICKS_PER_BEAT) + 1}` : "bar 1 : 1";
  if (player?.song) frame = requestAnimationFrame(tick);
}

function playhead(): number | null {
  const position = player?.position();
  const song = current();
  if (!position || !song || !song.loops[state.loop]) return null;
  const heard = preview(song);
  if (!heard.sections[position.section]?.loops[state.loop]) return null;
  return position.tick % tune.loopTicks(song, state.loop);
}

function hear(pitch: number) {
  const song = current();
  const loop = song?.loops[state.loop];
  if (!song || !loop) return;
  const note = loop.follow === "chord" ? 60 + [0, 4, 7][pitch % 3] + 12 * Math.floor(pitch / 3) : pitch;
  void loadSamples(song).then(() => engine().audition(song, loop.track, Math.min(127, note)));
}

attach({
  song: current,
  get loop() { return state.loop; },
  get snap() { return state.snap; },
  get tool() { return state.tool; },
  readOnly,
  commit: (change: (notes: SongNote[]) => SongNote[]) => void edit((song) => {
    const loop = song.loops[state.loop];
    loop.notes = change(loop.notes).sort((a, b) => a.at - b.at || a.pitch - b.pitch);
  }),
  hear,
  playhead,
});

// ---- songs, loops, sections, instruments ----

const exists = (name: string) => app.project.text(songPath(name)) !== undefined;

async function create(name: string, song: Song) {
  if (exists(name)) return toast("There is a song with that name", true);
  if (await app.project.create(songPath(name), song)) open(name);
}

function open(name: string) {
  stopPreview();
  Object.assign(state, { song: name, loop: "", section: "", instrument: "", intensity: "" });
  startEntry = 0;
  selected.clear();
  Object.assign(rollView, { zoom: 1, scroll: 0, top: 84, steps: null });
  app.render();
}

async function newSong() {
  const name = await askName("Name of the new song");
  if (name) await create(name, tune.newSong());
}

const picker = h("input", { type: "file", accept: ".mid,.midi", hidden: true, onChange: async () => {
  const file = picker.files?.[0];
  picker.value = "";
  if (!file) return;
  try {
    if (file.size > MAX_MIDI_BYTES) throw new Error("the MIDI file is over 2 MB");
    const { song, dropped } = readMidi(new Uint8Array(await file.arrayBuffer()));
    const name = await askName("Name of the imported song", file.name.replace(/\.\w+$/, "").replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, ""));
    if (!name) return;
    await create(name, song);
    if (dropped.length) toast(`Left out: ${dropped.join(", ")}`);
  } catch (error) {
    toast((error as Error).message, true);
  }
} });

const rename = async (title: string, now: string, apply: (name: string) => void) => {
  const name = await ask(title, now);
  if (name) apply(name.slice(0, 40));
};

function context_(node: HTMLElement, title: string, choices: () => Choice[]) {
  node.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (!readOnly()) menu(event.clientX, event.clientY, title, choices());
  });
  return node;
}

const songItem = (name: string) => context_(item(name, name === state.song, () => open(name), load(name).song ? `${load(name).song!.bpm} bpm` : "error"), name, () => [
  { label: "Duplicate", run: async () => {
    const copy = await askName("Name of the copy", `${name}-copy`);
    const song = load(name).song;
    if (copy && song) await create(copy, structuredClone(song));
  } },
  { label: "Delete", danger: true, run: async () => {
    if (await ask(`Delete the song "${name}"? Type its name`, "", "Delete") !== name) return;
    stopPreview();
    void app.project.write(songPath(name), null);
  } },
]);

async function newLoop(song: Song) {
  const name = await askName("Name of the new loop");
  if (!name) return;
  const id = tune.newId("l", song.loops);
  const track = song.loops[state.loop]?.track ?? song.trackOrder[0];
  if (edit((s) => {
    s.loops[id] = { name, track: track ?? tune.addTrack(s, "melody", "square"), bars: 2, follow: "none", notes: [] };
    if (s.sections[state.section]) s.sections[state.section].loops[id] = true;
  })) (state.loop = id), selected.clear();
}

const loopItem = (song: Song, id: string) => {
  const loop = song.loops[id];
  return context_(item(loop.name, id === state.loop, () => {
    state.loop = id;
    rollView.steps = null;
    state.instrument = song.tracks[loop.track].instrument;
    selected.clear();
    app.render();
  }, `${song.tracks[loop.track].name}${loop.follow === "chord" ? " ♪" : ""}`), loop.name, () => [
    { label: "Rename", run: () => rename("Name of the loop", loop.name, (name) => edit((s) => void (s.loops[id].name = name))) },
    { label: "Duplicate", run: () => {
      const copy = tune.newId("l", song.loops);
      if (edit((s) => void (s.loops[copy] = { ...structuredClone(s.loops[id]), name: `${loop.name} 2`.slice(0, 40), notes: tune.copyNotes(s.loops[id].notes, 0, tune.loopTicks(s, id)) }))) state.loop = copy;
    } },
    { label: "Delete", danger: true, run: () => edit((s) => tune.removeLoop(s, id)) },
  ]);
};

async function newSection(song: Song) {
  const name = await askName("Name of the new section");
  if (!name) return;
  const id = tune.newId("s", song.sections);
  if (edit((s) => {
    s.sections[id] = { name, bars: 4, loops: {}, chords: {} };
    s.progression.push(id);
  })) state.section = id;
}

const sectionItem = (song: Song, id: string) => context_(item(song.sections[id].name, id === state.section, () => {
  state.section = id;
  startEntry = Math.max(0, song.progression.indexOf(id));
  app.render();
}, `${song.sections[id].bars} bars`), song.sections[id].name, () => [
  { label: "Add to the progression", run: () => edit((s) => void s.progression.push(id)) },
  { label: "Rename", run: () => rename("Name of the section", song.sections[id].name, (name) => edit((s) => void (s.sections[id].name = name))) },
  { label: "Delete", danger: true, run: () => edit((s) => tune.removeSection(s, id)) },
]);

function newInstrument(at: HTMLElement) {
  const box = at.getBoundingClientRect();
  const add = (make: Song["instruments"][string]) => {
    const id = tune.newId("i", current()!.instruments);
    if (edit((s) => void (s.instruments[id] = make))) state.instrument = id;
  };
  const sounds = app.project.overview.files.filter((f) => /^assets\/.+\.(wav|ogg|mp3|m4a)$/i.test(f));
  menu(box.left, box.bottom, "New instrument", [
    ...WAVES.map((wave) => ({ label: wave, run: () => add(wave === "noise" ? { name: "noise", wave, env: [0, 0.08, 0, 0.02] } : tune.synth(wave, wave)) })),
    ...sounds.slice(0, 12).map((sample) => {
      const name = sample.split("/").at(-1)!.replace(/\.\w+$/, "").slice(0, 40);
      return { label: name, note: "sample", run: () => add({ name, sample, root: 60, env: [0, 0.1, 1, 0.1] }) };
    }),
  ]);
}

const instrumentItem = (song: Song, id: string) => {
  const instrument = song.instruments[id];
  return context_(item(instrument.name, id === state.instrument, () => ((state.instrument = id), app.render()), instrument.wave ?? "sample"), instrument.name, () => [
    { label: "Play with this track", run: () => edit((s) => void (s.tracks[s.loops[state.loop].track].instrument = id)) },
    { label: "Delete", danger: true, run: () => edit((s) => (tune.removeInstrument(s, id) ? null : "a track still plays this instrument")) },
  ]);
};

// ---- panels ----

const slider = (label: string, value: number, min: number, max: number, change: (v: number) => void, step = 0.01) => {
  const input = h("input", { type: "range", min, max, step, value, "aria-label": label, onChange: () => change(Number(input.value)) });
  return h("label", { class: "field" }, h("span", {}, label), input);
};

const whole = (v: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(v)));

function panels(song: Song): Node[] {
  const loop = song.loops[state.loop];
  const out: Node[] = [section("song", null,
    field("bpm", song.bpm, (v: number) => edit((s) => void (s.bpm = Math.max(20, Math.min(300, v)))), { min: 20, max: 300 }),
    field("beats", song.beats, (v: number) => edit((s) => ((s.beats = whole(v, 1, 12)), tune.trim(s))), { min: 1, max: 12, step: 1 }),
    choose("key", song.key, KEYS.includes(song.key) ? KEYS : [...KEYS, song.key], (v) => edit((s) => void (s.key = v))),
    choose("scale", song.scale, Object.keys(SCALES), (v) => edit((s) => void (s.scale = v))))];
  if (loop) {
    const id = state.loop;
    const track = song.tracks[loop.track];
    const names = song.trackOrder.map((t) => song.tracks[t].name);
    out.push(section(`loop · ${loop.name}`, null,
      field("bars", loop.bars, (v: number) => edit((s) => ((s.loops[id].bars = whole(v, 1, 64)), tune.trim(s))), { min: 1, max: 64, step: 1 }),
      choose("notes are", loop.follow === "chord" ? "chord tones" : "pitches", ["pitches", "chord tones"], (v) => {
        const follow = v === "chord tones" ? "chord" : "none";
        // The numbers mean different things, so they are turned into something sensible.
        edit((s) => {
          s.loops[id].follow = follow;
          for (const n of s.loops[id].notes) n.pitch = follow === "chord" ? n.pitch % 6 : 60 + [0, 4, 7][n.pitch % 3] + 12 * Math.floor(n.pitch / 3);
        });
        selected.clear();
      }),
      choose("track", `${song.trackOrder.indexOf(loop.track) + 1}. ${track.name}`, [...names.map((n, i) => `${i + 1}. ${n}`), "new track…"], (v) => {
        state.instrument = "";
        if (v !== "new track…") return void edit((s) => void (s.loops[id].track = s.trackOrder[parseInt(v, 10) - 1]));
        void askName("Name of the new track").then((name) => name ? edit((s) => void (s.loops[id].track = tune.addTrack(s, name))) : app.render());
      })));
    const t = loop.track;
    out.push(section(`track · ${track.name}`, null,
      field("name", track.name, (v: string) => edit((s) => void (s.tracks[t].name = v.slice(0, 40)))),
      slider("gain", track.gain, 0, 1, (v) => edit((s) => void (s.tracks[t].gain = v))),
      slider("pan", track.pan, -1, 1, (v) => edit((s) => void (s.tracks[t].pan = v))),
      choose("instrument", `${Object.keys(song.instruments).indexOf(track.instrument) + 1}. ${song.instruments[track.instrument].name}`, Object.values(song.instruments).map((i, n) => `${n + 1}. ${i.name}`), (v) => {
        const next = Object.keys(song.instruments)[parseInt(v, 10) - 1];
        state.instrument = next;
        edit((s) => void (s.tracks[t].instrument = next));
      }),
      h("button", { class: "outline", onClick: () => edit((s) => tune.removeTrack(s, t)) }, "Delete track and its loops")));
  }
  const instrument = song.instruments[state.instrument];
  if (instrument) {
    const id = state.instrument;
    out.push(section(`instrument · ${instrument.name}`, null,
      field("name", instrument.name, (v: string) => edit((s) => void (s.instruments[id].name = v.slice(0, 40)))),
      instrument.sample
        ? [h("div", { class: "dim mono" }, instrument.sample), field("root note", instrument.root!, (v: number) => edit((s) => void (s.instruments[id].root = whole(v, 0, 127))), { min: 0, max: 127, step: 1 })]
        : choose("wave", instrument.wave!, WAVES, (v) => edit((s) => void (s.instruments[id].wave = v as Wave))),
      field("env a d s r", instrument.env.join(" "), (v: string) => edit((s) => {
        const env = v.trim().split(/\s+/).map(Number);
        if (env.length !== 4 || env.some((n) => !Number.isFinite(n))) return "env is four numbers: attack decay sustain release";
        s.instruments[id].env = env as [number, number, number, number];
      })),
      // The slider is in octaves, which is how a filter sounds; its top is "off".
      slider("cutoff", Math.log2(instrument.cutoff ?? 20000), Math.log2(100), Math.log2(20000), (v) => edit((s) => {
        const hz = Math.round(2 ** v);
        if (hz >= 19000) delete s.instruments[id].cutoff;
        else s.instruments[id].cutoff = Math.max(50, hz);
      }))));
  }
  const open = song.sections[state.section];
  if (open) {
    const id = state.section;
    out.push(section(`section · ${open.name}`, null,
      field("bars", open.bars, (v: number) => edit((s) => ((s.sections[id].bars = whole(v, 1, 64)), tune.trim(s))), { min: 1, max: 64, step: 1 }),
      field("chords", tune.chordText(song, id), (v: string) => edit((s) => tune.setChords(s, id, v)), { placeholder: "I vi IV V", title: "One per bar; . keeps the last; IV@6 starts on beat 6" }),
      h("div", { class: "dim" }, "plays:"),
      Object.entries(song.loops).map(([loopId, l]) => field(l.name, !!open.loops[loopId], (v: boolean) => edit((s) => {
        if (v) s.sections[id].loops[loopId] = true;
        else delete s.sections[id].loops[loopId];
      })))));
  }
  const mix = song.intensity.find((i) => i.id === state.intensity);
  if (mix) {
    const at = song.intensity.indexOf(mix);
    out.push(section(`intensity · ${mix.name}`, null,
      field("name", mix.name, (v: string) => edit((s) => void (s.intensity[at].name = v.slice(0, 40)))),
      song.trackOrder.map((t) => slider(song.tracks[t].name, mix.gains[t] ?? 0, 0, 1, (v) => edit((s) => void (s.intensity[at].gains[t] = v)))),
      h("button", { class: "outline", onClick: () => edit((s) => void s.intensity.splice(at, 1)) }, "Delete intensity")));
  }
  return out;
}

function progression(song: Song) {
  return h("div", { class: "progression" }, song.progression.map((id, entry) => {
    const data = song.sections[id];
    const node = h("button", { class: "block", draggable: "true", "aria-pressed": String(id === state.section), style: `min-width:${Math.min(220, 60 + data.bars * 11)}px`, onClick: () => {
      state.section = id;
      startEntry = entry;
      app.render();
    } }, h("span", {}, `${entry === song.loopFrom ? "⟲ " : ""}${data.name} · ${data.bars}`), h("small", {}, tune.chordText(song, id) || " "));
    node.addEventListener("dragstart", (e) => e.dataTransfer!.setData("text/x-entry", String(entry)));
    node.addEventListener("dragover", (e) => e.preventDefault());
    node.addEventListener("drop", (e) => {
      e.preventDefault();
      const from = e.dataTransfer!.getData("text/x-entry");
      if (from !== "") edit((s) => tune.moveEntry(s, Number(from), entry));
    });
    return context_(node, data.name, () => [
      { label: "Loop from here", run: () => edit((s) => void (s.loopFrom = entry)) },
      { label: "Move left", run: () => edit((s) => tune.moveEntry(s, entry, entry - 1)) },
      { label: "Move right", run: () => edit((s) => tune.moveEntry(s, entry, entry + 1)) },
      { label: "Take out", danger: true, run: () => ((startEntry = 0), edit((s) => tune.removeEntry(s, entry))) },
    ]);
  }), plus("Add a section to the progression", () => {
    const button = document.activeElement!.getBoundingClientRect();
    menu(button.left, button.bottom, null, [
      ...Object.entries(song.sections).map(([id, s]) => ({ label: s.name, run: () => edit((next) => void next.progression.push(id)) })),
      { label: "New section…", run: () => void newSection(song) },
    ]);
  }));
}

// ---- export ----

async function send(name: string, file: string, data: Uint8Array<ArrayBuffer>) {
  await api("PUT", `export?song=${encodeURIComponent(name)}&file=${file}`, new Blob([data]));
  toast(`Exported to exports/${name}/${file}`);
}

export function exportButton(target: App): HTMLButtonElement {
  app = target;
  const button = h("button", { class: "outline", disabled: !!app.project.overview.guest, title: app.project.overview.guest ? "Only the host can export" : "" }, "Export…");
  button.addEventListener("click", () => {
    const song = current();
    const name = state.song;
    if (!song) return toast("There is no song to export", true);
    const at = button.getBoundingClientRect();
    const run = (make: () => Promise<void>) => () => void app.project.saving().then(make).catch((error: Error) => toast(error.message, true));
    const mixes = song.intensity.length ? song.intensity : [{ id: "", name: "" }];
    menu(at.left, at.bottom, `Export ${name}`, mixes.flatMap((mix) => {
      const file = `${name.replace(/[^A-Za-z0-9_-]/g, "-")}${mix.id ? `-${mix.id.replace(/[^A-Za-z0-9_-]/g, "-")}` : ""}`;
      const how = mix.name ? `, ${mix.name}` : "";
      return [
        { label: `MIDI${how}`, note: ".mid", run: run(() => send(name, `${file}.mid`, writeMidi(song, mix.id))) },
        { label: `Sound${how}`, note: ".wav", run: run(async () => {
          toast("Rendering…");
          await loadSamples(song);
          await send(name, `${file}.wav`, await renderSong(song, mix.id || null, (path) => buffers.get(path)));
        }) },
      ];
    }));
  });
  return button;
}

// ---- the screen ----

const root = h("div", { class: "composer" });
const roll = h("div", { class: "roll" }, canvas);
const lane = h("div", { class: "lane" }, velocity);

export function composeView(target: App): View {
  app = target;
  const songs = app.project.list("fx", SUFFIX);
  if (!songs.includes(state.song)) open(songs[0] ?? "");
  const song = current();
  const list = [section("songs", plus("New song", () => void newSong()), songs.map(songItem))];
  const bottom = h("button", { class: "outline bottom", onClick: () => picker.click() }, "import .mid");
  if (!song) {
    stopPreview();
    root.replaceChildren(h("div", { class: "center" }, h("h1", {}, state.song ? "This song has a mistake" : "No songs yet"),
      h("p", { class: "dim" }, state.song ? load(state.song).error : "Write one, or bring in a MIDI file."),
      !state.song && h("button", { class: "primary", onClick: () => void newSong() }, "New song")));
    return { left: [...list, picker, bottom], main: root, status: [], stage: true };
  }
  if (!song.loops[state.loop]) state.loop = Object.keys(song.loops)[0] ?? "";
  if (!song.sections[state.section]) state.section = song.progression[0] ?? Object.keys(song.sections)[0] ?? "";
  if (!song.instruments[state.instrument]) state.instrument = song.tracks[song.loops[state.loop]?.track]?.instrument ?? Object.keys(song.instruments)[0] ?? "";
  if (!song.intensity.some((i) => i.id === state.intensity)) state.intensity = song.intensity[0]?.id ?? "";
  if (startEntry >= song.progression.length) startEntry = 0;

  // What is heard follows what is written.
  const source = load(state.song).source;
  if (player?.song && playingSource !== source) {
    playingSource = source;
    const heard = preview(song);
    void loadSamples(song).then(() => player?.replace("preview", heard));
  }

  const loop = song.loops[state.loop];
  const press = (label: string, on: boolean, run: () => void) => h("button", { "aria-pressed": String(on), onClick: () => (run(), app.render()) }, label);
  const snap = h("select", { "aria-label": "snap", value: state.snap, onChange: () => ((state.snap = Number(snap.value)), app.render()) }, SNAPS.map(([name, ticks]) => h("option", { value: ticks }, name)));
  const playing = !!player?.song;
  root.replaceChildren(
    progression(song),
    h("div", { class: "toolbar" },
      h("div", { class: "float" }, press("B draw", state.tool === "draw", () => (state.tool = "draw")), press("E erase", state.tool === "erase", () => (state.tool = "erase")), press("V select", state.tool === "select", () => (state.tool = "select"))),
      h("span", { class: "grow" }), h("span", { class: "mono" }, loop ? `${loop.name} · ${song.tracks[loop.track].name} · ${loop.bars} bars` : "make a loop to write notes"), h("span", { class: "grow" }),
      loop?.follow === "none" && press("steps", !!stepRows(), () => (rollView.steps = !stepRows())),
      h("span", { class: "dim" }, "snap"), snap,
      h("div", { class: "float" }, h("button", { onClick: () => zoom(1 / 1.25) }, "−"), h("button", { onClick: () => zoom(1.25) }, "+"))),
    roll, lane,
    h("div", { class: "transport" },
      h("button", { class: "primary", "aria-label": "Play", title: "space", onClick: () => void play() }, "▶"),
      h("button", { class: "outline", "aria-label": "Stop", disabled: !playing, onClick: () => (stopPreview(), app.render()) }, "■"),
      h("button", { class: "outline", "aria-pressed": String(state.loopOnly), title: "Play only the open loop", onClick: () => {
        state.loopOnly = !state.loopOnly;
        if (player?.song) void play();
        app.render();
      } }, "⟲ loop only"),
      h("span", { class: "grow" }), h("span", { class: "dim" }, "intensity"),
      h("div", { class: "tabs" }, song.intensity.map((mix) => press(mix.name, mix.id === state.intensity, () => {
        state.intensity = mix.id;
        player?.intensity(mix.id, { at: "beat" });
      }))),
      song.intensity.length < 8 && plus("New intensity", () => void askName("Name of the new intensity").then((name) => {
        if (!name) return;
        const id = tune.newId("m");
        if (edit((s) => void s.intensity.push({ id, name, gains: Object.fromEntries(s.trackOrder.map((t) => [t, 1])) }))) state.intensity = id;
      })),
      h("span", { class: "grow" }), h("span", { class: "mono", id: "music-position" }, "bar 1 : 1")),
  );
  requestAnimationFrame(draw);
  return {
    left: [...list,
      section("loops", plus("New loop", () => void newLoop(song)), Object.keys(song.loops).map((id) => loopItem(song, id))),
      section("sections", plus("New section", () => void newSection(song)), Object.keys(song.sections).map((id) => sectionItem(song, id))),
      section("instruments", h("button", { class: "icon", title: "New instrument", "aria-label": "New instrument", onClick: (e: Event) => newInstrument(e.target as HTMLElement) }, "+"), Object.keys(song.instruments).map((id) => instrumentItem(song, id))),
      picker, bottom],
    main: root,
    right: panels(song),
    status: ["draw: drag for length · drag a note to move it, its end to resize · space plays", h("span", { class: "mono" }, `level.music.play("${state.song}")`)],
    stage: true,
  };
}

export function composeKey(event: KeyboardEvent) {
  if (!app || !current()) return;
  const command = event.metaKey || event.ctrlKey;
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  if (command && event.code === "KeyA") selectAll();
  else if (command && event.code === "KeyD") duplicate();
  else if (command) return;
  else if (event.code === "Space") toggle();
  else if (event.code === "KeyB") (state.tool = "draw"), app.render();
  else if (event.code === "KeyE") (state.tool = "erase"), app.render();
  else if (event.code === "KeyV") (state.tool = "select"), app.render();
  else if (event.code === "Delete" || event.code === "Backspace") removeSelected();
  else if (event.code === "Escape") (selected.clear(), draw());
  else if (arrows[event.code] && selected.size) nudge(arrows[event.code][0], arrows[event.code][1] * (event.shiftKey ? 12 : 1));
  else return;
  event.preventDefault();
}
