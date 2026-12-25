import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, createShare, readTicket, seal } from "../src/collab.ts";
import { mergeFile } from "../src/merge.ts";
import { openProject } from "../src/project.ts";
import { createSaver } from "../src/server.ts";

const level = (x: number, rows: string) => JSON.stringify({ objects: [{ id: "a", x }, { id: "b", x: 5 }], rows: [rows] });

test("two people changing different things both keep their work", () => {
  const merged = JSON.parse(mergeFile("levels/a.level.json", level(1, "0,0,0"), level(9, "0,0,0"), level(1, "0,0,3"))!);
  assert.deepEqual(merged, { objects: [{ id: "a", x: 9 }, { id: "b", x: 5 }], rows: ["0,0,3"] });
  const removed = mergeFile("levels/a.level.json", level(1, "0"), JSON.stringify({ objects: [{ id: "a", x: 1 }], rows: ["0"] }), level(2, "0"));
  assert.deepEqual(JSON.parse(removed!).objects, [{ id: "a", x: 2 }]);
  assert.equal(mergeFile("code/a.gse", "a\nb\nc", "A\nb\nc", "a\nb\nC"), "A\nb\nC");
  assert.equal(mergeFile("code/a.gse", "a\nb", "a\nmine", "a\ntheirs"), null);
  assert.equal(mergeFile("code/a.gse", "a", "new\na", "a\nlast"), "new\na\nlast");
});

let root: string;
let share: ReturnType<typeof createShare>;
let saver: ReturnType<typeof createSaver>;

before(async () => {
  root = await mkdtemp(join(tmpdir(), "gse-collab-"));
  await mkdir(join(root, "code", "objects"), { recursive: true });
  await writeFile(join(root, "code", "objects", "a.gse"), "function onLoad() {}\n");
  await writeFile(join(root, "package.json"), "{}");
  const project = await openProject(root);
  saver = createSaver(project);
  share = createShare(project, saver, () => {});
});

after(async () => {
  share.close();
  await rm(root, { recursive: true, force: true });
});

/** The invite's addresses are the machine's own, so a test can use them. */
const local = (code: string) => {
  const ticket = readTicket(code);
  return `gse1.${Buffer.from(JSON.stringify({ ...ticket, h: ["127.0.0.1"] })).toString("base64url")}`;
};
const data = (text: string) => Buffer.from(text).toString("base64");
const script = () => readFile(join(root, "code", "objects", "a.gse"), "utf8");

test("a guest without code access cannot change scripts or leave the game files", async () => {
  const guest = await connect(local(await share.invite("ana", false, 1)));
  await assert.rejects(guest.call("write", { path: "code/objects/a.gse", data: data("x") }), /not let you/);
  await assert.rejects(guest.call("read", { path: "package.json" }), /not a file/);
  await assert.rejects(guest.call("write", { path: "../out.json", data: data("{}") }), /not a file/);
  await assert.rejects(guest.call("play"), /no such request/);
});

test("a guest's script change waits for the host", async () => {
  const code = local(await share.invite("bo", true, 1));
  const guest = await connect(code);
  // A guest's page says what it started from, after reading it.
  await guest.call("read", { path: "code/objects/a.gse" });
  const base = saver.remember("function onLoad() {}\n");
  assert.deepEqual(await guest.call("write", { path: "code/objects/a.gse", data: data("function onUse() {}\n"), base }), { held: true });
  assert.equal(await script(), "function onLoad() {}\n");
  const read = await guest.call<{ data: string }>("read", { path: "code/objects/a.gse" });
  assert.equal(Buffer.from(read.data, "base64").toString(), "function onUse() {}\n");
  const [change] = (await share.status()).held;
  await share.review(change.invite, change.path, true, change.version);
  assert.equal(await script(), "function onUse() {}\n");
  assert.equal((await share.status()).held.length, 0);
});

test("forged, replayed and revoked messages are refused", async () => {
  const code = local(await share.invite("cy", false, 1));
  const ticket = readTicket(code);
  const post = (body: Buffer) => fetch(`http://127.0.0.1:${ticket.p}/collab`, { method: "POST", headers: { "x-gse-invite": ticket.i }, body: new Uint8Array(body) });
  const message = seal(Buffer.from(ticket.k, "base64url"), `req:${ticket.i}`, { op: "poll", rid: "1", at: Date.now() });
  assert.equal((await post(message)).status, 200);
  assert.equal((await post(message)).status, 403);
  assert.equal((await post(seal(Buffer.alloc(32), `req:${ticket.i}`, { op: "poll", rid: "2", at: Date.now() }))).status, 403);
  const guest = await connect(code);
  share.revoke(ticket.i);
  await assert.rejects(guest.call("poll"), /refused/);
  assert.throws(() => readTicket("hello"), /not an invite/);
});

test("saves from a stale copy are merged, and clashes are refused", async () => {
  const path = "code/objects/a.gse";
  await saver.write(path, Buffer.from("one\ntwo\nthree"));
  const base = saver.remember("one\ntwo\nthree");
  await saver.write(path, Buffer.from("ONE\ntwo\nthree"), base);
  await saver.write(path, Buffer.from("one\ntwo\nTHREE"), base);
  assert.equal(await script(), "ONE\ntwo\nTHREE");
  await assert.rejects(saver.write(path, Buffer.from("uno\ntwo\nthree"), base), /changed at the same place/);
});

test("the host accepts only what they read, and never over newer work", async () => {
  const path = "code/objects/a.gse";
  await saver.write(path, Buffer.from("start\n"));
  const guest = await connect(local(await share.invite("di", true, 1)));
  const send = (text: string, base?: string) => guest.call("write", { path, data: data(text), ...(base && { base }) });
  const base = saver.remember("start\n");
  await send("harmless\n", base);
  const seen = (await share.status()).held.find((c) => c.by === "di")!;
  await send("swapped\n", base);
  await assert.rejects(share.review(seen.invite, path, true, seen.version), /read the new version/);
  assert.equal(await script(), "start\n");
  await share.review(seen.invite, path, false, (await share.status()).held.find((c) => c.by === "di")!.version);

  await send("guest\n");
  await saver.write(path, Buffer.from("host's new work\n"));
  const blind = (await share.status()).held.find((c) => c.by === "di")!;
  await assert.rejects(share.review(blind.invite, path, true, blind.version), /changed since/);
  assert.equal(await script(), "host's new work\n");
  await share.review(blind.invite, path, false, blind.version);
});

test("two different values for one thing are refused, not picked", () => {
  const width = (n: number) => JSON.stringify({ width: n });
  assert.equal(mergeFile("levels/a.level.json", width(10), width(20), width(30)), null);
  assert.equal(mergeFile("levels/a.level.json", level(1, "0,0"), level(1, "5,0"), level(1, "6,0")), null);
});

test("a link planted in a project is never written through", async () => {
  const outside = join(root, "..", `gse-outside-${process.pid}`);
  await writeFile(outside, "mine");
  await symlink(outside, join(root, "code", "objects", "a.gse.saving"));
  await saver.write("code/objects/a.gse", Buffer.from("changed"));
  assert.equal(await readFile(outside, "utf8"), "mine");
  await rm(join(root, "code", "objects", "a.gse.saving"));
  await rm(outside);
});

test("an oversized file is refused before it is held or remembered", async () => {
  const guest = await connect(local(await share.invite("bea", true, 1)));
  const huge = Buffer.alloc(9 * 1024 * 1024, 32).toString("base64");
  await assert.rejects(guest.call("write", { path: "code/objects/a.gse", data: huge }), /too large/);
  await assert.rejects(guest.call("write", { path: "levels/main.level.json", data: huge }), /too large/);
});
