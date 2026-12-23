import assert from "node:assert/strict";
import { test } from "node:test";
import { validateManifest } from "../src/index.ts";

const valid = () => ({
  name: "grovity",
  id: "cl.example.grovity",
  title: "GS - Grovity",
  icon: "./src/assets/icon.jpg",
  version: "0.0.1",
  engine: "0.1.0",
  app: {
    port: 20092,
    view: {
      width: 600, height: 600,
      "max-width": 601, "max-height": 601, "min-width": 599, "min-height": 599,
      resizable: false,
    },
    capabilities: [] as string[],
  },
});

const errorsFor = (change: (m: any) => void): string => {
  const manifest = valid();
  change(manifest);
  const result = validateManifest(manifest);
  return result.ok ? "" : result.errors.join("\n");
};

test("accepts the sample manifest", () => {
  assert.equal(validateManifest(valid()).ok, true);
});

test("reports typos as unknown fields", () => {
  assert.match(errorsFor((m) => (m.app.view.resizeable = true)), /unknown field: app\.view\.resizeable/);
});

test("rejects paths that leave the project", () => {
  for (const bad of ["../icon.png", "/etc/x.png", "C:\\x.png", "a/../../x.png"]) {
    assert.match(errorsFor((m) => (m.icon = bad)), /icon must be inside/, bad);
  }
  assert.match(errorsFor((m) => (m.build = { outDir: "." })), /outDir/);
});

test("checks sizes, ports and capabilities", () => {
  assert.match(errorsFor((m) => (m.app.view.width = 700)), /above max-width/);
  assert.match(errorsFor((m) => (m.app.port = 80)), /app\.port/);
  assert.match(errorsFor((m) => (m.app.capabilities = ["root"])), /unknown capability/);
});

test("multiplayer needs https and the network capability", () => {
  const errors = errorsFor((m) => (m.multiplayer = { master: "http://master.example.com" }));
  assert.match(errors, /https origin/);
  assert.match(errors, /"network" capability/);
});

test("handles input that is not an object", () => {
  for (const input of [null, 3, "x", []]) assert.equal(validateManifest(input).ok, false);
});
