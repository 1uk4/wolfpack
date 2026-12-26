"use client";
import type { ThreadGit } from "@wolfpack/protocol";
import { Check, Copy } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { PopoverContent } from "../../../shared/ui/popover";
import { gitLabel } from "../model/thread-meta";
import { gitTreeLabel } from "../model/git-label";
import { BranchGraph } from "./branch-graph";
import { OverlayHeader, OverlayShell } from "./overlay-shell";

export type GitRow = Exclude<ThreadGit, { worktree: null }>;

/** Copies `text`; the tick shows for 1.5 s (TH-02.2). */
function useCopied(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return [
    copied,
    (text) => {
      void navigator.clipboard.writeText(text).then(
        () => {
          setCopied(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1500);
        },
        () => {},
      );
    },
  ];
}

const gap =
  "flex min-h-11 w-full items-center rounded-md border border-dashed border-border px-2 text-left text-xs text-muted-foreground opacity-60 md:min-h-8";

/** The pieces of the git row the lean read has no source for. Disabled, labelled with the op (never faked). */
function Gaps(): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <button type="button" disabled aria-label="Copy path" title="Needs the workspace path in the git read" className={gap}>
        Copy path (not available yet)
      </button>
      <button type="button" disabled aria-label="Dirty files" title="Needs the dirty file list in the git read" className={gap}>
        Dirty files (not available yet)
      </button>
      <button type="button" disabled aria-label="Subagent worktrees" title="Needs the child worktrees in the git read" className={gap}>
        Subagent worktrees (not available yet)
      </button>
    </div>
  );
}

/** The popover under the git row: head commit, copy the branch name, the details dialog, and the gaps. */
export function GitPopover({ git, title }: { git: GitRow; title: string }): ReactNode {
  const [copied, copy] = useCopied();
  const [full, setFull] = useState(false);
  const titleId = useId();
  return (
    <PopoverContent
      role="group"
      aria-label="Git popover"
      data-testid="thread-git-popover"
      onEscapeKeyDown={(e) => {
        if (full) e.preventDefault();
      }}
      onInteractOutside={(e) => {
        if (full) e.preventDefault();
      }}
      className="flex flex-col gap-2 p-3 text-xs"
    >
      <div className="contents">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          <button
            type="button"
            data-testid="thread-git-copy"
            aria-label="Copy branch"
            onClick={() => copy(git.branch)}
            className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted md:size-7"
          >
            {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
          </button>
          {copied && (
            <span role="status" className="text-muted-foreground">
              Copied
            </span>
          )}
        </div>
        <div className="font-mono text-[11px] text-muted-foreground">{gitLabel(git)}</div>
        {git.head ? (
          <div className="truncate">
            <span className="font-mono text-muted-foreground">{git.head.sha.slice(0, 7)}</span> {git.head.subject}
          </div>
        ) : (
          <div className="text-muted-foreground">No commits yet.</div>
        )}
        <BranchGraph />
        <Gaps />
        <button
          type="button"
          data-testid="thread-git-details"
          onClick={() => setFull(true)}
          className="flex min-h-11 items-center self-start rounded-md px-2 text-xs hover:bg-muted md:min-h-8"
        >
          Details
        </button>
      </div>
      {full &&
        typeof document !== "undefined" &&
        createPortal(
          <OverlayShell
            labelledBy={titleId}
            testId="git-details"
            closeTestId="git-details-close"
            onClose={() => setFull(false)}
            header={(close) => (
              <OverlayHeader className="flex items-center gap-2 pb-3">
                <h2 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">
                  Git workspace · {title}
                </h2>
                {close}
              </OverlayHeader>
            )}
          >
            <div role="dialog" aria-label="Git workspace" className="flex flex-col gap-2 text-sm">
              <div className="font-mono">{gitTreeLabel(git)}</div>
              <div>
                {git.ahead} ahead, {git.behind} behind{git.changed > 0 ? `, ${git.changed} changed` : ", clean"}
              </div>
              {git.head && (
                <div>
                  <span className="font-mono text-muted-foreground">{git.head.sha}</span> {git.head.subject}
                </div>
              )}
              <BranchGraph />
              <Gaps />
            </div>
          </OverlayShell>,
          document.body,
        )}
    </PopoverContent>
  );
}
