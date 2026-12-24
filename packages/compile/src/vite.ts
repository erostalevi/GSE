/** Vite plugin: lets a game import `.gse` files. */
import { compile, type Problem } from "./index.ts";

const describe = (p: Problem) => `${p.file}:${p.line}:${p.column} ${p.message}`;

export default function gse() {
  /** The last build of each file that compiled, so a typo does not stop the game. */
  const working = new Map<string, string>();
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
        for (const problem of errors) console.error(describe(problem));
        const last = working.get(id);
        if (last) return { code: last, map: null };
        return {
          code: `export default { meta: ${JSON.stringify({ file, variables: [], functions: [], tunables: [], emits: [], listens: [] })}, errors: ${JSON.stringify(errors.map(describe))} };`,
          map: null,
        };
      }
      working.set(id, code);
      return { code, map: null };
    },
  };
}
