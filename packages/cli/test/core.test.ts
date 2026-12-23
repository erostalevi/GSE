import assert from "node:assert/strict";
import { test } from "node:test";
import { validateManifest } from "../../schema/src/index.ts";
import { contentSecurityPolicy, toHostConfig } from "../src/core/hostConfig.ts";
import { buildPak } from "../src/core/pak.ts";
import { infoPlist, safeFileName } from "../src/core/plist.ts";
import { manifestFor, packageJsonFor, toJsImports, type Answers } from "../src/core/scaffold.ts";
import { bestCompatible, latestVersion } from "../src/core/semver.ts";

const answers: Answers = {
  name: "demo", title: "A & <B>", id: "com.example.demo", packageManager: "npm", nodeVersion: "22.18.0",
  language: "ts", template: "multiplayer", pace: "turn", width: 600, height: 400, capabilities: [],
  master: "https://master.example.com",
};

test("patch releases are compatible, minor releases are not", () => {
  const available = ["0.1.0", "0.1.3", "0.1.10", "0.2.0", "1.1.9"];
  assert.equal(bestCompatible("0.1.1", available), "0.1.10");
  assert.equal(bestCompatible("0.1.11", available), null);
  assert.equal(bestCompatible("0.3.0", available), null);
  assert.equal(latestVersion(available), "1.1.9");
});

test("generated manifests are valid", () => {
  for (const template of ["single", "multiplayer"] as const) {
    const result = validateManifest(manifestFor({ ...answers, template }, "0.1.0"));
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

test("only multiplayer games get open sockets in the content policy", () => {
  const single = manifestFor({ ...answers, template: "single" }, "0.1.0");
  assert.match(contentSecurityPolicy(single), /connect-src 'self' data: blob:;/);
  assert.match(contentSecurityPolicy(manifestFor(answers, "0.1.0")), /master\.example\.com ws: wss:/);
});

test("host config is shipped without devtools unless asked", () => {
  const manifest = manifestFor(answers, "0.1.0");
  assert.equal(toHostConfig(manifest).devtools, false);
  assert.equal(toHostConfig(manifest, { master: "http://127.0.0.1:1" }).multiplayer?.master, "http://127.0.0.1:1");
});

test("pak footer describes the archive", () => {
  const pak = buildPak(toHostConfig(manifestFor(answers, "0.1.0")), [
    { name: "index.html", data: Buffer.from("hi") },
  ]);
  assert.equal(pak.subarray(-8).toString(), "GSEPAK01");
  assert.equal(Number(pak.readBigUInt64LE(pak.length - 16)), pak.length);
  assert.throws(() => buildPak(toHostConfig(manifestFor(answers, "0.1.0")), []), /index\.html/);
});

test("plist escapes text and asks only for granted devices", () => {
  const plist = infoPlist(manifestFor({ ...answers, capabilities: ["camera"] }, "0.1.0"), "demo");
  assert.match(plist, /A &amp; &lt;B&gt;/);
  assert.match(plist, /NSCameraUsageDescription/);
  assert.doesNotMatch(plist, /NSMicrophoneUsageDescription/);
  assert.equal(safeFileName('../a:b"'), "-a-b-");
});

test("javascript projects import .js files", () => {
  assert.equal(toJsImports(`import a from "../shared/game.ts";`), `import a from "../shared/game.js";`);
  assert.equal(toJsImports(`src="/src/main.ts"`), `src="/src/main.js"`);
  assert.deepEqual(Object.keys(packageJsonFor({ ...answers, language: "js" }).devDependencies as object), ["vite"]);
});
