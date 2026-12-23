import assert from "node:assert/strict";
import { test } from "node:test";
import { decode, encode } from "../src/codec.ts";
import { applyPatch, diff, interpolate } from "../src/delta.ts";
import { isAllowedServerUrl, parseServerEntry, serverOfCode } from "../src/protocol.ts";
import { createChooser, score } from "../src/selection.ts";

const state = { p: { a: { x: 1.5, y: -3, alive: true, name: "ñ" } }, list: [1, 2, 300000], empty: null };

test("codec round trip and hostile input", () => {
  assert.deepEqual(decode(encode(state)), state);
  assert.throws(() => decode(encode(state).subarray(0, 5)));
  assert.throws(() => decode(Uint8Array.from([6, 255, 255, 255, 255, 127])));
  const hostile = decode(encode(JSON.parse('{"__proto__":{"polluted":1}}')));
  assert.equal(({} as any).polluted, undefined);
  assert.equal(Object.getPrototypeOf(hostile), Object.prototype);
});

test("delta rebuilds the new state and is empty when nothing changed", () => {
  const next = { p: { a: { x: 2, y: -3, alive: true, name: "ñ" }, b: { x: 0 } }, list: [1, 2] };
  assert.deepEqual(applyPatch(state, diff(state, next)!), next);
  assert.equal(diff(state, structuredClone(state)), null);
  assert.deepEqual(interpolate({ x: 0, s: "a" }, { x: 10, s: "b" }, 0.25), { x: 2.5, s: "b" });
});

test("only encrypted or local addresses are accepted", () => {
  for (const ok of ["wss://a.example.com", "ws://192.168.1.4:1", "ws://127.0.0.1:2", "ws://pc.local"]) {
    assert.ok(isAllowedServerUrl(ok), ok);
  }
  for (const bad of ["ws://example.com", "http://a.com", "wss://u:p@a.com", "ws://172.32.0.1", "javascript:1"]) {
    assert.ok(!isAllowedServerUrl(bad), bad);
  }
  assert.equal(parseServerEntry({ id: "a", name: "A", urls: ["ws://example.com"] }), null);
  assert.equal(serverOfCode("us-east-ABC123"), "us-east");
});

test("score prefers steady and complete replies", () => {
  const steady = score({ samples: [50, 50, 50], sent: 3 });
  assert.ok(steady < score({ samples: [20, 50, 120], sent: 3 }));
  assert.ok(steady < score({ samples: [50], sent: 3 }));
  assert.equal(score({ samples: [], sent: 3 }), Infinity);
});

test("switching needs a clear and repeated win, except when the current one dies", () => {
  const chooser = createChooser();
  const update = (a: number, b: number) => chooser.update(new Map([["a", a], ["b", b]]));
  assert.equal(update(100, 120), "a");
  assert.equal(update(100, 90), "a");
  assert.equal(update(100, 40), "a");
  assert.equal(update(100, 40), "a");
  assert.equal(update(100, 40), "b");
  assert.equal(update(10, Infinity), "a");
  assert.equal(update(Infinity, Infinity), null);
});
