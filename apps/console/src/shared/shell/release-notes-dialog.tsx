"use client";
// The release notes of one release in a small modal: the GitHub release body as markdown (no raw HTML), plus a "View on GitHub" link.
// Used by the once-after-an-update What's New. Data comes from ./frame-data.
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { MessageResponse } from "../ui/message";
import { markdownComponents } from "../ui/markdown/blocks";
import { pushEscLayer } from "../ui/dismiss";
import { LoadingState } from "../ui/states";
import { useFrameReleaseNotes } from "./frame-data";

// Release bodies come from GitHub: only http(s) and mailto links are clickable (new tab, noopener), everything else is plain text, and an image shows its alt text only (nothing is fetched).
const safeComponents = {
  ...markdownComponents,
  a: ({ href, children }: { href?: string; children?: ReactNode }) =>
    href && /^(https?|mailto):/i.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer noopener" className="underline">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  img: ({ alt }: { alt?: string }) => <span>{alt ?? ""}</span>,
};

export function ReleaseNotesDialog({
  component,
  version,
  title,
  onClose,
}: {
  component: string;
  version: string;
  title: string;
  onClose: () => void;
}): ReactNode {
  const { load } = useFrameReleaseNotes({ component, version });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    return pushEscLayer(onClose);
  }, [onClose]);
  const notes = load.status === "ready" ? load.data : null;
  // A failed call derives the release link, for a stable version only: a testing version may have no release.
  const derived = version.includes("-") ? undefined : `https://github.com/1uk4/wolfpack/releases/tag/${encodeURIComponent(`${component}/v${version}`)}`;
  const url = load.status === "error" ? derived : notes?.url;
  return createPortal(
    <div
      role="presentation"
      data-safe-backdrop=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))] pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className="relative max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-background p-4 shadow-lg outline-none"
      >
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="absolute right-2 top-2 flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
        <h2 className="mb-3 pr-10 text-sm font-semibold">{title}</h2>
        <div data-testid="release-notes" className="text-sm">
          {load.status === "idle" || load.status === "loading" ? <LoadingState label="Loading release notes…" /> : null}
          {load.status === "error" || notes?.status === "unavailable" ? (
            <p className="text-muted-foreground">The release notes could not be loaded right now.</p>
          ) : null}
          {notes?.status === "ok" && notes.body ? (
            <MessageResponse
              components={safeComponents as never}
              className="[--wp-prose-size:14px] [&_h1]:text-base [&_h2]:text-sm [&_h3]:text-sm [&_h4]:text-sm"
            >
              {notes.body}
            </MessageResponse>
          ) : null}
          {notes?.status === "none" ? <p className="text-muted-foreground">There are no release notes for this version.</p> : null}
          {url ? (
            <p className="mt-3 text-xs">
              <a href={url} target="_blank" rel="noreferrer noopener" className="text-muted-foreground underline hover:text-foreground">
                View on GitHub
              </a>
            </p>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
