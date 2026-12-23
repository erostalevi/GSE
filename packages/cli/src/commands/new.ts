import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import * as nodeModule from "node:module";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { CAPABILITIES, validateManifest, type Capability } from "@gse/schema";
import {
  fillPlaceholders, manifestFor, packageJsonFor, PACKAGE_MANAGERS, toJsImports, type Answers,
} from "../core/scaffold.ts";
import { listFiles } from "../adapters/fs.ts";
import { root, version } from "../adapters/install.ts";
import { MANIFEST, syncPackages } from "../adapters/project.ts";
import { runPm } from "../adapters/process.ts";

export interface NewFlags {
  [flag: string]: string | boolean | undefined;
}

/** Asks only what flags did not answer. Without a terminal, or with --yes, takes defaults. */
async function wizard(name: string | undefined, flags: NewFlags): Promise<Answers> {
  const interactive = Boolean(process.stdin.isTTY) && !flags.yes;
  const prompt = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const ask = async (flag: string, question: string, fallback: string, choices?: readonly string[]) => {
    for (;;) {
      const given = flags[flag];
      let value = typeof given === "string" ? given : "";
      if (!value && prompt) {
        const hint = choices ? ` (${choices.join("/")})` : "";
        value = (await prompt.question(`${question}${hint} [${fallback}]: `)).trim();
      }
      value ||= fallback;
      if (!choices || choices.includes(value)) return value;
      if (!prompt || typeof given === "string") {
        throw new Error(`--${flag} must be one of: ${choices.join(", ")}`);
      }
      console.log(`Choose one of: ${choices.join(", ")}`);
    }
  };
  try {
    const projectName = name ?? (await ask("name", "Project name", "my-game"));
    const template = await ask("template", "Template", "single", ["single", "multiplayer"]);
    const answers: Answers = {
      name: projectName,
      title: await ask("title", "Window title", projectName),
      id: await ask("id", "App identifier", `com.example.${projectName.replace(/[^a-z0-9-]/g, "-")}`),
      packageManager: (await ask("pm", "Package manager", "npm", PACKAGE_MANAGERS)) as Answers["packageManager"],
      nodeVersion: await ask("node", "Minimum Node version", process.versions.node),
      language: (await ask("language", "Language", "ts", ["ts", "js"])) as Answers["language"],
      template: template as Answers["template"],
      pace: (template === "multiplayer"
        ? await ask("pace", "Game pace", "turn", ["turn", "realtime"])
        : "turn") as Answers["pace"],
      width: Number(await ask("width", "Window width", "600")),
      height: Number(await ask("height", "Window height", "600")),
      capabilities: (await ask("capabilities", `Capabilities, comma separated (${CAPABILITIES.join(", ")})`, "none"))
        .split(",").map((c) => c.trim()).filter((c) => c && c !== "none") as Capability[],
      master: template === "multiplayer"
        ? await ask("master", "Master server (https)", "https://master.example.com")
        : "",
    };
    answers.packageManager ||= "npm";
    return answers;
  } finally {
    prompt?.close();
  }
}

function stripTypes(code: string): string {
  const strip = (nodeModule as unknown as { stripTypeScriptTypes?: (c: string) => string })
    .stripTypeScriptTypes;
  if (!strip) throw new Error("JavaScript projects need Node 22.18 or newer");
  // Stripping leaves blank space where types were.
  return strip(code).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
}

export async function newProject(name: string | undefined, flags: NewFlags): Promise<void> {
  const answers = await wizard(name, flags);
  const manifest = manifestFor(answers, version);
  const checked = validateManifest(manifest);
  if (!checked.ok) throw new Error(`cannot create project:\n  ${checked.errors.join("\n  ")}`);

  const dir = resolve(answers.name);
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} already exists and is not empty`);

  const templates = join(root, "templates");
  const layers = ["common", answers.template];
  for (const layer of layers) {
    for (const file of await listFiles(join(templates, layer))) {
      const source = join(templates, layer, file);
      let target = file.replace(/(^|\/)_(?=gitignore|dockerignore)/, "$1.");
      const isText = !/\.(png|jpg|ico|wav|mp3|ogg)$/.test(file);
      let content: string | Buffer = await readFile(source);
      if (isText) content = fillPlaceholders(content.toString("utf8"), answers);
      if (answers.language === "js") {
        if (file === "tsconfig.json" || file.endsWith(".d.ts")) continue;
        if (target.endsWith(".ts")) {
          content = toJsImports(stripTypes(content.toString()));
          target = target.replace(/\.ts$/, ".js");
        } else if (isText) {
          content = toJsImports(content.toString());
        }
      }
      await mkdir(dirname(join(dir, target)), { recursive: true });
      await writeFile(join(dir, target), content);
    }
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(join(dir, MANIFEST), json(manifest));
  await writeFile(join(dir, "package.json"), json(packageJsonFor(answers)));
  await syncPackages(dir);

  if (!flags["no-git"]) {
    try {
      execFileSync("git", ["init", "--quiet"], { cwd: dir });
    } catch {
      console.warn("git is not available, so no repository was created");
    }
  }
  if (!flags["no-install"]) runPm(answers.packageManager, ["install"], dir);
  console.log(`\nCreated ${answers.name}.\n  cd ${answers.name}\n  gse dev`);
}
