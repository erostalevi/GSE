/** The piano roll, step grid and velocity lane of the composer. */
import { SCALES, TICKS_PER_BEAT, type Song, type SongNote } from "@gse/runtime/song";
import { h, menu } from "./core.ts";
import { copyNotes, loopTicks, newId } from "./tune.ts";

export interface RollHost {
  song(): Song | null;
  loop: string;
  readOnly(): boolean;
  /** Ticks. */
  snap: number;
  tool: "draw" | "erase" | "select";
  /** One undo step: changes the current loop's notes. */
  commit(change: (notes: SongNote[]) => SongNote[]): void;
  hear(pitch: number): void;
  /** Ticks into the loop being heard, or null. */
  playhead(): number | null;
}

const KEYS = 52;
const ROW = 16;
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const KEY_NUMBERS: Record<string, number> = { C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11 };

/** `steps` null follows the instrument: noise and samples start as a step grid. */
export const rollView = { zoom: 1, scroll: 0, top: 84, steps: null as boolean | null };
export const selected = new Set<string>();

export const canvas = h("canvas", { "aria-label": "Notes", style: "position:absolute;inset:0;width:100%;height:100%" });
export const velocity = h("canvas", { "aria-label": "Velocity of each note", style: "position:absolute;inset:0;width:100%;height:100%" });

interface Gesture {
  kind: "move" | "size" | "new" | "erase" | "box" | "vel" | "step";
  from: [number, number];
  to: [number, number];
  /** The notes as they will be saved. */
  notes: SongNote[];
  before: SongNote[];
  id?: string;
}

let host: RollHost;
let gesture: Gesture | null = null;

const loopOf = () => host.song()?.loops[host.loop];
const instrumentOf = () => {
  const song = host.song()!;
  return song.instruments[song.tracks[loopOf()!.track].instrument];
};

/** Drums and samples are written as steps on a few pitches rather than as a melody. */
export function stepRows(): number[] | null {
  const song = host.song();
  const loop = loopOf();
  if (!song || !loop || loop.follow === "chord") return null;
  const instrument = instrumentOf();
  if (!(rollView.steps ?? (!!instrument.sample || instrument.wave === "noise"))) return null;
  const root = instrument.sample ? instrument.root! : 60;
  const base = instrument.sample ? [root + 12, root + 7, root, root - 5, root - 12] : [84, 72, 60, 48];
  const used = (gesture?.notes ?? loop.notes).map((n) => n.pitch);
  return [...new Set([...base, ...used])].filter((p) => p >= 0 && p <= 127).sort((a, b) => b - a);
}

const width = () => canvas.clientWidth - KEYS;
const length = () => loopTicks(host.song()!, host.loop);
const perTick = () => (width() * rollView.zoom) / length();
const xOf = (tick: number) => KEYS + tick * perTick() - rollView.scroll;
const tickAt = (x: number) => (x - KEYS + rollView.scroll) / perTick();
/** Rows that all fit on screen: chord tones or steps. A melody scrolls instead. */
function fixedRows(): number[] | null {
  const loop = loopOf();
  if (loop?.follow !== "chord") return stepRows();
  const most = Math.max(11, ...(gesture?.notes ?? loop.notes).map((n) => n.pitch));
  return Array.from({ length: most + 1 }, (_, i) => most - i);
}
const rowHeight = () => {
  const rows = fixedRows();
  return rows ? Math.min(44, canvas.clientHeight / rows.length) : ROW;
};
function yOf(pitch: number) {
  const rows = fixedRows();
  return rows ? rows.indexOf(pitch) * rowHeight() : (rollView.top - pitch) * ROW;
}
function pitchAt(y: number): number | null {
  const rows = fixedRows();
  if (rows) return rows[Math.floor(y / rowHeight())] ?? null;
  const pitch = rollView.top - Math.floor(y / ROW);
  return pitch >= 0 && pitch <= 127 ? pitch : null;
}
const snapped = (tick: number) => Math.floor(tick / host.snap) * host.snap;

const label = (pitch: number) => {
  if (loopOf()?.follow === "chord") return `${["root", "3rd", "5th"][pitch % 3]}${pitch >= 3 ? ` +${Math.floor(pitch / 3)}` : ""}`;
  return `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
};

function inScale(pitch: number): boolean {
  if (loopOf()?.follow === "chord") return true;
  const song = host.song()!;
  return SCALES[song.scale].includes((pitch - KEY_NUMBERS[song.key] + 120) % 12);
}

function context2d(target: HTMLCanvasElement) {
  const ratio = devicePixelRatio || 1;
  const { clientWidth: w, clientHeight: hh } = target;
  if (target.width !== Math.round(w * ratio) || target.height !== Math.round(hh * ratio)) (target.width = Math.round(w * ratio)), (target.height = Math.round(hh * ratio));
  const context = target.getContext("2d")!;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, w, hh);
  return [context, w, hh] as const;
}

export function draw() {
  const [context, w, hh] = context2d(canvas);
  const [under, vw, vh] = context2d(velocity);
  const song = host?.song();
  const loop = loopOf();
  if (!song || !loop || !w) return;
  rollView.scroll = Math.max(0, Math.min(rollView.scroll, width() * (rollView.zoom - 1)));
  const rows = fixedRows();
  const tall = rowHeight();
  const pitches = rows ?? Array.from({ length: Math.ceil(hh / ROW) }, (_, i) => rollView.top - i).filter((p) => p >= 0);
  context.font = "10px ui-monospace, monospace";
  context.textBaseline = "middle";
  for (const pitch of pitches) {
    const y = yOf(pitch);
    const inside = inScale(pitch);
    context.fillStyle = inside ? "#161620" : "#0d0d14";
    context.fillRect(KEYS, y, w - KEYS, tall - 1);
    context.fillStyle = inside ? "#c9c9da" : "#262636";
    context.fillRect(0, y, KEYS - 2, tall - 1);
    context.fillStyle = inside ? "#14141c" : "#a3a3b8";
    context.fillText(label(pitch), 5, y + tall / 2);
  }
  context.save();
  context.beginPath();
  context.rect(KEYS, 0, w - KEYS, hh);
  context.clip();
  const bar = song.beats * TICKS_PER_BEAT;
  const step = host.snap * perTick() >= 6 ? host.snap : TICKS_PER_BEAT;
  for (let tick = 0; tick <= length(); tick += step) {
    context.fillStyle = tick % bar === 0 ? "#6a6a86" : tick % TICKS_PER_BEAT === 0 ? "#3a3a4e" : "#242434";
    context.fillRect(Math.round(xOf(tick)), 0, 1, hh);
  }
  const notes = gesture?.notes ?? loop.notes;
  for (const note of notes) {
    const y = yOf(note.pitch);
    if (y < 0 && !rows) continue;
    context.fillStyle = selected.has(note.id) ? "#ffb03a" : "#5fd0c5";
    context.globalAlpha = 0.45 + note.vel * 0.55;
    context.beginPath();
    context.roundRect(xOf(note.at) + 1, y + 1, Math.max(3, note.len * perTick() - 2), tall - 3, 3);
    context.fill();
    context.globalAlpha = 1;
  }
  if (gesture?.kind === "box") {
    context.strokeStyle = "#ffb03a";
    context.strokeRect(Math.min(gesture.from[0], gesture.to[0]), Math.min(gesture.from[1], gesture.to[1]), Math.abs(gesture.to[0] - gesture.from[0]), Math.abs(gesture.to[1] - gesture.from[1]));
  }
  const head = host.playhead();
  if (head !== null) {
    context.fillStyle = "#ffb03a";
    context.fillRect(xOf(head), 0, 2, hh);
  }
  context.restore();

  under.fillStyle = "#a3a3b8";
  under.font = "10px ui-monospace, monospace";
  under.fillText("vel", 8, 14);
  for (const note of notes) {
    const x = xOf(note.at);
    if (x < KEYS || x > vw) continue;
    under.fillStyle = selected.has(note.id) ? "#ffb03a" : "#5fd0c5";
    under.fillRect(x + 1, vh - 4 - note.vel * (vh - 10), 5, note.vel * (vh - 10) + 2);
  }
}

const point = (event: MouseEvent, of: HTMLCanvasElement): [number, number] => {
  const box = of.getBoundingClientRect();
  return [event.clientX - box.left, event.clientY - box.top];
};

const hit = (notes: SongNote[], [x, y]: [number, number]) =>
  [...notes].reverse().find((n) => x >= xOf(n.at) && x <= xOf(n.at) + Math.max(5, n.len * perTick()) && y >= yOf(n.pitch) && y < yOf(n.pitch) + rowHeight());

function velocityAt(event: PointerEvent) {
  const [x, y] = point(event, velocity);
  const value = Math.round(Math.max(0.05, Math.min(1, (velocity.clientHeight - 4 - y) / (velocity.clientHeight - 10))) * 100) / 100;
  for (const note of gesture!.notes) if (Math.abs(xOf(note.at) + 3 - x) < 6 && (!selected.size || selected.has(note.id))) note.vel = value;
}

function begin(kind: Gesture["kind"], at: [number, number], id?: string) {
  const before = loopOf()!.notes.map((n) => ({ ...n }));
  gesture = { kind, from: at, to: at, before, notes: before.map((n) => ({ ...n })), id };
}

canvas.addEventListener("pointerdown", (event) => {
  if (!loopOf() || event.button !== 0) return;
  canvas.focus();
  const at = point(event, canvas);
  const pitch = pitchAt(at[1]);
  if (at[0] < KEYS) return void (pitch !== null && host.hear(pitch));
  if (pitch === null) return;
  canvas.setPointerCapture(event.pointerId);
  const found = hit(loopOf()!.notes, at);
  const tick = tickAt(at[0]);
  if (tick < 0 || tick >= length() || host.readOnly()) return;
  if (host.tool === "erase") {
    begin("erase", at);
    gesture!.notes = gesture!.notes.filter((n) => n.id !== found?.id);
  } else if (found && !stepRows()) {
    if (!selected.has(found.id)) {
      if (!event.shiftKey) selected.clear();
      selected.add(found.id);
    }
    const end = xOf(found.at) + found.len * perTick();
    begin(at[0] > end - 6 && end - xOf(found.at) > 10 ? "size" : "move", at, found.id);
    host.hear(found.pitch);
  } else if (stepRows() && host.tool === "draw") {
    begin("step", at);
    // A step is a switch: the first one pressed decides whether the drag fills or clears.
    gesture!.id = found ? "clear" : "fill";
    paintStep(at);
  } else if (host.tool === "draw") {
    const note = { id: newId("n"), at: snapped(tick), len: Math.min(host.snap, length() - snapped(tick)), pitch, vel: 0.8 };
    begin("new", at, note.id);
    gesture!.notes.push(note);
    selected.clear();
    selected.add(note.id);
    host.hear(pitch);
  } else {
    if (!event.shiftKey) selected.clear();
    begin("box", at);
  }
  draw();
});

function paintStep(at: [number, number]) {
  const pitch = pitchAt(at[1]);
  const tick = tickAt(at[0]);
  if (pitch === null || tick < 0 || tick >= length()) return;
  const start = snapped(tick);
  const there = gesture!.notes.findIndex((n) => n.pitch === pitch && n.at >= start && n.at < start + host.snap);
  if (gesture!.id === "clear") {
    if (there >= 0) gesture!.notes.splice(there, 1);
  } else if (there < 0) {
    gesture!.notes.push({ id: newId("n"), at: start, len: Math.min(host.snap, length() - start), pitch, vel: 0.8 });
    host.hear(pitch);
  }
}

canvas.addEventListener("pointermove", (event) => {
  if (!gesture || gesture.kind === "vel") return;
  const at = point(event, canvas);
  gesture.to = at;
  const tick = Math.max(0, Math.min(length() - 1, tickAt(at[0])));
  if (gesture.kind === "erase") {
    const found = hit(gesture.notes, at);
    gesture.notes = gesture.notes.filter((n) => n !== found);
  } else if (gesture.kind === "step") paintStep(at);
  else if (gesture.kind === "new" || gesture.kind === "size") {
    const note = gesture.notes.find((n) => n.id === gesture!.id)!;
    note.len = Math.max(Math.min(host.snap, length() - note.at), Math.min(length() - note.at, Math.ceil((tick - note.at) / host.snap) * host.snap));
  } else if (gesture.kind === "move") {
    const moved = gesture.before.filter((n) => selected.has(n.id));
    let by = Math.round((tickAt(at[0]) - tickAt(gesture.from[0])) / host.snap) * host.snap;
    let up = (pitchAt(at[1]) ?? 0) - (pitchAt(gesture.from[1]) ?? 0);
    if (pitchAt(at[1]) === null) up = 0;
    // The group keeps its shape at the edges.
    by = Math.max(-Math.min(...moved.map((n) => n.at)), Math.min(by, length() - 1 - Math.max(...moved.map((n) => n.at))));
    up = Math.max(-Math.min(...moved.map((n) => n.pitch)), Math.min(up, 127 - Math.max(...moved.map((n) => n.pitch))));
    gesture.notes = gesture.before.map((n) => (selected.has(n.id) ? { ...n, at: n.at + by, pitch: n.pitch + up } : { ...n }));
  } else if (gesture.kind === "box") {
    const [x0, x1] = [gesture.from[0], at[0]].sort((a, b) => a - b);
    const [y0, y1] = [gesture.from[1], at[1]].sort((a, b) => a - b);
    selected.clear();
    for (const n of gesture.notes) {
      if (xOf(n.at) < x1 && xOf(n.at + n.len) > x0 && yOf(n.pitch) < y1 && yOf(n.pitch) + rowHeight() > y0) selected.add(n.id);
    }
  }
  draw();
});

/** Saves what a gesture did, matching notes by id so that newer changes from others stay. */
function finish() {
  if (!gesture) return;
  const { before, notes, kind } = gesture;
  gesture = null;
  if (kind === "box") return draw();
  const old = new Map(before.map((n) => [n.id, JSON.stringify(n)]));
  const changed = new Map(notes.filter((n) => old.get(n.id) !== JSON.stringify(n)).map((n) => [n.id, n]));
  const kept = new Set(notes.map((n) => n.id));
  const removed = before.filter((n) => !kept.has(n.id));
  if (changed.size || removed.length) {
    host.commit((current) => {
      const out = current.filter((n) => kept.has(n.id) || !old.has(n.id)).map((n) => changed.get(n.id) ?? n);
      const have = new Set(out.map((n) => n.id));
      return [...out, ...[...changed.values()].filter((n) => !have.has(n.id))];
    });
  }
  draw();
}
canvas.addEventListener("pointerup", finish);
canvas.addEventListener("pointercancel", () => ((gesture = null), draw()));

velocity.addEventListener("pointerdown", (event) => {
  if (!loopOf() || host.readOnly() || event.button !== 0) return;
  velocity.setPointerCapture(event.pointerId);
  begin("vel", point(event, velocity));
  velocityAt(event);
  draw();
});
velocity.addEventListener("pointermove", (event) => gesture?.kind === "vel" && (velocityAt(event), draw()));
velocity.addEventListener("pointerup", finish);
velocity.addEventListener("pointercancel", () => ((gesture = null), draw()));

canvas.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  const found = loopOf() && hit(loopOf()!.notes, point(event, canvas));
  if (!found || host.readOnly()) return;
  if (!selected.has(found.id)) (selected.clear(), selected.add(found.id));
  menu(event.clientX, event.clientY, `${selected.size} note${selected.size > 1 ? "s" : ""}`, [
    { label: "Duplicate after", run: duplicate },
    { label: "Delete", danger: true, run: removeSelected },
  ]);
});

canvas.addEventListener("wheel", (event) => {
  event.preventDefault();
  if (!loopOf()) return;
  if (event.ctrlKey || event.metaKey) zoom(event.deltaY < 0 ? 1.1 : 1 / 1.1);
  else {
    rollView.scroll += event.shiftKey ? event.deltaY : event.deltaX;
    if (!event.shiftKey && !fixedRows()) {
      const visible = Math.floor(canvas.clientHeight / ROW);
      rollView.top = Math.max(visible - 1, Math.min(127, rollView.top - Math.round(event.deltaY / ROW)));
    }
    draw();
  }
}, { passive: false });

export function zoom(by: number) {
  rollView.zoom = Math.max(1, Math.min(16, rollView.zoom * by));
  draw();
}

export function removeSelected() {
  if (!selected.size || host.readOnly()) return;
  const gone = new Set(selected);
  selected.clear();
  host.commit((notes) => notes.filter((n) => !gone.has(n.id)));
}

export function duplicate() {
  const loop = loopOf();
  if (!loop || !selected.size || host.readOnly()) return;
  const picked = loop.notes.filter((n) => selected.has(n.id));
  const start = Math.min(...picked.map((n) => n.at));
  const span = Math.ceil((Math.max(...picked.map((n) => n.at + n.len)) - start) / host.snap) * host.snap;
  const copies = copyNotes(picked, span, length());
  selected.clear();
  for (const note of copies) selected.add(note.id);
  host.commit((notes) => [...notes, ...copies]);
}

export function selectAll() {
  for (const note of loopOf()?.notes ?? []) selected.add(note.id);
  draw();
}

export function nudge(beats: number, semitones: number) {
  if (!selected.size || host.readOnly()) return;
  const by = beats * host.snap;
  const end = length();
  host.commit((notes) => {
    const moving = notes.filter((n) => selected.has(n.id));
    if (moving.some((n) => n.at + by < 0 || n.at + by >= end || n.pitch + semitones < 0 || n.pitch + semitones > 127)) return notes;
    return notes.map((n) => (selected.has(n.id) ? { ...n, at: n.at + by, pitch: n.pitch + semitones } : n));
  });
}

export function attach(next: RollHost) {
  host = next;
}

new ResizeObserver(() => host && draw()).observe(canvas);
