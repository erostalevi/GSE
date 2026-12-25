/** The running game in a frame, with pause, step, rewind, tuning and watched values. */
import type { App, View } from "./app.ts";
import { tunables } from "./code.ts";
import { api, h, section, toast } from "./core.ts";

interface State {
  paused: boolean;
  cursor: number;
  length: number;
  watched: { object: string; label: string; value: unknown }[];
  errors: string[];
}

let app: App;
let url: string | null = null;
let trustNeeded = false;
let trustReason = "";
let starting = false;
let frame: HTMLIFrameElement | null = null;
let source = "";
let state: State = { paused: false, cursor: 0, length: 0, watched: [], errors: [] };
let boxes = false;
let greeting: ReturnType<typeof setInterval> | undefined;
const live = new Map<string, unknown>();

const send = (gse: string, extra: Record<string, unknown> = {}) => frame?.contentWindow?.postMessage({ gse, ...extra }, new URL(source).origin);

const pause = h("button", { class: "outline", onClick: () => send("pause", { value: !state.paused }) }, "Pause");
const slider = h("input", { type: "range", min: 0, max: 0, "aria-label": "Rewind: last 10 seconds", onInput: () => send("seek", { value: Number(slider.value) }) });
const time = h("span", { class: "mono" });
const watch = h("div", {});
const errors = h("div", {});

/** Removes every link to a shared handler, so a failing one stops running. Undo brings it back. */
async function turnOff(handler: string) {
  type Linked = { events?: Record<string, { handler: string }[]>; objects?: Linked[] };
  const unlink = (item: Linked) => {
    for (const [event, links] of Object.entries(item.events ?? {})) item.events![event] = links.filter((l) => l.handler !== handler);
  };
  for (const path of app.project.overview.files.filter((f) => /^(levels|objects|fighters)\/.*\.json$/.test(f))) {
    if (!app.project.text(path)?.includes(`"${handler}"`)) continue;
    await app.project.edit<Linked & { moves?: Record<string, { onHit?: { handler: string }[] }> }>(path, (data) => {
      [data, ...(data.objects ?? [])].forEach(unlink);
      for (const move of Object.values(data.moves ?? {})) if (move.onHit) move.onHit = move.onHit.filter((l) => l.handler !== handler);
    });
  }
  toast(`${handler} is turned off. Undo brings it back.`);
}

function errorCard(message: string) {
  const [, shared, name] = /^code\/shared\/(\w+)\.gse (\w+)\(\)/.exec(message) ?? [];
  return h("div", { class: "card error-text" }, message,
    name && h("button", { class: "outline", onClick: () => void turnOff(`${shared}.${name}`) }, "Turn this handler off"));
}

addEventListener("message", (event) => {
  if (!frame || event.source !== frame.contentWindow || (event.data as { gse?: string })?.gse !== "state") return;
  state = event.data as State;
  clearInterval(greeting);
  pause.textContent = state.paused ? "Resume" : "Pause";
  slider.max = String(Math.max(0, state.length - 1));
  if (document.activeElement !== slider) slider.value = String(state.cursor);
  time.textContent = `t−${((state.length - 1 - state.cursor) / 60).toFixed(2)}s`;
  watch.replaceChildren(...state.watched.map((w) => h("div", { class: "row mono" }, h("span", { class: "dim" }, `${w.object}.${w.label}`), h("span", { class: "grow" }), JSON.stringify(w.value))));
  errors.replaceChildren(...state.errors.map(errorCard));
});

async function start() {
  if (starting || url) return;
  starting = true;
  try {
    await app.project.saving();
    url = (await api<{ url: string }>("POST", "play")).url;
    trustNeeded = false;
  } catch (error) {
    if ((error as { status?: number }).status === 409) (trustNeeded = true), (trustReason = (error as Error).message);
    else toast((error as Error).message, true);
  }
  starting = false;
  app.render();
}

/** The service stopped the game; the next Play asks, and says what changed. */
export function forgetGame() {
  stopPlaying();
  url = null;
}

export function stopPlaying() {
  clearInterval(greeting);
  frame?.remove();
  frame = null;
  state = { paused: false, cursor: 0, length: 0, watched: [], errors: [] };
}

export function playView(target: App): View {
  app = target;
  if (!url) {
    if (trustNeeded) {
      return { main: h("div", { class: "center" },
        h("h1", {}, "Run this project's code?"),
        h("p", { class: "dim" }, "Playing installs the project's packages and runs its code with your permissions. Only do this for projects from people you trust."),
        h("p", { class: "mono" }, trustReason),
        h("div", { class: "row" },
          h("button", { class: "outline", onClick: () => app.go("Level") }, "Cancel"),
          h("button", { class: "primary", onClick: async () => { await api("POST", "trust"); trustNeeded = false; await start(); } }, "Trust and play"))) };
    }
    void start();
    return { main: h("div", { class: "center" }, h("h1", {}, "Starting the game…"), h("p", { class: "dim" }, "The first time installs its packages.")) };
  }
  const query = new URLSearchParams({ level: app.level });
  if (app.playAt) query.set("at", app.playAt.join(","));
  if (boxes) query.set("boxes", "1");
  const wanted = `${url}?${query}`;
  if (!frame || source !== wanted) {
    stopPlaying();
    source = wanted;
    frame = h("iframe", { src: wanted, title: "Game", allow: "autoplay; gamepad" });
    frame.addEventListener("load", () => {
      // The first message tells the game where to report to; it listens only once
      // its files are loaded, so greet until it answers.
      clearInterval(greeting);
      greeting = setInterval(() => send("boxes", { value: boxes }), 250);
      frame?.focus();
    });
  }
  const scripts = app.project.overview.files.filter((f) => f.endsWith(".gse"));
  const boxButton = h("button", { class: "outline", "aria-pressed": String(boxes), onClick: () => ((boxes = !boxes), send("boxes", { value: boxes }), (boxButton.textContent = boxes ? "Hide boxes" : "Show boxes")) }, boxes ? "Hide boxes" : "Show boxes");
  // Moving an iframe reloads it, so the view is built once per address.
  const main = h("div", { class: "play-view" }, frame,
    h("div", { class: "controls" }, pause,
      h("button", { class: "outline", onClick: () => send("seek", { value: state.cursor - 1 }) }, "Step −1"),
      h("button", { class: "outline", onClick: () => (state.cursor < state.length - 1 ? send("seek", { value: state.cursor + 1 }) : send("step")) }, "Step +1"),
      slider, time, boxButton,
      h("button", { class: "outline", onClick: () => (send("restart"), frame?.focus()) }, "Restart"),
      h("button", { class: "outline", onClick: () => ((app.playAt = null), app.go("Level")) }, "Stop")));
  return {
    main,
    right: [
      section("@tunable", null, tunables(app, scripts, (path, name, value) => send("tune", { script: path.slice("code/".length, -4), name, value }), live)),
      section("watch", null, watch),
      section("errors", null, errors),
    ],
    status: ["edits reload the game and keep the match"],
  };
}
