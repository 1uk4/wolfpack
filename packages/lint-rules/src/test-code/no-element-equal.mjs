import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";
import { chain, importsOf } from "./shared.mjs";

const COMPARE = /^(not)?(equal|strictEqual|deepEqual|deepStrictEqual|Equal|StrictEqual|DeepEqual|DeepStrictEqual)$/;
const FINDS = /^(querySelector(All)?|closest|getElementById|(get|query|find)(All)?By(Role|LabelText|PlaceholderText|Text|DisplayValue|AltText|Title|TestId))$/;

const at = (code) => ({
  file: "apps/console/src/x.test.tsx",
  code: `import assert from "node:assert/strict"; ` + code,
});

const doc = {
  enforces: "Console tests do not compare a DOM element with assert.equal, strictEqual, deepEqual, deepStrictEqual or their not forms.",
  why: "A failing comparison prints the whole DOM tree, which has used up a machine's memory: write assert.ok(a === b). Not seen, for lack of types: an element from a helper function, a parameter, a let, a property, another file, or any other DOM API.",
  files: ["apps/console/**/*.{test,suite}.{ts,tsx,mts,js,jsx,mjs}", "apps/console/**/{testing,__fixtures__}/**"],
  examples: {
    good: [
      at(`assert.ok(c.querySelector("a") === null);`),
      at(`assert.equal(c.querySelector("a")?.textContent, "x");`),
      at(`assert.equal(await repo.findById("x"), null);`),
      at(`assert.deepEqual(store.getByName("x"), b);`),
      at(`assert.equal(c.querySelectorAll("a").length, 2);`),
      at(`assert.equal(document.activeElement?.tagName, "A");`),
      at(`const n = c.querySelector("a")?.id; assert.equal(n, "x");`),
      at(`const n = c.querySelector("a"); function f(n) { assert.equal(n, 1); }`),
      at(`assert.deepEqual([...c.querySelectorAll("a")].map((a) => a.id), []);`),
    ],
    bad: [
      at(`assert.equal(c.querySelector("a"), null);`),
      at(`assert.strictEqual(null, el.closest("a"));`),
      at(`assert.deepEqual(screen.queryByText("x"), null);`),
      at(`assert.deepStrictEqual(getByRole("button"), b);`),
      at(`assert.notEqual(document.activeElement, null);`),
      at(`assert.notStrictEqual(c.querySelector("a")!, b, "why");`),
      at(`assert.notDeepEqual(c?.querySelector("a") ?? null, null);`),
      at(`assert.equal(c.querySelectorAll("a")[0], b);`),
      at(`assert.deepEqual([...c.querySelectorAll("a")], []);`),
      at(`const n = c.querySelector("a") as HTMLElement; test("t", () => assert.equal(n, b));`),
      at(`assert.strict.equal(await findByText("x"), b);`),
      at(`assert.equal(screen.queryAllByTestId("x")[0], b);`),
      at(`assert.equal(screen.getByLabelText("x"), b);`),
    ],
  },
};
const covers = inScope(doc);

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { element: "A failure here prints the whole DOM tree: compare with assert.ok(a === b) (or !==) instead." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename)) || !/\bassert\b/.test(context.sourceCode.text)) return {};
    let modules;
    const constInit = (id) => {
      for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
        const variable = scope.set.get(id.name);
        if (!variable) continue;
        const def = variable.defs[0];
        return def?.type === "Variable" && def.parent?.kind === "const" && def.node.id.type === "Identifier" ? def.node.init : undefined;
      }
      return undefined;
    };
    const isElement = (raw, seen = new Set()) => {
      let node = raw && unwrap(raw);
      while (node?.type === "AwaitExpression") node = unwrap(node.argument);
      if (!node) return false;
      const is = (n) => isElement(n, seen);
      switch (node.type) {
        case "CallExpression": {
          const callee = unwrap(node.callee);
          const name = callee.type === "MemberExpression" ? callee.property.name : callee.name;
          return FINDS.test(name ?? "");
        }
        case "MemberExpression":
          return node.computed ? node.property.type === "Literal" && is(node.object) : node.property.name === "activeElement";
        case "LogicalExpression":
          return is(node.left) || is(node.right);
        case "ConditionalExpression":
          return is(node.consequent) || is(node.alternate);
        case "ArrayExpression":
          return node.elements.some((e) => is(e?.type === "SpreadElement" ? e.argument : e));
        case "Identifier": {
          if (seen.has(node.name)) return false;
          seen.add(node.name);
          return is(constInit(node));
        }
        default:
          return false;
      }
    };
    const isCompare = (callee) => {
      const { root, path } = chain(callee);
      const local = modules.get(root);
      const names = [local ?? root, ...path].filter((n) => n !== "*" && n !== "strict" && n !== "default");
      if (local) return names.length === 1 && COMPARE.test(names[0]);
      return path.at(-2) === "assert" && COMPARE.test(path.at(-1));
    };
    return {
      Program(node) {
        modules = importsOf(node, /^(node:)?assert(\/strict)?$/);
      },
      CallExpression(node) {
        if (isCompare(node.callee) && node.arguments.slice(0, 2).some((a) => isElement(a))) context.report({ node, messageId: "element" });
      },
    };
  },
};
