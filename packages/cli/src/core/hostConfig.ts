import type { Manifest } from "@gse/schema";

export interface HostConfig {
  appId: string;
  title: string;
  version: string;
  view: {
    width: number;
    height: number;
    minWidth?: number;
    minHeight?: number;
    maxWidth?: number;
    maxHeight?: number;
    resizable: boolean;
    fullscreen: boolean;
  };
  capabilities: string[];
  csp?: string;
  multiplayer?: { master: string; allowCustomServer: boolean };
  devtools: boolean;
  /** Lets the window frame pages from other ports on this machine; Studio only. */
  localFrames?: boolean;
  position?: [number, number];
}

export interface HostConfigOptions {
  devtools?: boolean;
  /** Replaces the manifest's master, so development uses a local one. */
  master?: string;
  position?: [number, number];
}

export function contentSecurityPolicy(manifest: Manifest): string {
  const connect = ["'self'", "data:", "blob:"];
  const { capabilities, network = [] } = manifest.app;
  if (capabilities.includes("network")) connect.push(...network);
  if (manifest.multiplayer) {
    // Game server addresses come from the master at run time, so any socket is allowed.
    connect.push(manifest.multiplayer.master, "ws:", "wss:");
  }
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob: mediastream:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join("; ");
}

export function toHostConfig(manifest: Manifest, options: HostConfigOptions = {}): HostConfig {
  const view = manifest.app.view;
  return {
    appId: manifest.id,
    title: manifest.title,
    version: manifest.version,
    view: {
      width: view.width,
      height: view.height,
      minWidth: view["min-width"],
      minHeight: view["min-height"],
      maxWidth: view["max-width"],
      maxHeight: view["max-height"],
      resizable: view.resizable ?? false,
      fullscreen: view.fullscreen ?? false,
    },
    capabilities: [...manifest.app.capabilities],
    csp: contentSecurityPolicy(manifest),
    multiplayer: manifest.multiplayer && {
      master: options.master ?? manifest.multiplayer.master,
      allowCustomServer: manifest.multiplayer["allow-custom-server"] ?? false,
    },
    devtools: options.devtools ?? false,
    ...(options.position && { position: options.position }),
  };
}
