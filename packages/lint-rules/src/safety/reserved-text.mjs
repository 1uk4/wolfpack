import { inScope, repoPathOf } from "../scope.mjs";
import table from "./reserved-text-table.mjs";

/** The pattern without a leading lookbehind: what comes before a string's text differs between the string and the source (`${b}/api/`). */
const anywhere = ({ source, flags }) => new RegExp(source.replace(/^\(\?<[!=](?:\[[^\]]*\]|\\.|[^()[\\])*\)/, ""), flags);
/** Throws for a pattern the text pre-check cannot run over a whole file: it would skip files the pattern should report. */
const precheck = ({ id, pattern }) => {
  const stripped = anywhere(pattern);
  const outsideClasses = stripped.source.replace(/\\.|\[(?:\\.|[^\\\]])*\]/g, "");
  if (/\(\?<[=!]|[\^$]/.test(outsideClasses))
    throw new Error(`wp/reserved-text: entry "${id}": the pattern ${pattern} may only have a lookbehind at its start and no ^ or $`);
  return stripped;
};
const compiled = table.map((entry) => ({ ...entry, covers: inScope(entry), anywhere: precheck(entry) }));

/**
 * Words only a few files may write. Matched in identifiers (import, call, member, re-export, declaration, key) and in string,
 * template, regex and JSX text, so string-keyed access and a route inside a longer string count (`members`: also `a.b` as one text). Comments are not read.
 */
export default {
  meta: { type: "problem", schema: [], messages: { reserved: "[{{id}}] {{why}} Not allowed here: '{{word}}'." } },
  runs: "pnpm lint (CI: checks job)",
  entries: table,
  create(context) {
    const file = repoPathOf(context.filename);
    const inFile = compiled.filter((e) => e.covers(file));
    if (inFile.length === 0) return {};
    // Cheap check first: a file whose text never has the word needs no visitor. An identifier spelled with escapes gets past it.
    const { text } = context.sourceCode;
    const entries = inFile.filter((e) => e.members || e.anywhere.test(text));
    if (entries.length === 0) return {};

    const seen = new Set();
    const check = (node, value, among = entries) => {
      for (const entry of among) {
        const word = entry.pattern.exec(value)?.[0];
        // `import { x }` is two identifiers at one place: report it once.
        const at = `${entry.id} ${node.range[0]}`;
        if (word === undefined || seen.has(at)) continue;
        seen.add(at);
        context.report({ node, messageId: "reserved", data: { id: entry.id, why: entry.why, word } });
      }
    };
    const name = (node) => check(node, node.name);
    const members = entries.filter((e) => e.members);
    const member = (node) => {
      const object = node.object.name ?? node.object.property?.name;
      check(node, `${object}.${node.computed ? node.property.value : node.property.name}`, members);
    };
    return {
      ...(members.length > 0 && { MemberExpression: member }),
      Identifier: name,
      JSXIdentifier: name,
      PrivateIdentifier: name,
      // The source spelling.
      Literal: (node) => check(node, node.raw),
      TemplateElement: (node) => check(node, node.value.raw),
      JSXText: (node) => check(node, node.raw),
    };
  },
};
