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
import { connect, createShare, type Presence, type Saver } from "./collab.ts";
import { mergeFile } from "./merge.ts";
import { kindOf, MAX_BYTES, openProject, StudioError, type Project } from "./project.ts";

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
  port?: number;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".gse": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".xml": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2",
};

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function body(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BYTES) throw new StudioError("that is too large", 413);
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
async function serveLocal(ui: string, api: Api, port = 0) {
  const token = randomBytes(32).toString("hex");
  let origin = "";
  let cookie = "";

  async function handle(request: IncomingMessage, response: ServerResponse) {
    // Refuse other host names, so a web page cannot reach us through DNS tricks.
    if (request.headers.host !== origin.slice("http://".length)) throw new StudioError("forbidden", 403);
    const url = new URL(request.url ?? "/", origin);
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
export function createSaver(project: Project, saved: (path: string) => void = () => {}): Saver {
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
    write: (path, content, base) => exclusive(() => save(path, content, base)),
    remember,
    recall: (hash) => seen.get(hash),
  };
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
  const project = await openProject(options.root);
  let game: Promise<Game> | null = null;

  const pages = channel();
  const saver = createSaver(project, (path) => share.note(path));
  const share = createShare(project, saver, () => pages.send({}, "collab"));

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
      case "PUT file":
        const base = request.headers["x-gse-base"];
        await saver.write(path, await body(request), base === undefined ? undefined : text(base));
        return send(response, 200, {});
      case "DELETE file":
        kindOf(path);
        await project.remove(path);
        return send(response, 200, {});
      case "POST object-code": {
        const input = await json(request);
        const target = input.level === undefined ? { type: text(input.type) } : { level: text(input.level), id: text(input.id) };
        return send(response, 200, { path: await saver.exclusive(() => project.addObjectCode(target)) });
      }
      case "POST tune": {
        const input = await json(request);
        await saver.exclusive(() => project.tune(text(input.path), text(input.name), input.value));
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
        return send(response, 200, { code: await share.invite(text(input.name), input.code === true, Number(input.hours)) });
      }
      case "POST revoke":
        share.revoke(text((await json(request)).id));
        return send(response, 200, {});
      case "POST review": {
        const input = await json(request);
        await share.review(text(input.invite), text(input.path), input.accept === true, text(input.version));
        return send(response, 200, {});
      }
      case "POST presence":
        share.presence((await json(request)) as Presence);
        return send(response, 200, {});
      case "POST play": {
        if (!(await options.trusted(project.root))) {
          throw new StudioError("playing runs this project's code; trust it first", 409);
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
  const watcher = watch(project.root, { recursive: true }, (_, file) => {
    const path = String(file ?? "").replaceAll("\\", "/");
    try {
      kindOf(path);
    } catch {
      return;
    }
    changed.add(path);
    clearTimeout(pending);
    pending = setTimeout(() => {
      for (const file of changed) share.note(file);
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
      share.close();
      pages.end();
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
          path, data: (await body(request)).toString("base64"), ...(base !== undefined && { base: text(base) }),
        }));
      }
      case "POST object-code":
        return send(response, 200, await host.call("object-code", await json(request)));
      case "POST window":
        return send(response, 200, await window(request, server.origin, server.token, options.openWindow));
      case "GET collab":
        return send(response, 200, { peers, invites: [], held: [] });
      case "POST presence":
        presence = (await json(request)) as Presence;
        return send(response, 200, {});
      case "GET events":
        return pages.add(request, response);
      default:
        throw new StudioError("only the host can do that", 403);
    }
  }

  const server: Awaited<ReturnType<typeof serveLocal>> = await serveLocal(options.ui, api);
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
