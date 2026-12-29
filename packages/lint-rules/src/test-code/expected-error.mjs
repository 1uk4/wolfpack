import { inScope, repoPathOf } from "../scope.mjs";
import { chain, importsOf, TEST_FILES } from "./shared.mjs";

const at = (code, from = `import assert from "node:assert/strict"; `) => ({ file: "packages/a/src/x.test.ts", code: from + code });

const doc = {
  enforces: "assert.throws and assert.rejects say which error they expect.",
  why: "Without one any error passes, such as a TypeError from a typo in the test (testing.md 3.7).",
  files: TEST_FILES,
  examples: {
    good: [
      at(`assert.throws(f, /bad shard/);`),
      at(`await assert.rejects(p, TypeError);`),
      at(`assert.throws(f, { message: "x" }, "why");`),
      at(`assert.doesNotThrow(f);`),
      at(`queue.rejects(a);`),
      at(`assert.throws(...args);`),
    ],
    bad: [
      at(`assert.throws(f);`),
      at(`assert.throws /* why */ (f);`),
      at(`assert\n  .rejects\n  (p);`),
      at(`assert.throws<Error>(f);`),
      at(`(assert.throws)(f);`),
      at(`await assert.rejects(p);`),
      at(`assert.throws(f, "a message, not the expected error");`),
      at(`assert.throws(f, undefined);`),
      at(`assert.strict.throws(f);`),
      at(`a.throws(f);`, `import * as a from "node:assert"; `),
      at(`a.rejects(p);`, `import { strict as a } from "node:assert"; `),
      at(`t(f);`, `import { throws as t } from "node:assert/strict"; `),
      at(`assert.throws(f);`, `import { assert } from "vitest"; `),
      at(`test("x", (t) => t.assert.throws(f));`, ""),
    ],
  },
};
const covers = inScope(doc);

const namesNoError = (node) =>
  !node || node.type === "TemplateLiteral" || (node.type === "Literal" && typeof node.value === "string") || node.name === "undefined";

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { any: "Any error passes here: give the expected error as the second argument (a message regex, a class or an object)." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename)) || !/\b(?:throws|rejects)\b["'`]?\s*(?:[\](<?!)]|\/[*/]|as\b)/.test(context.sourceCode.text)) return {};
    let modules;
    let vitest;
    const isAssert = (callee) => {
      const { root, path } = chain(callee);
      const local = modules.get(root) ?? (vitest.get(root) === "assert" ? "*" : undefined);
      const names = [local ?? root, ...path].filter((n) => n !== "*" && n !== "strict");
      if (local) return names.length === 1 && /^(throws|rejects)$/.test(names[0]);
      return path.at(-2) === "assert" && /^(throws|rejects)$/.test(path.at(-1));
    };
    return {
      Program(node) {
        modules = importsOf(node, /^(node:)?assert(\/strict)?$/);
        vitest = importsOf(node, /^vitest$/);
      },
      CallExpression(node) {
        if (node.arguments.some((a) => a.type === "SpreadElement")) return;
        if (namesNoError(node.arguments[1]) && isAssert(node.callee)) context.report({ node, messageId: "any" });
      },
    };
  },
};
