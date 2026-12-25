import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const base = await mkdtemp(join(tmpdir(), "gse-trust-"));
process.env.GSE_HOME = join(base, "home");
const { changedSinceTrust, isTrusted, keepTrust, trust } = await import("../src/commands/studioProjects.ts");
after(() => rm(base, { recursive: true, force: true }));

test("trust covers the code as it was: other edits ask again, Studio's own do not", async () => {
  const project = join(base, "project");
  await mkdir(join(project, "code"), { recursive: true });
  await mkdir(join(project, "levels"));
  const script = join(project, "code", "a.gse");
  const save = (text: string) => () => writeFile(script, text);
  await save("one")();
  assert.equal(await isTrusted(project), false);
  await trust(project);
  assert.equal(await isTrusted(project), true);

  await writeFile(join(project, "levels", "a.level.json"), "{}");
  await keepTrust(project, "code/a.gse", save("two"));
  assert.equal(await isTrusted(project), true);

  // As a `git pull` would.
  await save("pulled")();
  await writeFile(join(project, "vite.config.ts"), "export default {}");
  assert.deepEqual(await changedSinceTrust(project), ["code/a.gse", "vite.config.ts"]);
  // Saving over it in Studio does not approve what arrived.
  await keepTrust(project, "code/a.gse", save("three"));
  assert.equal(await isTrusted(project), false);
});

test("trust reaches nested folders, links and installed libraries", async () => {
  const project = join(base, "deep");
  const outside = join(base, "elsewhere");
  for (const dir of [join(project, "src", "dist"), join(project, ".gse", "packages", "a"), outside]) await mkdir(dir, { recursive: true });
  await symlink(outside, join(project, "linked"));
  await trust(project);
  await writeFile(join(project, "src", "dist", "x.ts"), "1");
  await writeFile(join(project, "binding.gyp"), "{}");
  await writeFile(join(outside, "y.js"), "1");
  await writeFile(join(project, ".gse", "packages", "a", "z.js"), "1");
  assert.deepEqual(await changedSinceTrust(project), [".gse/packages/a/z.js", "binding.gyp", "linked/y.js", "src/dist/x.ts"]);

  await trust(project);
  // What installing GSE's own libraries writes stays trusted.
  await keepTrust(project, ".gse/", () => writeFile(join(project, ".gse", "packages", "a", "z.js"), "2"));
  assert.equal(await isTrusted(project), true);
});
