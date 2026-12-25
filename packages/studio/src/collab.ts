/**
 * Live collaboration. The host opens a second listener on the network only while an
 * invite exists. Every message is encrypted and authenticated (AES-256-GCM) with that
 * invite's own key, which travels only inside the invite code. It can reach project files
 * and nothing else: no running, trusting or settings. A guest's changes to scripts are
 * held until the host accepts them, because scripts run on the host's computer.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { networkInterfaces } from "node:os";
import { MAX_GIT, userName, type Author, type History } from "./history.ts";
import { kindOf, limitOf, MAX_ART_BYTES, StudioError, type Project } from "./project.ts";

// Base64 inside an encrypted message; a push or clone is the largest thing sent.
const MAX_MESSAGE = Math.ceil(MAX_GIT * 1.4) + 4096;
const MAX_FILE_MESSAGE = Math.ceil(MAX_ART_BYTES * 1.4) + 4096;
/** Refused requests allowed per address and minute. */
const MAX_REFUSED = 30;
/** Large requests being read at once, before their key is checked. */
const MAX_READING = 6;
/** Polls and reads are under this, so slow large requests cannot shut them out. */
const SMALL = 64 * 1024;
const WINDOW = 5 * 60_000;
const MAX_HELD = 100;

export interface Presence {
  screen?: string;
  level?: string;
  file?: string;
  x?: number;
  y?: number;
}

export interface Peer extends Presence {
  name: string;
  host?: boolean;
}

interface Invite {
  id: string;
  name: string;
  /** The name their changes are committed under, and their branch. */
  user: string;
  key: Buffer;
  code: boolean;
  readOnly: boolean;
  expires: number;
  seen: Map<string, number>;
  last: number;
  presence: Presence;
}

export interface Held {
  path: string;
  by: string;
  user: string;
  invite: string;
  content: string;
  /** Of the content, so the host accepts exactly what they read. */
  version: string;
  /** What the guest started from, to merge with later changes. */
  base: string | undefined;
}

/** How the service reads and saves; `write` merges with changes made since `base`. */
export interface Saver {
  write(path: string, content: Buffer, base?: string, author?: Author): Promise<void>;
  /** Another kind of change, recorded as the author's. */
  change<T>(author: Author, task: () => Promise<T>): Promise<T>;
  remember(content: string): string;
  recall(hash: string): string | undefined;
  /** Runs a change to project files with no other change in between. */
  exclusive<T>(task: () => Promise<T>): Promise<T>;
}

export function seal(key: Buffer, label: string, value: unknown): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(label));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]);
}

export function unseal(key: Buffer, label: string, message: Buffer): Record<string, unknown> {
  const decipher = createDecipheriv("aes-256-gcm", key, message.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(label)).setAuthTag(message.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(message.subarray(28)), decipher.final()]).toString("utf8")) as Record<string, unknown>;
}

async function collect(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_MESSAGE) throw new StudioError("that is too large", 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const addresses = () =>
  Object.values(networkInterfaces()).flat().filter((a) => a && a.family === "IPv4" && !a.internal).map((a) => a!.address);

const word = (value: unknown, max = 200) => {
  if (typeof value === "string" && value.length <= max) return value;
  throw new StudioError("expected text");
};

/** The host's side. `changed` is told when guests, invites or held changes move. */
export function createShare(project: Project, saver: Saver, changed: () => void, history: History | null = null) {
  const invites = new Map<string, Invite>();
  const held = new Map<string, Held>();
  let server: Server | null = null;
  let version = 0;
  let host: Presence = {};
  const log: { version: number; path: string }[] = [];

  const alive = (invite: Invite | undefined) => invite && invite.expires > Date.now() ? invite : undefined;

  function peers(except?: Invite): Peer[] {
    const active = [...invites.values()].filter((i) => i !== except && alive(i) && Date.now() - i.last < 5000);
    return [...(except ? [{ name: "host", host: true, ...host }] : []), ...active.map((i) => ({ name: i.name, ...i.presence }))];
  }

  const heldFor = (invite: Invite, path: string) => held.get(`${invite.id}:${path}`);
  const authorOf = (invite: Invite): Author => ({ user: invite.user, name: invite.name });
  const mayWrite = (invite: Invite) => {
    if (invite.readOnly) throw new StudioError("the host invited you to look, not to change", 403);
  };

  /** Clone, fetch and push, with the history Studio keeps on the host. */
  async function git(invite: Invite, input: Record<string, unknown>) {
    if (!history) throw new StudioError("the host has no Git history; is Git installed there?", 409);
    const service = word(input.service);
    const body = input.body === undefined ? undefined : Buffer.from(word(input.body, MAX_MESSAGE), "base64");
    if (service === "receive-pack") mayWrite(invite);
    const answer = await saver.exclusive(() => history.serve(service, invite.user, body, invite.code));
    if (service === "receive-pack" && body) changed();
    return { body: answer.toString("base64") };
  }

  async function run(invite: Invite, input: Record<string, unknown>): Promise<unknown> {
    switch (input.op) {
      case "project": {
        const overview = await project.overview();
        for (const change of held.values()) if (change.invite === invite.id && !overview.files.includes(change.path)) overview.files.push(change.path);
        return { name: project.root.split(/[/\\]/).at(-1), trusted: false, guest: { name: invite.name, code: invite.code, readOnly: invite.readOnly, user: invite.user }, ...overview };
      }
      case "read": {
        const path = word(input.path);
        kindOf(path);
        const data = heldFor(invite, path) ? Buffer.from(heldFor(invite, path)!.content) : await project.read(path);
        if (kindOf(path) !== "asset") saver.remember(data.toString("utf8"));
        return { data: data.toString("base64") };
      }
      case "git":
        return git(invite, input);
      case "write": {
        mayWrite(invite);
        const path = word(input.path);
        const content = Buffer.from(word(input.data, MAX_FILE_MESSAGE), "base64");
        const base = input.base === undefined ? undefined : word(input.base);
        // Before anything of it is held or remembered.
        if (content.length > limitOf(path)) throw new StudioError(`${path} is too large`, 413);
        if (kindOf(path) === "code") {
          if (!invite.code) throw new StudioError("the host has not let you change code", 403);
          if (!heldFor(invite, path) && held.size >= MAX_HELD) throw new StudioError("too many changes are waiting for the host", 429);
          const source = content.toString("utf8");
          saver.remember(source);
          held.set(`${invite.id}:${path}`, {
            path, by: invite.name, user: invite.user, invite: invite.id, content: source,
            version: createHash("sha256").update(source).digest("hex"),
            base: heldFor(invite, path)?.base ?? (base === undefined ? undefined : saver.recall(base)),
          });
          changed();
          return { held: true };
        }
        await saver.write(path, content, base, authorOf(invite));
        return {};
      }
      case "object-code": {
        mayWrite(invite);
        if (!invite.code) throw new StudioError("the host has not let you change code", 403);
        const target = input.level === undefined ? { type: word(input.type) } : { level: word(input.level), id: word(input.id) };
        return { path: await saver.change(authorOf(invite), () => project.addObjectCode(target)) };
      }
      case "poll": {
        const p = (input.presence ?? {}) as Record<string, unknown>;
        invite.presence = {
          ...(typeof p.screen === "string" && { screen: p.screen.slice(0, 20) }),
          ...(typeof p.level === "string" && { level: p.level.slice(0, 80) }),
          ...(typeof p.file === "string" && { file: p.file.slice(0, 200) }),
          ...(Number.isFinite(p.x) && Number.isFinite(p.y) && { x: p.x as number, y: p.y as number }),
        };
        const since = Number(input.since) || 0;
        return { version, changed: log.filter((l) => l.version > since).map((l) => l.path), peers: peers(invite) };
      }
      default:
        throw new StudioError("no such request", 404);
    }
  }

  const refused = new Map<string, number>();
  let refusedSince = 0;
  let reading = 0;

  async function listen() {
    if (server) return;
    server = createServer((request, response) => {
      void (async () => {
        const id = String(request.headers["x-gse-invite"] ?? "");
        const invite = alive(invites.get(id));
        const address = request.socket.remoteAddress ?? "";
        if (Date.now() - refusedSince > 60_000) refused.clear(), (refusedSince = Date.now());
        const refuse = () => {
          refused.set(address, (refused.get(address) ?? 0) + 1);
          return response.writeHead(403).end();
        };
        if ((refused.get(address) ?? 0) >= MAX_REFUSED) return response.writeHead(429).end();
        if (request.method !== "POST" || request.url !== "/collab" || !invite) return refuse();
        let input: Record<string, unknown>;
        try {
          const length = Number(request.headers["content-length"] ?? Infinity);
          const large = !(length <= SMALL);
          if (large && reading >= MAX_READING) return response.writeHead(429).end();
          if (large) reading++;
          input = unseal(invite.key, `req:${id}`, await collect(request).finally(() => large && reading--));
        } catch {
          return refuse();
        }
        const rid = String(input.rid);
        const now = Date.now();
        // An old or repeated message is someone replaying what they overheard.
        if (Math.abs(now - Number(input.at)) > WINDOW || invite.seen.has(rid)) return refuse();
        for (const [seen, at] of invite.seen) if (now - at > 2 * WINDOW) invite.seen.delete(seen);
        invite.seen.set(rid, now);
        const joined = now - invite.last >= 5000;
        invite.last = now;
        if (joined) changed();
        let answer: unknown;
        try {
          answer = { ok: await run(invite, input) };
        } catch (error) {
          const known = error instanceof StudioError;
          if (!known) console.error(`studio: ${(error as Error).message}`);
          answer = { error: known ? error.message : "something went wrong", status: known ? error.status : 500 };
        }
        response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(seal(invite.key, `res:${id}:${rid}`, answer));
      })().catch(() => response.destroy());
    });
    server.requestTimeout = 120_000;
    await new Promise<void>((resolve) => server!.listen(0, "0.0.0.0", resolve));
  }

  function stop() {
    server?.closeAllConnections();
    server?.close();
    server = null;
  }

  return {
    async invite(name: string, code: boolean, hours: number, readOnly = false) {
      if (!name.trim() || name.length > 40) throw new StudioError("give the guest a short name");
      if (!(hours > 0 && hours <= 72)) throw new StudioError("an invite lasts up to 72 hours");
      await listen();
      const id = randomUUID();
      const key = randomBytes(32);
      // A new guest never takes over a branch an earlier one left behind.
      const taken = new Set(["host", "outside", ...[...invites.values()].map((i) => i.user), ...((await history?.users()) ?? [])]);
      let user = userName(name);
      for (let n = 2; taken.has(user); n++) user = `${userName(name)}-${n}`;
      invites.set(id, { id, name: name.trim(), user, key, code: code && !readOnly, readOnly, expires: Date.now() + hours * 3_600_000, seen: new Map(), last: 0, presence: {} });
      // Stop listening once the last invite has run out; what was sent stays for review.
      setTimeout(() => {
        if (!invites.delete(id)) return;
        if (!invites.size) stop();
        changed();
      }, hours * 3_600_000).unref();
      const port = (server!.address() as { port: number }).port;
      const ticket = { h: addresses(), p: port, i: id, k: key.toString("base64url") };
      changed();
      return `gse1.${Buffer.from(JSON.stringify(ticket)).toString("base64url")}`;
    },
    revoke(id: string) {
      invites.delete(id);
      for (const [key, change] of held) if (change.invite === id) held.delete(key);
      if (!invites.size) stop();
      changed();
    },
    /** Accepts or drops one held script change, as the host saw it. */
    async review(invite: string, path: string, accept: boolean, seen: string) {
      const key = `${invite}:${path}`;
      const change = held.get(key);
      if (!change) throw new StudioError("that change is gone", 404);
      if (change.version !== seen) throw new StudioError("the guest changed it again; read the new version first", 409);
      if (accept) {
        const current = await project.read(path).then((d) => d.toString("utf8"), () => null);
        // Without the guest's starting point there is nothing to merge with.
        if (current !== null && current !== change.content && change.base === undefined) {
          throw new StudioError(`${path} has changed since; reject this and ask for it again`, 409);
        }
        await saver.write(path, Buffer.from(change.content), change.base === undefined ? undefined : saver.remember(change.base), { user: change.user, name: change.by });
      }
      // A newer change sent meanwhile stays, now starting from what was just accepted.
      const latest = held.get(key);
      if (latest === change) held.delete(key);
      else if (latest && accept) latest.base = change.content;
      this.note(path);
      changed();
    },
    async status() {
      const list = await Promise.all([...held.values()].map(async (change) => ({
        ...change, current: (await project.read(change.path).catch(() => Buffer.from(""))).toString("utf8"),
      })));
      return {
        invites: [...invites.values()].filter(alive).map((i) => ({ id: i.id, name: i.name, user: i.user, code: i.code, readOnly: i.readOnly, expires: i.expires, online: Date.now() - i.last < 5000 })),
        held: list,
        peers: peers(),
      };
    },
    /** Records that a file changed, for guests to pick up. */
    note(path: string) {
      log.push({ version: ++version, path });
      if (log.length > 500) log.shift();
    },
    presence(value: Presence) {
      host = value;
    },
    close: stop,
  };
}

export interface Ticket {
  h: string[];
  p: number;
  i: string;
  k: string;
}

export function readTicket(code: string): Ticket {
  try {
    const ticket = JSON.parse(Buffer.from(code.trim().replace(/^gse1\./, ""), "base64url").toString("utf8")) as Ticket;
    const hosts = ticket.h.filter((h) => /^(\d{1,3}\.){3}\d{1,3}$/.test(h)).slice(0, 8);
    if (!code.trim().startsWith("gse1.") || !hosts.length || !Number.isInteger(ticket.p) || Buffer.from(ticket.k, "base64url").length !== 32 || !/^[0-9a-f-]{36}$/.test(ticket.i)) throw new Error();
    return { ...ticket, h: hosts };
  } catch {
    throw new StudioError("that is not an invite code");
  }
}

/** The guest's side: sends one request to the host and returns the answer. */
export async function connect(code: string) {
  const ticket = readTicket(code);
  const key = Buffer.from(ticket.k, "base64url");
  let host = ticket.h[0];

  async function call<T>(op: string, input: Record<string, unknown> = {}, address = host): Promise<T> {
    // Moving a whole project takes longer than saving a file.
    const patience = op === "git" ? 300_000 : 15_000;
    const rid = randomUUID();
    const response = await fetch(`http://${address}:${ticket.p}/collab`, {
      method: "POST",
      headers: { "x-gse-invite": ticket.i },
      body: new Uint8Array(seal(key, `req:${ticket.i}`, { ...input, op, rid, at: Date.now() })),
      signal: AbortSignal.timeout(patience),
    });
    if (!response.ok) throw new StudioError("the host refused; the invite may be over, or the clocks differ", 403);
    const answer = unseal(key, `res:${ticket.i}:${rid}`, Buffer.from(await response.arrayBuffer())) as { ok?: T; error?: string; status?: number };
    if (answer.error) throw new StudioError(answer.error, answer.status);
    return answer.ok as T;
  }

  for (const address of ticket.h) {
    try {
      await call("poll", {}, address);
      host = address;
      return { call };
    } catch (error) {
      if (error instanceof StudioError) throw error;
    }
  }
  throw new StudioError("the host cannot be reached; are you on the same network?", 502);
}
