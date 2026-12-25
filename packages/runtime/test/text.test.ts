import assert from "node:assert/strict";
import { test } from "node:test";
import { wrapText } from "../src/text.ts";

const width = (text: string) => text.length;

test("text wraps at spaces, keeps its own breaks and cuts words that cannot fit", () => {
  assert.deepEqual(wrapText("the old bell rings twice", 9, width), ["the old", "bell", "rings", "twice"]);
  assert.deepEqual(wrapText("one\ntwo", 9, width), ["one", "two"]);
  assert.deepEqual(wrapText("abcdefgh ij", 3, width), ["abc", "def", "gh", "ij"]);
  assert.deepEqual(wrapText("ab", 0, width), ["a", "b"]);
});
