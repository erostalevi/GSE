/** The small start window: recent projects, a new one, or open a folder. */
import { api, h, item, section, toast } from "./core.ts";

interface Start {
  recent: { path: string; name: string }[];
  templates: { id: string; label: string; about: string }[];
  home: string;
}

export async function startView() {
  const data = await api<Start>("GET", "start");
  let template = data.templates[0].id;
  const about = h("div", { class: "dim" }, data.templates[0].about);
  const name = h("input", { placeholder: "my-game", "aria-label": "Project id" });
  const done = () => document.body.replaceChildren(h("div", { class: "center" }, h("h1", {}, "Opening…")));
  const open = async (path: string) => {
    try {
      await api("POST", "open", { path });
      done();
    } catch (error) {
      toast((error as Error).message, true);
    }
  };
  const create = async () => {
    try {
      await api("POST", "create", { name: name.value.trim(), template });
      done();
    } catch (error) {
      toast((error as Error).message, true);
    }
  };
  const ticket = h("input", { placeholder: "Invite code", "aria-label": "Invite code" });
  const join = async () => {
    try {
      await api("POST", "join", { invite: ticket.value.trim() });
      done();
    } catch (error) {
      toast((error as Error).message, true);
    }
  };
  const choices = data.templates.map((t) => h("button", { class: "outline", "aria-pressed": String(t.id === template), onClick: () => {
    template = t.id;
    about.textContent = t.about;
    for (const [n, button] of choices.entries()) button.setAttribute("aria-pressed", String(data.templates[n].id === template));
  } }, t.label));
  const folder = h("input", { placeholder: "Folder of a GSE project", "aria-label": "Folder to open" });
  document.body.replaceChildren(h("div", { class: "start" },
    h("aside", {}, h("span", { class: "logo" }, "GSE Studio"),
      section("Recent projects", null, data.recent.length === 0 && h("div", { class: "dim" }, "None yet"), data.recent.map((p) => item(p.name, false, () => void open(p.path)))),
      h("section", { class: "bottom" }, folder, h("button", { class: "outline", onClick: () => void open(folder.value.trim()) }, "Open directory"),
        ticket, h("button", { class: "outline", onClick: () => void join() }, "Join session"))),
    h("div", { class: "page" }, h("h1", {}, "New project"), h("div", { class: "row" }, choices), about,
      h("label", { class: "field" }, h("span", {}, "Project id"), name),
      h("div", { class: "dim mono" }, `in ${data.home}`),
      h("button", { class: "primary", onClick: () => void create() }, "Create project"))));
}
