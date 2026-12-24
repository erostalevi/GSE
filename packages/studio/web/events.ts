/** What an object receives and sends, and the shared functions linked to each event. */
import type { PlacedObject } from "@gse/runtime/formats";
import { editLevel, openScript, typeOf, type App } from "./app.ts";
import { askName, choose, field, h, menu, plus, section, toast } from "./core.ts";

const open = new Set<string>();

/** Functions in code/shared that can be linked, as "file.function". */
function handlers(app: App) {
  return Object.entries(app.project.overview.scripts)
    .filter(([path]) => path.startsWith("code/shared/"))
    .flatMap(([path, meta]) => meta.functions.map((info) => ({ name: `${path.slice("code/shared/".length, -4)}.${info.name}`, path, info })));
}

async function newHandler(app: App, event: string, link: (handler: string) => void) {
  const name = await askName("Name of the new function", event);
  if (!name) return;
  if (!/^[A-Za-z_]\w*$/.test(name)) return toast("Use letters, numbers and _", true);
  const path = "code/shared/handlers.gse";
  const source = app.project.text(path) ?? "// Functions that can be linked to events in Studio.\n";
  if (new RegExp(`function ${name}\\b`).test(source)) return toast("That function exists already", true);
  await app.project.write(path, `${source}\nexport function ${name}() {}\n`);
  link(`handlers.${name}`);
}

export function eventsPanel(app: App, object: PlacedObject): Node[] {
  const all = app.project.overview.events;
  const events = all[`${app.level}/${object.id}`] ?? all[object.type];
  if (!events) return [h("div", { class: "dim" }, "The object has problems; fix them to see its events.")];
  const type = typeOf(app, object.type);
  const change = (edit: (o: PlacedObject) => void) => void editLevel(app, (l) => edit(l.objects.find((o) => o.id === object.id)!));
  const known = handlers(app);
  const ids = app.project.data<{ objects: PlacedObject[] }>(`levels/${app.level}.level.json`)!.objects.map((o) => o.id);

  const add = (event: string, x: number, y: number) => {
    const link = (handler: string) => change((o) => {
      o.events = { ...type?.events, ...o.events };
      o.events[event] = [...(o.events[event] ?? []), { handler }];
    });
    menu(x, y, `Handler for ${event}`, [
      ...known.map((k) => ({ label: k.name, run: () => link(k.name) })),
      { label: "New handler…", run: () => void newHandler(app, event, link) },
    ]);
  };
  const addButton = (event: string) =>
    h("button", { class: "outline", onClick: (e: MouseEvent) => add(event, e.clientX, e.clientY) }, "+ Handler");

  const links = (event: string) => (object.events?.[event] ?? type?.events?.[event] ?? []).map((link, index) => {
    const found = known.find((k) => k.name === link.handler);
    const update = (edit: (list: NonNullable<PlacedObject["events"]>[string]) => void) => change((o) => {
      o.events = structuredClone({ ...type?.events, ...o.events });
      edit(o.events[event] ?? []);
    });
    const setParam = (name: string, value: unknown) => update((list) => (list[index].params = { ...list[index].params, [name]: value }));
    return h("div", { class: "card" },
      h("div", { class: "row" },
        h("span", { class: `mono${found ? "" : " error-text"}` }, `${link.handler}()`),
        h("button", { class: "icon", "aria-label": "Remove handler", onClick: () => update((list) => list.splice(index, 1)) }, "×")),
      found?.info.params.map((param) => {
        const value = link.params?.[param.name] ?? param.default;
        if ("ref" in param) return choose(param.name, String(value ?? ""), ["", ...ids], (v) => setParam(param.name, v));
        return field(param.name, value ?? "", (v) => setParam(param.name, v));
      }),
      found && h("button", { class: "dim", onClick: () => openScript(app, found.path, found.info.line) }, "Go to code"));
  });

  /** The object's own function for an event, if it has one. */
  const own = (event: string) => [object.code, type?.code].filter(Boolean).flatMap((code) => {
    const path = `code/${code}.gse`;
    const info = app.project.overview.scripts[path]?.functions.find((f) => f.name === event || f.on.includes(event));
    return info ? [h("button", { class: "item mono", onClick: () => openScript(app, path, info.line) }, h("span", {}, `${info.name}()`), h("small", {}, path.split("/").at(-1)!))] : [];
  });

  const row = (event: string, label: string, handled: boolean) => {
    const expanded = open.has(event) || handled;
    return h("div", {},
      h("button", { class: "item mono", onClick: (e: MouseEvent) => (handled ? add(event, e.clientX, e.clientY) : ((open.has(event) ? open.delete(event) : open.add(event)), app.render())) },
        h("span", {}, h("span", { class: `dot${handled ? " on" : ""}` }), label)),
      expanded && h("div", { class: "card" }, own(event), links(event), addButton(event)));
  };

  const handled = events.listens.filter((e) => e.handled);
  const rest = events.listens.filter((e) => !e.handled);
  return [
    h("div", { class: "row" }, h("h3", {}, object.id), h("span", { class: "grow" }),
      h("button", { class: "outline", onClick: () => ((app.panel = "properties"), app.render()) }, "Close")),
    section(`receives · ${handled.length} handled`, null, handled.map((e) => row(e.name, e.label, true))),
    section(`unhandled · ${rest.length}`, plus("Custom event", async () => {
      const name = await askName("Name of the custom event");
      if (name) void newHandler(app, name, (handler) => change((o) => (o.events = { ...o.events, [name]: [{ handler }] })));
    }),
      h("div", { class: "two" }, rest.filter((e) => !open.has(e.name)).map((e) => row(e.name, e.label, false))),
      rest.filter((e) => open.has(e.name)).map((e) => row(e.name, e.label, false))),
    section("sends", null,
      events.emits.length === 0 && h("div", { class: "dim" }, "Nothing yet. In a script: const opened = signal()"),
      events.emits.map((e) => h("div", { class: "card" },
        h("div", { class: "mono" }, e.name), e.label !== e.name && h("div", { class: "dim" }, e.label),
        links(e.name), addButton(e.name)))),
  ];
}
