/**
 * Studio's local service. It listens on this machine only. A random token, handed to the
 * page in the URL fragment (never sent in a request line or logged), is exchanged for a
 * cookie; changes must also come from Studio's own page.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { kindOf, MAX_BYTES, openProject, StudioError } from "./project.ts";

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
  let choose: (path: string) => void;
  const chosen = new Promise<string>((resolve) => (choose = resolve));
  const server = await serveLocal(options.ui, async (request, response, url) => {
    const route = `${request.method} ${url.pathname.slice("/api/".length)}`;
    if (route === "GET mode") return send(response, 200, { launcher: true });
    if (route === "GET start") {
      return send(response, 200, { home: options.home, templates: options.templates, recent: await options.recent() });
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
    setTimeout(() => choose(folder), 100);
  });
  return { ...server, chosen };
}

const SCREENS = ["Level", "Sprites", "Characters", "Sounds", "Code", "Play"];

export async function startStudio(options: StudioOptions) {
  const project = await openProject(options.root);
  const listeners = new Set<ServerResponse>();
  let game: Promise<Game> | null = null;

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
        response.writeHead(200, {
          "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          "Cache-Control": "no-store",
          // Project files are data; never let one run as a page.
          "Content-Security-Policy": "sandbox; default-src 'none'",
        });
        return response.end(data);
      }
      case "PUT file":
        await project.write(path, await body(request));
        return send(response, 200, {});
      case "DELETE file":
        kindOf(path);
        await project.remove(path);
        return send(response, 200, {});
      case "POST object-code": {
        const input = await json(request);
        const target = input.level === undefined ? { type: text(input.type) } : { level: text(input.level), id: text(input.id) };
        return send(response, 200, { path: await project.addObjectCode(target) });
      }
      case "POST tune": {
        const input = await json(request);
        await project.tune(text(input.path), text(input.name), input.value);
        return send(response, 200, {});
      }
      case "POST trust":
        await options.trust(project.root);
        return send(response, 200, {});
      case "POST window": {
        // Only our own screens and project scripts can be asked for, so this never opens another site.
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
        options.openWindow?.(`${server.origin}${address}#token=${server.token}`, `${view} — GSE Studio`);
        return send(response, 200, { opened: !!options.openWindow, address });
      }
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
        response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        response.write(": ready\n\n");
        listeners.add(response);
        return request.on("close", () => listeners.delete(response));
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
      for (const listener of listeners) listener.write(`data: ${JSON.stringify([...changed])}\n\n`);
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
      for (const listener of listeners) listener.end();
      (await game?.catch(() => null))?.stop();
      await server.close();
    },
  };
}
