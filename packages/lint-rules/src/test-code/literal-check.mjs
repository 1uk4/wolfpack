import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";
import { chain, importsOf, TEST_FILES } from "./shared.mjs";

const at = (code, from = `import assert from "node:assert/strict"; `) => ({ file: "packages/a/src/x.test.ts", code: from + code });

const doc = {
  enforces: "No check compares a literal with a literal.",
  why: "It passes or fails whatever the code does (testing.md 3).",
  files: TEST_FILES,
  examples: {
    good: [
      at(`expect(f()).toBe(1);`),
      at(`expect([a, 2]).toEqual([1, 2]);`),
      at(`assert.equal(f(), "x");`),
      at(`assert.ok(false, "unreachable");`),
      at(`expect(1).toBe(one);`),
      at(`queue.equal(1, 1);`),
    ],
    bad: [
      at(`expect(true).toBe(true);`),
      at(`expect("a").not.toEqual("b");`),
      at(`expect.soft([1, { a: -2 }]).toStrictEqual([1, { a: -2 }]);`),
      at(`expect(1).toBeTruthy();`),
      at(`v.expect([1]).toEqual([1]);`, `import * as v from "vitest"; `),
      at(`assert(true);`),
      at(`expect<number>(1).toBe(1);`),
      at(`expect(/* why */ 1).toBe(1);`),
      at(`expect\n  .soft(\n    // why\n    1,\n  )\n  .toBe(1);`),
      at(`expect((1)).toBe(1);`),
      at(`assert\n  .ok\n  (true);`),
      at(`check(true);`, `import check from "node:assert"; `),
      at(`s(true);`, `import { strict as s } from "node:assert"; `),
      at(`assert.ok("x");`),
      at(`assert.equal(1, 1);`),
      at(`assert.strict.deepStrictEqual([], []);`),
      at(`same(1, 2);`, `import { notStrictEqual as same } from "node:assert"; `),
      at(`a.equal(1 as number, 1);`, `import * as a from "node:assert"; `),
    ],
  },
};
const covers = inScope(doc);

const NAMES = "expect|soft|assert|strict|ok|equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual";
const TRIVIA = String.raw`(?:\s|\(|\/\*[\s\S]*?\*\/|\/\/.*\n)*`;
const LITERAL_START = String.raw`(?:["'\x60\d[{+!~<\/-]|(?:true|false|null|undefined|NaN|void|typeof)\b)`;
const MAY_COMPARE = new RegExp(String.raw`\b(?:${NAMES})\b(?:\s*(?:<|\/[*/]|as\b)|["'\x60\])]*\s*(?:(?:\?\.|!)\s*)?\(${TRIVIA}${LITERAL_START})`);
const RENAMED = new RegExp(
  String.raw`\b(?:${NAMES}|default)\s+as\s+\w|\bimport\s+(?!(?:assert|strict)\b)(?:\*\s*as\s+)?[\w$]+[^;"']*from\s*["'](?:node:)?assert`,
);
const mayCompare = (text) => MAY_COMPARE.test(text) || RENAMED.test(text);

const isLiteral = (wrapped) => {
  const node = unwrap(wrapped);
  if (!node) return false;
  if (node.type === "Literal") return true;
  if (node.type === "Identifier") return node.name === "undefined" || node.name === "NaN";
  if (node.type === "TemplateLiteral") return node.expressions.length === 0;
  if (node.type === "UnaryExpression") return isLiteral(node.argument);
  if (node.type === "ArrayExpression") return node.elements.every(isLiteral);
  return node.type === "ObjectExpression" && node.properties.every((p) => p.type === "Property" && !p.computed && isLiteral(p.value));
};

const COMPARE = /^(not)?(equal|strictEqual|deepEqual|deepStrictEqual)$/i;

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { literal: "This compares a literal with a literal: check a value the code produced, or delete the check." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename)) || !mayCompare(context.sourceCode.text)) return {};
    let modules;
    let vitest;
    const report = (node) => context.report({ node, messageId: "literal" });
    const assertion = (node) => {
      const { root, path } = chain(node.callee);
      const local = modules.get(root);
      if (!local) return;
      const names = [local, ...path].filter((n) => n !== "*" && n !== "strict");
      if (names.length > 1) return;
      const name = names[0] ?? "ok";
      const [a, b] = node.arguments;
      if (name === "ok" && isLiteral(a) && unwrap(a).value) report(node);
      if (COMPARE.test(name) && isLiteral(a) && isLiteral(b)) report(node);
    };
    const expectation = (node) => {
      let subject = unwrap(node.callee);
      const matcher = subject.property?.name;
      while (subject?.type === "MemberExpression") subject = unwrap(subject.object);
      if (subject?.type !== "CallExpression" || !isLiteral(subject.arguments[0])) return;
      const { root, path } = chain(subject.callee);
      const [first, ...rest] = [vitest.get(root) ?? root, ...path].filter((n) => n !== "*");
      if (first !== "expect" || rest.some((p) => p !== "soft")) return;
      if (/^to(Be|Equal|StrictEqual)$/.test(matcher) ? isLiteral(node.arguments[0]) : /^toBe(Truthy|Falsy|Defined|Undefined|Null)$/.test(matcher)) report(node);
    };
    return {
      Program(node) {
        modules = importsOf(node, /^(node:)?assert(\/strict)?$/);
        vitest = importsOf(node, /^vitest$/);
      },
      CallExpression(node) {
        if (unwrap(node.callee).type === "MemberExpression") expectation(node);
        if (modules.size) assertion(node);
      },
    };
  },
};
