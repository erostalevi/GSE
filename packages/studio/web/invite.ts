/** Inviting guests, reviewing their script changes and showing who is here. */
import { api, h, section, toast } from "./core.ts";
import type { App } from "./app.ts";

export interface Peer {
  name: string;
  host?: boolean;
  screen?: string;
  level?: string;
  file?: string;
  x?: number;
  y?: number;
}

interface Status {
  invites: { id: string; name: string; user: string; code: boolean; readOnly: boolean; expires: number; online: boolean }[];
  held: { invite: string; path: string; by: string; content: string; current: string; version: string }[];
  peers: Peer[];
}

export let status: Status = { invites: [], held: [], peers: [] };

let dialog: HTMLDialogElement | null = null;
let lastCode = "";

export async function refreshCollab(app: App) {
  try {
    status = await api<Status>("GET", "collab");
  } catch {
    return;
  }
  app.render();
  if (dialog) draw(app);
}

const act = (app: App, route: string, body: unknown) =>
  api("POST", route, body).then(() => refreshCollab(app)).catch((error: Error) => toast(error.message, true));

function draw(app: App) {
  const name = h("input", { placeholder: "Friend's name", "aria-label": "Guest name" });
  const access = h("select", { "aria-label": "They may" }, [["art", "Edit levels and art"], ["code", "Also change code (you approve it)"], ["view", "Only look"]]
    .map(([value, label]) => h("option", { value }, label)));
  const hours = h("select", { "aria-label": "Lasts" }, [1, 8, 24, 72].map((n) => h("option", { value: n, selected: n === 8 }, `${n} hours`)));
  const invite = async () => {
    try {
      lastCode = (await api<{ code: string }>("POST", "invite", { name: name.value, code: access.value === "code", readOnly: access.value === "view", hours: Number(hours.value) })).code;
      await refreshCollab(app);
    } catch (error) {
      toast((error as Error).message, true);
    }
  };
  dialog!.replaceChildren(h("div", { class: "invite" },
    h("h3", {}, "Invite to this project"),
    h("p", { class: "dim" }, "Guests on your network open Studio, choose Join session and paste the code. Send it privately: whoever has it gets the access you pick. Everything they change is recorded under this name."),
    h("div", { class: "row" }, name, access, hours, h("button", { class: "primary", onClick: () => void invite() }, "Create invite")),
    lastCode && h("div", { class: "row" }, h("input", { readonly: true, value: lastCode, "aria-label": "Invite code", style: "flex:1" }),
      h("button", { class: "outline", onClick: () => void navigator.clipboard.writeText(lastCode).then(() => toast("Copied")) }, "Copy")),
    section("Invited", null, status.invites.length === 0 && h("div", { class: "dim" }, "Nobody yet"), status.invites.map((i) =>
      h("div", { class: "row" }, h("span", { class: `dot${i.online ? " on" : ""}` }), h("span", {}, i.name),
        h("small", { class: "dim" }, `${i.readOnly ? "can look" : i.code ? "art and code" : "levels and art"} · until ${new Date(i.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`),
        h("span", { class: "grow" }), h("button", { class: "outline", onClick: () => ((lastCode = ""), void act(app, "revoke", { id: i.id })) }, "Revoke")))),
    status.held.length > 0 && section("Waiting for you", null, status.held.map((change) => h("details", { class: "card" },
      h("summary", {}, `${change.by} changed ${change.path}`),
      h("div", { class: "diff" },
        h("div", {}, h("h2", {}, "Now"), h("pre", {}, change.current || "(new file)")),
        h("div", {}, h("h2", {}, `${change.by}'s version`), h("pre", {}, change.content))),
      h("div", { class: "row" },
        h("button", { class: "primary", onClick: () => void act(app, "review", { invite: change.invite, path: change.path, version: change.version, accept: true }) }, "Accept"),
        h("button", { class: "outline", onClick: () => void act(app, "review", { invite: change.invite, path: change.path, version: change.version, accept: false }) }, "Reject"))))),
    h("div", { class: "row" }, h("span", { class: "grow" }), h("button", { class: "outline", onClick: () => dialog!.close() }, "Close"))));
}

export function openInvite(app: App) {
  dialog = h("dialog", { class: "wide", onClose: () => (dialog!.remove(), (dialog = null)) });
  document.body.append(dialog);
  draw(app);
  dialog.showModal();
}

let sent = "";
let cursor: { x: number; y: number } | null = null;
export const setCursor = (x: number, y: number) => (cursor = { x: Math.round(x), y: Math.round(y) });

/** Tells the others what we are looking at, while anyone is there to see. */
export function startPresence(app: App) {
  setInterval(() => {
    if (!status.peers.length && !status.invites.some((i) => i.online) && !app.project.overview?.guest) return;
    const value = { screen: app.tab, level: app.level, ...(app.script && app.tab === "Code" && { file: app.script }), ...(app.tab === "Level" && cursor) };
    const next = JSON.stringify(value);
    if (next === sent) return;
    sent = next;
    void api("POST", "presence", value).catch(() => (sent = ""));
  }, 500);
}
