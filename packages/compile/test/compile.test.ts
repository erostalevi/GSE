import assert from "node:assert/strict";
import { test } from "node:test";
import { compile, setTunable } from "../src/index.ts";

/** Loads a script the way the engine does, with stand-ins for the built ins. */
export async function load(source: string) {
  const { code, problems } = compile(source, "code/objects/a.gse");
  assert.deepEqual(problems.filter((p) => p.severity === "error"), []);
  const module = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;
  return module.create({ cooldown: (_: string, __: number, run: Function) => run });
}

test("each object gets its own values from one file", async () => {
  const script = await load(`
let hits = 0; // each crate counts its own
let list: number[] = [];
function onHit(amount: number) {
  hits += amount;
  list.push(hits);
}
`);
  const fresh = () => ({ hits: script.initial.hits(), list: script.initial.list() });
  const a = fresh();
  const b = fresh();
  const call = (state: object, value: number) => {
    script.set(state);
    script.functions.onHit(value);
    Object.assign(state, script.get());
  };
  call(a, 1);
  call(b, 5);
  call(a, 1);
  assert.deepEqual([a, b], [{ hits: 2, list: [1, 2] }, { hits: 5, list: [5] }]);
});

test("decorators are read, removed and keep every line in place", async () => {
  const source = `@tunable("Jump height", 100, 600)
const JUMP = 320;

const Style = { walk: "walk", fly: "fly" } as const;
@tunable("Movement", Style)
let movement = Style.walk;

@shared("Scene")
let broken = 0;
@shared("Player") @saved let coins = 0;
@watch("HP") let hp: number = 100;

@every(0.5)
function spark() {}
@cooldown(2) @on("button:jump")
function jump() { return JUMP; }
`;
  const { meta, code, problems } = compile(source, "code/objects/a.gse");
  assert.deepEqual(problems, []);
  assert.deepEqual(meta.variables.map((v) => [v.name, v.scope, v.saved, v.watch]), [
    ["movement", "Object", false, undefined], ["broken", "Scene", false, undefined],
    ["coins", "Player", true, undefined], ["hp", "Object", false, "HP"],
  ]);
  assert.deepEqual(meta.functions.map((f) => [f.name, f.every, f.cooldown, f.on]), [
    ["spark", 0.5, undefined, []], ["jump", undefined, 2, ["button:jump"]],
  ]);
  assert.equal(code.split("\n").findIndex((l) => l.includes("function jump")), 15, "same line as the source");
  const script = await load(source);
  assert.equal(script.functions.jump(), 320);
  script.tune("JUMP", 500);
  assert.equal(script.functions.jump(), 500);
  assert.deepEqual(script.choices.movement(), ["walk", "fly"]);
});

test("saving a tuned value changes only that value", () => {
  const source = `const S = { a: "a", b: "b" } as const;\n@tunable("S", S) let s = S.a;\n@tunable("N") const N = -4; // keep\n`;
  assert.equal(setTunable(source, "a.gse", "N", 7), source.replace("-4", "7"));
  assert.equal(setTunable(source, "a.gse", "s", "b"), source.replace("= S.a", "= S.b"));
  assert.throws(() => setTunable(source, "a.gse", "N", "7; evil()"));
  assert.throws(() => setTunable(source, "a.gse", "missing", 1));
});

test("mistakes are reported where they are", () => {
  const messages = (source: string) => compile(source, "a.gse").problems.map((p) => `${p.line}: ${p.message}`);
  assert.match(messages("let a = 1;\n@shared(\"Nope\") let b = 0;")[0], /^2: @shared needs one of/);
  assert.match(messages("@tunable(\"x\") function f() {}")[0], /cannot be used on a function/);
  assert.match(messages("@sharde let a = 0;")[0], /unknown decorator/);
  assert.match(messages("function onTouhc() {}")[0], /Did you mean "onTouch"/);
  assert.match(messages("function onTick() { document.title = 'x'; }")[0], /cannot touch the page/);
  assert.match(messages("let self = 1;")[0], /built in/);
  assert.match(messages("hit();")[0], /outside a function/);
  assert.match(messages("enum A { b }")[0], /enum is not supported/);
  assert.match(messages("function (")[0], /^1: /);
  assert.deepEqual(messages("function onTick() { const o = { window: 1 }; o.window++; }"), []);
});

test("events a script sends and receives are declared for the editor", () => {
  const source = `@event("Door opened")
const opened = signal<{ coins: number }>();
const shut = signal();

function onTouch() { opened.emit({ coins: 3 }); emit("creak"); }
@on("unlock", "Unlock")
function unlock() {}
@on("button:jump")
function jump() {}
`;
  const { meta, problems, code } = compile(source, "a.gse");
  assert.deepEqual(problems, []);
  assert.deepEqual(meta.emits, [
    { name: "opened", label: "Door opened", declared: true }, { name: "shut", label: "shut", declared: true },
    { name: "creak", label: "creak", declared: false },
  ]);
  assert.deepEqual(meta.listens, [{ name: "onTouch", label: "onTouch", custom: false }, { name: "unlock", label: "Unlock", custom: true }]);
  assert.match(code, /const opened = __gse\.signal\("opened"\)/);
  assert.match(compile("function onTick() { opend.emit(); }", "a.gse").problems[0].message, /no event called "opend"/);
  assert.match(compile("const onTouch = signal();", "a.gse").problems[0].message, /built in event/);
});

test("handler parameters come from the function", () => {
  const { meta } = compile('export function open(target = ref("door"), seconds = 0.5, loud = false) {}', "a.gse");
  assert.deepEqual(meta.functions[0].params, [
    { name: "target", default: "", ref: "door" }, { name: "seconds", default: 0.5 }, { name: "loud", default: false },
  ]);
});
