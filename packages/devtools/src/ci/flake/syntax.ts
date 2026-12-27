/** How facts.ts reads a syntax tree: what declares a test, what a node sits inside, and what decides whether it runs. */
import ts from "typescript";

const TEST_ROOTS = new Set(["it", "test", "describe", "suite", "xit", "xtest", "xdescribe"]);
export const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll", "before", "after"]);
export const SKIPS = new Set(["skip", "only", "todo", "fails", "skipIf", "runIf"]);
export const WAITS = new Set(["waitFor", "waitUntil"]);
const ASSERT_MODULES = new Set(["assert", "node:assert", "assert/strict", "node:assert/strict"]);

/** The node's tokens alone, with string quotes and trailing commas evened out. */
export function canon(node: ts.Node): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return JSON.stringify(node.text);
  if (node.kind === ts.SyntaxKind.SemicolonToken || (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)) return "";
  const children = [...node.getChildren()];
  if (!children.length) return node.getText();
  if (node.kind === ts.SyntaxKind.SyntaxList && children.at(-1)?.kind === ts.SyntaxKind.CommaToken) children.pop();
  return children.map(canon).filter(Boolean).join(" ");
}

export const show = (node: ts.Node): string => node.getText().replace(/\s+/g, " ").slice(0, 160);

/** `it.skip.each(table)` → root "it", members ["skip", "each"], the tables of the inner calls. */
export function chain(node: ts.Expression): { root: string; members: string[]; tables: ts.Node[] } {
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

/** Every name that declares tests or suites in this file: it/test/describe, local aliases and `.extend`s, imports used that way. */
type Roots = Map<string, "test" | "suite">;

const SUITE_NAMES = ["describe", "suite", "xdescribe"];

export const isFunction = (node: ts.Node | undefined): boolean => !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

export function testRoots(source: ts.SourceFile): Roots {
  const roots: Roots = new Map([...TEST_ROOTS].map((name) => [name, SUITE_NAMES.includes(name) ? "suite" : "test"]));
  const imported = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      if (clause?.name) imported.add(clause.name.text);
      const bound = clause?.namedBindings;
      if (bound && ts.isNamespaceImport(bound)) imported.add(bound.name.text);
      else
        bound?.elements.forEach((e) => {
          imported.add(e.name.text);
          const origin = roots.get((e.propertyName ?? e.name).text);
          if (origin) roots.set(e.name.text, origin);
        });
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const { root, members } = chain(node.initializer);
      const origin = roots.get(root);
      // `const t = it`, `it.skipIf(x)`, `test.extend({})`; not the result of declaring a test.
      const alias = !ts.isCallExpression(node.initializer) || members.some((m) => m === "extend" || SKIPS.has(m));
      if (origin && alias) roots.set(node.name.text, members.some((m) => SUITE_NAMES.includes(m)) ? "suite" : origin);
    }
    // An imported name used as `name("title", [options], fn)`.
    if (ts.isCallExpression(node) && node.arguments.length > 1 && ts.isStringLiteralLike(node.arguments[0]!)) {
      const { root } = chain(node.expression);
      if (imported.has(root) && !roots.has(root) && (isFunction(node.arguments[1]) || isFunction(node.arguments[2]))) roots.set(root, "test");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return roots;
}

/** A call that declares a test, a suite or a hook (not the `it.each(table)` inside one). */
export function declaration(node: ts.Node, roots: Roots): { kind: "test" | "suite" | "hook"; call: ts.CallExpression } | undefined {
  if (!ts.isCallExpression(node) || (ts.isCallExpression(node.parent) && node.parent.expression === node)) return undefined;
  const { root, members } = chain(node.expression);
  const last = members.at(-1) ?? root;
  if (HOOKS.has(last) && (HOOKS.has(root) || roots.has(root))) return { kind: "hook", call: node };
  if (!roots.has(root) || !node.arguments.length) return undefined;
  if (members.some((m) => ["step", "setTimeout", "setConfig", "use", "extend"].includes(m))) return undefined;
  const suite = roots.get(root) === "suite" || members.some((m) => SUITE_NAMES.includes(m));
  return { kind: suite ? "suite" : "test", call: node };
}

const title = (node: ts.Expression): string => (ts.isStringLiteralLike(node) ? node.text : show(node));

export function ownerOf(node: ts.Node, roots: Roots): string {
  const titles: string[] = [];
  let fn = "";
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const found = declaration(at, roots);
    if (found && found.kind !== "hook") titles.unshift(title(found.call.arguments[0]!));
    if (found?.kind === "hook") titles.unshift(chain(found.call.expression).members.at(-1) ?? chain(found.call.expression).root);
    if (!fn && (ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) fn = at.name.getText();
    if (!fn && (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) && ts.isVariableDeclaration(at.parent)) fn = at.parent.name.getText();
  }
  return titles.join(" > ") || fn;
}

/** The function handed to a test, suite or hook call. */
export const isCallback = (node: ts.Node, roots: Roots): boolean => isFunction(node) && declaration(node.parent, roots) !== undefined;

/** A function between a node and its test decides whether it runs, unless it is a `waitFor` the test waits for. */
function enclosing(fn: ts.Node, roots: Roots): string | undefined {
  if (isCallback(fn, roots)) return undefined;
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return `function ${fn.name.getText()}`;
  const p = fn.parent;
  if (ts.isVariableDeclaration(p)) return `function ${p.name.getText()}`;
  if (!ts.isCallExpression(p) || p.expression === fn) return "function";
  const { root, members } = chain(p.expression);
  const waited = WAITS.has(members.at(-1) ?? root) || (root === "expect" && members[0] === "poll");
  return waited && (ts.isAwaitExpression(p.parent) || ts.isReturnStatement(p.parent)) ? undefined : `in ${canon(p.expression)}`;
}

/** `x.catch(…)` or `x.then(…, …)` around this node takes its failure. */
function caught(node: ts.Node): boolean {
  const p = node.parent;
  if (!ts.isPropertyAccessExpression(p) || p.expression !== node || !ts.isCallExpression(p.parent)) return false;
  return p.name.text === "catch" || (p.name.text === "then" && p.parent.arguments.length > 1);
}

/** The conditions, blocks and functions that decide whether this node runs and whether its failure is heard. */
export function guards(node: ts.Node, roots: Roots): string {
  const found: string[] = [];
  for (let at = node; at.parent; at = at.parent) {
    const p = at.parent;
    const fn = ts.isFunctionLike(at) ? enclosing(at, roots) : undefined;
    if (fn) found.push(fn);
    if (caught(at)) found.push(".catch");
    if (ts.isIfStatement(p) && at !== p.expression) found.push(`${at === p.elseStatement ? "else of " : ""}if (${canon(p.expression)})`);
    // A `try` with only `finally` hides nothing.
    else if (ts.isTryStatement(p) && (at !== p.tryBlock || p.catchClause)) found.push(at === p.tryBlock ? "try" : "finally");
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
export function whole(start: ts.Node): ts.Node {
  let node = start;
  for (;;) {
    const p = node.parent;
    const inChain =
      (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p) || ts.isCallExpression(p) || ts.isNonNullExpression(p)) && p.expression === node;
    if (!inChain) return node;
    node = p;
  }
}

export const hasCall = (node: ts.Node): boolean => ts.isCallExpression(node) || (node.getChildren().some(hasCall) && !ts.isIdentifier(node));

/** Names bound by the parameters of test callbacks (`t`, `ctx`, `{ skip }`), and names imported from node:assert. */
export function names(source: ts.SourceFile, roots: Roots): { context: Set<string>; asserting: Set<string> } {
  const context = new Set<string>();
  const asserting = new Set<string>();
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) context.add(name.text);
    else name.elements.forEach((e) => ts.isBindingElement(e) && bind(e.name));
  };
  const visit = (node: ts.Node): void => {
    if (isCallback(node, roots)) (node as ts.FunctionExpression).parameters.forEach((p) => bind(p.name));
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
  addCheckers(source, asserting);
  return { context, asserting };
}

/** Adds the local functions that assert, themselves or through one another: calling one is an assertion. */
function addCheckers(source: ts.SourceFile, asserting: Set<string>): void {
  const functions = new Map<string, ts.Node>();
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) functions.set(node.name.text, node.body);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isFunction(node.initializer)) functions.set(node.name.text, node.initializer!);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const asserts = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && (/^(expect|assert)/.test(node.text) || asserting.has(node.text))) ||
    !!ts.forEachChild(node, (child) => asserts(child) || undefined);
  for (let size = -1; size !== asserting.size;) {
    size = asserting.size;
    for (const [name, body] of functions) if (asserts(body)) asserting.add(name);
  }
}

const opensScope = (n: ts.Node): boolean =>
  ts.isSourceFile(n) ||
  ts.isBlock(n) ||
  ts.isCaseBlock(n) ||
  ts.isFunctionLike(n) ||
  ts.isCatchClause(n) ||
  ts.isForStatement(n) ||
  ts.isForOfStatement(n) ||
  ts.isForInStatement(n);

/** The names of variables and parameters that hide a variable, parameter, function or import of an enclosing scope. */
export function shadowing(source: ts.SourceFile): ts.Identifier[] {
  const scopes = new Map<ts.Node, Set<string>>();
  const hiding: ts.Identifier[] = [];
  const scopeOf = (node: ts.Node): ts.Node => {
    let at = node.parent;
    while (!opensScope(at)) at = at.parent;
    return at;
  };
  const declare = (name: ts.BindingName, scope: ts.Node, mayHide: ts.Identifier[]): void => {
    if (!ts.isIdentifier(name)) return name.elements.forEach((e) => ts.isBindingElement(e) && declare(e.name, scope, mayHide));
    scopes.set(scope, (scopes.get(scope) ?? new Set()).add(name.text));
    mayHide.push(name);
  };
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) declare(node.name, ts.isCatchClause(node.parent) ? node.parent : scopeOf(node), found);
    // Not the parameter names of a function type, which declare nothing.
    else if (ts.isParameter(node) && "body" in node.parent) declare(node.name, node.parent, found);
    else if (ts.isFunctionDeclaration(node) && node.name) declare(node.name, scopeOf(node), []);
    else if ((ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) && node.name) declare(node.name, source, []);
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const name of found) {
    let own: ts.Node = name;
    while (!scopes.get(own)?.has(name.text)) own = own.parent;
    for (let at = own.parent; at; at = at.parent)
      if (scopes.get(at)?.has(name.text)) {
        hiding.push(name);
        break;
      }
  }
  return hiding;
}
