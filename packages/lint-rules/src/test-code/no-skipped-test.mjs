import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";
import { chain, importsOf, TEST_FILES } from "./shared.mjs";

const at = (code) => ({ file: "packages/a/src/x.test.ts", code });
const node = (code) => at(`import { describe, it, test } from "node:test"; ${code}`);

const doc = {
  enforces:
    "No skipped, focused or todo tests, in vitest and node:test. A skip with a condition is fine; ctx.skip() or ctx.todo() counts as unconditional when no if, loop, switch, try or return comes before it in the test body.",
  why: "A skipped test protects nothing, and a focused one silently drops the rest (testing.md 6).",
  files: TEST_FILES,
  examples: {
    good: [
      at(`it.skipIf(!found)("x", f);`),
      at(`const d = found ? describe : describe.skip; d("x", f);`),
      node(`it("x", { skip: process.platform === "win32" }, f);`),
      node(`it("x", { skip: false, timeout: 1 }, f);`),
      at(`queue.skip(); api.only({ todo: true });`),
      at(`it("x", (ctx) => { if (!found) ctx.skip(); f(); });`),
      at(`it("x", (ctx) => { ctx.skip(!found); });`),
      at(`it("x", ({ skip }) => { if (!found) return f(); skip(); });`),
      at(`it.each(rows)("x", (cursor) => { cursor.skip(); });`),
      at(`it("x", ({ db }) => { a.b.skip(); });`),
      at(`it("x", async ({ page }) => { this.reader.skip(); });`),
      at(`it("x", ({ skip = 1 }) => { a.b.skip(); });`),
    ],
    bad: [
      at(`it.skip("x", f);`),
      at(`it\n  .skip /* why */ ("x", f);`),
      at(`it["only"]("x", f);`),
      at(`it("x", (ctx) => { ctx.skip(); });`),
      at(`it("x", async ({ skip }) => { const a = 1; skip("why"); });`),
      node(`test("x", (t) => t.skip());`),
      node(`test("x", async (t) => { await t.skip(); });`),
      node(`test("x", (t) => { t.todo(); });`),
      at(`describe.only("x", f);`),
      at(`test.todo("x");`),
      at(`it.concurrent.skip("x", f);`),
      at(`it.skip.each([1])("x", f);`),
      at(`it.skipIf(a).only("x", f);`),
      at(`import { it as spec } from "vitest"; spec.skip("x", f);`),
      at(`import * as v from "vitest"; v.describe.only("x", f);`),
      node(`test.only("x", f);`),
      node(`describe.skip("x", f);`),
      node(`it("x", { skip: true }, f);`),
      node(`it("x", { only: true }, f);`),
      node(`describe("x", { todo: "later" }, f);`),
      at(`import t from "node:test"; t.skip("x", f);`),
      at(`import * as nt from "node:test"; nt.it("x", { skip: "broken" }, f);`),
    ],
  },
};
const covers = inScope(doc);

const BRANCHES = /^(If|Switch|Try|Return|Throw|For|ForIn|ForOf|While|DoWhile)Statement$/;

const MAY_SKIP = /\.\s*(?:skip|only|todo)\b|\b(?:skip|only|todo)\b["'`]?\s*(?:[:\](.<?!)`]|\/[*/]|as\b)/;
const TEST = /^(it|test|describe|suite)$/;
const OFF = /^(skip|only|todo)$/;
const fixed = (value) => (value.type === "TemplateLiteral" ? value.expressions.length === 0 : value.type === "Literal" && Boolean(value.value));

function skipInBody(fn, context) {
  if (!context) return;
  const destructured = context.type === "ObjectPattern" ? context.properties.find((p) => p.key?.name === "skip")?.value.name : undefined;
  const isSkip = ({ callee }) => {
    if (context.type !== "Identifier") return destructured !== undefined && callee.name === destructured;
    return callee.type === "MemberExpression" && callee.object.name === context.name && /^(skip|todo)$/.test(callee.property.name);
  };
  for (const statement of fn.body.type === "BlockStatement" ? fn.body.body : [{ type: "ExpressionStatement", expression: fn.body }]) {
    if (BRANCHES.test(statement.type)) return;
    const expression = unwrap(statement.expression);
    const call = expression?.type === "AwaitExpression" ? unwrap(expression.argument) : expression;
    if (call?.type !== "CallExpression" || !isSkip(call)) continue;
    const [first] = call.arguments;
    if (!first || first.value === true || typeof first.value === "string") return call;
  }
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { off: "'{{how}}' test: make it run, delete it, or skip it on a condition (skipIf, or a skip option that is computed)." },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename)) || !MAY_SKIP.test(context.sourceCode.text)) return {};
    let imported;
    const report = (at, how) => context.report({ node: at, messageId: "off", data: { how } });
    return {
      Program(program) {
        imported = importsOf(program, /^(vitest|node:test)$/);
      },
      CallExpression(call) {
        const { root, path, afterLastCall } = chain(call.callee);
        const as = imported.get(root) ?? root;
        const names = as === "*" ? path : [as, ...path];
        if (!TEST.test(names[0] ?? "") && !(as === "*" && OFF.test(names[0] ?? ""))) return;
        const how = afterLastCall.find((name) => OFF.test(name));
        if (how) return report(call, how);
        for (const arg of call.arguments) {
          if (/FunctionExpression$/.test(arg.type) && !path.includes("each")) {
            const skip = skipInBody(arg, arg.params[path.includes("for") ? 1 : 0]);
            if (skip) return report(skip, `${skip.callee.property?.name ?? "skip"}()`);
          }
          if (arg.type !== "ObjectExpression") continue;
          for (const p of arg.properties) {
            const key = p.key?.name ?? p.key?.value;
            if (OFF.test(key) && fixed(p.value)) return report(p, key);
          }
        }
      },
    };
  },
};
