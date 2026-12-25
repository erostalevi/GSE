import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openProject } from "../src/project.ts";
import { startStudio } from "../src/server.ts";

const sample = join(import.meta.dirname, "../../../samples/brawler");

async function copy() {
  const dir = await mkdtemp(join(tmpdir(), "gse-studio-"));
  for (const folder of ["levels", "objects", "input", "sheets", "fx", "code", "assets"]) {
    await cp(join(sample, folder), join(dir, folder), { recursive: true });
  }
  await writeFile(join(dir, "package.json"), "{}");
  return dir;
}

test("the brawler has no problems", async () => {
  const project = await openProject(await copy());
  const { problems, files } = await project.overview();
  assert.deepEqual(problems, []);
  assert.ok(files.includes("levels/arena.level.json"));
});

test("each object lists the events it can receive and the ones it sends", async () => {
  const { events } = await (await openProject(await copy())).overview();
  assert.deepEqual(events.spring.emits, [{ name: "bounced", label: "Bounced", declared: true }]);
  assert.deepEqual(events.spring.listens.filter((e) => e.handled).map((e) => e.name), ["onTouch"]);
  assert.deepEqual(events.hero.listens.map((e) => e.name), ["onLoad", "onStart", "onTick", "onDestroy", "onTouch", "onLeft", "onUse", "onClick", "onOverlap", "onLand", "onBump", "onAnimationEnd", "onOutOfBounds"]);
});

test("only game files can be read or written, and data is checked", async () => {
  const dir = await copy();
  const project = await openProject(dir);
  for (const path of ["package.json", "../x.gse", "code/../package.json", "src/main.ts", "assets/a.html", "code/.env.gse", "/etc/passwd", "levels/a.json"]) {
    await assert.rejects(project.write(path, "{}"), /not a file Studio can use/, path);
  }
  const outside = await mkdtemp(join(tmpdir(), "gse-outside-"));
  await symlink(outside, join(dir, "code/out"));
  await assert.rejects(project.write("code/out/a.gse", ""), /outside the project/);
  await assert.rejects(project.write("levels/bad.level.json", '{"format":1}'), /width/);
});

test("add object code creates stubs, links them and keeps an existing file", async () => {
  const dir = await copy();
  const project = await openProject(dir);
  const path = await project.addObjectCode({ level: "arena", id: "spring-1" });
  assert.equal(path, "code/objects/spring-1.gse");
  const source = (await project.read(path)).toString();
  assert.match(source, /function onTouch\(other\) \{\}/);
  assert.match((await readFile(join(dir, "levels/arena.level.json"), "utf8")), /"code":"objects\/spring-1"/);
  await project.write(path, "function onLoad() {}\n");
  await project.addObjectCode({ level: "arena", id: "spring-1" });
  assert.equal((await project.read(path)).toString(), "function onLoad() {}\n");
  assert.deepEqual((await project.overview()).problems, []);
});

test("saving a tuned value edits the script", async () => {
  const project = await openProject(await copy());
  await project.tune("code/objects/spring.gse", "POWER", 500);
  assert.match((await project.read("code/objects/spring.gse")).toString(), /const POWER = 500;/);
});

test("the service needs the token, its own origin and its own host name", async () => {
  const dir = await copy();
  let trusted = false;
  let started = 0;
  const studio = await startStudio({
    root: dir, ui: join(dir, "assets"),
    trusted: async () => trusted,
    trust: async () => void (trusted = true),
    play: async () => (started++, { url: "http://127.0.0.1:1/", stop() {} }),
  });
  try {
    const call = (path: string, headers: Record<string, string> = {}, method = "GET") => fetch(studio.origin + path, { method, headers });
    assert.equal((await call("/api/project")).status, 403);
    assert.equal((await call("/api/session", { origin: studio.origin, "x-gse-token": "0".repeat(64) }, "POST")).status, 403);
    assert.equal((await call("/api/session", { origin: "http://127.0.0.1:1", "x-gse-token": studio.token }, "POST")).status, 403);
    const session = await call("/api/session", { origin: studio.origin, "x-gse-token": studio.token }, "POST");
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    assert.match(session.headers.get("set-cookie")!, /HttpOnly; SameSite=Strict/);
    assert.equal((await call("/api/project", { cookie })).status, 200);
    assert.equal((await call("/api/file?path=package.json", { cookie })).status, 403);
    assert.equal((await call("/api/play", { cookie, origin: "http://127.0.0.1:1" }, "POST")).status, 403);
    assert.equal((await call("/api/play", { cookie, origin: studio.origin }, "POST")).status, 409);
    assert.equal(started, 0, "nothing runs before the project is trusted");
    await call("/api/trust", { cookie, origin: studio.origin }, "POST");
    assert.equal((await call("/api/play", { cookie, origin: studio.origin }, "POST")).status, 200);
    const status = await new Promise<number>((resolve) =>
      request(`${studio.origin}/api/project`, { headers: { host: "evil.example", cookie } }, (r) => (r.resume(), resolve(r.statusCode!))).end());
    assert.equal(status, 403);
  } finally {
    await studio.close();
  }
});

test("drawings are checked, listed, and a sheet naming a missing one is a problem", async () => {
  const project = await openProject(await copy());
  const drawing = { format: 1, kind: "pixels", width: 1, height: 1, palette: { a: "#ffffff" }, layers: { l: { name: "l" } }, layerOrder: ["l"], frames: { f: { cels: {} } }, frameOrder: ["f"] };
  await assert.rejects(project.write("art/dot.art.json", JSON.stringify({ ...drawing, width: 9999 })), /width/);
  await project.write("sheets/dot.sheet.json", JSON.stringify({ format: 1, images: ["art/dot.art.json"], frames: [{ i: 0, x: 0, y: 0, w: 1, h: 1 }], clips: {} }));
  assert.ok((await project.overview()).problems.some((p) => p.message === "art/dot.art.json is missing"));
  await project.write("art/dot.art.json", JSON.stringify(drawing));
  const { problems, files } = await project.overview();
  assert.deepEqual(problems, []);
  assert.ok(files.includes("art/dot.art.json"));
});

test("painted cels may be large, but must be pictures of a sane size", async () => {
  const project = await openProject(await copy());
  const png = (side: number, extra = 0) => {
    const data = Buffer.alloc(24 + extra);
    data.writeUInt32BE(0x89504e47, 0);
    data.writeUInt32BE(side, 16);
    data.writeUInt32BE(side, 20);
    return data;
  };
  await project.write("art/big/a.png", png(1024, 9 * 1024 * 1024));
  await assert.rejects(project.write("art/big/b.png", png(5000)), /larger than 4096/);
  await assert.rejects(project.write("art/big/c.png", Buffer.from("not a picture at all, not at all")), /not a PNG/);
  await assert.rejects(project.write("art/big/d.png", png(16, 33 * 1024 * 1024)), /too large/);
  await assert.rejects(project.write("assets/big.png", png(16, 9 * 1024 * 1024)), /too large/);
  await assert.rejects(project.write("art/a.png", png(16)), /not a file/);
});

test("exports only land in the sheet's export folder", async () => {
  const dir = await copy();
  const project = await openProject(dir);
  const name = (await project.files()).find((f) => f.startsWith("sheets/"))!.slice("sheets/".length, -".sheet.json".length);
  assert.equal(await project.exportFile("sheet", name, "frame-1.png", Buffer.from("x")), `exports/${name}/frame-1.png`);
  assert.equal(await readFile(join(dir, "exports", name, "frame-1.png"), "utf8"), "x");
  for (const file of ["../a.png", "a/b.png", "a.js", ".png"]) await assert.rejects(project.exportFile("sheet", name, file, Buffer.from("x")), /not a name/, file);
  await assert.rejects(project.exportFile("sheet", "../levels", "a.png", Buffer.from("x")), /no such sheet/);
  assert.ok(!(await project.files()).some((f) => f.startsWith("exports/")), "history and games never see them");
  const outside = await mkdtemp(join(tmpdir(), "gse-outside-"));
  await rm(join(dir, "exports"), { recursive: true });
  await symlink(outside, join(dir, "exports"));
  await assert.rejects(project.exportFile("sheet", name, "a.png", Buffer.from("x")), /outside the project/);
});

test("songs export sound and MIDI files only", async () => {
  const project = await openProject(await copy());
  await project.write("fx/tune.music.json", JSON.stringify({ format: 1, bpm: 100 }));
  assert.equal(await project.exportFile("song", "tune", "tune-full.wav", Buffer.alloc(40 * 1024 * 1024)), "exports/tune/tune-full.wav");
  assert.equal(await project.exportFile("song", "tune", "tune.mid", Buffer.from("x")), "exports/tune/tune.mid");
  await assert.rejects(project.exportFile("song", "tune", "a.png", Buffer.from("x")), /not a name/);
  await assert.rejects(project.exportFile("song", "none", "a.mid", Buffer.from("x")), /no such song/);
});

test("opening a project deletes cels nothing uses, and nothing else", async () => {
  const project = await openProject(await copy());
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(8, 16);
  png.writeUInt32BE(8, 20);
  for (const path of ["art/p/used.png", "art/p/old.png", "art/broken/kept.png", "art/nobody/kept.png"]) await project.write(path, png);
  await project.write("art/p.art.json", JSON.stringify({ format: 1, kind: "raster", width: 8, height: 8, layers: { l: {} }, layerOrder: ["l"], frames: { f: { cels: { l: { image: "art/p/used.png" } } } }, frameOrder: ["f"] }));
  await assert.rejects(project.write("art/broken.art.json", "{"));
  assert.equal(await project.prune(), 1);
  const left = (await project.files()).filter((f) => f.endsWith(".png") && f.startsWith("art/"));
  assert.deepEqual(left, ["art/broken/kept.png", "art/nobody/kept.png", "art/p/used.png"]);
  // Writing a drawing that names a cel that was set aside, as a restore does, brings it back.
  await project.write("art/p.art.json", (await project.read("art/p.art.json")).toString("utf8").replace("used.png", "old.png"));
  assert.ok((await project.files()).includes("art/p/old.png"));
});
