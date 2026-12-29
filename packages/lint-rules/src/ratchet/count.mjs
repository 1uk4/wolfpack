// What the counted limits count, read from the parser's comments and syntax tree. Runs inside Oxlint, in canary mode only.
import { inScope, repoPathOf } from "../scope.mjs";
import { unwrap } from "../unwrap.mjs";

const DISABLE = /^[\s*]*(?:oxlint|eslint)-disable(?![a-z])/;
/** Lines that speak to a tool. */
const DIRECTIVE = new RegExp(
  String.raw`^[\s*]*(?:(?:oxlint|eslint)-(?:disable|enable|env)|@ts-(?:ignore|expect-error|nocheck|check)|/\s*<(?:reference|amd)|` +
    String.raw`prettier-ignore|oxfmt-ignore|(?:v8|c8|istanbul) ignore|@(?:vitest|jest)-environment|webpack[A-Z]\w*:|@vite-ignore|turbopack[A-Z]\w*|` +
    String.raw`[#@]__(?:PURE|NO_SIDE_EFFECTS)__|[#@] source(?:Mapping)?URL=|wolfpack-test:|boundary-allow:)`,
);
/** Lint tools read globals and rule settings from a block comment only; in a "//" comment these are words. */
const BLOCK_CONFIG = /^\s*(?:globals?\s|eslint\s+["']?[@\w/-]+["']?\s*:)/;
/** A line holding only delimiters. */
const BLANK = /^[\s*/]*$/;
/** A licence tag or generated-file marker: free in a file's opening comment. */
const TAG =
  /^[\s*!]*(?:SPDX-[\w-]+:|Copyright (?:\(c\)|©|\d{4})|\(c\) \d{4}|All rights reserved|Licensed under |(?:MIT|BSD) License|@(?:license|preserve|copyright|generated)\b|(?:(?:This (?:file|code) is |Code |Auto-?)?[Gg]enerated (?:by|file))|DO NOT EDIT|Do not edit)/;
/** How the paragraphs of standard licence texts start: in a file's opening comment the whole paragraph is free. */
const LICENCE =
  /^[\s*!]*(?:Permission is hereby granted|The above copyright notice|(?:THE|THIS) SOFTWARE IS PROVIDED|Redistribution and use|Neither the name|Licensed under the Apache License|You may obtain a copy|Unless required by applicable law|This (?:program|library) is (?:free software|distributed)|You should have received|This Source Code Form is subject to|This source code is licensed)/;
/** The public protocol package documents its API in doc comments. */
const isPublicApi = inScope({
  files: ["packages/protocol/src/**"],
  except: ["**/*.test.{ts,tsx}", "packages/protocol/src/**/{testing,__fixtures__}/**"],
});

export function* commentLines(text, all, skip = () => false) {
  // Comments need only the text: building the syntax tree for every file doubles the run.
  let opening = 0; // end of the comments before the first code, or -1 after it
  let licence = false; // inside a paragraph of licence text
  let end = 0; // last line of the comment before
  for (const c of all) {
    const top = opening >= 0 && text.slice(opening, c.range[0]).trim() === "";
    opening = top ? c.range[1] : -1;
    if (!top || c.loc.start.line > end + 1) licence = false;
    end = c.loc.end.line;
    if (c.type === "Shebang") continue;
    if (skip(c)) {
      yield { comment: c, lines: [] };
      continue;
    }
    const lines = c.value.split("\n").map((line, i) => {
      if (i === 0 && c.type === "Block" && BLOCK_CONFIG.test(line)) {
        licence = false;
        return { line, kind: "tool" };
      }
      if (BLANK.test(line)) {
        licence = false;
        return { line, kind: "blank" };
      }
      licence ||= top && LICENCE.test(line);
      return { line, kind: licence || (top && TAG.test(line)) || DIRECTIVE.test(line) ? "tool" : "text" };
    });
    yield { comment: c, lines };
  }
}

const BARE = /\btoBe(?:Truthy|Falsy)\b|\btoThrow(?:Error)?\b["'`]?\s*(?:(?:\]\s*)?(?:\?\.\s*)?\(\s*(?:[)(]|\/[*/]|undefined\b)|[<?!)]|\/[*/]|as\b)/;

function bareMatchers({ text, ast, visitorKeys }) {
  if (!BARE.test(text)) return 0;
  let found = 0;
  const visit = (node) => {
    const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
    if (callee?.type === "MemberExpression") {
      const { object, property } = callee;
      const before = unwrap(object).property;
      const name = property.name ?? property.value;
      const [expected] = node.arguments;
      if (name === "toBeTruthy" || name === "toBeFalsy") found++;
      else if (/^toThrow(Error)?$/.test(name) && (!expected || expected.name === "undefined") && (before?.name ?? before?.value) !== "not") found++;
    }
    for (const key of visitorKeys[node.type]) for (const child of [node[key]].flat()) if (child) visit(child);
  };
  visit(ast);
  return found;
}

/** Per limit: the file's count. */
export function countComments({ sourceCode, filename }) {
  const publicApi = isPublicApi(repoPathOf(filename));
  let comments = 0;
  let disables = 0;
  const isApiDoc = (c) => publicApi && c.type === "Block" && c.value.startsWith("*");
  for (const { comment: c, lines } of commentLines(sourceCode.text, sourceCode.getAllComments(), isApiDoc)) {
    if (DISABLE.test(c.value)) disables++;
    comments += lines.filter((l) => l.kind === "text").length;
  }
  return { comments, "lint-disables": disables, "bare-matchers": bareMatchers(sourceCode) };
}
