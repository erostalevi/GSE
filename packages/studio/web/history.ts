/** Who changed what, going back to an earlier version, and what guests pushed with Git. */
import { api, h, section, toast } from "./core.ts";
import type { App } from "./app.ts";

interface Versions {
  before: string | null;
  after: string | null;
}

interface History {
  dir: string;
  log: { id: string; by: string; at: number; message: string; files: string[] }[];
  pushed: { user: string; head: string; messages: string[]; problem?: string; changes: { path: string; base: string | null; theirs: string | null }[] }[];
}

const columns = (left: [string, string | null], right: [string, string | null]) =>
  h("div", { class: "diff" }, [left, right].map(([title, content]) =>
    h("div", {}, h("h2", {}, title), h("pre", {}, content ?? "(not text, or not there)"))));

const shell = (title: string, ...children: Parameters<typeof h>[2][]) => {
  const dialog = h("dialog", { class: "wide", onClose: () => dialog.remove() });
  const draw = (...content: Parameters<typeof h>[2][]) =>
    dialog.replaceChildren(h("div", { class: "invite" }, h("h3", {}, title), ...content,
      h("div", { class: "row" }, h("span", { class: "grow" }), h("button", { class: "outline", onClick: () => dialog.close() }, "Close"))) as Node);
  draw(...children);
  document.body.append(dialog);
  dialog.showModal();
  return draw;
};

export async function openHistory(app: App) {
  const draw = shell("History", h("p", { class: "dim" }, "Loading…"));
  const load = async () => {
    let data: History;
    try {
      data = await api<History>("GET", "history");
    } catch (error) {
      return draw(h("p", {}, (error as Error).message));
    }
    const act = (route: string, body: unknown) =>
      api("POST", route, body).then(async () => (await app.project.load(), await load())).catch((error: Error) => toast(error.message, true));

    const version = (entry: History["log"][number]) => {
      const detail = h("div", {});
      const show = async (path: string) => {
        const { before, after } = await api<Versions>("GET", `version?id=${entry.id}&path=${encodeURIComponent(path)}`);
        detail.replaceChildren(columns(["Before", before], ["After", after]),
          h("div", { class: "row" }, h("button", { class: "outline", onClick: () => void act("restore", { id: entry.id, path }) }, `Put ${path} back to this version`)));
      };
      return h("details", { class: "card" },
        h("summary", {}, `${entry.by} · ${entry.message} · ${new Date(entry.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`),
        h("div", { class: "row" }, entry.files.map((path) => h("button", { class: "outline", onClick: () => void show(path) }, path))),
        detail);
    };

    draw(
      data.pushed.length > 0 && section("Pushed, waiting for you", null, data.pushed.map((push) => h("details", { class: "card", open: true },
        h("summary", {}, `${push.user}: ${push.messages.join(" · ")}`),
        push.problem && h("p", {}, `Cannot be accepted: ${push.problem}`),
        push.changes.map((c) => h("div", {}, h("div", { class: "mono" }, c.path), columns(["Where they started", c.base], ["Their version", c.theirs]))),
        h("div", { class: "row" },
          h("button", { class: "primary", disabled: !!push.problem, onClick: () => void act("incoming", { user: push.user, head: push.head, accept: true }) }, "Accept"),
          h("button", { class: "outline", onClick: () => void act("incoming", { user: push.user, head: push.head, accept: false }) }, "Reject"))))),
      section("Versions", null, data.log.map(version)),
      h("p", { class: "dim" }, "The Git repository is on this computer: ", h("span", { class: "mono" }, data.dir)));
  };
  await load();
}

/** For a guest: how to use ordinary Git against the host. */
export async function openGit(user: string) {
  const { git } = await api<{ git: { url: string; password: string } }>("GET", "collab");
  const line = (label: string, value: string) => h("div", {}, h("h2", {}, label),
    h("div", { class: "row" }, h("input", { readonly: true, value, "aria-label": label, style: "flex:1" }),
      h("button", { class: "outline", onClick: () => void navigator.clipboard.writeText(value).then(() => toast("Copied")) }, "Copy")));
  shell("Use Git",
    h("p", { class: "dim" }, "What you save in Studio is already recorded under your name. To work with Git instead, clone the project and push to your own branch; the host reviews it. Works while this window is open."),
    line("Clone", `git clone ${git.url}`),
    line("Password", git.password),
    line("Send your commits", `git push origin HEAD:guest/${user}`));
}
