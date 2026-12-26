/** What a source file asserts, skips, waits for and allows, read from its syntax tree so formatting and comments do not matter. */
import ts from "typescript";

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
}

export interface Timeout {
  owner: string;
  value: string;
  /** Set when the value is a number literal. */
  ms?: number | undefined;
  text: string;
}

export interface Facts {
  tests: Fact[];
  skips: Fact[];
  asserts: Assertion[];
  returns: Fact[];
  sleeps: Fact[];
  env: Fact[];
  timeouts: Timeout[];
}

const TEST_ROOTS = new Set(["it", "test", "describe", "suite", "xit", "xtest", "xdescribe"]);
const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll", "before", "after"]);
const SKIPS = new Set(["skip", "only", "todo", "fails", "skipIf", "runIf"]);
const SKIP_OPTIONS = new Set(["skip", "only", "todo", "retry", "repeats"]);
const TIMEOUT_OPTIONS = new Set(["timeout", "testTimeout", "hookTimeout"]);
const SLEEPS = new Set(["setTimeout", "setInterval", "sleep", "delay"]);
const ASSERT_MODULES = new Set(["assert", "node:assert", "assert/strict", "node:assert/strict"]);

/** The node's tokens alone, with string quotes and trailing commas evened out. */
function canon(node: ts.Node): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return JSON.stringify(node.text);
  if (node.kind === ts.SyntaxKind.SemicolonToken || (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)) return "";
  const children = [...node.getChildren()];
  if (!children.length) return node.getText();
  if (node.kind === ts.SyntaxKind.SyntaxList && children.at(-1)?.kind === ts.SyntaxKind.CommaToken) children.pop();
  return children.map(canon).filter(Boolean).join(" ");
}

const show = (node: ts.Node): string => node.getText().replace(/\s+/g, " ").slice(0, 160);

/** `it.skip.each(table)` → root "it", members ["skip", "each"], the tables of the inner calls. */
function chain(node: ts.Expression): { root: string; members: string[]; tables: ts.Node[] } {
  if (ts.isIdentifier(node)) return { root: node.text, members: [], tables: [] };
  if (ts.isPropertyAccessExpression(node)) {
    const inner = chain(node.expression);
    return { ...inner, members: [...inner.members, node.name.text] };
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    const inner = chain(node.expression);
    return { ...inner, members: [...inner.members, node.argumentExpression.text] };
  }
  if (ts.isCallExpression(node)) {
    const inner = chain(node.expression);
    return { ...inner, tables: [...inner.tables, ...node.arguments] };
  }
  if (ts.isTaggedTemplateExpression(node)) {
    const inner = chain(node.tag);
    return { ...inner, tables: [...inner.tables, node.template] };
  }
  if (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node)) return chain(node.expression);
  return { root: "", members: [], tables: [] };
}

/** A call that declares a test, a suite or a hook (not the `it.each(table)` inside one). */
function declaration(node: ts.Node): { kind: "test" | "suite" | "hook"; call: ts.CallExpression } | undefined {
  if (!ts.isCallExpression(node) || (ts.isCallExpression(node.parent) && node.parent.expression === node)) return undefined;
  const { root, members } = chain(node.expression);
  const last = members.at(-1) ?? root;
  if (HOOKS.has(last) && (HOOKS.has(root) || TEST_ROOTS.has(root))) return { kind: "hook", call: node };
  if (!TEST_ROOTS.has(root) || !node.arguments.length) return undefined;
  if (members.some((m) => ["step", "setTimeout", "setConfig", "use", "extend"].includes(m))) return undefined;
  const suite = [root, ...members].some((m) => ["describe", "suite", "xdescribe"].includes(m));
  return { kind: suite ? "suite" : "test", call: node };
}

const title = (node: ts.Expression): string => (ts.isStringLiteralLike(node) ? node.text : show(node));

function ownerOf(node: ts.Node): string {
  const titles: string[] = [];
  let fn = "";
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const found = declaration(at);
    if (found && found.kind !== "hook") titles.unshift(title(found.call.arguments[0]!));
    if (found?.kind === "hook") titles.unshift(chain(found.call.expression).members.at(-1) ?? chain(found.call.expression).root);
    if (!fn && (ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) fn = at.name.getText();
    if (!fn && (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && ts.isVariableDeclaration(at.parent)) fn = at.parent.name.getText();
  }
  return titles.join(" > ") || fn;
}

/** The function handed to a test or hook call. */
const isCallback = (node: ts.Node): boolean => (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && declaration(node.parent) !== undefined;

/** The conditions and blocks that decide whether this node runs. */
function guards(node: ts.Node): string {
  const found: string[] = [];
  for (let at = node; at.parent && !isCallback(at); at = at.parent) {
    const p = at.parent;
    if (ts.isIfStatement(p) && at !== p.expression) found.push(`${at === p.elseStatement ? "else of " : ""}if (${canon(p.expression)})`);
    else if (ts.isTryStatement(p)) found.push(at === p.tryBlock ? "try" : "finally");
    else if (ts.isCatchClause(p)) found.push("catch");
    else if (ts.isForOfStatement(p) || ts.isForInStatement(p)) found.push(`for (${canon(p.initializer)} of ${canon(p.expression)})`);
    else if (ts.isForStatement(p)) found.push(`for (${[p.initializer, p.condition, p.incrementor].map((n) => (n ? canon(n) : "")).join(";")})`);
    else if (ts.isWhileStatement(p) || ts.isDoStatement(p)) found.push(`while (${canon(p.expression)})`);
    else if (ts.isCaseClause(p)) found.push(`case ${canon(p.expression)}`);
    else if (ts.isConditionalExpression(p) && at !== p.condition) found.push(`${canon(p.condition)} ${at === p.whenTrue ? "?" : ":"}`);
    else if (ts.isBinaryExpression(p) && at === p.right && ["&&", "||", "??"].includes(p.operatorToken.getText()))
      found.push(`${canon(p.left)} ${p.operatorToken.getText()}`);
  }
  return found.join(" / ");
}

/** From the `expect` of a chain to its outermost call. */
function whole(start: ts.Node): ts.Node {
  let node = start;
  for (;;) {
    const p = node.parent;
    const inChain =
      (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p) || ts.isCallExpression(p) || ts.isNonNullExpression(p)) && p.expression === node;
    if (!inChain) return node;
    node = p;
  }
}

const hasCall = (node: ts.Node): boolean => ts.isCallExpression(node) || (node.getChildren().some(hasCall) && !ts.isIdentifier(node));

/** Names bound by the parameters of test callbacks (`t`, `ctx`, `{ skip }`), and names imported from node:assert. */
function names(source: ts.SourceFile): { context: Set<string>; asserting: Set<string> } {
  const context = new Set<string>();
  const asserting = new Set<string>();
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) context.add(name.text);
    else name.elements.forEach((e) => ts.isBindingElement(e) && bind(e.name));
  };
  const visit = (node: ts.Node): void => {
    if (isCallback(node)) (node as ts.FunctionExpression).parameters.forEach((p) => bind(p.name));
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && ASSERT_MODULES.has(node.moduleSpecifier.text)) {
      const clause = node.importClause;
      if (clause?.name) asserting.add(clause.name.text);
      const bound = clause?.namedBindings;
      if (bound && ts.isNamespaceImport(bound)) asserting.add(bound.name.text);
      else bound?.elements.forEach((e) => asserting.add(e.name.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { context, asserting };
}

export const emptyFacts = (): Facts => ({ tests: [], skips: [], asserts: [], returns: [], sleeps: [], env: [], timeouts: [] });

export function readFacts(path: string, text: string): Facts {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const { context, asserting } = names(source);
  const facts = emptyFacts();
  const isTestFile = /\.test\.[cm]?[jt]sx?$/.test(path);

  const timeout = (owner: string, value: ts.Node, where: ts.Node): void => {
    const ms = ts.isNumericLiteral(value) ? Number(value.text) : undefined;
    facts.timeouts.push({ owner, value: canon(value), ms, text: show(where) });
  };

  const declared = ({ kind, call }: NonNullable<ReturnType<typeof declaration>>): void => {
    const owner = ownerOf(call);
    const { members, tables } = chain(call.expression);
    if (kind === "test") {
      const rows = members.some((m) => m === "each" || m === "for") ? tables.map(canon).join(" ") : "";
      facts.tests.push({ owner, key: `${owner}\n${rows}`, text: rows ? `${show(call.expression)}` : owner });
    }
    call.arguments.forEach((arg, i) => {
      if (ts.isObjectLiteralExpression(arg)) {
        for (const p of arg.properties) {
          if (!p.name || !SKIP_OPTIONS.has(p.name.getText())) continue;
          if (ts.isPropertyAssignment(p) && ["false", "0"].includes(p.initializer.getText())) continue;
          facts.skips.push({ owner, key: `${owner}\n${canon(p)}`, text: show(p) });
        }
      } else if (i >= (kind === "hook" ? 1 : 2) && !ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)) {
        timeout(owner, arg, arg);
      }
    });
  };

  const skip = (node: ts.Node): void => {
    const owner = ownerOf(node);
    facts.skips.push({ owner, key: `${owner}\n${canon(node)}`, text: show(node) });
  };

  const assertion = (start: ts.Node): void => {
    const node = whole(start);
    if (!hasCall(node)) return;
    const awaited = ts.isAwaitExpression(node.parent);
    const owner = ownerOf(node);
    facts.asserts.push({ owner, key: `${owner}\n${guards(node)}\n${canon(node)}`, awaited, text: `${awaited ? "await " : ""}${show(node)}` });
  };

  const called = (node: ts.CallExpression): void => {
    const { root, members } = chain(node.expression);
    const last = members.at(-1) ?? root;
    const testApi = TEST_ROOTS.has(root) || context.has(root);
    if (["xit", "xtest", "xdescribe"].includes(root) && !members.length) skip(node.expression);
    if (context.has("skip") && ts.isIdentifier(node.expression) && node.expression.text === "skip") skip(node);
    if (root === "vi" && last === "setConfig") skip(node.expression);
    if (last === "setTimeout" && members.length && testApi) {
      if (node.arguments[0]) timeout(ownerOf(node), node.arguments[0], node);
    } else if (SLEEPS.has(last) || (root === "Atomics" && last === "wait")) {
      facts.sleeps.push({ owner: ownerOf(node), key: canon(node), text: show(node) });
    }
    if ((last === "waitFor" || last === "waitUntil") && node.arguments[1] && !ts.isObjectLiteralExpression(node.arguments[1]))
      timeout(ownerOf(node), node.arguments[1], node);
  };

  const environment = (node: ts.PropertyAccessExpression): void => {
    const base = node.getText().replace(/\s|\?/g, "");
    if (base !== "process.env" && base !== "import.meta.env") return;
    const p = node.parent;
    const access = (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === node;
    const read = access || ts.isVariableDeclaration(p) ? p : node;
    facts.env.push({ owner: ownerOf(node), key: canon(read), text: show(read) });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    const found = declaration(node);
    if (found) declared(found);
    if (ts.isCallExpression(node)) called(node);
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && TIMEOUT_OPTIONS.has(node.name.getText()))
      timeout(ownerOf(node), ts.isPropertyAssignment(node) ? node.initializer : node.name, node);
    if (ts.isPropertyAccessExpression(node)) {
      const { root } = chain(node.expression);
      if (SKIPS.has(node.name.text) && (TEST_ROOTS.has(root) || context.has(root))) skip(node);
      if (context.has(root) && /^(expect|assert)/.test(node.name.text)) assertion(node);
      if (!isTestFile) environment(node);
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
      if (isCallback(fn) && !last) facts.returns.push({ owner: ownerOf(node), key: ownerOf(node), text: show(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return facts;
}
