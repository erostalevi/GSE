import assert from "node:assert/strict";
import { test } from "node:test";
import { cliForEngine, confirmInstall, version } from "../src/adapters/install.ts";

const [major, minor, patch] = version.split(".").map(Number);
const newer = `${major}.${minor}.${patch + 1}`;

function source(fail = false) {
  const installs: string[] = [];
  return {
    installs,
    installed: () => [],
    released: () => [newer],
    install: (wanted: string) => {
      if (fail) throw new Error("boom");
      installs.push(wanted);
    },
  };
}

test("a new release is installed only after a yes", async () => {
  const no = source();
  assert.equal(await cliForEngine(version, async () => false, no), null);
  assert.deepEqual(no.installs, []);
  const yes = source();
  assert.match((await cliForEngine(version, async () => true, yes))!, new RegExp(newer.replaceAll(".", "\\.")));
  assert.deepEqual(yes.installs, [newer]);
});

test("a failed install keeps the current version", async () => {
  assert.equal(await cliForEngine(version, async () => true, source(true)), null);
});

test("without a terminal nothing is approved", async () => {
  if (!process.stdin.isTTY) assert.equal(await confirmInstall(newer), false);
});
