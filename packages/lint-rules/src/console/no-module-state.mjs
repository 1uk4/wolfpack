import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";

const HOOKS = "apps/console/src/systems/a/hooks.ts";
const at = (code, file = HOOKS) => ({ file, code });

const doc = {
  enforces:
    "A console system's service and hooks files hold no module-level let or var, no module-level const that starts from a new Map, Set or WeakMap (also cast, or with set or add chained on it), and no default export of one.",
  why: "Two panes mount the same system: keep state in the component, the query cache or a file of its own.",
  files: ["apps/console/src/systems/*/{service,hooks}.{ts,tsx}"],
  examples: {
    good: [
      at(`export const LIMIT = 3;`),
      at(`export function f() { let n = 0; return [n, new Map()]; }`),
      at(`export default function f() { return new Map(); }`),
      at(`export const keys = Object.keys(new Map());`),
      at(`export const a = new Set(x).has(y);`),
      at(`export const a = new Map(x).get("k");`),
      at(`let n = 0; export { n };`, "apps/console/src/systems/a/watch-state.ts"),
    ],
    bad: [
      at(`let n = 0; export { n };`),
      at(`export let n = 0;`),
      at(`var n = 0; export { n };`),
      at(`export const seen = new Map();`),
      at(`const seen: Set<string> = new Set(); export { seen };`, "apps/console/src/systems/a/service.ts"),
      at(`export const seen = new WeakMap<object, number>();`),
      at(`export const seen = new Map() as ReadonlyMap<string, number>;`),
      at(`export const seen = new Set() satisfies Set<string>;`),
      at(`export const seen = new Map()!;`),
      at(`export const seen = new Map().set("a", 1);`),
      at(`export const seen = (new Set().add(1) as Set<number>).add(2);`),
      at(`export default new Map();`),
    ],
  },
};
const covers = inScope(doc);

/**
 * The collection `init` evaluates to: `new Map()`, also wrapped (`as T`, `!`) or through calls that return it (`.set` of a map,
 * `.add` of a set).
 */
const collectionOf = (init) => {
  const node = unwrap(init);
  if (node?.type === "NewExpression") return ["Map", "Set", "WeakMap"].find((name) => name === node.callee.name);
  if (node?.type !== "CallExpression" || node.callee.type !== "MemberExpression") return undefined;
  const kind = collectionOf(node.callee.object);
  const method = node.callee.property.name ?? node.callee.property.value;
  return method === (kind === "Set" ? "add" : "set") ? kind : undefined;
};

export default {
  meta: { type: "problem", schema: [], messages: { state: "No module-level mutable state in a service or hooks file: two panes share it." } },
  runs: "pnpm lint (CI: checks job)",
  doc,
  create(context) {
    if (!covers(repoPathOf(context.filename))) return {};
    return {
      Program(program) {
        for (const statement of program.body) {
          if (statement.type === "ExportDefaultDeclaration") {
            if (collectionOf(statement.declaration)) context.report({ node: statement, messageId: "state" });
            continue;
          }
          const node = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
          if (node?.type !== "VariableDeclaration" || node.declare) continue;
          if (node.kind !== "const" || node.declarations.some((d) => collectionOf(d.init))) context.report({ node, messageId: "state" });
        }
      },
    };
  },
};
