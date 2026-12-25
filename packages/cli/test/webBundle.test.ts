import assert from "node:assert/strict";
import { test } from "node:test";
import { pageElements, wrapScript } from "../src/core/webBundle.ts";

test("a built module becomes an ordinary script", () => {
  const script = wrapScript("const a = 1;\nawait Promise.resolve(a);\nexport {};\n");
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /document\.currentScript\?\.dataset\.canvas/);
  assert.throws(() => wrapScript('import x from "./other.js";\n'), /one script/);
});

test("page elements a web script cannot carry are named", () => {
  const html = '<head><title>x</title></head><body><!-- <b> --><div id="menu"><button>Go</button></div><canvas id="game"></canvas><script src="m.js"></script></body>';
  assert.deepEqual(pageElements(html), ["div#menu", "button"]);
});
