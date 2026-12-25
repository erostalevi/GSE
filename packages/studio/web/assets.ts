/** The sounds and effects board. */
import { type Effects } from "@gse/runtime/formats";
import { type App, type View } from "./app.ts";
import { composeKey, composeView, exportButton, stopPreview } from "./compose.ts";
import { api, askName, choose, field, fileUrl, h, item, plus, section, toast } from "./core.ts";

const soundFiles = (app: App) => app.project.overview.files.filter((f) => /\.(ogg|mp3|wav)$/i.test(f));
const effects = (app: App): [string, Effects] => {
  const name = app.project.list("fx", ".fx.json")[0] ?? "main";
  const path = `fx/${name}.fx.json`;
  return [path, app.project.data<Effects>(path) ?? { format: 1, sounds: {}, effects: {} }];
};

let chosen: { kind: "sounds" | "effects"; name: string } | null = null;

function playSound(path: string, volume = 1) {
  const audio = new Audio(fileUrl(path));
  audio.volume = volume;
  void audio.play().catch(() => toast("This sound cannot be played here", true));
}

let mode: "Files" | "Music" = "Files";

export function soundsView(app: App): View {
  const tabs = h("div", { class: "tabs modes" }, (["Files", "Music"] as const).map((name) => h("button", { "aria-pressed": String(mode === name), onClick: () => {
    mode = name;
    if (name === "Files") stopPreview();
    app.render();
  } }, name)));
  if (mode === "Files") return { ...filesView(app), header: [tabs] };
  const view = composeView(app);
  return { ...view, header: [tabs, exportButton(app)] };
}

export const soundsKey = (event: KeyboardEvent) => mode === "Music" && composeKey(event);
export { stopPreview };

function filesView(app: App): View {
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
