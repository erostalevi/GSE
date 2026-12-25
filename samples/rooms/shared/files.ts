/** The game's files. */
import type { ScriptModule } from "@gse/runtime";

export const files = {
  json: import.meta.glob("../{levels,objects,sheets,fx,input}/**/*.json", { eager: true, import: "default" }),
  scripts: import.meta.glob<ScriptModule>("../code/**/*.gse", { eager: true, import: "default" }),
  start: "house",
};
