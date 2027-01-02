"use client";
// The Graduate button on a ready Work row (WK-11.1 to 11.4, 11.23 to 11.27), on the hub's graduation job: the status read replaces the old wolf-job
// store. Click starts the preview; while it runs the button says "Preparing…"; a ready preview is "Review" and opens a popover with the summary,
// "More details" and Confirm. The hub refuses a confirm whose preview moved on (preview_stale), which reads "The preview changed, review it again."
// The button is disabled while a thread bound to the feature is running (WK-11.20).
// GAPS (F17f): no assignee-wolf check (the hub job has no wolf), no 6 h token or
// approve-as-owner fallback (the hub confirm answers for itself).
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover";
import { Eye, GraduationCap, Hourglass, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { explainWorkError, useConfirmGraduation, useFeatureThreads, useGraduation, usePreviewGraduation } from "../api";
import { featureThreadRunning } from "../model/threads";
import { workLinks } from "../links";
import { useGraduationPoll } from "./graduation-poll";

const PILL =
  "inline-flex min-h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border px-2 text-[11px] disabled:opacity-50 md:min-h-8";
const TONE = {
  go: "border-emerald-500/50 text-emerald-500 hover:bg-emerald-500/10",
  review: "border-sky-500/60 text-sky-500 hover:bg-sky-500/10",
  retry: "border-destructive/60 text-destructive hover:bg-destructive/10",
};

export function GraduateButton({
  id,
  kind,
  testid,
  onDone,
  compact,
}: {
  id: string;
  kind?: string;
  testid: string;
  onDone?: () => void;
  compact?: boolean;
}): ReactNode {
  const writes = useWritesEnabled();
  const q = useGraduation(id);
  const g = loadOf(q).status === "ready" ? loadOf(q) : null;
  const data = g && g.status === "ready" ? g.data : null;
  const previewM = useNoticed(usePreviewGraduation(), explainWorkError);
  const confirmM = useNoticed(useConfirmGraduation(), explainWorkError);
  // WK-11.20: a feature whose thread is still running is not graduated under it.
  const threads = useFeatureThreads();
  const guarded = kind === undefined || kind === "feature";
  const threadsUnknown = guarded && threads.data === undefined;
  const checkFailed = threadsUnknown && threads.error !== null;
  const running = threadsUnknown || (guarded && featureThreadRunning(threads.data ?? [], id));
  const failedText = checkFailed ? "Retry check: could not check running threads before Graduate." : undefined;
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  useGraduationPoll(data?.state === "running", q.refresh);
  // The popover opens by itself when a preview this click started turns ready (the owner still confirms).
  const wanted = useRef(false);
  const phase = data?.state ?? "none";
  useEffect(() => {
    if (phase === "preview_ready" && wanted.current) {
      wanted.current = false;
      setOpen(true);
    }
  }, [phase]);
  const state = data?.state ?? "none";
  const busy = previewM.busy || confirmM.busy;
  const label =
    state === "running" || busy
      ? "Preparing…"
      : state === "graduated"
        ? "Graduated"
        : checkFailed
          ? "Retry check"
          : state === "preview_ready"
            ? "Review"
            : state === "error"
              ? "Retry"
              : "Graduate";
  const look = !compact ? "go" : checkFailed || state === "error" ? "retry" : state === "preview_ready" ? "review" : "go";
  const Icon = state === "running" || busy ? Hourglass : look === "retry" ? RotateCcw : look === "review" ? Eye : GraduationCap;
  const click = (): void => {
    if (checkFailed) {
      void threads.refresh();
      return;
    }
    if (state === "preview_ready") {
      setOpen((o) => !o);
      return;
    }
    setError(null);
    wanted.current = true;
    void previewM.run({ id }, "Preview started.").then((ok) => {
      if (ok) return;
      wanted.current = false;
      setOpen(true); // shows why
    });
  };
  const confirm = (token: string): void => {
    setError(null);
    void confirmM.run({ id, token }, "Graduated.").then((ok) => {
      if (ok) {
        setOpen(false);
        onDone?.();
      }
    });
  };
  const failure = confirmM.notice && !confirmM.notice.ok ? confirmM.notice.text : error;
  const preview = data?.state === "preview_ready" ? data.preview : null;
  const refused = preview === null && previewM.notice && !previewM.notice.ok ? previewM.notice.text : null;
  return (
    <span ref={box} className="inline-flex shrink-0">
      <Popover open={open && (preview !== null || refused !== null)} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <button
            type="button"
            data-testid={testid}
            data-phase={state}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={state === "running" || busy || state === "graduated" || (!checkFailed && (!writes || running))}
            aria-label={failedText}
            title={failedText ?? (threadsUnknown ? "Checking running threads…" : running ? "A thread on this feature is still running" : undefined)}
            onClick={click}
            className={`${PILL} ${TONE[look]} ${compact ? "min-w-11" : ""}`}
          >
            <Icon aria-hidden="true" className={Icon === Hourglass ? "size-3" : "size-3.5"} />
            <span className={compact ? "sr-only" : undefined}>{label}</span>
          </button>
        </PopoverAnchor>
        {refused ? (
          <PopoverContent role="dialog" aria-label="Graduate" align="end" className="w-72 p-3 text-left text-xs">
            <p role="alert" className="text-destructive">
              {refused}
            </p>
          </PopoverContent>
        ) : null}
        {preview ? (
          <PopoverContent
            role="dialog"
            aria-label="Graduate"
            data-testid="graduate-popover"
            align="end"
            onInteractOutside={(e) => {
              if (box.current?.contains(e.target as Node)) e.preventDefault();
            }}
            className="flex w-72 flex-col gap-2 p-3 text-left text-xs"
          >
            <p>
              {preview.summary ??
                `${preview.contributions.length} KB ${preview.contributions.length === 1 ? "entry" : "entries"} will be written; ${preview.archive.length} ${preview.archive.length === 1 ? "item" : "items"} archived.`}
            </p>
            {preview.blocked ? (
              <p role="alert" className="text-destructive">
                {preview.blocked}
              </p>
            ) : null}
            <a href={workLinks.item(id)} className="inline-flex min-h-11 items-center underline">
              More details
            </a>
            {failure ? (
              <p role="alert" className="text-destructive">
                {failure}
              </p>
            ) : null}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setOpen(false);
                }}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-border/70 px-2"
              >
                Cancel
              </button>
              <button
                type="button"
                data-confirm=""
                disabled={busy || Boolean(preview.blocked)}
                onClick={() => confirm(preview.token)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-emerald-500/50 px-2 text-emerald-500 disabled:opacity-50"
              >
                {confirmM.busy ? "Graduating…" : "Confirm"}
              </button>
            </div>
          </PopoverContent>
        ) : null}
      </Popover>
    </span>
  );
}
