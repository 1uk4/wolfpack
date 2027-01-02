"use client";
import { ArrowLeft, Pin, WrapText } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { commonIndent, parseUnifiedDiff } from "../../../shared/workspaces/diff";
import { pinBadge } from "../../../shared/workspaces/pin";
import { pinToComposer } from "../../../shared/workspaces/pin-bus";
import { PageLoader } from "../../../shared/ui/page-loader";
import { StateBlock } from "../../../shared/ui/page";
import { useRead } from "../hooks";
import { isDenied, isOffline, type Backend } from "../hooks";
import { SCROLL_ROOM } from "../../../shared/chat-bar/bar-reserve";

const TONE = {
  add: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  del: "bg-red-500/10 text-red-700 dark:text-red-300",
  ctx: "text-foreground/80",
} as const;
const MARK = { add: "+", del: "−", ctx: " " } as const;
const IconBtn = "inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground";

/** The unified diff of one file of a set: sticky header (back, path, wrap, pin file), hunk headers with a pin each, numbered lines in add/del tones. */
export function DiffView({
  backend,
  wolf,
  setId,
  path,
  counts,
  onBack,
  alwaysBack,
}: {
  alwaysBack?: boolean;
  backend: Backend;
  wolf: string;
  setId: string;
  path: string;
  counts: { added: number; removed: number };
  onBack: () => void;
}): ReactNode {
  const q = useRead((signal) => backend.diff(wolf, setId, path, signal), [backend, wolf, setId, path]);
  const parsed = useMemo(() => (q.data === undefined ? null : parseUnifiedDiff(q.data)), [q.data]);
  const [wrap, setWrap] = useState(false);
  const pinFile = () =>
    pinToComposer(
      pinBadge({ path, startLine: 1, endLine: Math.max(1, ...(parsed?.hunks.flatMap((h) => h.lines.map((l) => l.newNo ?? 0)) ?? [1])), ...counts }),
    );
  let body: ReactNode;
  if (q.error)
    body = isOffline(q.error) ? (
      <StateBlock kind="error" text="This machine is offline." onRetry={q.refresh} />
    ) : isDenied(q.error) ? (
      <StateBlock kind="empty" text="Hidden for safety." />
    ) : (
      <StateBlock kind="error" text="The diff could not be loaded." onRetry={q.refresh} />
    );
  else if (!parsed) body = <PageLoader inline label="Loading diff" caption="Loading diff" className="p-4" />;
  else if (parsed.binary) body = <StateBlock kind="empty" text="Binary file: no diff." />;
  else if (parsed.hunks.length === 0) body = <StateBlock kind="empty" text="No textual changes." />;
  else
    body = (
      <div data-testid="diff-view" className={`font-mono text-xs leading-6 ${wrap ? "" : "w-max min-w-full"}`}>
        {parsed.hunks.map((h, i) => {
          const nums = h.lines.map((l) => l.newNo).filter((n): n is number => n !== null);
          const start = nums[0] ?? 1;
          const indent = commonIndent(h.lines);
          return (
            <section key={i}>
              <header className="flex items-center gap-1 bg-sky-500/10 pl-3 text-sky-700 dark:text-sky-300">
                <span className="min-w-0 flex-1 truncate">{h.header}</span>
                <button
                  type="button"
                  aria-label="Pin hunk"
                  className={IconBtn}
                  onClick={() =>
                    pinToComposer(
                      pinBadge({
                        path,
                        startLine: start,
                        endLine: nums[nums.length - 1] ?? start,
                        added: h.lines.filter((l) => l.kind === "add").length,
                        removed: h.lines.filter((l) => l.kind === "del").length,
                      }),
                    )
                  }
                >
                  <Pin className="size-4" />
                </button>
              </header>
              {h.lines.map((l, j) => (
                <div key={j} className={`flex ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"} ${TONE[l.kind]}`}>
                  <span className="w-10 shrink-0 select-none pr-1 text-right text-muted-foreground">{l.oldNo ?? ""}</span>
                  <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{l.newNo ?? ""}</span>
                  <span className="w-5 shrink-0 select-none text-center">{MARK[l.kind]}</span>
                  <span className="min-w-0 flex-1 pr-3 [tab-size:2]">
                    {(l.text.startsWith(indent) ? l.text.slice(indent.length) : l.text.trimStart()) || " "}
                  </span>
                </div>
              ))}
            </section>
          );
        })}
      </div>
    );
  return (
    <div className="flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden">
      <div className="sticky top-0 z-10 flex items-center gap-1 border-b bg-card px-1">
        <button type="button" aria-label="Back to files" className={`${IconBtn} ${alwaysBack ? "" : "@4xl:hidden"}`} onClick={onBack}>
          <ArrowLeft className="size-4" />
        </button>
        <span className="min-w-0 flex-1 truncate pl-2 font-mono text-xs" title={path}>
          {path}
        </span>
        <button
          type="button"
          aria-label="Wrap lines"
          aria-pressed={wrap}
          className={`${IconBtn} ${wrap ? "bg-accent text-foreground" : ""}`}
          onClick={() => setWrap(!wrap)}
        >
          <WrapText className="size-4" />
        </button>
        <button type="button" aria-label="Pin file" className={IconBtn} onClick={pinFile}>
          <Pin className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto" data-bar-room="" style={{ paddingBottom: SCROLL_ROOM }}>
        {body}
      </div>
    </div>
  );
}
