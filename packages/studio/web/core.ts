/** Talking to the service, the open project with undo, and small page helpers. */
import { parseArt, rasterise } from "@gse/runtime/pixels";
import { stringify } from "@gse/runtime/formats";

// ---- page helpers ----

type Child = Node | string | number | null | undefined | false | Child[];
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false || value === null) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    else if (name === "value") (node as HTMLInputElement).value = String(value);
    else if (name === "checked") (node as HTMLInputElement).checked = true;
    else node.setAttribute(name, value === true ? "" : String(value));
  }
  const add = (child: Child) => {
    if (Array.isArray(child)) child.forEach(add);
    else if (child !== null && child !== undefined && child !== false) node.append(child instanceof Node ? child : String(child));
  };
  children.forEach(add);
  // A <select> only takes a value once its options exist.
  if (tag === "select" && attrs.value !== undefined) (node as HTMLSelectElement).value = String(attrs.value);
  return node;
}

export const section = (title: string, action: Child, ...children: Child[]) =>
  h("section", {}, h("div", { class: "head" }, h("h2", {}, title), action), ...children);

export const item = (label: Child, selected: boolean, onClick: () => void, note?: Child) =>
  h("button", { class: "item", "aria-pressed": String(selected), onClick }, h("span", {}, label), note !== undefined && h("small", {}, note));

export const plus = (label: string, onClick: () => void) => h("button", { class: "icon", title: label, "aria-label": label, onClick }, "+");

export function field(label: string, value: unknown, onChange: (value: never) => void, extra: Record<string, unknown> = {}) {
  const type = typeof value === "number" ? "number" : typeof value === "boolean" ? "checkbox" : "text";
  const input = h("input", {
    type, step: "any", ...extra, ...(type === "checkbox" ? { checked: value } : { value: value ?? "" }),
    onChange: () => {
      const next = type === "number" ? Number(input.value) : type === "checkbox" ? input.checked : input.value;
      if (type !== "number" || (input.value !== "" && Number.isFinite(next))) onChange(next as never);
    },
  });
  return h("label", { class: "field" }, h("span", {}, label), input);
}

export function choose(label: string, value: string, options: readonly string[], onChange: (value: string) => void) {
  const select = h("select", { value, onChange: () => onChange(select.value) }, options.map((o) => h("option", { value: o }, o || "none")));
  return h("label", { class: "field" }, h("span", {}, label), select);
}

export function toast(message: string, error = false) {
  const node = h("div", { class: `toast${error ? " error" : ""}`, role: "status" }, message);
  document.body.append(node);
  setTimeout(() => node.remove(), 4000);
}

export interface Choice {
  label: string;
  note?: string;
  key?: string;
  danger?: boolean;
  run: () => void;
}

export function menu(x: number, y: number, title: string | null, choices: Choice[]) {
  document.querySelector(".menu")?.remove();
  const close = () => {
    node.remove();
    removeEventListener("pointerdown", outside, true);
    removeEventListener("keydown", escape, true);
  };
  const node = h("div", { class: "menu", role: "menu" },
    title && h("div", { class: "title" }, title),
    choices.map((c) => h("button", { role: "menuitem", class: c.danger ? "danger" : "", onClick: () => (close(), c.run()) },
      h("span", {}, c.label), h("small", {}, c.note ?? c.key ?? ""))));
  const outside = (event: Event) => !node.contains(event.target as Node) && close();
  const escape = (event: KeyboardEvent) => event.key === "Escape" && close();
  document.body.append(node);
  node.style.left = `${Math.min(x, innerWidth - node.offsetWidth - 8)}px`;
  node.style.top = `${Math.min(y, innerHeight - node.offsetHeight - 8)}px`;
  setTimeout(() => (addEventListener("pointerdown", outside, true), addEventListener("keydown", escape, true)));
}

/** A small question in the page; resolves null when cancelled. */
export function ask(title: string, initial = "", ok = "OK"): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h("input", { value: initial });
    const dialog = h("dialog", { onClose: () => (dialog.remove(), resolve(dialog.returnValue === "ok" ? input.value.trim() : null)) },
      h("form", { method: "dialog" }, h("h3", {}, title), input,
        h("div", { class: "row" }, h("button", { value: "ok", class: "primary" }, ok), h("button", { value: "cancel", formnovalidate: true }, "Cancel"))));
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

export const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export async function askName(title: string, initial = "") {
  const name = await ask(title, initial, "Create");
  if (name === null) return null;
  if (NAME.test(name)) return name;
  toast("Use letters, numbers, - and _", true);
  return null;
}

// ---- service ----

export async function api<T = unknown>(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const raw = body instanceof Blob || typeof body === "string";
  const response = await fetch(`/api/${route}`, { method, ...(headers && { headers }), ...(body !== undefined && { body: raw ? body : JSON.stringify(body) }) });
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as { error?: string };
    throw Object.assign(new Error(problem.error ?? `request failed (${response.status})`), { status: response.status });
  }
  return (response.headers.get("Content-Type")?.includes("json") ? response.json() : response.text()) as Promise<T>;
}

/** Trades the token in the address for a cookie, then forgets it. */
export async function signIn(): Promise<void> {
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  if (!token) return;
  await fetch("/api/session", { method: "POST", headers: { "X-GSE-Token": token } });
  history.replaceState(null, "", location.pathname);
}

export const fileUrl = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;

// ---- the open project ----

export interface Overview {
  /** Set when the files live on someone else's computer. */
  guest?: { name: string; code: boolean; readOnly: boolean; user: string };
  name: string;
  trusted: boolean;
  files: string[];
  scripts: Record<string, import("@gse/compile").ScriptMeta>;
  problems: import("@gse/compile").Problem[];
  events: Record<string, ReturnType<typeof import("../src/project.ts").eventsOf>>;
}

interface Change {
  path: string;
  before: string | null;
  after: string | null;
}

/** The project on screen, for pictures that are drawn from its files. */
let opened: { text(path: string): string | undefined } | undefined;

export function createProject(onChange: () => void) {
  let overview: Overview;
  const text = new Map<string, string>();
  const parsed = new Map<string, unknown>();
  const undone: Change[] = [];
  const done: Change[] = [];
  let writing: Promise<unknown> = Promise.resolve();

  const hash = async (value: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map((b) => b.toString(16).padStart(2, "0")).join("");

  /** Reads the project: every file, or only the ones named and any not read yet. */
  async function load(changed?: ReadonlySet<string>) {
    overview = await api<Overview>("GET", "project");
    const wanted = overview.files.filter((f) => f.endsWith(".json") || f.endsWith(".gse"));
    const contents = await Promise.all(wanted.filter((f) => !changed || changed.has(f) || !text.has(f)).map(async (path) => {
      const response = await fetch(fileUrl(path));
      // An error must not become the file's text: what was here before stays.
      return [path, response.ok ? await response.text() : text.get(path)] as const;
    }));
    const present = new Set(wanted);
    for (const path of [...text.keys()]) if (!present.has(path)) (text.delete(path), parsed.delete(path));
    for (const [path, value] of contents) {
      if (value === undefined || text.get(path) === value) continue;
      text.set(path, value);
      parsed.delete(path);
    }
    onChange();
  }

  /** Resolves to false when the save was refused. */
  function put(path: string, value: string | null): Promise<boolean> {
    const before = text.get(path);
    if (value === null) text.delete(path);
    else text.set(path, value);
    parsed.delete(path);
    onChange();
    // Saves happen in order, then the files are read again: a save may have been merged.
    const done = writing.then(async () => {
      // Saying what we started from lets the service keep other people's changes.
      const headers = value === null || before === undefined ? undefined : { "x-gse-base": await hash(before) };
      const saved = await api<{ held?: boolean }>(value === null ? "DELETE" : "PUT", `file?path=${encodeURIComponent(path)}`, value ?? undefined, headers);
      if (saved.held) toast("Sent to the host, who has to accept code changes");
      overview = await api<Overview>("GET", "project");
      if (value !== null) {
        const response = await fetch(fileUrl(path));
        const stored = response.ok ? await response.text() : value;
        // Unless something newer was typed or painted while saving.
        if (text.get(path) === value) (text.set(path, stored), parsed.delete(path));
      }
      onChange();
      return true;
    }).catch(async (error: Error) => {
      toast(error.message, true);
      await load();
      return false;
    });
    writing = done;
    return done;
  }

  function write(path: string, value: string | null) {
    const before = text.get(path) ?? null;
    if (before === value) return writing.then(() => true);
    done.push({ path, before, after: value });
    if (done.length > 200) done.shift();
    undone.length = 0;
    return put(path, value);
  }

  /** Undo and redo never overwrite what another window or editor has since written. */
  function step(from: Change[], to: Change[], expected: "before" | "after", target: "before" | "after") {
    const change = from.pop();
    if (!change) return;
    if ((text.get(change.path) ?? null) !== change[expected]) {
      toast(`${change.path} was changed somewhere else, so that step was skipped`, true);
      return onChange();
    }
    to.push(change);
    void put(change.path, change[target]);
  }

  const project = {
    load,
    get overview() { return overview; },
    text: (path: string) => text.get(path),
    /** The parsed copy of a JSON file. Change it only through `edit`. */
    data<T>(path: string): T | undefined {
      if (!parsed.has(path)) {
        const source = text.get(path);
        if (source === undefined) return undefined;
        try {
          parsed.set(path, JSON.parse(source));
        } catch {
          return undefined;
        }
      }
      return parsed.get(path) as T;
    },
    /** Names of the files in a folder, e.g. list("levels", ".level.json"). */
    list: (folder: string, suffix: string) =>
      [...text.keys()].filter((p) => p.startsWith(`${folder}/`) && p.endsWith(suffix)).map((p) => p.slice(folder.length + 1, -suffix.length)).sort(),
    edit<T>(path: string, change: (value: T) => void) {
      const value = structuredClone(this.data<T>(path));
      if (value === undefined) return writing.then(() => true);
      change(value);
      return write(path, stringify(value) + "\n");
    },
    /**
     * A change made from other files, such as a rebuilt atlas. It is not a step of undo, and
     * the versions undo remembers get it too, so the steps before it still work.
     */
    derive<T>(path: string, change: (value: T) => void) {
      const apply = (source: string) => {
        const value = JSON.parse(source) as T;
        change(value);
        return stringify(value) + "\n";
      };
      const now = text.get(path);
      if (now === undefined) return writing.then(() => true);
      for (const step of [...done, ...undone]) {
        if (step.path !== path) continue;
        if (step.before !== null) step.before = apply(step.before);
        if (step.after !== null) step.after = apply(step.after);
      }
      const next = apply(now);
      return next === now ? writing.then(() => true) : put(path, next);
    },
    create: (path: string, value: unknown) => write(path, typeof value === "string" ? value : stringify(value) + "\n"),
    write,
    /** Stores a picture or sound. Only the file list changes, so pending edits are left alone. */
    async upload(path: string, file: Blob) {
      const done = writing.then(async () => {
        await api("PUT", `file?path=${encodeURIComponent(path)}`, file);
        images.delete(path);
        versions.set(path, (versions.get(path) ?? 0) + 1);
        overview = await api<Overview>("GET", "project");
        onChange();
      });
      writing = done.catch(() => {});
      await done;
    },
    undo: () => step(done, undone, "after", "before"),
    redo: () => step(undone, done, "before", "after"),
    get canUndo() { return done.length > 0; },
    get canRedo() { return undone.length > 0; },
    saving: () => writing,
  };
  return (opened = project);
}

export type Project = ReturnType<typeof createProject>;

const drawings = new Map<string, { source: string; canvas: HTMLCanvasElement }>();
/** What a sheet's image path shows: a PNG, or a pixel drawing rasterised again when it changes. */
export function picture(path: string, ready: () => void): HTMLImageElement | HTMLCanvasElement | undefined {
  if (!path.endsWith(".art.json")) {
    const found = image(path, ready);
    return found.complete && found.naturalWidth ? found : undefined;
  }
  const source = opened?.text(path);
  if (source === undefined) return undefined;
  let found = drawings.get(path);
  if (found?.source !== source) {
    try {
      const { width, height, data } = rasterise(parseArt(JSON.parse(source), path));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")!.putImageData(new ImageData(data, width, height), 0, 0);
      drawings.set(path, (found = { source, canvas }));
    } catch {
      return undefined; // Problems says what is wrong with it.
    }
  }
  return found.canvas;
}

const images = new Map<string, HTMLImageElement>();
/** How often a picture was replaced, so it is fetched again. */
const versions = new Map<string, number>();
/** A project image, loading on first use; `ready` is called when it arrives. */
export function image(path: string, ready: () => void): HTMLImageElement {
  let found = images.get(path);
  if (!found) {
    found = new Image();
    found.onload = ready;
    const version = versions.get(path);
    found.src = fileUrl(path) + (version ? `&v=${version}` : "");
    images.set(path, found);
  }
  return found;
}
