/** Characters (movement and actions) and the sounds and effects board. */
import { MOVES, type Effects, type Fighter, type Move } from "@gse/runtime/formats";
import { knockbackPath } from "./model.ts";
import { sheetOf, typeOf, type App, type View } from "./app.ts";
import { api, askName, choose, field, fileUrl, h, item, plus, section, toast } from "./core.ts";

/** Where the action throws a target of this character at three damage levels. */
function knockbackPreview(move: Move, target: Fighter) {
  const canvas = h("canvas", { width: 520, height: 260, "aria-label": "Knockback at 0, 60 and 120 percent" });
  const paths = ([[0, "#5fd0c5"], [60, "#ffc76e"], [120, "#ff7a70"]] as const).map(([percent, color]) => ({ percent, color, points: knockbackPath(move, target, percent) }));
  const all = paths.flatMap((p) => p.points);
  const [left, right] = [Math.min(-20, ...all.map((p) => p[0])), Math.max(20, ...all.map((p) => p[0]))];
  const [top, bottom] = [Math.min(-20, ...all.map((p) => p[1])), Math.max(20, ...all.map((p) => p[1]))];
  const scale = Math.min(3, 480 / (right - left), 220 / (bottom - top));
  const context = canvas.getContext("2d")!;
  const at = ([x, y]: [number, number]): [number, number] => [20 + (x - left) * scale, 20 + (y - top) * scale];
  context.font = "12px ui-monospace, monospace";
  context.fillStyle = "#a3a3b8";
  context.fillRect(...at([-6, -8]), 12 * scale, 16 * scale);
  paths.forEach(({ percent, color, points }, n) => {
    context.strokeStyle = context.fillStyle = color;
    context.beginPath();
    points.forEach((p, i) => (i ? context.lineTo(...at(p)) : context.moveTo(...at(p))));
    context.stroke();
    const end = points.at(-1)!;
    context.fillText(`${percent}%  ${Math.round(end[0])}, ${Math.round(-end[1])} px`, 8, 252 - (2 - n) * 14);
  });
  return canvas;
}

let character = "";
let action: (typeof MOVES)[number] = "jab";

const soundFiles = (app: App) => app.project.overview.files.filter((f) => /\.(ogg|mp3|wav)$/i.test(f));
const effects = (app: App): [string, Effects] => {
  const name = app.project.list("fx", ".fx.json")[0] ?? "main";
  const path = `fx/${name}.fx.json`;
  return [path, app.project.data<Effects>(path) ?? { format: 1, sounds: {}, effects: {} }];
};

export function charactersView(app: App): View {
  const names = app.project.list("fighters", ".fighter.json");
  if (!names.includes(character)) character = names[0] ?? "";
  const path = `fighters/${character}.fighter.json`;
  const data = app.project.data<Fighter>(path);
  const create = async () => {
    const name = await askName("Name of the new character");
    if (!name) return;
    if (app.project.text(`fighters/${name}.fighter.json`) !== undefined) return toast("That character exists already", true);
    await app.project.create(`fighters/${name}.fighter.json`, {
      format: 1, speed: 130, jump: 320, gravity: 900, fall: 360, weight: 1, airJumps: 1, dash: { speed: 300, ticks: 9 },
      clips: { idle: "idle", run: "run", jump: "jump", fall: "fall", dash: "dash", hurt: "hurt" }, moves: {},
    });
    if (app.project.text(`objects/${name}.object.json`) === undefined) {
      await app.project.create(`objects/${name}.object.json`, {
        format: 1, ...(app.project.list("sheets", ".sheet.json")[0] && { sheet: app.project.list("sheets", ".sheet.json")[0] }), w: 12, h: 17, body: "dynamic", fighter: name, props: {},
      });
    }
    character = name;
    app.render();
  };
  const left = [
    section("Characters", plus("New character", () => void create()), names.map((n) => item(n, n === character, () => ((character = n), app.render())))),
    data ? section("Actions", null, MOVES.map((m) => item(m, m === action, () => ((action = m), app.render()), data.moves[m] ? "set" : "—"))) : h("div", {}),
  ];
  if (!data) return { left, main: h("div", { class: "center" }, h("h1", {}, "No characters yet"), h("button", { class: "primary", onClick: () => void create() }, "New character")) };

  const change = (edit: (f: Fighter) => void) => void app.project.edit<Fighter>(path, edit);
  const type = app.project.list("objects", ".object.json").map((n) => typeOf(app, n)).find((t) => t?.fighter === character);
  const clips = Object.keys(sheetOf(app, type?.sheet)?.clips ?? {});
  const move = data.moves[action];
  const setMove = (edit: (m: Move) => void) => change((f) => edit(f.moves[action]!));
  const sounds = Object.keys(effects(app)[1].sounds);
  const particles = Object.keys(effects(app)[1].effects);
  const handlers = Object.entries(app.project.overview.scripts)
    .filter(([file]) => file.startsWith("code/shared/"))
    .flatMap(([file, meta]) => meta.functions.map((f) => `${file.slice("code/shared/".length, -4)}.${f.name}`));
  const total = move ? move.startup + move.active + move.recovery : 0;

  const movement = section("Movement", null,
    ([["run speed", "speed"], ["jump velocity", "jump"], ["gravity", "gravity"], ["max fall", "fall"], ["air jumps", "airJumps"], ["weight", "weight"]] as const)
      .map(([label, key]) => field(label, data[key], (v) => change((f) => (f[key] = v)))),
    field("dash speed", data.dash.speed, (v) => change((f) => (f.dash.speed = v))),
    field("dash ticks", data.dash.ticks, (v) => change((f) => (f.dash.ticks = v))),
    h("h2", {}, "Animations"),
    Object.entries(data.clips).map(([use, name]) => choose(use, name, clips.includes(name) ? clips : [name, ...clips], (v) => change((f) => (f.clips[use as "idle"] = v)))));

  const timeline = move && section(`Action: ${action}`, null,
    h("div", { class: "timeline" }, ([["startup", "#9db0ff"], ["active", "#ff7a70"], ["recovery", "#a3a3b8"]] as const).map(([key, color]) =>
      h("span", { style: `flex:${move[key]};background:${color}`, title: key }, move[key] ? String(move[key]) : ""))),
    h("div", { class: "dim" }, `${total} ticks = ${Math.round((total / 60) * 1000)} ms at 60 a second`),
    (["startup", "active", "recovery"] as const).map((key) => field(key, move[key], (v) => setMove((m) => (m[key] = v)), { min: key === "active" ? 1 : 0, max: 600, step: 1 })));

  return {
    left,
    main: h("div", { class: "page" }, movement,
      timeline ?? h("button", { class: "outline", onClick: () => change((f) => (f.moves[action] = {
        clip: clips[0] ?? "idle", startup: 4, active: 3, recovery: 9, damage: 4, knockback: { base: 80, growth: 1.6, angle: 40 }, hitstop: 4, box: [4, -15, 14, 12],
      })) }, `Add the ${action} action`),
      move && section("Knockback preview", null, knockbackPreview(move, data), h("div", { class: "dim" }, "Against this character, facing right, until it can act again. Walls and floor are ignored."))),
    right: move ? [
      section("Attack", null,
        choose("clip", move.clip, clips.includes(move.clip) ? clips : [move.clip, ...clips], (v) => setMove((m) => (m.clip = v))),
        choose("sound", move.sound ?? "", ["", ...sounds], (v) => setMove((m) => (v ? (m.sound = v) : delete m.sound))),
        choose("effect", move.effect ?? "", ["", ...particles], (v) => setMove((m) => (v ? (m.effect = v) : delete m.effect))),
        choose("on hit", move.onHit?.[0]?.handler ?? "", ["", ...handlers], (v) => setMove((m) => (v ? (m.onHit = [{ handler: v }]) : delete m.onHit)))),
      section("Combat", null,
        field("damage", move.damage, (v) => setMove((m) => (m.damage = v))),
        field("push", move.knockback.base, (v) => setMove((m) => (m.knockback.base = v))),
        field("push growth", move.knockback.growth, (v) => setMove((m) => (m.knockback.growth = v))),
        field("angle", move.knockback.angle, (v) => setMove((m) => (m.knockback.angle = v))),
        field("hitstop", move.hitstop, (v) => setMove((m) => (m.hitstop = v)), { step: 1 })),
      section("Hit box", null, ["x", "y", "w", "h"].map((label, n) => field(label, move.box[n], (v) => setMove((m) => (m.box[n] = v))))),
      h("button", { class: "outline", onClick: () => change((f) => delete f.moves[action]) }, "Remove action"),
    ] : [],
    status: ["character = movement + actions"],
  };
}

let chosen: { kind: "sounds" | "effects"; name: string } | null = null;

function playSound(path: string, volume = 1) {
  const audio = new Audio(fileUrl(path));
  audio.volume = volume;
  void audio.play().catch(() => toast("This sound cannot be played here", true));
}

export function soundsView(app: App): View {
  const [path, data] = effects(app);
  const change = (edit: (e: Effects) => void) => {
    if (app.project.text(path) === undefined) {
      const fresh: Effects = { format: 1, sounds: {}, effects: {} };
      edit(fresh);
      return void app.project.create(path, fresh);
    }
    void app.project.edit<Effects>(path, edit);
  };
  const picker = h("input", { type: "file", multiple: true, accept: ".wav,.ogg,.mp3", hidden: true, onChange: async () => {
    for (const file of picker.files ?? []) {
      const clean = file.name.replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^[^A-Za-z0-9]+/, "");
      try {
        await api("PUT", `file?path=${encodeURIComponent(`assets/sounds/${clean}`)}`, file);
      } catch (error) {
        toast((error as Error).message, true);
      }
    }
    await app.project.load();
  } });
  const nameOf = (file: string) => Object.entries(data.sounds).find(([, s]) => s.file === file)?.[0];
  const addName = async (file: string) => {
    const name = await askName("Name used to play it", file.split("/").at(-1)!.replace(/\.\w+$/, "").replace(/[^A-Za-z0-9_-]/g, "_"));
    if (name) (chosen = { kind: "sounds", name }), change((e) => (e.sounds[name] = { file, volume: 0.8, vary: 0.05 }));
  };
  const sound = chosen?.kind === "sounds" ? data.sounds[chosen.name] : undefined;
  const effect = chosen?.kind === "effects" ? data.effects[chosen.name] : undefined;
  const pick = (kind: "sounds" | "effects", name: string) => ((chosen = { kind, name }), app.render());
  return {
    left: [
      section("Sounds", plus("Import sounds", () => picker.click()), picker,
        Object.keys(data.sounds).map((n) => item(n, chosen?.name === n && chosen.kind === "sounds", () => pick("sounds", n)))),
      section("Effects", plus("New effect", async () => {
        const name = await askName("Name of the new effect");
        if (name) (chosen = { kind: "effects", name }), change((e) => (e.effects[name] = { count: 12, color: ["#ffffff"], speed: [40, 120], life: [0.2, 0.4], size: [1, 3], gravity: 0 }));
      }), Object.keys(data.effects).map((n) => item(n, chosen?.name === n && chosen.kind === "effects", () => pick("effects", n)))),
    ],
    main: h("div", { class: "page" }, h("h2", {}, "Sound files"),
      h("div", { class: "grid" }, soundFiles(app).map((file) => {
        const name = nameOf(file);
        return h("div", { class: "card" }, h("h3", {}, name ?? "(no name)"), h("div", { class: "dim mono" }, file.split("/").at(-1)!),
          h("div", { class: "row" },
            h("button", { class: "outline", "aria-label": `Play ${name ?? file}`, onClick: () => playSound(file, data.sounds[name ?? ""]?.volume) }, "▶ Play"),
            h("button", { class: "outline", onClick: () => (name ? pick("sounds", name) : void addName(file)) }, name ? "Settings" : "Name it")));
      }))),
    right: sound ? [section(`sound: ${chosen!.name}`, null,
      choose("file", sound.file, soundFiles(app), (v) => change((e) => (e.sounds[chosen!.name].file = v))),
      field("volume (0-1)", sound.volume, (v) => change((e) => (e.sounds[chosen!.name].volume = v)), { min: 0, max: 1 }),
      field("pitch vary", sound.vary, (v) => change((e) => (e.sounds[chosen!.name].vary = v)), { min: 0, max: 1 }),
      h("div", { class: "dim mono" }, `sound("${chosen!.name}")`))] : effect ? [section(`effect: ${chosen!.name}`, null,
      field("count", effect.count, (v) => change((e) => (e.effects[chosen!.name].count = v)), { min: 1, max: 500, step: 1 }),
      field("colors", effect.color.join(" "), (v) => change((e) => (e.effects[chosen!.name].color = String(v).split(/\s+/).filter(Boolean)))),
      (["speed", "life", "size"] as const).flatMap((key) => [0, 1].map((n) => field(`${key} ${n ? "max" : "min"}`, effect[key][n], (v) => change((e) => (e.effects[chosen!.name][key][n] = v))))),
      field("gravity", effect.gravity, (v) => change((e) => (e.effects[chosen!.name].gravity = v))),
      h("div", { class: "dim mono" }, `effect("${chosen!.name}")`))] : [h("div", { class: "dim" }, "Pick a sound or effect.")],
    status: ["reference by name: sound(\"hit\"), effect(\"spark\")"],
  };
}
