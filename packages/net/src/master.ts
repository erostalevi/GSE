/** Keeps the list of live game servers. Carries no game traffic. Serve it behind HTTPS. */
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIPv6, type AddressInfo } from "node:net";
import { isId, parseServerEntry, type ServerEntry } from "./protocol.ts";

export interface MasterOptions {
  /** Shared by all servers. Ignored when `serverKeys` is set. */
  key?: string;
  port: number;
  host?: string;
  /** A server that sends no heartbeat for this long is dropped. */
  ttlMs?: number;
  maxServers?: number;
  requestsPerMinute?: number;
  /** How many callers are counted at once; the oldest is forgotten first. */
  maxAddresses?: number;
  /** Behind a reverse proxy every request comes from it, so read the caller from X-Forwarded-For. */
  trustProxy?: boolean;
  /** One key per server id. When set, each server may only register itself. */
  serverKeys?: Record<string, string>;
}

interface Registered extends ServerEntry {
  game: string;
  version: string;
  seen: number;
}

/** IPv6 users own whole ranges, so they are counted by their /64. */
export const rateKey = (address: string) => {
  const bare = address.split("%")[0];
  if (!isIPv6(bare) || /^::ffff:[\d.]+$/i.test(bare)) return address;
  // The URL parser writes every spelling of an address the same way; then "::" is filled back in.
  const [head, tail] = new URL(`http://[${bare}]`).hostname.slice(1, -1).split("::")
    .map((part) => (part ? part.split(":") : []));
  const zeros = Array<string>(8 - head.length - (tail?.length ?? 0)).fill("0");
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(":");
};

/** Counts per address until cleared. Bounded, so a flood of addresses cannot grow it without limit. */
export function createCounter(max = 10_000) {
  const counts = new Map<string, number>();
  return {
    get: (key: string) => counts.get(key) ?? 0,
    add(key: string) {
      // Forgetting the oldest, rather than refusing newcomers, keeps a full table from locking anyone out.
      if (counts.size >= max && !counts.has(key)) counts.delete(counts.keys().next().value!);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    },
    clear: () => counts.clear(),
  };
}

const digest = (text: string) => createHash("sha256").update(text).digest();

export async function createMaster(options: MasterOptions) {
  for (const key of [options.key, ...Object.values(options.serverKeys ?? {})]) {
    if (key !== undefined && key.length < 16) {
      throw new Error("a registration key must have at least 16 characters");
    }
  }
  if (!options.key && !options.serverKeys) throw new Error("set a registration key");
  const ttl = options.ttlMs ?? 30_000;
  const limit = options.requestsPerMinute ?? 120;
  const servers = new Map<string, Registered>();
  const hits = createCounter(options.maxAddresses);
  const reset = setInterval(() => hits.clear(), 60_000);

  const expire = () => {
    for (const [key, server] of servers) if (Date.now() - server.seen > ttl) servers.delete(key);
  };
  const reply = (response: ServerResponse, status: number, body?: unknown) => {
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(body === undefined ? "" : JSON.stringify(body));
  };
  const readBody = async (request: IncomingMessage) => {
    let text = "";
    for await (const chunk of request) {
      text += chunk;
      if (text.length > 4096) throw new Error("too large");
    }
    return JSON.parse(text);
  };

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://master");
    if (url.pathname === "/health") return reply(response, 200, { ok: true });
    if (url.pathname !== "/v1/servers") return reply(response, 404);

    // The last entry is the one our own proxy added; earlier ones can be forged.
    const forwarded = options.trustProxy
      ? String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim()
      : "";
    const address = rateKey(forwarded || (request.socket.remoteAddress ?? ""));
    // Checked before the key, so guessing is throttled too.
    if (hits.add(address) > limit) return reply(response, 429);

    if (request.method === "GET") {
      expire();
      // Games call this from their own origin. The list is public and uses no credentials.
      response.setHeader("access-control-allow-origin", "*");
      const game = url.searchParams.get("game");
      const version = url.searchParams.get("version");
      const found = [...servers.values()]
        .filter((s) => s.game === game && s.version === version)
        .map(({ id, name, urls }) => ({ id, name, urls }));
      return reply(response, 200, { servers: found });
    }
    if (request.method !== "POST") return reply(response, 405);

    const token = digest(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
    const matches = (key: string | undefined) => key !== undefined && timingSafeEqual(token, digest(key));
    const known = options.serverKeys
      ? Object.values(options.serverKeys).some(matches)
      : matches(options.key);
    if (!known) return reply(response, 401);
    let body: { game?: unknown; version?: unknown };
    try {
      body = await readBody(request);
    } catch {
      return reply(response, 400);
    }
    const entry = parseServerEntry(body);
    if (!entry || !isId(body.game) || !isId(body.version)) return reply(response, 400);
    if (options.serverKeys && !(Object.hasOwn(options.serverKeys, entry.id) && matches(options.serverKeys[entry.id]))) {
      return reply(response, 403);
    }
    expire();
    const key = `${body.game}/${body.version}/${entry.id}`;
    if (!servers.has(key) && servers.size >= (options.maxServers ?? 500)) return reply(response, 503);
    servers.set(key, { ...entry, game: body.game, version: body.version, seen: Date.now() });
    reply(response, 204);
  };

  const http = createServer((request, response) => {
    handle(request, response).catch(() => reply(response, 500));
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host ?? "0.0.0.0", resolve);
  });
  return {
    port: (http.address() as AddressInfo).port,
    async close() {
      clearInterval(reset);
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}
