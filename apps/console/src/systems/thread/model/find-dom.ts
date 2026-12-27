// Find in the displayed text: matches in the text nodes under the marked roots, and their highlights (CSS Custom Highlight API).
// A match may span inline markup (one segment per text node) but never a block boundary. Offsets are UTF-16 into each text node.
import { findTextMatches } from "./find";

/** The attribute that marks a subtree as session content: nothing outside such a root is searched. */
export const FIND_ROOT_ATTR = "data-find-root";

/** The attribute that leaves a subtree (a block's header) out of the search, without hiding it from anyone. */
export const FIND_SKIP_ATTR = "data-find-skip";

/** Part of a match inside one text node. `node` is a DOM Text node. */
export interface DomSegment {
  node: { data: string };
  start: number;
  end: number;
}

export interface DomMatch {
  segments: DomSegment[];
}

interface ScopeLike {
  querySelectorAll(selector: string): ArrayLike<Element>;
}

const BLOCKS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "PRE",
  "BLOCKQUOTE",
  "TABLE",
  "TR",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "SECTION",
  "ARTICLE",
  "HR",
  "BR",
  "SUMMARY",
  "DETAILS",
  "HEADER",
  "FOOTER",
  "FIGURE",
  "DL",
  "DT",
  "DD",
]);
const NEVER = new Set(["TEXTAREA", "INPUT", "SELECT", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
const KEEPS_SPACE = new Set(["PRE", "CODE"]);
const isSpace = (c: string): boolean => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f" || c === "\u00a0";

const hidden = (el: Element): boolean =>
  NEVER.has(el.tagName) ||
  el.hasAttribute("hidden") ||
  el.hasAttribute(FIND_SKIP_ATTR) ||
  el.getAttribute("role") === "menu" ||
  el.getAttribute("aria-hidden") === "true" ||
  el.classList.contains("katex-mathml");

interface Cell {
  ch: string;
  node: { data: string };
  off: number;
}

function matchesOfRun(run: Cell[], q: string, out: DomMatch[]): void {
  if (run.length === 0) return;
  const text = run.map((c) => c.ch).join("");
  for (const r of findTextMatches(text, q)) {
    const segments: DomSegment[] = [];
    for (let i = r.start; i < r.end; i++) {
      const c = run[i]!;
      const last = segments[segments.length - 1];
      if (last && last.node === c.node) last.end = c.off + 1; // also spans the whitespace the run collapsed
      else segments.push({ node: c.node, start: c.off, end: c.off + 1 });
    }
    out.push({ segments });
  }
}

/** The matches of `q` in the displayed text under the marked roots of `scope`, in reading order. */
export function findDomMatches(scope: ScopeLike, q: string): DomMatch[] {
  const needle = q.replace(/\s+/g, " ").trim();
  if (needle === "") return [];
  const out: DomMatch[] = [];
  let run: Cell[] = [];
  const flush = () => {
    matchesOfRun(run, needle, out);
    run = [];
  };
  const walk = (el: Element, keep: boolean) => {
    if (hidden(el)) return;
    const block = BLOCKS.has(el.tagName);
    const preserve = keep || KEEPS_SPACE.has(el.tagName);
    if (block) flush();
    const closedDetails = el.tagName === "DETAILS" && !el.hasAttribute("open");
    for (const child of Array.from(el.childNodes) as Node[]) {
      if (child.nodeType === 3) {
        if (closedDetails) continue;
        const node = child as unknown as { data: string };
        const data = node.data;
        for (let i = 0; i < data.length; i++) {
          const ch = data[i]!;
          if (!preserve && isSpace(ch)) {
            if (run.length === 0 || run[run.length - 1]!.ch === " ") continue;
            run.push({ ch: " ", node, off: i });
          } else run.push({ ch, node, off: i });
        }
      } else if (child.nodeType === 1) {
        const c = child as Element;
        if (closedDetails && c.tagName !== "SUMMARY") continue;
        walk(c, preserve);
      }
    }
    if (block) flush();
  };
  for (const root of Array.from(scope.querySelectorAll(`[${FIND_ROOT_ATTR}]`))) walk(root, false);
  flush();
  return out;
}

const STYLE_ATTR = "data-find-styles";

/** The highlight rules go in a <style> tag once: ::highlight() is not handled by the CSS pipeline. Token colours only. */
export function injectFindStyles(doc: Document): void {
  if (doc.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = doc.createElement("style");
  style.setAttribute(STYLE_ATTR, "");
  style.textContent =
    "::highlight(thread-find){background-color:color-mix(in srgb,var(--primary) 30%,transparent);color:inherit}" +
    "::highlight(thread-find-active){background-color:var(--primary);color:var(--primary-foreground)}";
  doc.head.appendChild(style);
}

interface HighlightRegistry {
  set(name: string, value: unknown): void;
  delete(name: string): void;
}
const registry = (): HighlightRegistry | null =>
  typeof CSS !== "undefined" ? ((CSS as unknown as { highlights?: HighlightRegistry }).highlights ?? null) : null;

export function clearFindHighlights(): void {
  const r = registry();
  r?.delete("thread-find");
  r?.delete("thread-find-active");
}

/** Highlights every match, the active one in the stronger style. A browser without the API shows no highlights. */
export function applyFindHighlights(doc: Document, matches: readonly DomMatch[], active: number): void {
  const r = registry();
  const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!r || !HighlightCtor) return;
  injectFindStyles(doc);
  const rangesOf = (m: DomMatch): Range[] =>
    m.segments.map((s) => {
      const range = doc.createRange();
      range.setStart(s.node as unknown as Node, s.start);
      range.setEnd(s.node as unknown as Node, s.end);
      return range;
    });
  r.set("thread-find", new HighlightCtor(...matches.flatMap((m, i) => (i === active ? [] : rangesOf(m)))));
  const current = matches[active];
  if (current) r.set("thread-find-active", new HighlightCtor(...rangesOf(current)));
  else r.delete("thread-find-active");
}

/** The element a match sits in (to scroll to). */
export function matchElement(m: DomMatch): Element | null {
  return (m.segments[0]?.node as unknown as Node | undefined)?.parentElement ?? null;
}
