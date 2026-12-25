import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));

function temp(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "gse-release-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("asking for a version that has no tag installs nothing", () => {
  temp((home) => {
    const repo = join(home, "repo");
    mkdirSync(repo);
    writeFileSync(join(repo, "package.json"), JSON.stringify({ version: "9.9.9" }));
    execFileSync("git", ["init", "--quiet", repo]);
    for (const args of [["--version", "9.9.9"], ["--version"]]) {
      const result = spawnSync(process.execPath, [join(root, "install.mjs"), ...args], {
        encoding: "utf8",
        env: { ...process.env, GSE_HOME: home, GSE_NO_PATH: "1", GSE_NO_APP: "1" },
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /there is no release/);
    }
    assert.ok(!existsSync(join(home, "versions", "9.9.9")));
  });
});

test("setting the version keeps Cargo.lock in step, also with Windows line endings", () => {
  temp((dir) => {
    for (const path of ["package.json", "packages", "samples", "host/Cargo.toml", "host/Cargo.lock"]) {
      cpSync(join(root, path), join(dir, path), {
        recursive: true,
        filter: (from) => !/[\\/](node_modules|dist|release|assets)$/.test(from),
      });
    }
    const lock = join(dir, "host", "Cargo.lock");
    writeFileSync(lock, readFileSync(lock, "utf8").replace(/\r?\n/g, "\r\n"));
    execFileSync(process.execPath, [join(root, "scripts", "set-version.mjs"), "7.8.9"], { cwd: dir });
    assert.match(readFileSync(lock, "utf8"), /name = "gse-host"\r\nversion = "7\.8\.9"/);
  });
});
