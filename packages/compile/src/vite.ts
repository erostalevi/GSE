/** Vite plugin: lets a game import `.gse` files. */
import { compile, type Problem } from "./index.ts";

const describe = (p: Problem) => `${p.file}:${p.line}:${p.column} ${p.message}`;

export default function gse() {
  return {
    name: "gse-script",
    enforce: "pre" as const,
    transform(source: string, id: string) {
      const path = id.split("?")[0];
      if (!path.endsWith(".gse")) return null;
      const file = path.slice(path.lastIndexOf("/code/") + 1);
      const { code, problems } = compile(source, file);
      const errors = problems.filter((p) => p.severity === "error");
      // A broken file still loads, as one that does nothing, so the game keeps running.
      if (errors.length) {
        return {
          code: `export default { meta: ${JSON.stringify({ file, variables: [], functions: [], tunables: [], emits: [], listens: [] })}, errors: ${JSON.stringify(errors.map(describe))} };`,
          map: null,
        };
      }
      return { code, map: null };
    },
  };
}
