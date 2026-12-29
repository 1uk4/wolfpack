import { isBuiltin } from "node:module";
import { inScope, repoPathOf, targetOf } from "../scope.mjs";
import table from "./table.mjs";

/** Matcher kinds for `deny`; each takes the matcher's value and the import. A new kind is one line here. */
export const MATCHERS = {
  /** A pattern on the specifier as written. */
  specifier: (pattern, { spec }) => pattern.test(spec),
  /** A repo file or folder that the import leads to, however it is written. Extensions do not count. */
  path: (path, { target }) => {
    const bare = (p) => p.replace(/\.[cm]?[jt]sx?$/, "");
    return target !== undefined && (bare(target) === bare(path) || target.startsWith(`${path}/`));
  },
  /** Any Node builtin, with or without "node:". */
  builtin: (_, { spec }) => spec.startsWith("node:") || isBuiltin(spec),
};

const compiled = table.map((entry) => ({ ...entry, covers: inScope(entry) }));

/** The specifier an import names, or the fixed start of a concatenated one. */
function specifierOf(node) {
  if (!node) return undefined;
  if (typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") return node.quasis[0]?.value.cooked;
  if (node.type === "BinaryExpression") return specifierOf(node.left);
  return undefined;
}

/** `{import("x").T}` and `@import { T } from "x"`. */
const JSDOC_IMPORTS = [/\{[^{}]*?\bimport\(\s*["']([^"']+)["']/g, /@import\b[^@]*?\bfrom\s*["']([^"']+)["']/g];

export default {
  meta: { type: "problem", schema: [], messages: { denied: "[{{id}}] {{why}} Not allowed here: '{{spec}}'." } },
  runs: "pnpm lint (CI: checks job)",
  entries: table,
  create(context) {
    const file = repoPathOf(context.filename);
    const entries = compiled.filter((e) => e.covers(file));
    if (entries.length === 0) return {};

    const check = (node, source) => {
      const spec = specifierOf(source);
      if (spec === undefined) return;
      const target = targetOf(spec, file);
      for (const entry of entries) {
        const denied = entry.deny.some((m) => Object.entries(m).some(([kind, value]) => MATCHERS[kind]?.(value, { spec, target })));
        if (denied) context.report({ node, messageId: "denied", data: { id: entry.id, why: entry.why, spec } });
      }
    };
    const bySource = (node) => check(node, node.source);
    return {
      ImportDeclaration: bySource,
      ExportNamedDeclaration: bySource,
      ExportAllDeclaration: bySource,
      ImportExpression: bySource,
      // In JavaScript a JSDoc import("…") is a type import too.
      Program(program) {
        for (const comment of context.sourceCode.getAllComments())
          if (comment.type === "Block" && comment.value.startsWith("*"))
            for (const form of JSDOC_IMPORTS) for (const m of comment.value.matchAll(form)) check(comment, { value: m[1] });
      },
      TSImportType: (node) => check(node, node.source ?? node.argument?.literal ?? node.argument),
      TSImportEqualsDeclaration: (node) => check(node, node.moduleReference.expression),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") check(node, node.arguments[0]);
      },
    };
  },
};
