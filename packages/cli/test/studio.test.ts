import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("Studio templates make projects without problems", async () => {
  const home = await mkdtemp(join(tmpdir(), "gse-new-"));
  process.env.GSE_HOME = join(home, "gse-home");
  const { createProject, checkProject, isTrusted } = await import("../src/commands/studioProjects.ts");
  const { openProject } = await import("../../studio/src/project.ts");
  for (const template of ["starter", "arena"]) {
    const folder = await createProject(`my-${template}`, template, home);
    assert.deepEqual((await (await openProject(folder)).overview()).problems, []);
    assert.equal(await checkProject(folder), folder);
    assert.ok(await isTrusted(folder));
    assert.ok(!existsSync(join(folder, ".gse")));
    assert.equal(JSON.parse(await readFile(join(folder, "manifest.gse.json"), "utf8")).name, `my-${template}`);
  }
  await assert.rejects(createProject("../x", "arena", home), /lower case/);
  await assert.rejects(createProject("my-arena", "arena", home), /already exists/);
  await assert.rejects(checkProject(home), /no GSE project/);
  await rm(home, { recursive: true, force: true });
});
