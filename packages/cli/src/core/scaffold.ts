/** Turns wizard answers into the files of a new project. Pure. */
import type { Capability, Manifest } from "@gse/schema";

export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

export interface Answers {
  name: string;
  title: string;
  id: string;
  packageManager: PackageManager;
  nodeVersion: string;
  language: "ts" | "js";
  template: "single" | "multiplayer";
  pace: "turn" | "realtime";
  width: number;
  height: number;
  capabilities: Capability[];
  master: string;
}

export function manifestFor(a: Answers, engine: string): Manifest {
  const multiplayer = a.template === "multiplayer";
  const capabilities = new Set<Capability>(a.capabilities);
  if (multiplayer) {
    capabilities.add("network");
    capabilities.add("storage");
  }
  return {
    name: a.name,
    id: a.id,
    title: a.title,
    icon: "./src/assets/icon.png",
    version: "0.0.1",
    engine,
    build: { outDir: "dist" },
    app: {
      port: 20092,
      view: { width: a.width, height: a.height, resizable: false, fullscreen: false },
      capabilities: [...capabilities],
    },
    ...(multiplayer && { multiplayer: { master: a.master, "allow-custom-server": false } }),
  };
}

export function packageJsonFor(a: Answers): Record<string, unknown> {
  const multiplayer = a.template === "multiplayer";
  const ext = a.language;
  return {
    name: a.name,
    version: "0.0.1",
    private: true,
    type: "module",
    engines: { node: `>=${a.nodeVersion}` },
    scripts: {
      serve: "vite",
      build: "vite build",
      ...(multiplayer && {
        "serve:master": "gse-master",
        "serve:server": `node server/main.${ext}`,
        test: "node --test",
      }),
      ...(ext === "ts" && { typecheck: "tsc --noEmit" }),
    },
    dependencies: {
      "@gse/runtime": "file:./.gse/packages/runtime",
      ...(multiplayer && { "@gse/net": "file:./.gse/packages/net" }),
    },
    devDependencies: {
      vite: "^8.4.0",
      ...(ext === "ts" && { typescript: "^7.1.0", "@types/node": "^26.0.0" }),
    },
  };
}

export function fillPlaceholders(text: string, a: Answers): string {
  const values: Record<string, string> = {
    name: a.name,
    title: a.title.replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
    ext: a.language,
    pace: a.pace,
  };
  return text.replace(/\{\{(\w+)\}\}/g, (all, key: string) => values[key] ?? all);
}

/** Rewrites relative `.ts` import paths, for projects generated in JavaScript. */
export const toJsImports = (code: string): string =>
  code.replace(/(["'](?:\.{1,2}\/|\/src\/)[^"'\n]*)\.ts(["'])/g, "$1.js$2");
