"use client";
import { WrapText } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { StateBlock } from "../../../shared/ui/page";
import { PageLoader } from "../../../shared/ui/page-loader";
import { highlightLines, languageFor, loadHighlighter, type HighlightImporter } from "./highlight";

export interface FileData {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content?: string;
}
export interface Pin {
  path: string;
  startLine: number;
  endLine: number;
}
/** Files above this many bytes are not rendered. */
export const FILE_SIZE_CAP = 1_000_000;

type State = { kind: "loading" } | { kind: "denied" } | { kind: "error"; text: string } | { kind: "ready"; file: FileData; lines: string[] };

// Token colours come from the console theme variables, not a highlight.js stylesheet.
const TOKEN_CSS = `.ws-code .hljs-keyword,.ws-code .hljs-built_in,.ws-code .hljs-literal{color:var(--color-primary)}
.ws-code .hljs-string,.ws-code .hljs-regexp{color:var(--color-status-online)}
.ws-code .hljs-comment,.ws-code .hljs-quote{color:var(--color-muted-foreground);font-style:italic}
.ws-code .hljs-number,.ws-code .hljs-attr,.ws-code .hljs-symbol{color:var(--color-status-attention)}
.ws-code .hljs-title,.ws-code .hljs-name,.ws-code .hljs-section,.ws-code .hljs-type{color:var(--color-thread-accent)}`;

/** Read-only file viewer: highlighting, wrap toggle, line numbers, changed-line highlight, line-range selection for pinning. */
export function FileViewer({
  path,
  fetchFile,
  changed,
  onPin,
  importer,
}: {
  path: string;
  fetchFile: (p: string) => Promise<FileData>;
  changed?: { startLine: number; endLine: number };
  onPin?: (p: Pin) => void;
  importer?: HighlightImporter;
}): ReactNode {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [wrap, setWrap] = useState(false);
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    setSel(null);
    fetchFile(path).then(
      async (file) => {
        let lines: string[] = [];
        if (!file.binary && file.content !== undefined && file.content.length <= FILE_SIZE_CAP) {
          const lang = languageFor(path);
          lines = lang
            ? highlightLines(await loadHighlighter(importer), file.content, lang)
            : highlightLines({ highlight: () => ({ value: "" }) }, file.content, undefined);
        }
        if (live) setState({ kind: "ready", file, lines });
      },
      (e: unknown) => {
        if (!live) return;
        const reason = (e as { reason?: string } | null)?.reason;
        setState(reason === "denied" ? { kind: "denied" } : { kind: "error", text: e instanceof Error ? e.message : "Could not load the file" });
      },
    );
    return () => {
      live = false;
    };
  }, [path, fetchFile, importer]);

  if (state.kind === "loading") return <PageLoader label="Loading file" inline />;
  if (state.kind === "denied") return <StateBlock kind="empty" text="hidden for safety" />;
  if (state.kind === "error") return <StateBlock kind="error" text={state.text} />;
  const { file, lines } = state;
  if (file.binary) return <StateBlock kind="empty" text="binary file" />;
  if (file.content === undefined || file.content.length > FILE_SIZE_CAP) return <StateBlock kind="empty" text="File is too large to show" />;

  const lo = sel ? Math.min(sel.a, sel.b) : 0;
  const hi = sel ? Math.max(sel.a, sel.b) : 0;
  const pick = (n: number, extend: boolean) => setSel((s) => (extend && s ? { a: s.a, b: n } : { a: n, b: n }));
  return (
    <div className="flex min-w-0 flex-col" data-testid="file-viewer">
      <style>{TOKEN_CSS}</style>
      <div className="flex items-center gap-2 border-b border-neutral-500/15 px-3 py-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
        {sel && onPin ? (
          <button
            type="button"
            className="inline-flex min-h-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10"
            onClick={() => onPin({ path: file.path, startLine: lo, endLine: hi })}
          >
            Pin {lo === hi ? `line ${lo}` : `lines ${lo}-${hi}`}
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Wrap lines"
          aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}
          className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-neutral-500/30 hover:bg-neutral-500/10 ${wrap ? "bg-neutral-500/15" : ""}`}
        >
          <WrapText className="size-4" />
        </button>
      </div>
      <div className={`ws-code w-full font-mono text-[12.5px] leading-5 ${wrap ? "" : "overflow-x-auto"}`}>
        {lines.map((html, i) => {
          const n = i + 1;
          const isChanged = !!changed && n >= changed.startLine && n <= changed.endLine;
          const isSel = !!sel && n >= lo && n <= hi;
          return (
            <div
              key={n}
              data-line={n}
              data-changed={isChanged || undefined}
              data-selected={isSel || undefined}
              className={`flex ${isChanged ? "bg-emerald-500/10" : ""} ${isSel ? "bg-primary/20" : ""}`}
            >
              <button
                type="button"
                aria-label={`Select line ${n}`}
                onClick={(e) => pick(n, e.shiftKey)}
                className="w-12 shrink-0 select-none px-2 text-right text-muted-foreground hover:text-foreground"
              >
                {n}
              </button>
              <code
                className={`min-w-0 flex-1 pr-3 ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}
                dangerouslySetInnerHTML={{ __html: html || " " }}
              />
            </div>
          );
        })}
      </div>
      {file.truncated ? (
        <p
          role="status"
          className="border-t border-neutral-500/15 px-3 py-1 text-xs text-muted-foreground"
        >{`Showing the first ${lines.length.toLocaleString()} lines of a ${(file.size / 1_000_000).toFixed(1)} MB file (truncated).`}</p>
      ) : null}
    </div>
  );
}
