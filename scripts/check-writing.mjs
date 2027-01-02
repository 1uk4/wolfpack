import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PHRASES = [
  /\bit(?:'s| is) (?:worth noting|important to note)\b/,
  /\bneedless to say\b/,
  /\bin today's world\b/,
  /\bat the end of the day\b/,
  /\blet's dive\b/,
  /\bhere's what you need to know\b/,
  /\bgreat question\b/,
  /\bi hope this helps\b/,
  /\bin order to\b/,
  /\bserves as\b/,
  /\bdelv(?:e|es|ed|ing)\b/,
  /\bseamless(?:ly)?\b/,
];
const MAX_WORDS = 25;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const LABEL = /^\s*(?:\*\*[^*]+\*\*|[A-Z][\w-]*(?: [\w-]+){0,2}:\s)/;

const blank = (span, word = "") => word + "\n".repeat(span.split("\n").length - 1);

function withoutCode(source) {
  let fence = "";
  let front = /^---\r?\n/.test(source);
  let table = false;
  let indented = false;
  let list = false;
  const lines = source.split("\n");
  return lines.map((line, i) => {
    if (front) {
      front = i === 0 || line.trim() !== "---";
      return "";
    }
    const mark = /^\s*(?:>\s*)*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim().endsWith(mark)) fence = "";
      return "";
    }
    if (mark) {
      fence = mark;
      return "";
    }
    if (ITEM.test(line)) list = true;
    else if (/^\S/.test(line)) list = false;
    indented = !list && /^(?: {4}|\t)/.test(line) && (indented || !lines[i - 1]?.trim());
    table = line.includes("|") && (table || /^[\s|:-]*-[\s|:-]*$/.test(lines[i + 1] ?? ""));
    return indented || table || /^\s*(?:[>|#]|\[[^\]]+\]:|-{3,}\s*$)/.test(line) ? "" : line;
  });
}

function prose(source) {
  return withoutCode(source)
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, (m) => blank(m))
    .replace(/(`+)(?:(?!\1|\n\s*\n)[\s\S])+\1/g, (m) => blank(m, "`…`"))
    .replace(/"(?:(?!\n\s*\n)[^"])*"|“(?:(?!\n\s*\n)[^”])*”/g, (m) => blank(m, `“…${/[.!?](?=.$)/s.exec(m)?.[0] ?? ""}”`))
    .replace(/!?\[((?:[^\]])*)\]\([^)\s]*(?:\s+“…”)?\)/g, "$1")
    .replace(/<?\bhttps?:\/\/[^\s)>]*[^\s)>.,;:!?]>?/g, "<url>");
}

function blocks(text) {
  const out = [];
  let open = null;
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) open = null;
    else {
      if (!open || ITEM.test(line) || LABEL.test(line)) out.push((open = { line: i + 1, lines: [] }));
      open.lines.push(line.replace(ITEM, "").trim());
    }
  }
  return out.map((b) => ({ line: b.line, text: b.lines.join("\n") }));
}

function sentences(text) {
  const out = [];
  let start = 0;
  for (const m of text.matchAll(/[.!?]+[)\]"'”*_]*\s+/g)) {
    const before = text.slice(0, m.index);
    const end = m.index + m[0].length;
    if (/\b(?:e\.g|i\.e|vs|cf|approx)$/i.test(before) || (/\betc$/.test(before) && /[a-z]/.test(text[end] ?? ""))) continue;
    out.push({ at: start, text: text.slice(start, end) });
    start = end;
  }
  out.push({ at: start, text: text.slice(start) });
  return out;
}

const excerpt = (s) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
};

export function checkMarkdown(source) {
  const findings = [];
  for (const block of blocks(prose(source))) {
    const lineAt = (at) => block.line + block.text.slice(0, at).split("\n").length - 1;
    for (const s of sentences(block.text)) {
      const add = (rule, at = 0) => findings.push({ line: lineAt(s.at + at), rule, excerpt: excerpt(s.text.slice(Math.max(0, at - 30))) });
      const count = s.text.split(/\s+/).filter((w) => /[\p{L}\p{N}…]/u.test(w)).length;
      if (count > MAX_WORDS) add("long-sentence");
      const plain = s.text.toLowerCase().replaceAll("’", "'").replace(/\n/g, " ");
      for (const re of PHRASES) {
        const m = re.exec(plain);
        if (m) add("filler-phrase", m.index);
      }
      for (const m of s.text.matchAll(/—/g)) add("em-dash", m.index);
    }
  }
  return findings;
}

const SHOWN_FINDINGS = 20;
const SHOWN_FILES = 10;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const all = args.includes("--all");
  const given = args.filter((a) => a !== "--all");
  const unknown = given.find((a) => a.startsWith("-"));
  if (unknown) throw new Error(`unknown argument: ${unknown}`);
  const files = given.length
    ? given
    : execFileSync("git", ["ls-files", "-z", "--", "docs/*.md", "packages/agents/*.md"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const results = files
    .map((file) => ({ file, found: checkMarkdown(readFileSync(file, "utf8")) }))
    .filter((r) => r.found.length)
    .sort((a, b) => b.found.length - a.found.length);
  const lines = results.flatMap(({ file, found }) => found.map((f) => `${file}:${f.line} ${f.rule}: ${f.excerpt}`));
  for (const line of all ? lines : lines.slice(0, SHOWN_FINDINGS)) console.log(line);
  if (lines.length) console.log("\nPer file:");
  for (const r of all ? results : results.slice(0, SHOWN_FILES)) console.log(`${String(r.found.length).padStart(5)}  ${r.file}`);
  console.log(`${lines.length} writing warning(s) in ${results.length} of ${files.length} file(s)${all ? "" : " (--all shows every one)"}`);
}
