import path from "node:path";

const MARK = "/src/systems/";

/**
 * A file under src/systems/<a>/ may import only its own folder and src/shared/ (plus bare package names).
 * Another system is reached through its manifest's route helpers, never by import.
 * Resolved: relative paths and the "@/" alias (the console root). Dynamic import() with a string literal is checked too; require and computed specifiers are not.
 */
/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      cross: "System '{{from}}' imports system '{{to}}'. Use the route helpers on its manifest, passed in by the shell.",
      outside: "A system may import only its own folder and src/shared/. '{{source}}' is outside both.",
    },
  },
  create(context) {
    const file = context.filename.split(path.sep).join("/");
    const at = file.lastIndexOf(MARK);
    if (at < 0) return {};
    const root = file.slice(0, at);
    const rest = file.slice(at + MARK.length).split("/");
    const own = rest[0];
    if (rest.length < 2 || !own) return {};
    const check = (node) => {
      const source = node.source?.value;
      if (typeof source !== "string") return;
      let target;
      if (source.startsWith(".")) target = path.posix.resolve(path.posix.dirname(file), source);
      else if (source.startsWith("@/")) target = path.posix.join(root, source.slice(2));
      else return;
      const rel = path.posix.relative(root, target);
      if (rel === "src/shared" || rel.startsWith("src/shared/")) return;
      if (rel.startsWith("src/systems/")) {
        const to = rel.slice("src/systems/".length).split("/")[0];
        if (to === own) return;
        context.report({ node, messageId: "cross", data: { from: own, to } });
        return;
      }
      context.report({ node, messageId: "outside", data: { source } });
    };
    return { ImportDeclaration: check, ExportNamedDeclaration: check, ExportAllDeclaration: check, ImportExpression: check };
  },
};
