/** The script editor: a file tree, open files as tabs, side by side panes, tunables and handlers. */
import { indentWithTab } from "@codemirror/commands";
import { javascript, javascriptLanguage } from "@codemirror/lang-javascript";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { setDiagnostics } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { scriptCompletion } from "./complete.ts";
import type { App, View } from "./app.ts";
import { api, ask, h, menu, section, toast } from "./core.ts";
import { renameScript } from "./model.ts";

const EVENTS = ["onLoad", "onStart", "onTick", "onDestroy", "onTouch", "onLeft", "onUse", "onHit", "onLand", "onBump",
  "onJump", "onAttack", "onStrike", "onKnockout", "onWin", "onAnimationEnd", "onOutOfBounds"];

const theme = [
  EditorView.theme({
    "&": { backgroundColor: "#14141c", color: "#ececf4" },
    ".cm-content": { caretColor: "#ffb03a" },
    ".cm-gutters": { backgroundColor: "#14141c", color: "#6d6d85", border: "0" },
    ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "#1f1f2c" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "#34506a" },
    ".cm-tooltip, .cm-panels": { backgroundColor: "#1b1b26", color: "#ececf4", border: "1px solid #3a3a4e" },
  }, { dark: true }),
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.keyword, color: "#c9a2ff" },
    { tag: [tags.string, tags.special(tags.string)], color: "#a6e3a1" },
    { tag: [tags.number, tags.bool], color: "#ffb03a" },
    { tag: tags.comment, color: "#6d6d85" },
    { tag: [tags.function(tags.variableName), tags.function(tags.definition(tags.variableName))], color: "#5fd0c5" },
    { tag: tags.meta, color: "#ffc76e" },
    { tag: tags.typeName, color: "#9db0ff" },
  ])),
];

interface Pane {
  path: string;
  editor: EditorView;
  node: HTMLElement;
  bar: HTMLElement;
  conflict: HTMLElement;
}

const MAX_PANES = 3;
let app: App;
/** Open files, in tab order. */
let open: string[] = [];
let panes: Pane[] = [];
let focused = 0;
/** What each open file looked like on disk when it was last in step, and its editor history. */
const base = new Map<string, string>();
const states = new Map<string, EditorState>();
const unsaved = new Map<string, ReturnType<typeof setTimeout>>();
const closedFolders = new Set<string>();
let filter = "";

const tabbar = h("div", { class: "tabbar", role: "tablist" });
const paneRow = h("div", { class: "panes" });
const root = h("div", { class: "code" }, tabbar, paneRow);

const tree = h("div", { class: "tree" });
const search = h("input", { type: "search", placeholder: "Name or text  (⌘P)", "aria-label": "Find a script", onInput: () => ((filter = search.value.toLowerCase()), drawTree()) });
const browser = h("section", {}, h("div", { class: "head" }, h("h2", {}, "Scripts"), h("button", { class: "icon", title: "New script", "aria-label": "New script", onClick: () => void create("objects") }, "+")), search, tree);

addEventListener("keydown", (event) => {
  if (app?.tab !== "Code" || !(event.metaKey || event.ctrlKey)) return;
  if (event.key === "p") (event.preventDefault(), search.focus(), search.select());
  if (event.key === "\\") (event.preventDefault(), split());
});

const scripts = () => app.project.overview.files.filter((f) => f.endsWith(".gse")).sort();
const short = (path: string) => path.split("/").at(-1)!;

// ---- editors ----

/** Saves the file a pane shows, unless someone else changed it meanwhile. */
function save(path: string) {
  const pane = panes.find((p) => p.path === path);
  const state = pane?.editor.state ?? states.get(path);
  clearTimeout(unsaved.get(path));
  unsaved.delete(path);
  if (!state) return;
  const disk = app.project.text(path);
  if (disk === undefined || (disk !== base.get(path) && disk !== state.doc.toString())) return app.render();
  const sent = state.doc.toString();
  const started = base.get(path)!;
  base.set(path, sent);
  // Refused: remember what we started from, so the choice between the two is offered.
  void app.project.write(path, sent).then((ok) => ok || base.set(path, started));
}

function newState(path: string, doc: string) {
  return EditorState.create({
    doc,
    extensions: [
      basicSetup, javascript({ typescript: true }), theme,
      javascriptLanguage.data.of({ autocomplete: scriptCompletion(EVENTS) }),
      keymap.of([indentWithTab, { key: "Mod-s", run: () => (save(path), true) }]),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || !update.transactions.some((t) => ["input", "delete", "undo", "redo", "move"].some((e) => t.isUserEvent(e)))) return;
        clearTimeout(unsaved.get(path));
        unsaved.set(path, setTimeout(() => save(path), 600));
      }),
    ],
  });
}

function makePane(path: string): Pane {
  const bar = h("div", { class: "bar mono" });
  const conflict = h("div", { class: "conflict", hidden: true });
  const host = h("div", { class: "editor" });
  const node = h("div", { class: "pane" }, bar, conflict, host);
  const disk = app.project.text(path) ?? "";
  if (!base.has(path)) base.set(path, disk);
  const editor = new EditorView({ parent: host, state: states.get(path) ?? newState(path, disk) });
  const pane: Pane = { path, editor, node, bar, conflict };
  node.addEventListener("focusin", () => {
    const index = panes.indexOf(pane);
    if (index < 0 || index === focused) return;
    focused = index;
    app.script = pane.path;
    app.render();
  });
  return pane;
}

function show(pane: Pane, path: string) {
  if (pane.path === path) return;
  states.set(pane.path, pane.editor.state);
  pane.path = path;
  const disk = app.project.text(path) ?? "";
  if (!base.has(path)) base.set(path, disk);
  pane.editor.setState(states.get(path) ?? newState(path, disk));
}

/** Brings a pane up to date with the file and marks its problems. */
function refresh(pane: Pane) {
  const { editor, path } = pane;
  const disk = app.project.text(path) ?? "";
  const mine = editor.state.doc.toString();
  const clean = mine === base.get(path);
  if (disk === mine) base.set(path, disk);
  else if (clean) {
    base.set(path, disk);
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: disk } });
  }
  const clash = disk !== base.get(path);
  pane.conflict.hidden = !clash;
  if (clash) {
    pane.conflict.replaceChildren("This file was changed somewhere else.",
      h("button", { class: "outline", onClick: () => (base.set(path, disk), editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: disk } }), app.render()) }, "Use theirs"),
      h("button", { class: "outline", onClick: () => (base.set(path, disk), save(path), app.render()) }, "Keep mine"));
  }
  const doc = editor.state.doc;
  editor.dispatch(setDiagnostics(editor.state, app.project.overview.problems
    .filter((p) => p.file === path && p.line <= doc.lines)
    .map((p) => {
      const line = doc.line(p.line);
      return { from: Math.min(line.to, line.from + p.column - 1), to: line.to, severity: p.severity, message: p.message };
    })));
}

function split(path = panes[focused]?.path) {
  if (!path || panes.length >= MAX_PANES) return;
  if (!open.includes(path)) open.push(path);
  // Show a different open file when there is one.
  const other = open.find((p) => !panes.some((pane) => pane.path === p));
  panes.push(makePane(path === panes[focused]?.path ? (other ?? path) : path));
  focused = panes.length - 1;
  app.script = panes[focused].path;
  app.render();
}

function closePane(index: number) {
  const [pane] = panes.splice(index, 1);
  states.set(pane.path, pane.editor.state);
  pane.editor.destroy();
  pane.node.remove();
  focused = Math.min(focused, panes.length - 1);
  app.script = panes[focused]?.path ?? null;
  app.render();
}

function closeTab(path: string) {
  if (unsaved.has(path)) save(path);
  open = open.filter((p) => p !== path);
  for (let i = panes.length - 1; i >= 0; i--) {
    if (panes[i].path !== path) continue;
    const next = open.find((p) => !panes.some((pane) => pane.path === p));
    if (next) show(panes[i], next);
    else closePane(i);
  }
  states.delete(path);
  base.delete(path);
  app.script = panes[focused]?.path ?? null;
  app.render();
}

function pick(path: string, side = false) {
  if (!open.includes(path)) open.push(path);
  if (side && panes.length) return split(path);
  app.script = path;
  app.render();
}

// ---- files ----

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

async function askPath(title: string, initial: string) {
  const name = await ask(title, initial, "OK");
  if (name === null) return null;
  const clean = name.replace(/\.gse$/, "");
  if (!NAME.test(clean)) return toast("Use letters, numbers, - and _, with / for folders", true), null;
  const path = `code/${clean}.gse`;
  if (app.project.text(path) !== undefined) return toast("That file exists already", true), null;
  return path;
}

async function create(folder: string) {
  const path = await askPath("New script (folder/name)", `${folder}/`);
  if (!path) return;
  const stub = path.startsWith("code/levels/") ? "function onStart() {}\n" : path.startsWith("code/shared/") ? "export function example() {}\n" : "function onLoad() {}\n";
  await app.project.create(path, stub);
  pick(path);
}

const referenceFiles = () => app.project.overview.files.filter((f) => /^(levels|objects|fighters)\/.*\.json$/.test(f));

async function rename(path: string) {
  const to = await askPath("Move or rename to", path.slice("code/".length, -4));
  if (!to) return;
  if (unsaved.has(path)) save(path);
  await app.project.saving();
  await app.project.create(to, app.project.text(path)!);
  for (const file of referenceFiles()) {
    const data = JSON.parse(app.project.text(file)!) as unknown;
    if (renameScript(data, path.slice(5, -4), to.slice(5, -4))) await app.project.edit(file, (value) => void renameScript(value, path.slice(5, -4), to.slice(5, -4)));
  }
  const at = open.indexOf(path);
  if (at >= 0) open[at] = to;
  for (const pane of panes) if (pane.path === path) show(pane, to);
  states.delete(path);
  base.delete(path);
  if (app.script === path) app.script = to;
  await app.project.write(path, null);
  app.render();
}

async function remove(path: string) {
  const name = path.slice(5, -4);
  const users = referenceFiles().filter((file) => renameScript(JSON.parse(app.project.text(file)!), name, `${name}-gone`));
  const answer = await ask(users.length ? `${users.join(", ")} still use${users.length > 1 ? "" : "s"} it. Type delete to remove it anyway.` : `Type delete to remove ${path}`, "", "Delete");
  if (answer !== "delete") return;
  closeTab(path);
  await app.project.write(path, null);
}

function fileMenu(event: MouseEvent, path: string) {
  event.preventDefault();
  menu(event.clientX, event.clientY, short(path), [
    { label: "Open", run: () => pick(path) },
    { label: "Open to the side", run: () => pick(path, true) },
    { label: "Open in new window", run: () => app.popOut("Code", path) },
    { label: "Rename or move", run: () => void rename(path) },
    { label: "Delete", danger: true, run: () => void remove(path) },
  ]);
}

function drawTree() {
  const files = scripts();
  const problems = app.project.overview.problems;
  const matches = (path: string) => !filter || path.toLowerCase().includes(filter) || (app.project.text(path) ?? "").toLowerCase().includes(filter);
  const folders = new Set<string>(["code/objects", "code/levels", "code/shared"]);
  for (const file of files) {
    const parts = file.split("/");
    for (let n = 2; n < parts.length; n++) folders.add(parts.slice(0, n).join("/"));
  }
  const level = (parent: string, depth: number): Node[] => {
    const indent = (n: number) => `padding-left:${10 + n * 14}px`;
    const inside = (all: string[]) => all.filter((p) => p.slice(0, p.lastIndexOf("/")) === parent).sort();
    const nodes: Node[] = [];
    for (const folder of inside([...folders])) {
      if (filter && !files.some((f) => f.startsWith(`${folder}/`) && matches(f))) continue;
      const closed = closedFolders.has(folder) && !filter;
      nodes.push(h("button", { class: "item", style: indent(depth), "aria-expanded": String(!closed),
        onClick: () => (closed ? closedFolders.delete(folder) : closedFolders.add(folder), drawTree()),
        onContextmenu: (e: MouseEvent) => (e.preventDefault(), menu(e.clientX, e.clientY, folder, [{ label: "New script here", run: () => void create(folder.slice(5)) }])),
      }, `${closed ? "▸" : "▾"} ${short(folder)}`));
      if (!closed) nodes.push(...level(folder, depth + 1));
    }
    for (const file of inside(files).filter(matches)) {
      const errors = problems.filter((p) => p.file === file && p.severity === "error").length;
      nodes.push(h("button", { class: "item", style: indent(depth), title: file, "aria-pressed": String(file === app.script),
        onClick: (e: MouseEvent) => (e.metaKey || e.ctrlKey ? app.popOut("Code", file) : pick(file, e.altKey)),
        onContextmenu: (e: MouseEvent) => fileMenu(e, file),
      }, h("span", { class: errors ? "error-text" : "" }, short(file)), errors > 0 && h("small", { class: "error-text" }, String(errors))));
      const line = filter && !file.toLowerCase().includes(filter) && (app.project.text(file) ?? "").split("\n").find((l) => l.toLowerCase().includes(filter));
      if (line) nodes.push(h("div", { class: "match" }, line.trim()));
    }
    return nodes;
  };
  tree.replaceChildren(...level("code", 0));
}

// ---- screen ----

/** Sliders for @tunable values; `changed` also tells a running game. */
export function tunables(target: App, paths: string[], changed?: (path: string, name: string, value: unknown) => void, live?: Map<string, unknown>) {
  app = target;
  return paths.flatMap((path) => (app.project.overview.scripts[path]?.tunables ?? []).map((tunable) => {
    const key = `${path}:${tunable.name}`;
    let value = live?.get(key) ?? tunable.value;
    const label = h("span", { class: "mono" }, String(value));
    const set = (next: unknown) => {
      value = next;
      label.textContent = String(next);
      live?.set(key, next);
      changed?.(path, tunable.name, next);
    };
    const write = async (next: unknown) => {
      try {
        if (unsaved.has(path)) save(path);
        await app.project.saving();
        await api("POST", "tune", { path, name: tunable.name, value: next });
        live?.delete(key);
        await app.project.load();
      } catch (error) {
        toast((error as Error).message, true);
      }
    };
    let control: HTMLElement;
    if (tunable.kind === "boolean") {
      const box = h("input", { type: "checkbox", checked: !!value, "aria-label": tunable.label, onChange: () => set(box.checked) });
      control = box;
    } else if (tunable.kind === "choice") {
      const select = h("select", { "aria-label": tunable.label, onChange: () => set(select.value) }, (tunable.choices ?? [value]).map((c) => h("option", { value: c, selected: c === value }, String(c))));
      control = select;
    } else {
      const numeric = tunable.kind === "number";
      const range = numeric && tunable.min !== undefined && tunable.max !== undefined;
      const input = h("input", {
        type: range ? "range" : numeric ? "number" : "text", min: tunable.min, max: tunable.max, step: "any", value,
        "aria-label": tunable.label, onInput: () => set(numeric ? Number(input.value) : input.value),
      });
      control = input;
    }
    return h("div", { class: "card" },
      h("div", { class: "row" }, h("span", {}, tunable.label), label),
      control,
      h("div", { class: "dim mono" }, `${tunable.name} · ${short(path)}`),
      h("div", { class: "row" },
        h("button", { class: "outline", onClick: () => void write(value) }, "Write to source"),
        tunable.fallback !== undefined && h("button", { class: "outline", onClick: () => (set(tunable.fallback), void write(tunable.fallback)) }, "Reset")));
  }));
}

export function codeView(target: App): View {
  app = target;
  const files = scripts();
  for (const path of open.filter((p) => !files.includes(p))) closeTab(path);
  if (!app.script || !files.includes(app.script)) app.script = panes[focused]?.path ?? files[0] ?? null;
  const path = app.script;
  drawTree();
  if (!path) return { left: [browser], main: h("div", { class: "center" }, h("h1", {}, "No scripts yet"), h("div", { class: "dim" }, "Add one here, or from an object in the level.")) };
  if (!open.includes(path)) open.push(path);
  if (!panes.length) panes = [makePane(path)];
  focused = Math.min(focused, panes.length - 1);
  show(panes[focused], path);
  // Only add what is missing: moving an editor would take the caret away from it.
  for (const [n, pane] of panes.entries()) if (paneRow.children[n] !== pane.node) paneRow.insertBefore(pane.node, paneRow.children[n] ?? null);

  tabbar.replaceChildren(
    ...open.map((file) => h("div", { class: `tab${file === path ? " on" : ""}`, onContextmenu: (e: MouseEvent) => fileMenu(e, file) },
      h("button", { role: "tab", "aria-selected": String(file === path), title: file, onClick: () => pick(file) }, short(file)),
      h("button", { "aria-label": `Close ${short(file)}`, onClick: () => closeTab(file) }, "×"))),
    h("span", { class: "grow" }),
    h("button", { class: "outline", disabled: panes.length >= MAX_PANES, title: "Show another file side by side (⌘\\)", onClick: () => split() }, "Split"));
  for (const [n, pane] of panes.entries()) {
    pane.node.className = `pane${n === focused ? " on" : ""}`;
    pane.bar.replaceChildren(h("span", {}, pane.path), panes.length > 1 ? h("button", { "aria-label": "Close this pane", onClick: () => closePane(n) }, "×") : h("span"));
    refresh(pane);
  }
  if (app.line && app.line <= panes[focused].editor.state.doc.lines) {
    const line = app.line;
    app.line = null;
    requestAnimationFrame(() => {
      const editor = panes[focused]?.editor;
      if (!editor) return;
      editor.dispatch({ selection: { anchor: editor.state.doc.line(line).from }, scrollIntoView: true });
      editor.focus();
    });
  }
  const problems = app.project.overview.problems.filter((p) => p.file === path);
  return {
    left: [browser],
    main: root,
    right: [
      section("@tunable", null, tunables(app, [path])),
      section("handlers", null, (app.project.overview.scripts[path]?.functions ?? []).map((f) =>
        h("button", { class: "item mono", onClick: () => ((app.line = f.line), app.render()) }, h("span", {}, f.every ? `@every(${f.every}) ${f.name}` : f.name), h("small", {}, `:${f.line}`)))),
      section("diagnostics", null,
        h("div", { class: "dim" }, `${problems.filter((p) => p.severity === "error").length} errors · ${problems.filter((p) => p.severity === "warning").length} warnings`),
        problems.map((p) => h("button", { class: "card error-text", onClick: () => ((app.line = p.line), app.render()) }, `${p.line}: ${p.message}`))),
    ],
    status: ["saves as you type", "⌘P find · ⌘\\ split · ⌘-click opens a window"],
  };
}
