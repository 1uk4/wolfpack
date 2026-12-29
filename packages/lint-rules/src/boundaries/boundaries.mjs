import { isBuiltin } from "node:module";
import { inScope, repoPathOf, targetOf } from "../scope.mjs";
import table from "./table.mjs";

/** Matcher kinds for `deny`; each takes the matcher's value and the import. A new kind is one line here. */
export const MATCHERS = {
  /** A pattern on the specifier as written. */
  specifier: (pattern, { spec }) => pattern.test(spec),
  /** A repo file or folder that the import leads to, however it is written. Extensions do not count. */
  path: (path, { target }) => leadsTo(target, path),
  /** Any Node builtin, with or without "node:". */
  builtin: (_, { spec }) => spec.startsWith("node:") || isBuiltin(spec),
  /** One export of what `path` holds: named in braces under either name, or reachable because the whole module is taken. */
  imported: ({ path, name }, { target, names, whole }) => leadsTo(target, path) && (whole || names.includes(name)),
  computed: (_, { computed }) => computed,
  /** Folder layers below `root`: a file in a listed folder may import, of the listed folders, only its own and those in its list. */
  layers: ({ root, allowed }, { file, target }) => {
    const folder = (p) => (p?.startsWith(`${root}/`) ? p.slice(root.length + 1).split("/")[0] : undefined);
    const [from, to] = [folder(file), folder(target)];
    return Object.hasOwn(allowed, from) && Object.hasOwn(allowed, to) && from !== to && !allowed[from].includes(to);
  },
};

const bare = (p) => p.replace(/\.[cm]?[jt]sx?$/, "");
const leadsTo = (target, path) => target !== undefined && (bare(target) === bare(path) || target.startsWith(`${path}/`));

const compiled = table.map((entry) => ({ ...entry, covers: inScope(entry) }));

/** `"x" as T`, `<T>"x"`, `"x" satisfies T` and `"x"!`: the string inside still counts. */
const CASTS = new Set(["TSAsExpression", "TSTypeAssertion", "TSSatisfiesExpression", "TSNonNullExpression"]);

/** The specifier an import names, or the fixed start of a concatenated one. */
function specifierOf(node) {
  if (!node) return undefined;
  if (typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") return node.quasis[0]?.value.cooked;
  if (node.type === "BinaryExpression") return specifierOf(node.left);
  if (CASTS.has(node.type)) return specifierOf(node.expression);
  return undefined;
}

const written = (node) =>
  typeof node.value === "string" || (node.type === "TemplateLiteral" && node.expressions.length === 0) || (CASTS.has(node.type) && written(node.expression));

const isRequire = ({ type, name, property }) => (type === "Identifier" ? name : property?.name) === "require";

/** `{import("x").T}` and `@import { T } from "x"`. */
const JSDOC_IMPORTS = [/\{[^{}]*?\bimport\(\s*(["'])([^"'\r\n]+)\1/g, /@import\b[^@]*?\bfrom(?:\s|\*)*(["'])([^"'\r\n]+)\1/g];

const denies = (entry, found) => entry.deny.some((m) => Object.entries(m).some(([kind, value]) => MATCHERS[kind]?.(value, found)));

export default {
  meta: { type: "problem", schema: [], messages: { denied: "[{{id}}] {{why}} Not allowed here: '{{spec}}'." } },
  runs: "pnpm lint (CI: checks job)",
  entries: table,
  create(context) {
    const file = repoPathOf(context.filename);
    const entries = compiled.filter((e) => e.covers(file));
    if (entries.length === 0) return {};

    /** `how`: the names in braces, whether the whole module is taken, and whether the compiler erases the import. */
    const check = (node, source, { names = [], whole = false, typeOnly = false, computed = false } = {}) => {
      const named = specifierOf(source);
      if (named === undefined && !computed) return;
      const spec = named ?? "";
      const found = { spec, file, target: targetOf(spec, file), names, whole: whole && !typeOnly, computed };
      for (const entry of entries) {
        if (entry.runtimeOnly && typeOnly) continue;
        if (denies(entry, found))
          context.report({ node, messageId: "denied", data: { id: entry.id, why: entry.why, spec: computed ? context.sourceCode.getText(source) : spec } });
      }
    };
    /** `import … from` and `export … from`: erased if marked `type`, as a whole or in every one of its braces. */
    const declaration = (node) => {
      const specifiers = node.specifiers ?? [];
      const kind = (n) => n.importKind ?? n.exportKind;
      check(node, node.source, {
        names: specifiers.flatMap((s) => [s.imported, s.local, s.exported]).map((n) => n?.name ?? n?.value),
        whole: node.type === "ExportAllDeclaration" || specifiers.some((s) => s.type === "ImportNamespaceSpecifier"),
        typeOnly: kind(node) === "type" || (specifiers.length > 0 && specifiers.every((s) => kind(s) === "type")),
      });
    };
    return {
      ImportDeclaration: declaration,
      ExportNamedDeclaration: declaration,
      ExportAllDeclaration: declaration,
      ImportExpression: (node) => check(node, node.source, { whole: true, computed: !written(node.source) }),
      // In JavaScript a JSDoc import("…") is a type import too.
      Program(program) {
        for (const comment of context.sourceCode.getAllComments())
          if (comment.type === "Block" && comment.value.startsWith("*"))
            for (const form of JSDOC_IMPORTS) for (const m of comment.value.matchAll(form)) check(comment, { value: m[2] }, { typeOnly: true });
      },
      TSImportType: (node) => check(node, node.source ?? node.argument?.literal ?? node.argument, { typeOnly: true }),
      TSImportEqualsDeclaration: (node) => check(node, node.moduleReference.expression, { whole: true, typeOnly: node.importKind === "type" }),
      CallExpression(node) {
        const [source] = node.arguments;
        if (source && isRequire(node.callee)) check(node, source, { whole: true, computed: !written(source) });
      },
    };
  },
};
