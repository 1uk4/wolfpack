#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { commentLines } from "./count.mjs";

const SOURCE = /\.[cm]?[jt]sx?$/;
const PRAGMA = /@jsx(?:ImportSource|Runtime|Frag)?\s/;
const K = ts.SyntaxKind;
const isJsDoc = (n) => n.kind >= K.FirstJSDocNode && n.kind <= K.LastJSDocNode;

const jsxText = (raw) => {
  const lines = raw.split(/\r\n|\r|\n/);
  const trimmed = lines.map((l, i) => l.replace(i ? /^[ \t]+/ : "", "").replace(i < lines.length - 1 ? /[ \t]+$/ : "", ""));
  return trimmed.filter(Boolean).join(" ");
};
const wrapsJsx = (n) => ts.isParenthesizedExpression(n) && [K.JsxElement, K.JsxFragment, K.JsxSelfClosingElement].includes(n.expression.kind);

function meaning(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (sf.parseDiagnostics.length) throw new Error(`cannot parse ${file}: ${ts.flattenDiagnosticMessageText(sf.parseDiagnostics[0].messageText, " ")}`);
  const lineAt = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const items = [];
  const comments = new Map();
  const walk = (node, silent = false) => {
    if (isJsDoc(node)) return;
    const hidden = silent || (ts.isJsxExpression(node) && !node.expression);
    const children = node.getChildren(sf).filter((child) => !isJsDoc(child));
    if (children.length) {
      const marked = !hidden && node.kind !== K.SyntaxList && !wrapsJsx(node);
      const line = lineAt(node.getStart(sf));
      if (marked) items.push({ value: `<${node.kind}`, line });
      children.forEach((child, i) => {
        const trailingComma =
          node.kind === K.SyntaxList && i === children.length - 1 && child.kind === K.CommaToken && children[i - 1]?.kind !== K.OmittedExpression;
        walk(child, hidden || trailingComma || (wrapsJsx(node) && child !== node.expression));
      });
      if (marked) items.push({ value: ">", line });
    } else if (node.kind === K.JsxText) {
      items.push({ jsx: jsxText(node.text), line: lineAt(node.pos + node.text.search(/\S|$/)) });
    } else if (node.kind !== K.SyntaxList) {
      const found = [...(ts.getTrailingCommentRanges(text, node.pos) ?? []), ...(ts.getLeadingCommentRanges(text, node.pos) ?? [])];
      for (const r of found.sort((a, b) => a.pos - b.pos)) {
        if (comments.has(r.pos)) continue;
        const block = r.kind === K.MultiLineCommentTrivia;
        const comment = {
          type: block ? "Block" : "Line",
          value: text.slice(r.pos + 2, block ? r.end - 2 : r.end),
          range: [r.pos, r.end],
          loc: { start: { line: lineAt(r.pos) }, end: { line: lineAt(r.end) } },
        };
        comments.set(r.pos, comment);
        items.push({ comment, line: lineAt(r.pos) });
      }
      if (!hidden) items.push({ value: node.getText(sf), line: lineAt(node.getStart(sf)) });
    }
  };
  const shebang = ts.getShebang(text) ?? "";
  walk(sf);

  const kept = new Map();
  for (const { comment, lines } of commentLines(shebang ? text.replace(shebang, " ".repeat(shebang.length)) : text, comments.values())) {
    const tool = lines.filter((l) => l.kind === "tool" || PRAGMA.test(l.line));
    if (tool.length) kept.set(comment, tool.map((l) => l.line.replace(/^[\s*]+|\s+$/g, "")).join("\n"));
  }
  const out = [{ value: shebang, line: 1 }];
  let words = "";
  let wordsAt = 1;
  for (const item of items) {
    if (item.jsx !== undefined) {
      wordsAt = words ? wordsAt : item.line;
      words += item.jsx;
      continue;
    }
    const value = item.comment ? kept.get(item.comment) : item.value;
    if (value === undefined) continue;
    if (words) out.push({ value: `text:${words}`, line: wordsAt });
    words = "";
    out.push({ value: item.comment ? `directive:${value}` : value, line: item.line });
  }
  return out;
}

function main(args) {
  const split = args.indexOf("--");
  const [base = "HEAD"] = split < 0 ? args : args.slice(0, split);
  const paths = split < 0 ? [] : args.slice(split + 1);
  const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
  const root = git(".", "rev-parse", "--show-toplevel").trim();
  try {
    git(root, "rev-parse", "--verify", "-q", `${base}^{commit}`);
  } catch {
    throw new Error(`unknown base: ${base}`);
  }
  const list = (...argv) =>
    git(".", ...argv, "--", ...(paths.length ? paths : [":/"]))
      .split("\0")
      .filter(Boolean);
  const files = new Set([
    ...list("diff", "--name-only", "--no-renames", "--no-relative", "-z", base),
    ...list("ls-files", "--others", "--exclude-standard", "--full-name", "-z"),
  ]);
  const unknown = paths.find((p) => !existsSync(p) && ![...files].some((f) => join(root, f) === resolve(p)));
  if (unknown) throw new Error(`no such file: ${unknown}`);
  const ignored = paths.find((p) => {
    try {
      return existsSync(p) && git(".", "check-ignore", "--", p) !== "";
    } catch {
      return false;
    }
  });
  if (ignored) throw new Error(`git ignores this file: ${ignored}`);
  const found = [];
  for (const file of files) {
    const oldMode = git(root, "ls-tree", base, "--", file).split(" ")[0];
    const stat = lstatSync(join(root, file), { throwIfNoEntry: false });
    const mode = stat?.isSymbolicLink() ? "120000" : stat?.mode & 0o100 ? "100755" : "100644";
    if (!oldMode || !stat) found.push(`${file}: not only comments (${stat ? "added" : "deleted"})`);
    else if (mode !== oldMode) found.push(`${file}: not only comments (mode changed)`);
    else if (mode === "120000" || !SOURCE.test(file)) found.push(`${file}: not only comments (not a source file)`);
    else {
      const text = readFileSync(join(root, file), "utf8");
      const was = meaning(file, git(root, "show", `${base}:${file}`));
      const now = meaning(file, text);
      const at = now.findIndex((item, i) => item.value !== was[i]?.value);
      if (at < 0 && now.length === was.length) continue;
      const { line } = now.at(at);
      found.push(`${file}:${line}: not only comments: ${text.split("\n")[line - 1].trim()}`);
    }
  }
  console.log(found.length ? found.join("\n") : `comments only: ${files.size} file(s) compared`);
  return found.length ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
