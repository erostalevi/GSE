/**
 * The project's history, as a Git repository Studio owns. It tracks the files Studio
 * edits, commits them under the name of whoever changed them, and serves clone, fetch and
 * push to guests. It lives outside the project folder, so nothing that arrives with a
 * project (hooks, settings, filters) can make Git run a program.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { kindOf, MAX_BYTES, StudioError } from "./project.ts";

export interface Author {
  /** Also the guest's branch: `guest/<user>`. */
  user: string;
  name: string;
}

export const HOST: Author = { user: "host", name: "host" };
const OUTSIDE: Author = { user: "outside", name: "outside Studio" };

export const MAX_GIT = 64 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}$/;
const SERVICES = ["upload-pack", "receive-pack"] as const;
export type Service = (typeof SERVICES)[number];

export interface Entry {
  id: string;
  by: string;
  at: number;
  message: string;
  files: string[];
}

export interface Change {
  path: string;
  /** Null when the file did not exist, or no longer does. */
  base: Buffer | null;
  theirs: Buffer | null;
}

export interface Branch {
  user: string;
  head: string;
  messages: string[];
  changes: Change[];
  /** Why it cannot be accepted; the host can still reject it. */
  problem?: string;
}

// Found once, from PATH only: Windows would otherwise also look inside the project folder.
const GIT = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)
  .map((dir) => join(dir, process.platform === "win32" ? "git.exe" : "git")).find(existsSync) ?? "git";

/** "Read nothing", as Git spells it everywhere; Git for Windows rejects `\\\\.\\nul`. */
const NOTHING = "/dev/null";

/** Names and messages come from guests and end up in the log that is parsed back. */
const clean = (value: string) => value.replace(/[\x00-\x1f\x7f]+/g, " ").slice(0, 200);

/** A user name Git and a branch can carry, from the name given on the invite. */
export const userName = (name: string) =>
  name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "guest";

function run(gitDir: string, workTree: string, args: string[], input?: Buffer, author: Author = HOST): Promise<Buffer> {
  // Only what is set here decides how Git behaves, not the machine's or the caller's settings.
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const email = `${author.user}@studio.local`;
  const name = clean(author.name);
  Object.assign(env, {
    GIT_DIR: gitDir, GIT_WORK_TREE: workTree, GIT_CONFIG_GLOBAL: NOTHING, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email,
  });
  const settings = [`core.hooksPath=${NOTHING}`, "core.fsmonitor=false", "core.autocrlf=false", "core.quotePath=false", "commit.gpgSign=false"];
  return new Promise((resolve, reject) => {
    const child = spawn(GIT, [...settings.flatMap((s) => ["-c", s]), ...args], { cwd: workTree, env });
    const out: Buffer[] = [];
    let errors = "";
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_GIT * 2) child.kill();
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk) => (errors += String(chunk).slice(0, 2000)));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`git ${args[0]} failed: ${errors.trim()}`))));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** The ref updates at the start of a push, so a guest can only move their own branch. */
export function checkPush(body: Buffer, user: string): void {
  const allowed = `refs/heads/guest/${user}`;
  for (let at = 0; ; ) {
    const length = parseInt(body.subarray(at, at + 4).toString("latin1"), 16);
    if (length === 0) return;
    const line = length >= 4 && at + length <= body.length ? body.subarray(at + 4, at + length).toString("utf8") : "";
    const command = /^[0-9a-f]{40} [0-9a-f]{40} ([^\0\n]+)/.exec(line);
    if (!command || command[1] !== allowed) throw new StudioError(`you can only push to the branch guest/${user}`, 403);
    at += length;
  }
}

export async function openHistory(root: string, gitDir: string, files: () => Promise<string[]>) {
  const git = (args: string[], input?: Buffer, author?: Author) => run(gitDir, root, args, input, author);
  const text = async (args: string[]) => (await git(args)).toString("utf8");
  const lines = async (args: string[]) => (await text(args)).split("\n").filter(Boolean);

  /** Stages every file Studio edits, as it is on disk now. */
  async function stage() {
    const paths = [...new Set([...(await files()), ...(await lines(["ls-files"]))])];
    for (let i = 0; i < paths.length; i += 200) {
      // A path that is neither on disk nor tracked would stop the whole command.
      const tracked = new Set(await lines(["ls-files"]));
      const some = paths.slice(i, i + 200).filter((p) => tracked.has(p) || existsSync(join(root, p)));
      if (some.length) await git(["--literal-pathspecs", "add", "-A", "-f", "--", ...some]);
    }
  }

  async function commit(author: Author, message: string) {
    await stage();
    if (!(await lines(["diff", "--cached", "--name-only"])).length) return;
    await git(["commit", "-q", "-m", message], undefined, author);
  }

  if (!existsSync(join(gitDir, "HEAD"))) {
    await mkdir(gitDir, { recursive: true });
    await git(["init", "-q", "-b", "main"]);
    for (const [key, value] of [["core.bare", "false"], ["receive.fsckObjects", "true"], ["receive.autogc", "false"], ["receive.maxInputSize", String(MAX_GIT)]]) {
      await git(["config", key, value]);
    }
    await mkdir(join(gitDir, "info"), { recursive: true });
    await writeFile(join(gitDir, "info", "exclude"), "*\n");
    await stage();
    await git(["commit", "-q", "--allow-empty", "-m", "Start tracking"]);
  }

  let pending: Author | null = null;

  async function flush() {
    const author = pending;
    pending = null;
    await commit(author ?? OUTSIDE, author ? `${author.name} edited` : "Changed outside Studio");
  }

  const known = (id: string) => {
    if (!COMMIT.test(id)) throw new StudioError("no such version", 404);
    return id;
  };

  /** A file as one version had it; null only when it really was not there. */
  async function show(commitId: string, path: string) {
    const there = await text(["--literal-pathspecs", "ls-tree", "--name-only", commitId, "--", path]).catch(() => "");
    return there.trim() ? git(["cat-file", "blob", `${commitId}:${path}`]) : null;
  }

  /** What one guest branch would do to the project, or why it may not. */
  async function inspect(user: string, head: string, from: string): Promise<Branch> {
    const changes: Change[] = [];
    let problem: string | undefined;
    const lower = new Map((await files()).map((p) => [p.toLowerCase(), p]));
    for (const entry of await lines(["diff", "--no-renames", "--raw", "--no-abbrev", from, head])) {
      const [meta, path] = entry.split("\t");
      const [oldMode, mode, oldBlob, blob] = meta.slice(1).split(" ");
      const note = (why: string) => (problem ??= `${path}: ${why}`);
      try {
        kindOf(path);
      } catch {
        note("is not a file Studio edits");
        continue;
      }
      // Links and submodules are never taken into a project.
      if (![oldMode, mode].every((m) => m === "100644" || m === "100755" || m === "000000")) {
        note("is not a plain file");
        continue;
      }
      // Where capitals do not tell files apart, adding one and removing the other deletes it.
      const same = lower.get(path.toLowerCase());
      if (mode !== "000000" && same && same !== path) note(`differs only by capitals from ${same}`);
      lower.set(path.toLowerCase(), path);
      const content = async (m: string, id: string) => {
        if (m === "000000") return null;
        if (Number(await text(["cat-file", "-s", id])) > MAX_BYTES) {
          note("is too large");
          return null;
        }
        return git(["cat-file", "blob", id]);
      };
      changes.push({ path, base: await content(oldMode, oldBlob), theirs: await content(mode, blob) });
    }
    const messages = await lines(["log", "--format=%s", `${from}..${head}`]);
    return { user, head, messages: messages.map(clean), changes, ...(problem && { problem }) };
  }

  const tip = async (user: string) => (await text(["for-each-ref", "--format=%(objectname)", `refs/heads/guest/${user}`])).trim() || null;
  const forkOf = async (head: string) => (await text(["merge-base", "main", head]).catch(() => "")).trim();

  /** Takes a push, and undoes it when it holds something this guest may not send. */
  async function receive(user: string, body: Buffer, mayCode: boolean): Promise<Buffer> {
    checkPush(body, user);
    const previous = await tip(user);
    const answer = await git(["receive-pack", "--stateless-rpc", gitDir], body);
    const head = await tip(user);
    if (!head || head === previous) return answer;
    let problem: string | undefined;
    try {
      const from = await forkOf(head);
      if (!from) problem = "it does not share this project's history";
      else if (from !== head) {
        const branch = await inspect(user, head, from);
        const code = branch.changes.some((c) => kindOf(c.path) === "code");
        problem = branch.problem ?? (code && !mayCode ? "the host has not let you change code" : undefined);
      }
    } catch (error) {
      problem = "it could not be read";
      console.error(`studio: history: ${(error as Error).message}`);
    }
    if (!problem) return answer;
    await git(previous ? ["update-ref", `refs/heads/guest/${user}`, previous] : ["update-ref", "-d", `refs/heads/guest/${user}`]);
    throw new StudioError(`push refused, ${problem}`, 403);
  }

  return {
    dir: gitDir,
    flush,
    /** Call before a change: what someone else did is committed under their own name first. */
    async before(author: Author) {
      if (!pending || pending.user !== author.user) await flush();
    },
    after(author: Author) {
      pending = author;
    },
    get pending() {
      return pending;
    },
    async log(limit = 100): Promise<Entry[]> {
      const raw = await text(["log", `-${limit}`, "--first-parent", "--diff-merges=first-parent", "--name-only", "--format=%x1e%H%x1f%an%x1f%at%x1f%s%x1f", "main"]);
      return raw.split("\x1e").filter(Boolean).map((block) => {
        const [id, by, at, message, names] = block.split("\x1f");
        return { id, by, at: Number(at) * 1000, message, files: (names ?? "").split("\n").filter(Boolean) };
      });
    },
    /** A file before and after one version. */
    async versions(id: string, path: string) {
      return { before: await show(`${known(id)}^`, path), after: await show(id, path) };
    },
    /** Guest names that already have a branch. */
    async users(): Promise<string[]> {
      return (await lines(["for-each-ref", "--format=%(refname:short)", "refs/heads/guest"])).map((name) => name.slice("guest/".length));
    },
    /** What guests have pushed and the host has not decided on. */
    async branches(): Promise<Branch[]> {
      const out: Branch[] = [];
      for (const line of await lines(["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads/guest"])) {
        const [name, head] = line.split(" ");
        const from = await forkOf(head);
        // Already part of main, or unrelated to this project.
        if (from && from !== head) out.push(await inspect(name.slice("guest/".length), head, from));
      }
      return out;
    },
    /** Commits what was just written for a branch as a merge of it, so their next pull is clean. */
    async merged(branch: Branch) {
      pending = null;
      await stage();
      const author = { user: branch.user, name: branch.user };
      const tree = (await text(["write-tree"])).trim();
      const id = (await git(["commit-tree", tree, "-p", "HEAD", "-p", known(branch.head), "-m", clean(`Accept ${branch.user}: ${branch.messages[0] ?? "changes"}`)], undefined, author)).toString("utf8").trim();
      await git(["update-ref", "refs/heads/main", id]);
      await git(["update-ref", "-d", `refs/heads/guest/${branch.user}`]);
    },
    async drop(user: string, head: string) {
      await git(["update-ref", "-d", `refs/heads/guest/${userName(user)}`, known(head)]);
    },
    /** One request of Git's "smart HTTP" protocol. `body` is absent when listing branches. */
    async serve(service: string, user: string, body?: Buffer, mayCode = false): Promise<Buffer> {
      if (!SERVICES.includes(service as Service)) throw new StudioError("no such Git service", 404);
      if (!body) {
        await flush();
        const refs = await git([service, "--stateless-rpc", "--advertise-refs", gitDir]);
        const line = `# service=git-${service}\n`;
        return Buffer.concat([Buffer.from((line.length + 4).toString(16).padStart(4, "0") + line + "0000"), refs]);
      }
      if (body.length > MAX_GIT) throw new StudioError("that push is too large", 413);
      return service === "receive-pack" ? receive(user, body, mayCode) : git([service, "--stateless-rpc", gitDir], body);
    },
  };
}

export type History = Awaited<ReturnType<typeof openHistory>>;
