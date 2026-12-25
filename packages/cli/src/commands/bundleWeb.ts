/** `gse bundle --target web`: the whole game as one script for a canvas on any page. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadManifest, packageManager, refreshPackages } from "../adapters/project.ts";
import { runPm } from "../adapters/process.ts";
import { exampleHtml, pageElements, wrapScript } from "../core/webBundle.ts";

export async function bundleWeb(dir: string): Promise<void> {
  const manifest = await loadManifest(dir);
  const main = ["src/main.ts", "src/main.js"].find((file) => existsSync(join(dir, file)));
  if (!main) throw new Error("a web build starts at src/main.ts or src/main.js");
  const name = manifest.name;
  await refreshPackages(dir);

  const work = join(dir, ".gse", "web");
  const out = join(dir, "release", "web");
  await mkdir(work, { recursive: true });
  // `__gseCanvas` is set by the wrapper around the finished script.
  await writeFile(join(work, "embed.js"), `import { embed } from "@gse/runtime";\nembed(${JSON.stringify(name)}, __gseCanvas);\n`);
  await writeFile(join(work, "entry.js"), `import "./embed.js";\nimport "../../${main}";\n`);
  // The project's own settings, with everything packed into one file.
  await writeFile(join(work, "vite.config.mjs"), `import { defineConfig, mergeConfig } from "vite";
import base from "../../${["vite.config.ts", "vite.config.js", "vite.config.mjs"].find((f) => existsSync(join(dir, f))) ?? "vite.config.ts"}";

export default defineConfig(async (env) => mergeConfig(typeof base === "function" ? await base(env) : base, {
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: "release/web", emptyOutDir: true, copyPublicDir: false,
    lib: { entry: ".gse/web/entry.js", formats: ["es"], fileName: () => "game.js" },
    rolldownOptions: { output: { codeSplitting: false } },
  },
}));
`);
  await rm(out, { recursive: true, force: true });
  // Run directly: package managers take `--config` for themselves.
  const vite = join(dir, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(vite)) runPm(await packageManager(dir), ["install"], dir);
  execFileSync(process.execPath, [vite, "build", "--config", ".gse/web/vite.config.mjs"], { cwd: dir, stdio: "inherit" });

  const built = await readFile(join(out, "game.js"), "utf8");
  const script = join(out, `${name}.js`);
  await writeFile(script, wrapScript(built));
  await rm(join(out, "game.js"));
  const extra = (await readdir(out, { recursive: true })).filter((file) => file !== `${name}.js`);
  if (extra.length) console.warn(`Warning: these were not packed into the script: ${extra.join(", ")}`);
  await writeFile(join(out, "index.html"), exampleHtml(name, manifest.title));

  const page = existsSync(join(dir, "index.html")) ? pageElements(await readFile(join(dir, "index.html"), "utf8")) : [];
  if (page.length) console.warn(`Warning: your index.html has elements the web script does not carry: ${page.join(", ")}`);
  console.log(`Built ${script}\nPut this on a page:\n  <canvas id="gse-${name}"></canvas>\n  <script src="${name}.js"></script>`);
}
