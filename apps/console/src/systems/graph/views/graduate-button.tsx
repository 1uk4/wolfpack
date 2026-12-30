"use client";
// The Graduate button in the graph pane (WK-16.5), on the hub's graduation job through the graph's own hooks. Click starts the preview; while it runs the
// button says "Preparing…"; a ready preview is "Review" and opens a popover with the summary and Confirm. The hub refuses a confirm whose preview moved on.
// The button is disabled while a thread opened for the feature is running (WK-16.6).
import { Popover, PopoverAnchor, PopoverContent } from "../../../shared/ui/popover";
import { Hourglass } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { useNoticed } from "../../../shared/query/hooks";
import { useConfirmGraduation, useFeatureThreads, useGraduation, usePreviewGraduation } from "../hooks";
import { featureThreadRunning } from "../model/graduate";

const POLL_MS = 2000;
const PILL =
  "inline-flex min-h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-primary/50 px-3 text-xs text-primary hover:bg-primary/10 disabled:opacity-50";

export function GraduateButton({ id, kind, onDone }: { id: string; kind?: string; onDone?: () => void }): ReactNode {
  const writes = useWritesEnabled();
  const q = useGraduation(id);
  const data = q.data ?? null;
  const state = data?.state ?? "none";
  const previewM = useNoticed(usePreviewGraduation());
  const confirmM = useNoticed(useConfirmGraduation());
  const threadsQ = useFeatureThreads();
  // Unknown thread state (pending or failed read) keeps Graduate disabled: it must not slip through on an empty list.
  const guarded = kind === undefined || kind === "feature";
  const threadsUnknown = guarded && threadsQ.data === undefined;
  const checkFailed = threadsUnknown && threadsQ.error !== null;
  const running = threadsUnknown || (guarded && featureThreadRunning(threadsQ.data ?? [], id));
  const failedText = checkFailed ? "Retry check: could not check running threads before Graduate." : undefined;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const refresh = q.refresh;
  // A running job is read again every two seconds until it stops.
  useEffect(() => {
    if (state !== "running") return;
    const t = setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [state, refresh]);
  // A preview this click started opens its review by itself when it turns ready (the owner still confirms).
  const wanted = useRef(false);
  useEffect(() => {
    if (state === "preview_ready" && wanted.current) {
      wanted.current = false;
      setOpen(true);
    }
  }, [state]);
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
  const click = (): void => {
    if (checkFailed) {
      void threadsQ.refresh();
      return;
    }
    if (state === "preview_ready") {
      setOpen((o) => !o);
      return;
    }
    wanted.current = true;
    void previewM.run({ id }, "Preview started.").then((ok) => {
      if (!ok) wanted.current = false;
    });
  };
  const preview = data?.state === "preview_ready" ? data.preview : null;
  const failure = (confirmM.notice && !confirmM.notice.ok ? confirmM.notice : previewM.notice && !previewM.notice.ok ? previewM.notice : null)?.text ?? null;
  return (
    <span ref={box} className="inline-flex shrink-0 flex-col items-start gap-1">
      <Popover open={open && preview !== null} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          <button
            type="button"
            data-testid="pane-graduate"
            data-phase={state}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-label={failedText}
            title={failedText ?? (threadsUnknown ? "Checking running threads…" : running ? "A thread is still running on this feature" : undefined)}
            disabled={state === "running" || busy || state === "graduated" || (!checkFailed && (!writes || running))}
            onClick={click}
            className={PILL}
          >
            {state === "running" || busy ? <Hourglass aria-hidden="true" className="size-3" /> : null}
            {label}
          </button>
        </PopoverAnchor>
        {failure && !open ? (
          <span role="alert" className="text-[11px] text-destructive">
            {failure}
          </span>
        ) : null}
        {preview ? (
          <PopoverContent
            role="dialog"
            aria-label="Graduate"
            data-testid="graduate-popover"
            align="start"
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
            {failure ? (
              <p role="alert" className="text-destructive">
                {failure}
              </p>
            ) : null}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-border px-2"
              >
                Cancel
              </button>
              <button
                type="button"
                data-confirm=""
                disabled={busy || Boolean(preview.blocked)}
                onClick={() => {
                  void confirmM.run({ id, token: preview.token }, "Graduated.").then((ok) => {
                    if (ok) {
                      setOpen(false);
                      onDone?.();
                    }
                  });
                }}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-primary/50 px-2 text-primary disabled:opacity-50"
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
