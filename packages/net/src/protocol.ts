/** Messages between client, game server and master. */
export const PROTOCOL = 2;

export type ClientMessage =
  | { t: "ping"; n: number }
  | { t: "hello"; protocol: number; game: string; version: string }
  | { t: "create"; name?: string; public?: boolean }
  | { t: "join"; code: string; name?: string }
  | { t: "quick"; name?: string }
  | { t: "resume"; token: string }
  | { t: "input"; seq: number; data: unknown }
  | { t: "leave" };

export type ServerMessage =
  | { t: "pong"; n: number; server: string }
  | { t: "joined"; code: string; playerId: string; token: string; players: string[]; names: Record<string, string>; tickRate: number }
  | { t: "full"; state: unknown; ack: number }
  | { t: "delta"; patch: unknown; ack: number }
  | { t: "players"; players: string[]; names: Record<string, string> }
  /** `from` is set when a player's own input caused it, which that player already predicted. */
  | { t: "event"; name: string; data?: unknown; from?: string }
  | { t: "error"; code: ErrorCode };

export type ErrorCode =
  | "bad-message" | "wrong-version" | "no-such-room" | "room-full" | "server-full" | "rate-limited" | "expired";

export interface ServerEntry {
  id: string;
  name: string;
  urls: string[];
}

const PRIVATE_HOST =
  /^(localhost|127(\.\d+){3}|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|\[::1\]|[a-z0-9-]+\.local)$/i;

export const isPrivateHost = (host: string) => PRIVATE_HOST.test(host);

/** Encrypted sockets anywhere; unencrypted ones only on the local network. */
export function isAllowedServerUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 256) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    return url.protocol === "wss:" || (url.protocol === "ws:" && isPrivateHost(url.hostname));
  } catch {
    return false;
  }
}

/** A display name from the network: short, one line. */
export const cleanName = (value: unknown): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, 16) : "";

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

export function parseServerEntry(value: unknown): ServerEntry | null {
  const v = value as Partial<ServerEntry> | null;
  if (!v || !isId(v.id) || typeof v.name !== "string" || !v.name || v.name.length > 48) return null;
  if (!Array.isArray(v.urls)) return null;
  const urls = [...new Set(v.urls.filter(isAllowedServerUrl))].slice(0, 4);
  return urls.length ? { id: v.id, name: v.name, urls } : null;
}

/** Room codes start with their server's id, so a code leads to the right server. */
export const serverOfCode = (code: string) => code.slice(0, code.lastIndexOf("-"));
