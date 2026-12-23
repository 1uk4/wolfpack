// Lazy highlight.js (core + a few languages). Nothing loads until the first file is shown.
type Hljs = { highlight(code: string, o: { language: string }): { value: string } };
export type HighlightImporter = () => Promise<Hljs>;

const EXT: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  css: "css",
  md: "markdown",
  yml: "yaml",
  yaml: "yaml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  go: "go",
  rs: "rust",
  html: "xml",
  xml: "xml",
  svg: "xml",
};
export function languageFor(path: string): string | undefined {
  const ext = path.split("/").pop()?.split(".").pop()?.toLowerCase();
  return ext ? EXT[ext] : undefined;
}

const defaultImporter: HighlightImporter = async () => {
  const [core, ts, js, json, css, md, yaml, bash, py, go, rust, xml] = await Promise.all([
    import("highlight.js/lib/core"),
    import("highlight.js/lib/languages/typescript"),
    import("highlight.js/lib/languages/javascript"),
    import("highlight.js/lib/languages/json"),
    import("highlight.js/lib/languages/css"),
    import("highlight.js/lib/languages/markdown"),
    import("highlight.js/lib/languages/yaml"),
    import("highlight.js/lib/languages/bash"),
    import("highlight.js/lib/languages/python"),
    import("highlight.js/lib/languages/go"),
    import("highlight.js/lib/languages/rust"),
    import("highlight.js/lib/languages/xml"),
  ]);
  const h = core.default;
  for (const [n, m] of Object.entries({ typescript: ts, javascript: js, json, css, markdown: md, yaml, bash, python: py, go, rust, xml }))
    h.registerLanguage(n, m.default);
  return h as unknown as Hljs;
};

let cached: Promise<Hljs> | undefined;
/** Loads once; pass an importer to replace the dynamic import (tests). */
export function loadHighlighter(importer: HighlightImporter = defaultImporter): Promise<Hljs> {
  cached ??= importer();
  return cached;
}
export function resetHighlighter(): void {
  cached = undefined;
}

/** Highlight to one HTML string per line (spans open across a line break are closed and reopened). */
export function highlightLines(h: Hljs, code: string, language: string | undefined): string[] {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (!language) return code.split("\n").map(esc);
  let html: string;
  try {
    html = h.highlight(code, { language }).value;
  } catch {
    return code.split("\n").map(esc);
  }
  const lines: string[] = [];
  const open: string[] = [];
  let cur = "";
  for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (part === "\n") {
      lines.push(cur + "</span>".repeat(open.length));
      cur = open.join("");
    } else {
      if (part.startsWith("<span")) open.push(part);
      else if (part === "</span>") open.pop();
      cur += part;
    }
  }
  lines.push(cur + "</span>".repeat(open.length));
  return lines;
}
