/**
 * Structured views of read, ls, find and grep calls. PURE: tool input and output → data,
 * or null when the output is not in a shape we can show (the generic row takes over).
 */

export type GrepHit = { line: number; text: string; context: boolean };

export type ToolView =
  | { kind: "read"; path: string; start: number; end: number; language: string; lines: string[] }
  | { kind: "ls"; entries: Array<{ name: string; dir: boolean }> }
  | { kind: "find"; paths: string[] }
  | { kind: "grep"; files: Array<{ path: string; hits: GrepHit[] }>; hitCount: number };

/** The output as text: a string, or a `{content:[{type:"text",text}]}` result. Anything else is not parseable. */
function outputText(output: unknown): string | null {
  if (typeof output === "string") return output;
  const content = (output as { content?: unknown } | null)?.content;
  if (!Array.isArray(content) || content.length === 0) return null;
  const texts = content.filter((c): c is { text: string } => typeof (c as { text?: unknown })?.text === "string");
  return texts.length === content.length ? texts.map((c) => c.text).join("\n") : null;
}

const LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  json: "json",
  md: "markdown",
  py: "python",
  rs: "rust",
  go: "go",
  sh: "bash",
  css: "css",
  html: "html",
  yml: "yaml",
  yaml: "yaml",
  sql: "sql",
};

function languageOf(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? (LANGUAGES[base.slice(dot + 1).toLowerCase()] ?? "text") : "text";
}

function pathOf(input: unknown): string | null {
  const a = (input ?? {}) as { path?: unknown; file_path?: unknown };
  const p = a.path ?? a.file_path;
  return typeof p === "string" && p.trim() !== "" ? p : null;
}

const trimTrailingNewline = (t: string) => (t.endsWith("\n") ? t.slice(0, -1) : t);

function parseGrep(text: string): ToolView | null {
  const files: Array<{ path: string; hits: GrepHit[] }> = [];
  let hitCount = 0;
  const body = trimTrailingNewline(text);
  if (body.trim() === "" || /^no (matches|results)/i.test(body.trim())) return { kind: "grep", files, hitCount };
  for (const raw of body.split("\n")) {
    if (raw === "" || raw === "--") continue;
    const m = /^(.+?):(\d+):[ \t]?(.*)$/.exec(raw);
    const hit = m ?? /^(.+?)-(\d+)-[ \t]?(.*)$/.exec(raw);
    if (!hit) return null;
    const path = hit[1]!;
    let file = files.find((f) => f.path === path);
    if (!file) files.push((file = { path, hits: [] }));
    file.hits.push({ line: Number(hit[2]), text: hit[3]!, context: !m });
    if (m) hitCount++;
  }
  return { kind: "grep", files, hitCount };
}

export function parseToolView(name: string, input: unknown, output: unknown): ToolView | null {
  const text = outputText(output);
  if (text === null) return null;
  switch (name) {
    case "read": {
      const path = pathOf(input);
      if (!path) return null;
      const raw = Number((input as { offset?: unknown }).offset);
      const start = Number.isInteger(raw) && raw >= 1 ? raw : 1;
      const lines = trimTrailingNewline(text).split("\n");
      return { kind: "read", path, start, end: start + lines.length - 1, language: languageOf(path), lines };
    }
    case "ls": {
      const entries = trimTrailingNewline(text)
        .split("\n")
        .filter((l) => l.trim() !== "" && !/^\(?empty/i.test(l.trim()))
        .map((l) => (l.endsWith("/") ? { name: l.slice(0, -1), dir: true } : { name: l, dir: false }));
      return { kind: "ls", entries };
    }
    case "find": {
      const paths = trimTrailingNewline(text)
        .split("\n")
        .filter((l) => l.trim() !== "" && !/^no (files|matches)/i.test(l.trim()));
      return { kind: "find", paths };
    }
    case "grep":
      return parseGrep(text);
    default:
      return null;
  }
}
