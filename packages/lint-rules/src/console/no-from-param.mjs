import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";

const FILE = "apps/console/src/systems/thread/model/x.ts";
const at = (code) => ({ file: FILE, code });

const doc = {
  enforces:
    'The console\'s thread system writes no from parameter or field: no ?from= or &from= in a string or template, no from: value in an object literal (whatever its type; the { from } shorthand is not reported), and no .set("from", …) or .append("from", …).',
  why: "Threads page by cursor only (decision 0090).",
  files: ["apps/console/src/systems/thread/**/*.{ts,tsx}"],
  except: ["apps/console/src/**/*.test.{ts,tsx}", "apps/console/src/**/{testing,__fixtures__}/**"],
  examples: {
    good: [
      at(`export type Edge = { from: number };`),
      at(`const { from: start } = edge; export { start };`),
      at(`export const e = { from, to };`),
      at(`export const u = "?cursor=1&wolffrom=2";`),
      at(`params.get("from"); params.set("cursor", "from");`),
    ],
    bad: [
      at(`read({ from: 0 });`),
      at(`read({ from: page.next });`),
      at(`read({ "from": n });`),
      at(`export const u = "/v1/x?from=1";`),
      at("export const u = `${base}&from=${n}`;"),
      at(`params.set("from", String(n));`),
      at(`params?.append("from", n);`),
    ],
  },
};
const covers = inScope(doc);
const QUERY = /[?&]from=/;

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: { from: 'Threads page by cursor: no ?from= or &from= in a string, no from: value in an object, no .set or .append of "from".' },
  },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename))) return {};
    const check = (node, text) => {
      if (typeof text === "string" && QUERY.test(text)) context.report({ node, messageId: "from" });
    };
    return {
      CallExpression(node) {
        const callee = unwrap(node.callee);
        const method = callee.type === "MemberExpression" && !callee.computed ? callee.property.name : undefined;
        if ((method === "set" || method === "append") && node.arguments[0]?.value === "from") context.report({ node, messageId: "from" });
      },
      Literal: (node) => check(node, node.value),
      TemplateElement: (node) => check(node, node.value.raw),
      Property(node) {
        if (node.parent.type === "ObjectExpression" && !node.computed && !node.shorthand && (node.key.name ?? node.key.value) === "from")
          context.report({ node, messageId: "from" });
      },
    };
  },
};
