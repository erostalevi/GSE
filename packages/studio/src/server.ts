/**
 * Studio's local service. It listens on this machine only. A random token, handed to the
 * page in the URL fragment (never sent in a request line or logged), is exchanged for a
 * cookie; changes must also come from Studio's own page.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { connect, createShare, type Presence, type Saver } from "./collab.ts";
import { HOST, MAX_GIT, openHistory, type Author, type Branch, type History } from "./history.ts";
import { mergeFile } from "./merge.ts";
import { kindOf, limitOf, MAX_ART_BYTES, MAX_BYTES, MAX_WAV_BYTES, openProject, StudioError, type Project } from "./project.ts";

export interface Game {
  url: string;
  stop(): void;
}

export interface StudioOptions {
  /** Opens another Studio window at this address; absent in a browser, which opens its own. */
  openWindow?: (url: string, title: string) => void;
  root: string;
  /** Folder with the built editor page. */
  ui: string;
  /** Starts the project's game, which runs its code; only called once the user trusts it. */
  play(root: string): Promise<Game>;
  trusted(root: string): Promise<boolean>;
  trust(root: string): Promise<void>;
  /** Code files changed since the project was trusted, to show before asking again. */
  changes?(root: string): Promise<string[] | null>;
  /** Runs a change Studio makes, so the user's own edits stay trusted. */
  edit?(root: string, path: string, change: () => Promise<void>): Promise<void>;
  /** Where to keep the Git history; without it none is kept. */
  history?: string;
  port?: number;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".gse": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".xml": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2",
};

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function body(request: IncomingMessage, limit = MAX_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new StudioError("that is too large", 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function json(request: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse((await body(request)).toString("utf8")) as unknown;
    if (typeof value === "object" && value !== null) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof StudioError) throw error;
  }
  throw new StudioError("expected JSON");
}

const text = (v: unknown) => {
  if (typeof v === "string" && v.length <= 200) return v;
  throw new StudioError("expected text");
};

type Api = (request: IncomingMessage, response: ServerResponse, url: URL) => unknown;

const send = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
};

/** The page and the protected API, on this machine only. */
async function serveLocal(ui: string, api: Api, port = 0, git?: Api) {
  const token = randomBytes(32).toString("hex");
  let origin = "";
  let cookie = "";

  async function handle(request: IncomingMessage, response: ServerResponse) {
    // Refuse other host names, so a web page cannot reach us through DNS tricks.
    if (request.headers.host !== origin.slice("http://".length)) throw new StudioError("forbidden", 403);
    const url = new URL(request.url ?? "/", origin);
    // Git has its own password and sends no cookie.
    if (git && url.pathname.startsWith("/git/")) return git(request, response, url);
    const changes = request.method !== "GET" && request.method !== "HEAD";
    if (changes && request.headers.origin !== origin) throw new StudioError("forbidden", 403);
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");

    if (url.pathname === "/api/session" && request.method === "POST") {
      if (!same(String(request.headers["x-gse-token"] ?? ""), token)) throw new StudioError("forbidden", 403);
      response.setHeader("Set-Cookie", `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/`);
      return send(response, 200, {});
    }
    if (url.pathname.startsWith("/api/")) {
      const given = new RegExp(`(?:^|; )${cookie}=([0-9a-f]+)`).exec(request.headers.cookie ?? "")?.[1] ?? "";
      if (!same(given, token)) throw new StudioError("forbidden", 403);
      return api(request, response, url);
    }

    // The page itself holds nothing secret.
    const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    if (!/^(assets\/)?[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)) throw new StudioError("not found", 404);
    const data = await readFile(join(ui, name)).catch(() => null);
    if (!data) throw new StudioError("not found", 404);
    response.writeHead(200, {
      "Content-Type": TYPES[extname(name)] ?? "application/octet-stream",
      "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src http://127.0.0.1:*; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    response.end(data);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: Error) => {
      const known = error instanceof StudioError;
      if (!known) console.error(`studio: ${error.message}`);
      if (response.headersSent) return response.end();
      send(response, known ? error.status : 500, { error: known ? error.message : "something went wrong" });
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  cookie = `gse_studio_${(server.address() as { port: number }).port}`;

  return {
    url: `${origin}/#token=${token}`,
    origin,
    token,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export interface LauncherOptions {
  ui: string;
  home: string;
  templates: { id: string; label: string; about: string }[];
  recent(): Promise<{ path: string; name: string }[]>;
  /** Makes a project and returns its folder. */
  create(name: string, template: string): Promise<string>;
  /** Returns the folder if it holds a project. */
  check(path: string): Promise<string>;
}

/** The start window's service. `chosen` resolves with the folder to edit. */
export async function startLauncher(options: LauncherOptions) {
  let choose: (choice: { folder: string } | { invite: string }) => void;
  const chosen = new Promise<{ folder: string } | { invite: string }>((resolve) => (choose = resolve));
  const server = await serveLocal(options.ui, async (request, response, url) => {
    const route = `${request.method} ${url.pathname.slice("/api/".length)}`;
    if (route === "GET mode") return send(response, 200, { launcher: true });
    if (route === "GET start") {
      return send(response, 200, { home: options.home, templates: options.templates, recent: await options.recent() });
    }
    if (route === "POST join") {
      const invite = String((await json(request)).invite ?? "");
      // Fails here, with a reason, if the host cannot be reached.
      await connect(invite);
      send(response, 200, {});
      return setTimeout(() => choose({ invite }), 100);
    }
    if (route !== "POST open" && route !== "POST create") throw new StudioError("no such request", 404);
    const input = await json(request);
    let folder: string;
    try {
      folder = route === "POST open" ? await options.check(text(input.path)) : await options.create(text(input.name), text(input.template));
    } catch (error) {
      throw new StudioError((error as Error).message);
    }
    send(response, 200, {});
    // Let the answer leave before the window is replaced.
    setTimeout(() => choose({ folder }), 100);
  });
  return { ...server, chosen };
}

const hashOf = (content: string) => createHash("sha256").update(content).digest("hex");

/** Saves that merge with whatever changed since the writer last read the file. */
export function createSaver(project: Project, saved: (path: string) => void = () => {}, history: History | null = null): Saver {
  let settle: NodeJS.Timeout | undefined;
  // History must never be the reason a save fails.
  const report = (error: Error) => console.error(`studio: history: ${error.message}`);
  const recorded = async <T>(author: Author, task: () => Promise<T>): Promise<T> => {
    await history?.before(author).catch(report);
    const result = await task();
    if (history) {
      history.after(author);
      // Typing saves often; commit once it pauses.
      clearTimeout(settle);
      settle = setTimeout(() => void exclusive(() => history.flush()).catch(report), 4000);
      settle.unref();
    }
    return result;
  };
  // Recent contents by hash: the starting point of a merge.
  const seen = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  const remember = (content: string) => {
    const hash = hashOf(content);
    seen.delete(hash);
    seen.set(hash, content);
    for (const old of seen.keys()) {
      if (seen.size <= 400) break;
      seen.delete(old);
    }
    return hash;
  };

  async function save(path: string, content: Buffer, base?: string) {
    let next: Buffer | string = content;
    if (kindOf(path) !== "asset") {
      const mine = content.toString("utf8");
      remember(mine);
      const theirs = base === undefined ? null : await project.read(path).then((d) => d.toString("utf8"), () => null);
      if (theirs !== null && hashOf(theirs) !== base) {
        const from = seen.get(base!);
        const merged = from === undefined ? null : mergeFile(path, from, mine, theirs);
        if (merged === null) throw new StudioError(`${path} was changed at the same place by someone else`, 409);
        next = merged;
      }
    }
    await project.write(path, next);
    if (kindOf(path) !== "asset") remember((await project.read(path)).toString("utf8"));
    saved(path);
  }

  // One change at a time, so two cannot start from the same file and lose each other's.
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const done = queue.then(task);
    queue = done.catch(() => {});
    return done;
  };

  return {
    exclusive,
    write: (path, content, base, author = HOST) => exclusive(() => recorded(author, () => save(path, content, base))),
    change: (author, task) => exclusive(() => recorded(author, task)),
    remember,
    recall: (hash) => seen.get(hash),
  };
}

/**
 * Puts what a guest pushed into the project: each file is merged with what changed here
 * meanwhile, all are checked before any is written, and the result is committed as theirs.
 */
export async function acceptPush(project: Project, history: History, user: string, head: string): Promise<void> {
  await history.flush();
  const branch = (await history.branches()).find((b: Branch) => b.user === user);
  if (!branch) throw new StudioError("that push is gone", 404);
  if (branch.head !== head) throw new StudioError("they pushed again; read the new version first", 409);
  if (branch.problem) throw new StudioError(`this push cannot be accepted: ${branch.problem}`, 409);
  const writes: { path: string; next: Buffer | null; current: Buffer | null }[] = [];
  for (const { path, base, theirs } of branch.changes) {
    const kind = kindOf(path);
    const current = await project.read(path).catch((error: StudioError) => {
      if (error.status === 404) return null;
      throw error;
    });
    const equal = (a: Buffer | null, b: Buffer | null) => (a && b ? a.equals(b) : a === b);
    if (equal(current, theirs)) continue;
    let next = theirs;
    if (!equal(current, base)) {
      const merged = kind !== "asset" && current && base && theirs ? mergeFile(path, base.toString("utf8"), theirs.toString("utf8"), current.toString("utf8")) : null;
      if (merged === null) throw new StudioError(`${path} was changed at the same place here; ask them to pull and push again`, 409);
      next = Buffer.from(merged);
    }
    if (next) project.check(path, next);
    writes.push({ path, next, current });
  }
  const put = (path: string, content: Buffer | null) => (content ? project.write(path, content) : project.remove(path));
  try {
    for (const { path, next } of writes) await put(path, next);
  } catch (error) {
    // All of it or none.
    for (const { path, current } of writes) await put(path, current).catch(() => {});
    throw error;
  }
  await history.merged(branch);
}

/** Pages listening for changes. */
function channel() {
  const listeners = new Set<ServerResponse>();
  return {
    add(request: IncomingMessage, response: ServerResponse) {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      response.write(": ready\n\n");
      listeners.add(response);
      request.on("close", () => listeners.delete(response));
    },
    send(data: unknown, event?: string) {
      for (const listener of listeners) listener.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`);
    },
    get size() { return listeners.size; },
    end() {
      for (const listener of listeners) listener.end();
    },
  };
}

/** Another window on the same service; only our screens and project scripts can be asked for. */
async function window(request: IncomingMessage, origin: string, token: string, open: StudioOptions["openWindow"]) {
  const input = await json(request);
  const view = text(input.view);
  if (!SCREENS.includes(view)) throw new StudioError("no such screen");
  const query = new URLSearchParams({ view });
  if (input.file !== undefined) {
    const file = text(input.file);
    if (kindOf(file) !== "code") throw new StudioError("not a script");
    query.set("file", file);
  }
  const address = `/?${query}`;
  open?.(`${origin}${address}#token=${token}`, `${view} — GSE Studio`);
  return { opened: !!open, address };
}

const SCREENS = ["Level", "Sprites", "Characters", "Sounds", "Code", "Play"];

export async function startStudio(options: StudioOptions) {
  const { edit } = options;
  const project = await openProject(options.root, edit && ((path, change) => edit(project.root, path, change)));
  await project.prune().catch((error: Error) => console.error(`studio: old cels were not deleted: ${error.message}`));
  const history = options.history
    ? await openHistory(project.root, options.history, project.files).catch((error: Error) => (console.error(`studio: no history: ${error.message}`), null))
    : null;
  let game: Promise<Game> | null = null;

  const pages = channel();
  const saver: Saver = createSaver(project, (path) => share.note(path), history);
  const share = createShare(project, saver, () => pages.send({}, "collab"), history);
  const versions = () => {
    if (!history) throw new StudioError("there is no history; is Git installed?", 409);
    return history;
  };
  const readable = (content: Buffer | null) => content && content.toString("utf8");

  async function api(request: IncomingMessage, response: ServerResponse, url: URL) {
    const route = `${request.method} ${url.pathname.slice("/api/".length)}`;
    const path = url.searchParams.get("path") ?? "";
    switch (route) {
      case "GET mode":
        return send(response, 200, { launcher: false });
      case "GET project":
        return send(response, 200, { name: project.root.split(/[/\\]/).at(-1), trusted: await options.trusted(project.root), ...(await project.overview()) });
      case "GET file": {
        const data = await project.read(path);
        if (kindOf(path) !== "asset") saver.remember(data.toString("utf8"));
        response.writeHead(200, {
          "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          "Cache-Control": "no-store",
          // Project files are data; never let one run as a page.
          "Content-Security-Policy": "sandbox; default-src 'none'",
        });
        return response.end(data);
      }
      case "PUT export":
        {
        const song = url.searchParams.get("song");
        const file = url.searchParams.get("file") ?? "";
        const data = await body(request, file.endsWith(".wav") ? MAX_WAV_BYTES : MAX_ART_BYTES);
        return send(response, 200, { path: await project.exportFile(song === null ? "sheet" : "song", song ?? url.searchParams.get("sheet") ?? "", file, data) });
      }
      case "PUT file":
        const base = request.headers["x-gse-base"];
        await saver.write(path, await body(request, limitOf(path)), base === undefined ? undefined : text(base));
        return send(response, 200, {});
      case "DELETE file":
        kindOf(path);
        await saver.change(HOST, () => project.remove(path));
        return send(response, 200, {});
      case "POST object-code": {
        const input = await json(request);
        const target = input.level === undefined ? { type: text(input.type) } : { level: text(input.level), id: text(input.id) };
        return send(response, 200, { path: await saver.change(HOST, () => project.addObjectCode(target)) });
      }
      case "POST tune": {
        const input = await json(request);
        await saver.change(HOST, () => project.tune(text(input.path), text(input.name), input.value));
        return send(response, 200, {});
      }
      case "POST trust":
        await options.trust(project.root);
        return send(response, 200, {});
      case "POST window":
        return send(response, 200, await window(request, server.origin, server.token, options.openWindow));
      case "GET collab":
        return send(response, 200, await share.status());
      case "POST invite": {
        const input = await json(request);
        return send(response, 200, { code: await share.invite(text(input.name), input.code === true, Number(input.hours), input.readOnly === true) });
      }
      case "POST revoke":
        share.revoke(text((await json(request)).id));
        return send(response, 200, {});
      case "POST review": {
        const input = await json(request);
        await share.review(text(input.invite), text(input.path), input.accept === true, text(input.version));
        return send(response, 200, {});
      }
      case "GET history": {
        const h = versions();
        return send(response, 200, await saver.exclusive(async () => {
          await h.flush();
          const pushed = (await h.branches()).map((b) => ({
            user: b.user, head: b.head, messages: b.messages, problem: b.problem,
            changes: b.changes.map((c) => ({ path: c.path, base: kindOf(c.path) === "asset" ? null : readable(c.base), theirs: kindOf(c.path) === "asset" ? null : readable(c.theirs) })),
          }));
          return { dir: h.dir, log: await h.log(), pushed };
        }));
      }
      case "GET version": {
        const { before, after } = await versions().versions(url.searchParams.get("id") ?? "", path);
        const asset = kindOf(path) === "asset";
        return send(response, 200, { before: asset ? null : readable(before), after: asset ? null : readable(after) });
      }
      case "POST restore": {
        const input = await json(request);
        const file = text(input.path);
        kindOf(file);
        const { after } = await versions().versions(text(input.id), file);
        if (!after) throw new StudioError(`${file} did not exist in that version`, 404);
        const h = versions();
        await saver.change(HOST, async () => {
          // What is there now gets its own version first, so going back loses nothing.
          await h.flush();
          await project.write(file, after);
        });
        share.note(file);
        return send(response, 200, {});
      }
      case "POST incoming": {
        const input = await json(request);
        const h = versions();
        const user = text(input.user);
        const head = text(input.head);
        if (input.accept === true) await saver.exclusive(() => acceptPush(project, h, user, head));
        else await saver.exclusive(() => h.drop(user, head));
        pages.send({}, "collab");
        return send(response, 200, {});
      }
      case "POST presence":
        share.presence((await json(request)) as Presence);
        return send(response, 200, {});
      case "POST play": {
        if (!(await options.trusted(project.root))) {
          const changed = (await options.changes?.(project.root)) ?? [];
          const what = changed.length ? `changed since you trusted it: ${changed.slice(0, 12).join(", ")}${changed.length > 12 ? ` and ${changed.length - 12} more` : ""}` : "trust it first";
          throw new StudioError(`playing runs this project's code; ${what}`, 409);
        }
        game ??= options.play(project.root).catch((error: Error) => {
          game = null;
          throw new StudioError(error.message, 500);
        });
        return send(response, 200, { url: (await game).url });
      }
      case "GET events":
        return pages.add(request, response);
      default:
        throw new StudioError("no such request", 404);
    }
  }

  const server: Awaited<ReturnType<typeof serveLocal>> = await serveLocal(options.ui, api, options.port);

  // Tell open pages when files change, including edits made in another editor.
  let pending: NodeJS.Timeout | undefined;
  const changed = new Set<string>();
  let checking: NodeJS.Timeout | undefined;
  // Checked in the save queue, so our own writes are already counted as trusted.
  const stopIfUntrusted = () => void saver.exclusive(async () => {
    if (!game || !(await options.changes?.(project.root))?.length) return;
    const running = game;
    game = null;
    (await running.catch(() => null))?.stop();
    pages.send({}, "untrusted");
  }).catch((error: Error) => console.error(`studio: ${error.message}`));

  const watcher = watch(project.root, { recursive: true }, (_, file) => {
    const path = String(file ?? "").replaceAll("\\", "/");
    if (game && !/(^|\/)(node_modules|\.git)\/|^(dist|release)\//.test(path)) {
      clearTimeout(checking);
      checking = setTimeout(stopIfUntrusted, 150);
    }
    try {
      kindOf(path);
    } catch {
      return;
    }
    changed.add(path);
    clearTimeout(pending);
    pending = setTimeout(() => {
      for (const file of changed) share.note(file);
      // Edits from another editor get their own commit; ours are still waiting for theirs.
      if (history && !history.pending) void saver.exclusive(async () => void (history.pending || (await history.flush()))).catch(() => {});
      pages.send([...changed]);
      changed.clear();
    }, 120);
  });

  return {
    url: server.url,
    origin: server.origin,
    token: server.token,
    async close() {
      watcher.close();
      clearTimeout(pending);
      clearTimeout(checking);
      share.close();
      pages.end();
      if (history) await saver.exclusive(() => history.flush()).catch(() => {});
      (await game?.catch(() => null))?.stop();
      await server.close();
    },
  };
}

export interface GuestOptions {
  ui: string;
  /** The invite code from the host. Never written to disk or logged. */
  invite: string;
  openWindow?: StudioOptions["openWindow"];
}

/** A guest's own Studio service: the same page, with the files on the host's computer. */
export async function startGuest(options: GuestOptions) {
  const host = await connect(options.invite);
  const pages = channel();
  const password = randomBytes(18).toString("hex");

  /** Git on this computer talks here; what it says travels encrypted to the host. */
  const git: Api = async (request, response, url) => {
    const given = Buffer.from((request.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString("utf8");
    // Browsers send an Origin, Git does not: no web page may use this.
    if (request.headers.origin !== undefined) throw new StudioError("forbidden", 403);
    if (!same(given.slice(given.indexOf(":") + 1), password)) {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="GSE Studio"' });
      return response.end();
    }
    const route = /^\/git\/project\.git\/(info\/refs|git-(upload-pack|receive-pack))$/.exec(url.pathname);
    if (!route) throw new StudioError("not found", 404);
    const listing = route[1] === "info/refs";
    const service = listing ? (url.searchParams.get("service") ?? "").replace(/^git-/, "") : route[2];
    let sent = listing ? undefined : await body(request, MAX_GIT);
    if (sent && request.headers["content-encoding"] === "gzip") sent = gunzipSync(sent, { maxOutputLength: MAX_GIT });
    let answer: { body: string };
    try {
      answer = await host.call("git", { service, ...(sent && { body: sent.toString("base64") }) });
    } catch (error) {
      // Git shows nothing of an HTTP error; band 3 of its own protocol is printed.
      if (!(error instanceof StudioError) || listing || service !== "receive-pack") throw error;
      const line = Buffer.from(`\x03${error.message}\n`);
      response.writeHead(200, { "Content-Type": "application/x-git-receive-pack-result" });
      return response.end(Buffer.concat([Buffer.from((line.length + 4).toString(16).padStart(4, "0")), line, Buffer.from("0000")]));
    }
    response.writeHead(200, { "Content-Type": `application/x-git-${service}-${listing ? "advertisement" : "result"}`, "Cache-Control": "no-store" });
    response.end(Buffer.from(answer.body, "base64"));
  };
  let presence: Presence = {};
  let peers: unknown[] = [];

  async function api(request: IncomingMessage, response: ServerResponse, url: URL) {
    const route = `${request.method} ${url.pathname.slice("/api/".length)}`;
    const path = url.searchParams.get("path") ?? "";
    switch (route) {
      case "GET mode":
        return send(response, 200, { launcher: false });
      case "GET project":
        return send(response, 200, await host.call("project"));
      case "GET file": {
        const { data } = await host.call<{ data: string }>("read", { path });
        response.writeHead(200, {
          "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          "Cache-Control": "no-store",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        });
        return response.end(Buffer.from(data, "base64"));
      }
      case "PUT file": {
        const base = request.headers["x-gse-base"];
        return send(response, 200, await host.call("write", {
          path, data: (await body(request, limitOf(path))).toString("base64"), ...(base !== undefined && { base: text(base) }),
        }));
      }
      case "POST object-code":
        return send(response, 200, await host.call("object-code", await json(request)));
      case "POST window":
        return send(response, 200, await window(request, server.origin, server.token, options.openWindow));
      case "GET collab":
        return send(response, 200, { peers, invites: [], held: [], git: { url: `${server.origin.replace("//", "//studio@")}/git/project.git`, password } });
      case "POST presence":
        presence = (await json(request)) as Presence;
        return send(response, 200, {});
      case "GET events":
        return pages.add(request, response);
      default:
        throw new StudioError("only the host can do that", 403);
    }
  }

  const server: Awaited<ReturnType<typeof serveLocal>> = await serveLocal(options.ui, api, 0, git);
  let version = 0;
  let busy = false;
  let first = true;
  const poll = setInterval(async () => {
    if (busy || !pages.size) return;
    busy = true;
    try {
      const next = await host.call<{ version: number; changed: string[]; peers: unknown[] }>("poll", { since: version, presence });
      version = next.version;
      if (next.changed.length && !first) pages.send([...new Set(next.changed)]);
      first = false;
      if (JSON.stringify(next.peers) !== JSON.stringify(peers)) (peers = next.peers), pages.send({}, "collab");
    } catch {
      if (peers.length) (peers = []), pages.send({}, "collab");
    }
    busy = false;
  }, 700);

  return {
    url: server.url,
    origin: server.origin,
    token: server.token,
    async close() {
      clearInterval(poll);
      pages.end();
      await server.close();
    },
  };
}
