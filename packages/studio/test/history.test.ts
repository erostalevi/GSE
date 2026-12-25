import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { checkPush, userName } from "../src/history.ts";
import { startGuest, startStudio } from "../src/server.ts";

const exec = promisify(execFile);
const ui = tmpdir();
let base: string, root: string, clone: string;
let host: Awaited<ReturnType<typeof startStudio>>;

before(async () => {
  base = await mkdtemp(join(tmpdir(), "gse-history-"));
  root = join(base, "project");
  clone = join(base, "clone");
  await mkdir(join(root, "code", "objects"), { recursive: true });
  await writeFile(join(root, "code", "objects", "a.gse"), "function onLoad() {}\n");
  await writeFile(join(root, "notes.env"), "SECRET=1\n");
  host = await startStudio({ root, ui, history: join(base, "history.git"), trusted: async () => true, trust: async () => {}, play: async () => ({ url: "", stop() {} }) });
});

after(async () => {
  await host.close();
  await rm(base, { recursive: true, force: true });
});

/** The page's side of a running Studio. */
async function page(studio: { origin: string; token: string }) {
  const first = await fetch(`${studio.origin}/api/session`, { method: "POST", headers: { origin: studio.origin, "x-gse-token": studio.token } });
  const cookie = first.headers.get("set-cookie")!.split(";")[0];
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${studio.origin}/api/${path}`, { method, headers: { origin: studio.origin, cookie }, body: typeof body === "string" ? body : body && JSON.stringify(body) });
    const value = (await response.json()) as T & { error?: string };
    if (!response.ok) throw new Error(value.error);
    return value;
  };
}

const local = (code: string) => {
  const ticket = JSON.parse(Buffer.from(code.slice(5), "base64url").toString("utf8")) as { h: string[] };
  return `gse1.${Buffer.from(JSON.stringify({ ...ticket, h: ["127.0.0.1"] })).toString("base64url")}`;
};

interface History {
  log: { id: string; by: string; files: string[] }[];
  pushed: { user: string; head: string }[];
}

test("names become branch-safe, and a push may only move its own branch", () => {
  assert.equal(userName("Ana María!"), "ana-maria");
  assert.equal(userName("../.."), "guest");
  const line = (ref: string) => {
    const command = `${"0".repeat(40)} ${"a".repeat(40)} ${ref}\0report-status\n`;
    return Buffer.from((command.length + 4).toString(16).padStart(4, "0") + command + "0000PACK");
  };
  checkPush(line("refs/heads/guest/ana"), "ana");
  for (const ref of ["refs/heads/main", "refs/heads/guest/bo", "refs/heads/guest/ana/x", "refs/tags/v1"]) {
    assert.throws(() => checkPush(line(ref), "ana"), /only push/);
  }
  assert.throws(() => checkPush(Buffer.from("zzzz"), "ana"), /only push/);
});

test("changes are recorded under who made them, and can be put back", async () => {
  const api = await page(host);
  const script = "code/objects/a.gse";
  await api("PUT", `file?path=${script}`, "function onUse() {}\n");
  const guest = await startGuest({ ui, invite: local((await api<{ code: string }>("POST", "invite", { name: "Bo", code: false, hours: 1 })).code) });
  const bo = await page(guest);
  await bo("PUT", "file?path=code/shared.txt", "hello").catch(() => {});
  await bo("PUT", "file?path=assets/note.txt", "from bo");
  const { log } = await api<History>("GET", "history");
  assert.deepEqual(log.slice(0, 2).map((e) => [e.by, e.files]), [["Bo", ["assets/note.txt"]], ["host", [script]]]);
  assert.ok(!log.some((e) => e.files.includes("notes.env")));
  await api("POST", "restore", { id: log.at(-1)!.id, path: script });
  assert.equal(await readFile(join(root, script), "utf8"), "function onLoad() {}\n");
  await guest.close();
});

test("a guest clones and pushes with Git; nothing changes until the host accepts", async () => {
  const api = await page(host);
  const guest = await startGuest({ ui, invite: local((await api<{ code: string }>("POST", "invite", { name: "cy", code: true, hours: 1 })).code) });
  const { git } = await (await page(guest))<{ git: { url: string; password: string } }>("GET", "collab");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
  const run = (args: string[], cwd = clone) => exec("git", args, { cwd, env });
  await assert.rejects(run(["clone", git.url.replace("studio@", "studio:wrong@"), clone], base));
  await run(["clone", git.url.replace("studio@", `studio:${git.password}@`), clone], base);
  await writeFile(join(clone, "code", "objects", "a.gse"), "function onHit() {}\n");
  await run(["commit", "-qam", "hit"]);
  await assert.rejects(run(["push", "origin", "HEAD:main"]));
  await run(["push", "-q", "origin", "HEAD:guest/cy"]);
  assert.equal(await readFile(join(root, "code", "objects", "a.gse"), "utf8"), "function onLoad() {}\n");

  const [push] = (await api<History>("GET", "history")).pushed;
  assert.equal(push.user, "cy");
  await api("POST", "incoming", { user: "cy", head: push.head, accept: true });
  assert.equal(await readFile(join(root, "code", "objects", "a.gse"), "utf8"), "function onHit() {}\n");
  assert.equal((await api<History>("GET", "history")).pushed.length, 0);
  await run(["pull", "-q", "--ff-only", "origin", "main"]);
  await guest.close();
});

test("a guest without code access, or only looking, cannot push code or anything", async () => {
  const api = await page(host);
  for (const [name, readOnly, expected] of [["di", false, /guest\/di/], ["eve", true, /./]] as const) {
    const guest = await startGuest({ ui, invite: local((await api<{ code: string }>("POST", "invite", { name, code: false, readOnly, hours: 1 })).code) });
    const { git } = await (await page(guest))<{ git: { url: string; password: string } }>("GET", "collab");
    const folder = join(base, name);
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
    await exec("git", ["clone", git.url.replace("studio@", `studio:${git.password}@`), folder], { env });
    await writeFile(join(folder, "code", "objects", "a.gse"), "function onTouch() {}\n");
    await exec("git", ["commit", "-qam", "sneak"], { cwd: folder, env });
    await assert.rejects(exec("git", ["push", "origin", `HEAD:guest/${name}`], { cwd: folder, env }), expected);
    assert.equal((await api<History>("GET", "history")).pushed.length, 0);
    if (readOnly) await assert.rejects((await page(guest))("PUT", "file?path=assets/x.txt", "no"), /look/);
    await guest.close();
  }
});

test("a push that could harm the host is refused and leaves History working", async () => {
  const api = await page(host);
  await api("PUT", "file?path=assets/hero.txt", "hero");
  const guest = await startGuest({ ui, invite: local((await api<{ code: string }>("POST", "invite", { name: "mal", code: true, hours: 1 })).code) });
  const { git } = await (await page(guest))<{ git: { url: string; password: string } }>("GET", "collab");
  await api("GET", "history");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "x", GIT_AUTHOR_EMAIL: "x@x", GIT_COMMITTER_NAME: "x", GIT_COMMITTER_EMAIL: "x@x" };
  const folder = join(base, "mal");
  await exec("git", ["clone", git.url.replace("studio@", `studio:${git.password}@`), folder], { env });
  const run = (...args: string[]) => exec("git", ["-c", "core.ignorecase=false", ...args], { cwd: folder, env });
  const attempts: [() => Promise<unknown>, RegExp][] = [
    [() => writeFile(join(folder, "x.sh"), "boo"), /not a file Studio edits/],
    [() => symlink("/etc/hosts", join(folder, "assets", "link.txt")), /not a plain file/],
    [() => run("mv", "-f", "assets/hero.txt", "assets/Hero.txt"), /capitals/],
    [() => writeFile(join(folder, "assets", "big.txt"), "a".repeat(9 * 1024 * 1024)), /too large/],
  ];
  for (const [make, why] of attempts) {
    await run("reset", "-q", "--hard", "origin/main");
    await make();
    await run("add", "-A");
    await run("commit", "-qm", "bad\x1f\x1etitle");
    await assert.rejects(run("push", "-f", "origin", "HEAD:guest/mal"), why);
    assert.equal((await api<History>("GET", "history")).pushed.length, 0);
  }
  assert.equal(await readFile(join(root, "assets", "hero.txt"), "utf8"), "hero");
  await guest.close();
});

test("going back keeps what was there as a version of its own", async () => {
  const api = await page(host);
  const path = "code/objects/back.gse";
  await api("PUT", `file?path=${path}`, "one");
  const first = (await api<History>("GET", "history")).log[0].id;
  await api("PUT", `file?path=${path}`, "two");
  await api("POST", "restore", { id: first, path });
  const [, newest] = (await api<History>("GET", "history")).log;
  const { after } = await api<{ after: string }>("GET", `version?id=${newest.id}&path=${path}`);
  assert.equal(after, "two");
});
