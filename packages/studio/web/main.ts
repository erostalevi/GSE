import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/space-grotesk/700.css";
import "./style.css";
import { TABS, type App, type View } from "./app.ts";
import { soundsKey, soundsView, stopPreview } from "./assets.ts";
import { inputView } from "./input.ts";
import { codeView } from "./code.ts";
import { api, createProject, h, menu, signIn, toast } from "./core.ts";
import { openGit, openHistory } from "./history.ts";
import { openInvite, refreshCollab, startPresence, status } from "./invite.ts";
import { levelKey, levelView } from "./level.ts";
import { playView, stopPlaying, forgetGame } from "./play.ts";
import { spriteKey, spritesView } from "./sprites.ts";
import { startView } from "./start.ts";

const header = h("header");
const left = h("aside");
const right = h("aside", { class: "right" });
let main = h("main");
const footer = h("footer");

const VIEWS: Record<App["tab"], (app: App) => View> = {
  Level: levelView, Sprites: spritesView, Input: inputView, Sounds: soundsView, Code: codeView, Play: playView,
};

async function boot() {
  await signIn();
  const { launcher } = await (await fetch("/api/mode")).json() as { launcher: boolean };
  if (launcher) return startView();

  const project = createProject(() => schedule());
  // A second window says which screen it is for.
  const asked = new URLSearchParams(location.search);
  const view = [...TABS, "Play"].find((t) => t === asked.get("view")) as App["tab"] | undefined;
  const app: App = {
    project, tab: view ?? "Level", level: "", selected: null, panel: "properties", script: asked.get("file"), line: null, playAt: null,
    async popOut(screen, file) {
      try {
        await project.saving();
        const { opened, address } = await api<{ opened: boolean; address: string }>("POST", "window", { view: screen, ...(file && { file }) });
        if (!opened) window.open(address, "_blank", "width=1200,height=800");
      } catch (error) {
        toast((error as Error).message, true);
      }
    },
    go(tab) {
      if (tab !== "Play") stopPlaying();
      if (tab !== "Sounds") stopPreview();
      app.tab = tab;
      app.render();
    },
    render: () => schedule(),
  };

  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => ((queued = false), render()));
  }

  let playMain: Node | null = null;
  let shownTab = "";
  function render() {
    if (!project.overview) return;
    document.title = `${app.tab} · ${project.overview.name} · GSE Studio`;
    const view = VIEWS[app.tab](app);
    const { overview } = project;
    const errors = overview.problems.filter((p) => p.severity === "error").length;
    header.replaceChildren(
      h("span", { class: "logo" }, "GSE Studio"), h("strong", {}, overview.name),
      h("nav", {}, TABS.map((tab) => h("button", {
        "aria-pressed": String(app.tab === tab), title: "⌘-click to open in a new window",
        onClick: (e: MouseEvent) => (e.metaKey || e.ctrlKey ? app.popOut(tab) : app.go(tab)),
        onContextmenu: (e: MouseEvent) => (e.preventDefault(), menu(e.clientX, e.clientY, tab, [{ label: "Open in new window", run: () => app.popOut(tab) }])),
      }, tab))),
      h("button", { class: "outline", title: "Open this screen in another window", onClick: () => app.popOut(app.tab) }, "⧉", h("span", { class: "wide" }, " New window")),
      h("span", { class: "grow" }),
      ...(view.header ?? []),
      h("button", { class: "icon", "aria-label": "Undo", title: "Undo", disabled: !project.canUndo, onClick: () => project.undo() }, "↶"),
      h("button", { class: "icon", "aria-label": "Redo", title: "Redo", disabled: !project.canRedo, onClick: () => project.redo() }, "↷"),
      ...status.peers.map((p) => h("span", { class: "avatar", title: `${p.name}${p.screen ? ` · ${p.screen}` : ""}` }, p.name.slice(0, 2))),
      overview.guest ? h("span", { class: "dim" }, `guest · ${overview.guest.readOnly ? "can look" : overview.guest.code ? "art and code" : "levels and art"}`)
        : h("button", { class: "outline", onClick: () => void openHistory(app) }, "History"),
      overview.guest ? h("button", { class: "outline", onClick: () => void openGit(overview.guest!.user) }, "Git")
        : h("button", { class: "outline", onClick: () => openInvite(app) }, "Invite", status.held.length > 0 && h("span", { class: "badge" }, String(status.held.length))),
      h("button", { class: "play", disabled: !!overview.guest, title: overview.guest ? "Only the host can run the game" : "", onClick: () => app.go("Play") }, "▶ Play"),
    );
    // Nodes that stay are left alone: taking them out would drop focus and scroll.
    const same = (parent: Node, nodes: Node[]) => parent.childNodes.length === nodes.length && nodes.every((n, i) => parent.childNodes[i] === n);
    const fields = () => [...document.querySelectorAll<HTMLElement>("aside input, aside select, main .page input, main .page select")];
    const focused = fields().indexOf(document.activeElement as HTMLElement);
    const keepScroll = [left.scrollTop, right.scrollTop, main.scrollTop];
    if (!same(left, view.left ?? [])) left.replaceChildren(...(view.left ?? []));
    if (!same(right, view.right ?? [])) right.replaceChildren(...(view.right ?? []));
    // Re-inserting a frame would restart the game, so the play area is replaced only when it changes.
    const content = view.main;
    const running = app.tab === "Play" && (content as HTMLElement).classList.contains("play-view");
    const kept = main.firstChild === content || (running && !!playMain && playMain.isConnected && playMain.firstChild === content.firstChild);
    if (!kept) {
      const next = h("main", { class: view.stage ? "stage" : "" }, content);
      main.replaceWith(next);
      main = next;
      playMain = running ? content : null;
    }
    [left.scrollTop, right.scrollTop] = keepScroll;
    if (shownTab === app.tab) main.scrollTop = keepScroll[2];
    shownTab = app.tab;
    if (focused >= 0 && document.activeElement === document.body) fields()[focused]?.focus();
    footer.replaceChildren(
      ...(view.status ?? []).map((s) => (typeof s === "string" ? h("span", {}, s) : s)), h("span", { class: "grow" }),
      h("button", { class: errors ? "error" : "", title: overview.problems.map((p) => `${p.file}:${p.line} ${p.message}`).join("\n"), onClick: () => {
        const first = overview.problems[0];
        if (first?.file.endsWith(".gse")) (app.script = first.file), (app.line = first.line), app.go("Code");
        else if (first) toast(`${first.file}: ${first.message}`, true);
      } }, `${errors} errors`),
      h("span", {}, "Saved"),
    );
  }

  document.body.replaceChildren(header, h("div", { class: "body" }, left, main, right), footer);
  addEventListener("keydown", (event) => {
    const typing = event.target instanceof Element && event.target.closest("input, textarea, select, dialog, .cm-editor");
    if (typing) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === "z") return (event.preventDefault(), event.shiftKey ? project.redo() : project.undo());
    if (app.tab === "Level") levelKey(event);
    if (app.tab === "Sprites") spriteKey(event);
    if (app.tab === "Sounds") soundsKey(event);
  });

  // Edits made in another editor show up here.
  let reload: ReturnType<typeof setTimeout> | undefined;
  const events = new EventSource("/api/events");
  events.addEventListener("collab", () => void refreshCollab(app));
  events.addEventListener("untrusted", () => {
    forgetGame();
    toast("Code changed outside Studio, so the game was stopped", true);
    app.render();
  });
  const changed = new Set<string>();
  events.onmessage = (event) => {
    for (const path of JSON.parse(event.data) as string[]) changed.add(path);
    clearTimeout(reload);
    reload = setTimeout(() => void project.saving().then(() => {
      const paths = new Set(changed);
      changed.clear();
      return project.load(paths);
    }), 300);
  };
  // Changes made while the connection was down were never named.
  let dropped = false;
  events.onerror = () => (dropped = true);
  events.onopen = () => void (dropped && ((dropped = false), project.load()));
  await project.load();
  await refreshCollab(app);
  startPresence(app);
  // Invites expire and guests leave without saying so.
  setInterval(() => (status.invites.length || status.peers.length) && void refreshCollab(app), 4000);
}

boot().catch((error: Error) => {
  document.body.replaceChildren(h("div", { class: "center" }, h("h1", {}, "Studio could not start"), h("p", { class: "dim" }, error.message),
    h("p", { class: "dim" }, "Close this window and run gse studio again.")));
});
