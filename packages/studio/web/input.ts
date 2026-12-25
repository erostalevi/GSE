/** The game's actions and what each player presses for them. */
import { DEFAULT_INPUT, MAX_ACTIONS, actionsOf, type InputMap } from "@gse/runtime/formats";
import type { App, View } from "./app.ts";
import { askName, h, plus, section, toast } from "./core.ts";

const PATH = "input/main.input.json";

export function inputView(app: App): View {
  const data = app.project.data<InputMap>(PATH) ?? DEFAULT_INPUT;
  const change = (edit: (input: InputMap) => void) => {
    if (app.project.text(PATH) !== undefined) return void app.project.edit<InputMap>(PATH, edit);
    const fresh = structuredClone(DEFAULT_INPUT);
    edit(fresh);
    void app.project.create(PATH, fresh);
  };
  const actions = actionsOf(data);
  const set = (player: number, action: string, codes: string[]) => change((input) => {
    if (codes.length) input.players[player][action] = codes.slice(0, 8);
    else delete input.players[player][action];
    // An action keeps existing while the first player lists it, even with nothing bound.
    if (player === 0 && !codes.length) input.players[0][action] = [];
  });
  const cell = (player: number, action: string) => {
    const codes = data.players[player][action] ?? [];
    const text = h("input", { class: "mono", value: codes.join(" "), "aria-label": `${action}, player ${player + 1}`,
      onChange: () => set(player, action, text.value.split(/[\s,]+/).filter(Boolean)) });
    const record = h("button", { class: "outline", title: "Press a key to add it", "aria-label": `Add a key to ${action}, player ${player + 1}`, onClick: () => {
      record.textContent = "press…";
      addEventListener("keydown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        record.textContent = "+ key";
        if (event.code !== "Escape" && !codes.includes(event.code)) set(player, action, [...codes, event.code]);
      }, { capture: true, once: true });
    } }, "+ key");
    return h("td", {}, h("div", { class: "row" }, text, record));
  };
  const add = async () => {
    const name = await askName("Name of the new action");
    if (!name) return;
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) return toast("Use letters, numbers and _", true);
    if (actions.length >= MAX_ACTIONS) return toast(`At most ${MAX_ACTIONS} actions`, true);
    change((input) => void (input.players[0][name] ??= []));
  };
  return {
    left: [
      section("Actions", plus("New action", () => void add())),
      section("Players", plus("Add player", () => data.players.length < 8 && change((input) => void input.players.push({}))),
        h("div", { class: "dim" }, String(data.players.length)),
        data.players.length > 1 && h("button", { class: "outline", onClick: () => change((input) => void input.players.pop()) }, "Remove last player")),
    ],
    main: h("div", { class: "page" }, h("table", { class: "keys" },
      h("thead", {}, h("tr", {}, h("th", {}, "action"), data.players.map((_, n) => h("th", {}, `player ${n + 1}`)), h("th", {}))),
      h("tbody", {}, actions.map((action) => h("tr", {},
        h("th", { class: "mono" }, action),
        data.players.map((_, n) => cell(n, action)),
        h("td", {}, h("button", { class: "icon", "aria-label": `Remove ${action}`, onClick: () => change((input) => input.players.forEach((p) => delete p[action])) }, "×")))))),
      h("p", { class: "dim mono" }, 'button("a") · pressed("a") · released("a") · axis("left", "right") · @on("button:a") · pointer.x, pointer.down')),
    status: ["key codes: KeyA Space ArrowLeft · Mouse0 Mouse2 · Pad0 PadLeft"],
  };
}
