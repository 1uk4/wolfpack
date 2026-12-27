/** What a source file asserts, skips, waits for and allows, read from its syntax tree so formatting and comments do not matter. */
import ts from "typescript";
import {
  canon,
  show,
  chain,
  testRoots,
  declaration,
  ownerOf,
  isCallback,
  guards,
  whole,
  hasCall,
  names,
  isFunction,
  HOOKS,
  SKIPS,
  WAITS,
  shadowing,
} from "./syntax.js";

export interface Fact {
  /** The describe and test titles around it, else the enclosing function's name. */
  owner: string;
  /** Compared between the two versions. */
  key: string;
  /** For the rejection message. */
  text: string;
}

export interface Assertion extends Fact {
  awaited: boolean;
  /** The assertion without its `await`. */
  code: string;
  /** What decides whether it runs and is heard. */
  context: string;
  /** Whether it can stand in for a removed one. */
  checks: boolean;
}

export interface Timeout {
  owner: string;
  value: string;
  /** Set when the value is a number literal. */
  ms?: number | undefined;
  text: string;
  /** Set by a hook. */
  hook: boolean;
  /** The `waitFor` this is an option of. */
  wait?: string | undefined;
}

export interface Facts {
  tests: Fact[];
  skips: Fact[];
  asserts: Assertion[];
  returns: Fact[];
  sleeps: Fact[];
  env: Fact[];
  timeouts: Timeout[];
  /** Test options no rule can read. */
  options: Fact[];
  /** Test file variables that hold only literals: table rows, limits, expected values. */
  literals: Fact[];
  /** The `waitFor` calls, keyed by owner and first argument, to tell a new one. */
  waits: Fact[];
  /** Test file variables and parameters named like one of an enclosing scope. */
  shadows: Fact[];
}

const SKIP_OPTIONS = new Set(["skip", "only", "todo", "retry", "repeats"]);
const TIMEOUT_OPTIONS = new Set(["timeout", "testTimeout", "hookTimeout"]);
const SLEEPS = new Set(["setTimeout", "setInterval", "sleep", "delay"]);

/** A value written out in full: numbers, strings, and arrays and objects of them. */
function isLiteral(node: ts.Node): boolean {
  if (ts.isNumericLiteral(node) || ts.isStringLiteralLike(node)) return true;
  if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) return isLiteral(node.expression);
  if (ts.isPrefixUnaryExpression(node)) return isLiteral(node.operand);
  if (ts.isBinaryExpression(node)) return isLiteral(node.left) && isLiteral(node.right);
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isLiteral);
  if (ts.isObjectLiteralExpression(node)) return node.properties.every((p) => ts.isPropertyAssignment(p) && isLiteral(p.initializer));
  return false;
}

/** An empty array or object is a place to collect into, not data. */
const isData = (node: ts.Node): boolean =>
  isLiteral(node) && !(ts.isArrayLiteralExpression(node) && !node.elements.length) && !(ts.isObjectLiteralExpression(node) && !node.properties.length);

/** `{ ...process.env }` handed to a child as its environment, or kept in a variable called env. */
function isChildEnv(node: ts.Node): boolean {
  if (!ts.isSpreadAssignment(node.parent)) return false;
  const holder = node.parent.parent.parent;
  return (ts.isPropertyAssignment(holder) || ts.isVariableDeclaration(holder)) && /env/i.test(holder.name.getText());
}

const isAssigned = (node: ts.Node): boolean =>
  ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** `expect(x).toBe(y)` and `expect(x).not.toThrow()`, not `expect(x)`, `expect.any(String)` or `expect.assertions(1)`. */
const hasMatcher = (node: ts.CallExpression): boolean => {
  const { root, tables } = chain(node.expression);
  return root !== "expect" || tables.length > 0;
};

/** A call that checks something, and whose failure the test hears: an async one has to be awaited or returned. */
function checks(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !hasMatcher(node)) return false;
  const { root, members } = chain(node.expression);
  const async = members.some((m) => ["resolves", "rejects", "doesNotReject"].includes(m)) || (root === "expect" && members[0] === "poll");
  return !async || ts.isAwaitExpression(node.parent) || ts.isReturnStatement(node.parent) || (ts.isArrowFunction(node.parent) && node.parent.body === node);
}

/** An asymmetric matcher handed to a matcher is part of that assertion, not one of its own. */
function isMatcherArgument(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || chain(node.expression).root !== "expect" || hasMatcher(node)) return false;
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const p = at.parent;
    if (ts.isCallExpression(p) && p.expression !== at && chain(p.expression).root === "expect" && hasMatcher(p)) return true;
  }
  return false;
}

export const emptyFacts = (): Facts => ({
  tests: [],
  skips: [],
  asserts: [],
  returns: [],
  sleeps: [],
  env: [],
  timeouts: [],
  options: [],
  literals: [],
  waits: [],
  shadows: [],
});

export function readFacts(path: string, text: string): Facts {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const roots = testRoots(source);
  const { context, asserting } = names(source, roots);
  const owned = (node: ts.Node): string => ownerOf(node, roots);
  const facts = emptyFacts();
  const isTestFile = /\.test\.[cm]?[jt]sx?$/.test(path);
  const isTestCode = isTestFile || /(^|\/)__fixtures__\//.test(path);

  const timeout = (owner: string, value: ts.Node, where: ts.Node, wait?: string): void => {
    const ms = ts.isNumericLiteral(value) ? Number(value.text) : undefined;
    const hook = HOOKS.has(owner.split(" > ").at(-1)!);
    facts.timeouts.push({ owner, value: canon(value), ms, text: show(where), hook, wait });
  };

  /** `it(title, options, fn)`: options that are a name or hold a spread could hide a retry or a skip. */
  const opaque = (arg: ts.Expression, i: number, args: ts.NodeArray<ts.Expression>): boolean => {
    if (ts.isObjectLiteralExpression(arg)) return arg.properties.some((p) => ts.isSpreadAssignment(p) || (!!p.name && ts.isComputedPropertyName(p.name)));
    const next = args[2];
    return i === 1 && !!next && !isFunction(arg) && !ts.isNumericLiteral(next) && !ts.isObjectLiteralExpression(next);
  };

  const declared = ({ kind, call }: NonNullable<ReturnType<typeof declaration>>): void => {
    const owner = owned(call);
    const { members, tables } = chain(call.expression);
    if (kind === "test") {
      const rows = members.some((m) => m === "each" || m === "for") ? tables.map(canon).join(" ") : "";
      facts.tests.push({ owner, key: `${owner}\n${rows}\n${guards(call, roots)}`, text: rows ? show(call.expression) : owner });
    }
    call.arguments.forEach((arg, i) => {
      if (kind !== "hook" && i > 0 && opaque(arg, i, call.arguments)) facts.options.push({ owner, key: `${owner}\n${canon(arg)}`, text: show(arg) });
      if (ts.isObjectLiteralExpression(arg)) {
        for (const p of arg.properties) {
          if (!p.name || !SKIP_OPTIONS.has(p.name.getText())) continue;
          if (ts.isPropertyAssignment(p) && ["false", "0"].includes(p.initializer.getText())) continue;
          facts.skips.push({ owner, key: `${owner}\n${canon(p)}`, text: show(p) });
        }
      } else if (i >= (kind === "hook" ? 1 : 2) && !isFunction(arg)) {
        timeout(owner, arg, arg);
      }
    });
  };

  const skip = (node: ts.Node): void => {
    const owner = owned(node);
    facts.skips.push({ owner, key: `${owner}\n${canon(node)}`, text: show(node) });
  };

  const assertion = (start: ts.Node): void => {
    const node = whole(start);
    if (!hasCall(node) || isMatcherArgument(node)) return;
    const awaited = ts.isAwaitExpression(node.parent);
    const owner = owned(node);
    const context = guards(node, roots);
    const code = canon(node);
    const shown = `${awaited ? "await " : ""}${show(node)}`;
    facts.asserts.push({ owner, key: `${owner}\n${context}\n${code}`, awaited, code, context, checks: checks(node), text: shown });
  };

  const called = (node: ts.CallExpression): void => {
    const { root, members } = chain(node.expression);
    const last = members.at(-1) ?? root;
    const testApi = roots.has(root) || context.has(root);
    if (["xit", "xtest", "xdescribe"].includes(root) && !members.length) skip(node.expression);
    if (context.has("skip") && ts.isIdentifier(node.expression) && node.expression.text === "skip") skip(node);
    if (root === "vi" && last === "setConfig") skip(node.expression);
    if (last === "setTimeout" && members.length && testApi) {
      if (node.arguments[0]) timeout(owned(node), node.arguments[0], node);
    } else if (SLEEPS.has(last) || (["Atomics", "scheduler"].includes(root) && last === "wait")) {
      facts.sleeps.push({ owner: owned(node), key: canon(node), text: show(node) });
    }
    if (!WAITS.has(last)) return;
    facts.waits.push({ owner: owned(node), key: waitKey(node), text: show(node) });
    const limit = node.arguments[1];
    if (limit && !ts.isObjectLiteralExpression(limit)) timeout(owned(node), limit, node, waitKey(node));
  };

  const waitKey = (node: ts.CallExpression): string => `${owned(node)}\n${node.arguments[0] ? canon(node.arguments[0]) : ""}`;

  /** The `waitFor` whose options hold this property. */
  const waitOf = (node: ts.Node): string | undefined => {
    const call = node.parent.parent;
    if (!ts.isCallExpression(call) || call.arguments[1] !== node.parent) return undefined;
    const { root, members } = chain(call.expression);
    return WAITS.has(members.at(-1) ?? root) ? waitKey(call) : undefined;
  };

  const env = (read: ts.Node): void => {
    if (!isAssigned(read)) facts.env.push({ owner: owned(read), key: canon(read), text: show(read) });
  };

  /** `process.env.X`, `import.meta.env.X`, and `env.X` or `{ X } = env` after destructuring. */
  const environment = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      if (ts.isObjectBindingPattern(node.name) && node.initializer && ts.isIdentifier(node.initializer) && node.initializer.text === "env") env(node);
      return;
    }
    if (!ts.isPropertyAccessExpression(node)) return;
    if (ts.isIdentifier(node.expression) && node.expression.text === "env" && /^[A-Z][A-Z0-9_]*$/.test(node.name.text)) return env(node);
    const base = node.getText().replace(/\s|\?/g, "");
    if ((base !== "process.env" && base !== "import.meta.env") || isChildEnv(node)) return;
    const p = node.parent;
    const access = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node;
    env(access || ts.isVariableDeclaration(p) ? p : node);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    const found = declaration(node, roots);
    if (found) declared(found);
    if (ts.isCallExpression(node)) called(node);
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && TIMEOUT_OPTIONS.has(node.name.getText()))
      timeout(owned(node), ts.isPropertyAssignment(node) ? node.initializer : node.name, node, waitOf(node));
    if (isTestFile && ts.isVariableDeclaration(node) && node.initializer && isData(node.initializer)) {
      const owner = owned(node);
      facts.literals.push({ owner, key: `${owner}\n${node.name.getText()}\n${canon(node.initializer)}`, text: show(node) });
    }
    if (!isTestCode) environment(node);
    if (ts.isPropertyAccessExpression(node)) {
      const { root } = chain(node.expression);
      if (SKIPS.has(node.name.text) && (roots.has(root) || context.has(root))) skip(node);
      if (context.has(root) && /^(expect|assert)/.test(node.name.text)) assertion(node);
    }
    if (ts.isIdentifier(node) && (/^(expect|assert)/.test(node.text) || asserting.has(node.text))) {
      const p = node.parent;
      // A use as a value, not a property name or a declared name.
      const named = (node.parent as { name?: ts.Node }).name === node;
      if (!named) assertion(node);
    }
    if (ts.isReturnStatement(node)) {
      let fn: ts.Node = node.parent;
      while (fn.parent && !ts.isFunctionLike(fn)) fn = fn.parent;
      // The last statement of a test ends it anyway.
      const last = ts.isBlock(node.parent) && node.parent.parent === fn && node.parent.statements.at(-1) === node;
      if (isCallback(fn, roots) && !last) facts.returns.push({ owner: owned(node), key: owned(node), text: show(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (isTestFile)
    for (const name of shadowing(source)) {
      const owner = owned(name);
      facts.shadows.push({ owner, key: `${owner}\n${name.text}`, text: show(name.parent) });
    }
  return facts;
}
