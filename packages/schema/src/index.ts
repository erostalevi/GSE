/** Rules for manifest.gse.json. Pure: no filesystem, process or host access. */

export const CAPABILITIES = [
  "camera",
  "microphone",
  "network",
  "gamepad",
  "clipboard",
  "storage",
  "fullscreen",
  "files",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

export interface View {
  width: number;
  height: number;
  "min-width"?: number;
  "min-height"?: number;
  "max-width"?: number;
  "max-height"?: number;
  resizable?: boolean;
  fullscreen?: boolean;
}

export interface Manifest {
  $schema?: string;
  name: string;
  id: string;
  title: string;
  icon: string;
  version: string;
  engine: string;
  build?: { outDir?: string };
  app: {
    port: number;
    view: View;
    capabilities: Capability[];
    network?: string[];
  };
  multiplayer?: { master: string; "allow-custom-server"?: boolean };
}

export type ValidationResult = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

const SEMVER = /^\d+\.\d+\.\d+$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const APP_ID = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const SIZE_KEYS = ["min-width", "min-height", "max-width", "max-height"] as const;

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A path that stays inside the project folder. */
export const isInsidePath = (value: string): boolean => {
  const parts = value.replaceAll("\\", "/").split("/").filter((p) => p !== "" && p !== ".");
  return !/^([A-Za-z]:|\/|\\)/.test(value) && parts.length > 0 && !parts.includes("..");
};

/** An origin with no path, e.g. https://api.example.com. */
export const isOrigin = (value: string): boolean => {
  try {
    const url = new URL(value);
    return ["http:", "https:", "ws:", "wss:"].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
};

export function validateManifest(input: unknown): ValidationResult {
  const errors: string[] = [];
  const fail = (message: string) => void errors.push(message);

  const object = (value: unknown, path: string, allowed: readonly string[]): Obj => {
    if (!isObject(value)) {
      fail(`${path || "manifest"} must be an object`);
      return {};
    }
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) fail(`unknown field: ${path ? `${path}.` : ""}${key}`);
    }
    return value;
  };
  const text = (value: unknown, path: string, pattern?: RegExp, hint?: string) => {
    if (typeof value !== "string" || value.trim() === "") fail(`${path} must be a non-empty string`);
    else if (pattern && !pattern.test(value)) fail(`${path} ${hint}`);
  };
  const bool = (value: unknown, path: string) => {
    if (value !== undefined && typeof value !== "boolean") fail(`${path} must be true or false`);
  };
  const integer = (value: unknown, path: string, min: number, max: number) => {
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
      fail(`${path} must be a whole number from ${min} to ${max}`);
    }
  };

  const root = object(input, "", [
    "$schema", "name", "id", "title", "icon", "version", "engine", "build", "app", "multiplayer",
  ]);
  text(root.name, "name", NAME, "may only use lowercase letters, digits, dot, dash and underscore");
  text(root.id, "id", APP_ID, "must look like com.example.game");
  text(root.title, "title");
  text(root.version, "version", SEMVER, "must look like 1.2.3");
  text(root.engine, "engine", SEMVER, "must look like 1.2.3");
  text(root.icon, "icon");
  if (typeof root.icon === "string" && !isInsidePath(root.icon)) fail("icon must be inside the project");

  if (root.build !== undefined) {
    const { outDir } = object(root.build, "build", ["outDir"]);
    if (outDir !== undefined && (typeof outDir !== "string" || !isInsidePath(outDir))) {
      fail("build.outDir must be a folder inside the project");
    }
  }

  const app = object(root.app, "app", ["port", "view", "capabilities", "network"]);
  integer(app.port, "app.port", 1024, 65535);

  const view = object(app.view, "app.view", ["width", "height", ...SIZE_KEYS, "resizable", "fullscreen"]);
  integer(view.width, "app.view.width", 1, 16384);
  integer(view.height, "app.view.height", 1, 16384);
  for (const key of SIZE_KEYS) {
    if (view[key] !== undefined) integer(view[key], `app.view.${key}`, 1, 16384);
  }
  bool(view.resizable, "app.view.resizable");
  bool(view.fullscreen, "app.view.fullscreen");
  for (const side of ["width", "height"] as const) {
    const size = view[side] as number;
    const min = view[`min-${side}`] as number | undefined;
    const max = view[`max-${side}`] as number | undefined;
    if (min !== undefined && size < min) fail(`app.view.${side} is below min-${side}`);
    if (max !== undefined && size > max) fail(`app.view.${side} is above max-${side}`);
  }

  const capabilities = app.capabilities;
  if (!Array.isArray(capabilities)) {
    fail("app.capabilities must be a list");
  } else {
    for (const c of capabilities) {
      if (!(CAPABILITIES as readonly unknown[]).includes(c)) {
        fail(`unknown capability: ${String(c)} (known: ${CAPABILITIES.join(", ")})`);
      }
    }
  }
  if (app.network !== undefined) {
    if (!Array.isArray(app.network) || !app.network.every((o) => typeof o === "string" && isOrigin(o))) {
      fail("app.network must be a list of origins such as https://api.example.com");
    } else if (Array.isArray(capabilities) && !capabilities.includes("network")) {
      fail('app.network needs the "network" capability');
    }
  }

  if (root.multiplayer !== undefined) {
    const mp = object(root.multiplayer, "multiplayer", ["master", "allow-custom-server"]);
    if (typeof mp.master !== "string" || !isOrigin(mp.master) || !mp.master.startsWith("https://")) {
      fail("multiplayer.master must be an https origin such as https://master.example.com");
    }
    bool(mp["allow-custom-server"], "multiplayer.allow-custom-server");
    if (Array.isArray(capabilities) && !capabilities.includes("network")) {
      fail('multiplayer needs the "network" capability');
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, manifest: input as Manifest };
}
