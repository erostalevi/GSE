/**
 * GSE script (`.gse`) to JavaScript: TypeScript with decorators on top-level declarations.
 *
 * Each object gets its own copy of the variables without the author doing anything: the
 * file becomes a factory, and the engine loads an object's values before calling one of
 * its functions and stores them afterwards. Code is otherwise left as written, on the
 * same lines, so errors point at the right place.
 */
import { stripTypeScriptTypes } from "node:module";
import ts from "ts-parser";

export const EVENTS = [
  "onLoad", "onStart", "onTick", "onDestroy", "onTouch", "onLeft", "onUse", "onClick", "onOverlap", "onLand", "onBump",
  "onAnimationEnd", "onOutOfBounds",
] as const;
export const SCOPES = ["Object", "Type", "Group", "Player", "Scene", "Global"] as const;
export type Scope = (typeof SCOPES)[number];

/** What scripts may use without importing. */
export const BUILTINS = [
  "self", "level", "time", "dt", "emit", "random", "destroy", "after", "sound", "effect", "shake", "button", "pressed", "released", "axis", "approach", "pointer", "hud", "freeze", "ref", "signal",
] as const;

export interface Problem {
  file: string;
  line: number;
  column: number;
  message: string;
  severity: "error" | "warning";
}

export interface Tunable {
  name: string;
  label: string;
  kind: "number" | "boolean" | "choice" | "text";
  value: unknown;
  min?: number;
  max?: number;
  fallback?: unknown;
  choices?: unknown[];
  /** Where the value is written in the source, to save a new one. */
  range: [number, number];
}

export interface Variable {
  name: string;
  scope: Scope;
  group?: string;
  saved: boolean;
  local: boolean;
  watch?: string;
}

export interface FunctionInfo {
  name: string;
  line: number;
  params: { name: string; default: unknown; ref?: string }[];
  exported: boolean;
  every?: number;
  cooldown?: number;
  on: string[];
}

/** An event a script sends. `declared` ones have a name in the file; others are plain emit("..."). */
export interface Emitted {
  name: string;
  label: string;
  declared: boolean;
}

export interface ScriptMeta {
  file: string;
  variables: Variable[];
  functions: FunctionInfo[];
  tunables: Tunable[];
  emits: Emitted[];
  /** Events this script has a function for: built-in ones by name, custom ones with @on. */
  listens: { name: string; label: string; custom: boolean }[];
}

export interface Compiled {
  code: string;
  meta: ScriptMeta;
  problems: Problem[];
}

const VARIABLE_DECORATORS = ["shared", "saved", "tunable", "watch", "local", "synced"];
const FUNCTION_DECORATORS = ["every", "cooldown", "on"];
const FORBIDDEN: Record<string, string> = {
  document: "scripts cannot touch the page; use emit, sound or effect",
  window: "scripts cannot touch the window",
  fetch: "scripts cannot use the network",
  localStorage: "use @saved to keep a value",
  setTimeout: "use after(seconds, function), which works with pause and replay",
  setInterval: "use @every(seconds)",
};

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Replaces ranges, keeping the number of lines. */
function applyEdits(source: string, edits: Edit[]): string {
  let out = source;
  for (const { start, end, text } of [...edits].sort((a, b) => b.start - a.start)) {
    const newlines = (source.slice(start, end).match(/\n/g)?.length ?? 0) - (text.match(/\n/g)?.length ?? 0);
    out = out.slice(0, start) + text + "\n".repeat(Math.max(0, newlines)) + out.slice(end);
  }
  return out;
}

const blank = (source: string, start: number, end: number): Edit => ({
  start, end, text: source.slice(start, end).replace(/[^\n]/g, " "),
});

function literal(node: ts.Expression): { value: unknown } | null {
  if (ts.isNumericLiteral(node)) return { value: Number(node.text) };
  if (ts.isStringLiteralLike(node)) return { value: node.text };
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) {
    return { value: -Number(node.operand.text) };
  }
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return literal(node.expression);
  return null;
}

/** Small typos in event names, such as "touhc". */
function near(a: string, b: string): boolean {
  if (a === b) return false;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length] <= (b.length > 3 ? 2 : 1);
}

export function compile(source: string, file: string): Compiled {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const problems: Problem[] = [];
  const report = (position: number, message: string, severity: Problem["severity"] = "error") => {
    const { line, character } = tree.getLineAndCharacterOfPosition(position);
    problems.push({ file, line: line + 1, column: character + 1, message, severity });
  };
  const meta: ScriptMeta = { file, variables: [], functions: [], tunables: [], emits: [], listens: [] };
  const labels = new Map<string, string>();
  const edits: Edit[] = [];
  const imports: string[] = [];
  const initializers: string[] = [];
  const choiceExpressions: string[] = [];

  const syntax = (tree as unknown as { parseDiagnostics: ts.DiagnosticWithLocation[] }).parseDiagnostics;
  for (const problem of syntax) report(problem.start, ts.flattenDiagnosticMessageText(problem.messageText, "\n"));

  const unions = new Map<string, unknown[]>();
  for (const statement of tree.statements) {
    if (ts.isTypeAliasDeclaration(statement) && ts.isUnionTypeNode(statement.type)) {
      const values = statement.type.types.map((t) => (ts.isLiteralTypeNode(t) ? literal(t.literal as ts.Expression)?.value : undefined));
      if (values.every((v) => v !== undefined)) unions.set(statement.name.text, values);
    }
  }

  // TypeScript's own getters skip decorators in places it does not allow them.
  const decorators = (node: ts.Node): ts.Decorator[] =>
    ((node as { modifiers?: readonly ts.Node[] }).modifiers ?? []).filter((m): m is ts.Decorator => ts.isDecorator(m));

  const read = (decorator: ts.Decorator, allowed: string[], what: string) => {
    edits.push(blank(source, decorator.getStart(tree), decorator.getEnd()));
    const call = ts.isCallExpression(decorator.expression) ? decorator.expression : null;
    const name = (call?.expression ?? decorator.expression).getText(tree);
    if (!allowed.includes(name)) {
      const hint = [...VARIABLE_DECORATORS, ...FUNCTION_DECORATORS].includes(name)
        ? `@${name} cannot be used on ${what}`
        : `unknown decorator @${name}`;
      report(decorator.getStart(tree), hint);
      return null;
    }
    return { name, args: [...(call?.arguments ?? [])], at: decorator.getStart(tree) };
  };

  const declared = new Set<string>();
  const declare = (name: string, at: number) => {
    if ((BUILTINS as readonly string[]).includes(name)) report(at, `"${name}" is built in; pick another name`);
    declared.add(name);
  };

  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement)) {
      imports.push(statement.getText(tree).replace(/\s*\n\s*/g, " ").replace(/;?$/, ";"));
      edits.push(blank(source, statement.getStart(tree), statement.getEnd()));
      continue;
    }
    if (ts.isFunctionDeclaration(statement)) {
      const name = statement.name?.text;
      if (!name) {
        report(statement.getStart(tree), "a function needs a name");
        continue;
      }
      declare(name, statement.name!.getStart(tree));
      const modifiers = (statement.modifiers ?? []) as ts.NodeArray<ts.ModifierLike>;
      const exported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      for (const m of modifiers) {
        if (m.kind === ts.SyntaxKind.ExportKeyword) edits.push(blank(source, m.getStart(tree), m.getEnd()));
        if (m.kind === ts.SyntaxKind.AsyncKeyword) report(m.getStart(tree), "async functions cannot be replayed; use after()");
      }
      if (statement.asteriskToken) report(statement.getStart(tree), "generator functions are not supported; use after()");
      const info: FunctionInfo = {
        name,
        line: tree.getLineAndCharacterOfPosition(statement.name!.getStart(tree)).line + 1,
        params: statement.parameters.map((p) => {
          const call = p.initializer && ts.isCallExpression(p.initializer) && p.initializer.expression.getText(tree) === "ref"
            ? p.initializer : null;
          const kind = call?.arguments[0] && ts.isStringLiteralLike(call.arguments[0]) ? call.arguments[0].text : undefined;
          return {
            name: p.name.getText(tree),
            default: call ? "" : p.initializer ? (literal(p.initializer)?.value ?? null) : null,
            ...(call && { ref: kind ?? "" }),
          };
        }),
        exported,
        on: [],
      };
      for (const decorator of decorators(statement)) {
        const found = read(decorator, FUNCTION_DECORATORS, "a function");
        if (!found) continue;
        const value = found.args[0] ? literal(found.args[0])?.value : undefined;
        if (found.name === "on") {
          const label = found.args[1] ? literal(found.args[1])?.value : undefined;
          if (typeof value === "string" && typeof label === "string") labels.set(value, label);
          if (typeof value === "string" && value) info.on.push(value);
          else report(found.at, '@on needs a name, e.g. @on("button:a")');
        } else if (typeof value === "number" && value > 0) {
          info[found.name as "every" | "cooldown"] = value;
        } else {
          report(found.at, `@${found.name} needs a number of seconds above zero`);
        }
      }
      meta.functions.push(info);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      variable(statement);
      continue;
    }
    if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isEmptyStatement(statement)) continue;
    if (ts.isEnumDeclaration(statement)) {
      report(statement.getStart(tree), 'enum is not supported; use const Style = { walk: "walk" } as const');
      continue;
    }
    report(statement.getStart(tree), "code outside a function does not run for each object; put it in spawn()");
  }

  /** `const opened = signal()`: an event this script sends, named after the constant. */
  function signal(statement: ts.VariableStatement, declaration: ts.VariableDeclaration, call: ts.CallExpression) {
    const name = (declaration.name as ts.Identifier).text;
    let label = name;
    for (const decorator of decorators(statement)) {
      const found = read(decorator, ["event"], "an event");
      const value = found?.args[0] ? literal(found.args[0])?.value : undefined;
      if (typeof value === "string") label = value;
    }
    for (const m of (statement.modifiers ?? []) as ts.NodeArray<ts.ModifierLike>) {
      if (m.kind === ts.SyntaxKind.ExportKeyword) edits.push(blank(source, m.getStart(tree), m.getEnd()));
    }
    if ((EVENTS as readonly string[]).includes(name)) report(declaration.name.getStart(tree), `"${name}" is a built in event; pick another name`);
    declare(name, declaration.name.getStart(tree));
    meta.emits.push({ name, label, declared: true });
    edits.push({ start: call.getStart(tree), end: call.getEnd(), text: `__gse.signal(${JSON.stringify(name)})` });
  }

  function variable(statement: ts.VariableStatement) {
    const list = statement.declarationList;
    const constant = (list.flags & ts.NodeFlags.Const) !== 0;
    const [first] = list.declarations;
    const call = first.initializer && ts.isCallExpression(first.initializer) && first.initializer.expression.getText(tree) === "signal"
      ? first.initializer : null;
    if (call) {
      if (!constant || list.declarations.length > 1 || !ts.isIdentifier(first.name)) {
        report(statement.getStart(tree), "declare one event per line: const opened = signal()");
      } else {
        signal(statement, first, call);
      }
      return;
    }
    const found = decorators(statement)
      .map((d) => read(d, VARIABLE_DECORATORS, "a variable"))
      .filter((d) => d !== null);
    for (const m of (statement.modifiers ?? []) as ts.NodeArray<ts.ModifierLike>) {
      if (m.kind === ts.SyntaxKind.ExportKeyword) edits.push(blank(source, m.getStart(tree), m.getEnd()));
    }
    const has = (name: string) => found.find((d) => d.name === name);
    const tunable = has("tunable");
    if (constant && found.some((d) => d.name !== "tunable")) {
      report(found[0].at, "a const is the same everywhere; use let for this decorator");
    }
    if (found.length && list.declarations.length > 1) report(statement.getStart(tree), "declare one variable per decorated line");

    const parts: string[] = [];
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        report(declaration.getStart(tree), "declare each variable by its own name");
        continue;
      }
      const name = declaration.name.text;
      declare(name, declaration.name.getStart(tree));
      const value = declaration.initializer;
      if (tunable && value) addTunable(tunable, name, value);
      else if (tunable) report(tunable.at, "a tunable value needs a starting value");
      if (constant) continue;

      const info: Variable = { name, scope: "Object", saved: !!has("saved"), local: !!has("local") };
      const shared = has("shared");
      if (shared) {
        const scope = shared.args[0] ? literal(shared.args[0])?.value : "Object";
        if (!(SCOPES as readonly unknown[]).includes(scope)) {
          report(shared.at, `@shared needs one of ${SCOPES.join(", ")}`);
        } else {
          info.scope = scope as Scope;
        }
        const group = shared.args[1] ? literal(shared.args[1])?.value : undefined;
        if (info.scope === "Group") {
          if (typeof group === "string" && group) info.group = group;
          else report(shared.at, '@shared("Group", "name") needs the group name');
        }
      }
      if (info.saved && info.scope !== "Player" && info.scope !== "Global") {
        report(has("saved")!.at, '@saved works with @shared("Player") or @shared("Global")');
      }
      if (info.local && (shared || has("synced"))) report(has("local")!.at, "a @local value cannot be shared or synced");
      const watch = has("watch");
      if (watch) info.watch = String(watch.args[0] ? (literal(watch.args[0])?.value ?? name) : name);
      meta.variables.push(info);
      initializers.push(`${name}: () => (${value ? source.slice(value.getStart(tree), value.getEnd()) : "undefined"})`);
      parts.push(name);
    }
    // A let is given its value per object, not when the file loads.
    if (!constant && !has("tunable")) {
      edits.push({ start: list.getStart(tree), end: statement.getEnd(), text: `let ${parts.join(", ")};` });
    }
  }

  function addTunable(found: NonNullable<ReturnType<typeof read>>, name: string, value: ts.Expression) {
    const [labelNode, ...rest] = found.args;
    const label = labelNode ? literal(labelNode)?.value : undefined;
    if (typeof label !== "string") return report(found.at, '@tunable needs a label, e.g. @tunable("Jump height", 100, 600)');
    const range: [number, number] = [value.getStart(tree), value.getEnd()];
    const current = literal(value)?.value;
    const first = rest[0];
    // A second argument that is a name means a list of choices.
    if (first && ts.isIdentifier(first) && first.text !== "undefined") {
      const choices = unions.get(first.text);
      const fallback = rest[1] ? literal(rest[1])?.value : undefined;
      meta.tunables.push({ name, label, kind: "choice", value: current ?? value.getText(tree), choices, fallback, range });
      if (!choices) choiceExpressions.push(`${name}: () => Object.values(${first.text})`);
      return;
    }
    if (typeof current !== "number" && typeof current !== "boolean" && typeof current !== "string") {
      return report(value.getStart(tree), "a tunable value must be written directly: a number, text, true or false");
    }
    const [min, max, fallback] = rest.map((node) => literal(node)?.value);
    const kind = typeof current === "number" ? "number" : typeof current === "boolean" ? "boolean" : "text";
    meta.tunables.push({
      name, label, kind, value: current, range,
      ...(typeof min === "number" && { min }),
      ...(typeof max === "number" && { max }),
      ...(fallback !== undefined && { fallback }),
    });
  }

  const known = new Set<string>(BUILTINS);
  const collect = (node: ts.Node) => {
    const named = node as { name?: ts.Node };
    if (named.name && ts.isIdentifier(named.name) && !ts.isPropertyAccessExpression(node)) known.add(named.name.text);
    ts.forEachChild(node, collect);
  };
  collect(tree);

  // Events sent, and things a rule must not do or that would break replay.
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && Object.hasOwn(FORBIDDEN, node.text) && !declared.has(node.text)) {
      const parent = node.parent;
      const member = (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node);
      if (!member) report(node.getStart(tree), FORBIDDEN[node.text]);
    }
    if (ts.isCallExpression(node) && node.expression.getText(tree) === "emit") {
      const name = node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) ? node.arguments[0].text : "";
      if (name && !meta.emits.some((e) => e.name === name)) meta.emits.push({ name, label: name, declared: false });
    }
    // A misspelled event would otherwise fail only when it is sent.
    if (ts.isPropertyAccessExpression(node) && node.name.text === "emit" && ts.isIdentifier(node.expression) && !known.has(node.expression.text)) {
      report(node.expression.getStart(tree), `there is no event called "${node.expression.text}"; declare it with const ${node.expression.text} = signal()`);
    }
    if (ts.isPropertyAccessExpression(node)) {
      const text = node.getText(tree);
      if (text === "Math.random") report(node.getStart(tree), "use random(), so replay and online play match", "warning");
      if (text === "Date.now") report(node.getStart(tree), "use time, so pause and replay work", "warning");
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);

  for (const info of meta.functions) {
    if ((EVENTS as readonly string[]).includes(info.name) || info.exported || info.on.length || info.every) continue;
    const meant = EVENTS.find((event) => near(info.name, event));
    const called = new RegExp(`\\b${info.name}\\b`, "g");
    if ((meant || /^on[A-Z]/.test(info.name)) && (source.match(called)?.length ?? 0) < 2) {
      const hint = meant ? ` Did you mean "${meant}"?` : " There is no such event.";
      problems.push({ file, line: info.line, column: 1, severity: "warning", message: `"${info.name}" is never called.${hint}` });
    }
  }

  for (const info of meta.functions) {
    if ((EVENTS as readonly string[]).includes(info.name)) meta.listens.push({ name: info.name, label: info.name, custom: false });
    for (const name of info.on) {
      if (!name.startsWith("button:") && !meta.listens.some((l) => l.name === name)) meta.listens.push({ name, label: labels.get(name) ?? name, custom: true });
    }
  }

  const factory = `let self, time = 0, dt = 0; const { level, emit, random, destroy, after, sound, effect, shake, button, pressed, released, axis, approach, pointer, hud, freeze, ref } = __gse; `;
  const names = meta.functions.map((f) => f.name);
  const states = meta.variables.map((v) => v.name);
  const tunables = meta.tunables.map((t) => t.name);
  const cooldowns = meta.functions.filter((f) => f.cooldown).map((f) => `${f.name} = __gse.cooldown(${JSON.stringify(f.name)}, ${f.cooldown}, ${f.name});`);
  const header = `${imports.join(" ")}export default { meta: null, create(__gse) { ${factory}`;
  const footer = `
${cooldowns.join(" ")}
return {
  functions: { ${names.join(", ")} },
  initial: { ${initializers.join(", ")} },
  choices: { ${choiceExpressions.join(", ")} },
  enter(object, now, step) { self = object; time = now; dt = step; },
  get() { return { ${states.join(", ")} }; },
  set(values) { ${states.map((n) => `${n} = values.${n};`).join(" ")} },
  tune(name, value) { ${tunables.map((n) => `if (name === ${JSON.stringify(n)}) ${n} = value;`).join(" ")} },
  tuned() { return { ${tunables.join(", ")} }; },
};
} };
`;
  // Tunable constants have to be changeable while the game runs.
  for (const statement of tree.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    if (!decorators(statement).some((d) => d.expression.getText(tree).startsWith("tunable"))) continue;
    const start = statement.declarationList.getStart(tree);
    edits.push({ start, end: start + "const".length, text: "let  " });
  }
  let code = header + applyEdits(source, edits) + footer;
  if (!problems.some((p) => p.severity === "error")) {
    try {
      code = stripTypeScriptTypes(code);
    } catch (error) {
      problems.push({ file, line: 1, column: 1, severity: "error", message: (error as Error).message.split("\n")[0] });
    }
  }
  code = code.replace("export default { meta: null,", () => `export default { meta: ${JSON.stringify(meta)},`);
  return { code, meta, problems };
}

/** Writes a new value for a tunable into the source, leaving everything else as it was. */
export function setTunable(source: string, file: string, name: string, value: unknown): string {
  const tunable = compile(source, file).meta.tunables.find((t) => t.name === name);
  if (!tunable) throw new Error(`no tunable value called ${name}`);
  const valid =
    (tunable.kind === "number" && typeof value === "number" && Number.isFinite(value)) ||
    (tunable.kind === "boolean" && typeof value === "boolean") ||
    (tunable.kind === "text" && typeof value === "string") ||
    (tunable.kind === "choice" && (typeof value === "string" || typeof value === "number"));
  if (!valid) throw new Error(`not a ${tunable.kind} value`);
  const [start, end] = tunable.range;
  const old = source.slice(start, end);
  // Keep an expression such as Style.walk in the same style.
  const member = /^([A-Za-z_$][\w$]*)\.[A-Za-z_$][\w$]*$/.exec(old);
  const text = member && typeof value === "string" && /^[A-Za-z_$][\w$]*$/.test(value)
    ? `${member[1]}.${value}`
    : JSON.stringify(value);
  return source.slice(0, start) + text + source.slice(end);
}
