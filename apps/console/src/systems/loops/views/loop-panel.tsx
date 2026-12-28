"use client";
// The loop detail panel: title, next run, Run now / Pause, the current run, the prompt, settings chips with one plain sentence, recent runs, Edit.
// Editing replaces the read view. Desktop: a column of the page; phone: a bottom sheet (LoopsView decides).
import { Pause, Play, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { Button } from "../../../shared/ui/button";
import { cn } from "../../../shared/ui/cn";
import { refusalText } from "../../../shared/app/refusal";
import { useRunNow, useSaveLoop, type LoopWrite } from "../hooks";
import { describeLoop, loopChips, settingsOf, type LoopItem, type LoopSettings } from "../model";
import { LoopEditor } from "./loop-editor";
import { useModelName } from "./model-row";
import { RunDot } from "./live";
import { OpenThreadLink } from "./thread-link";
import { Countdown, History } from "./run-history";

function Chips({ loop }: { loop: LoopItem }): ReactNode {
  const modelName = useModelName(loop.assignee, loop.loop.model);
  return (
    <ul aria-label="Settings" className="flex flex-wrap gap-1.5">
      {loopChips(loop, modelName).map((c) => (
        <li key={c} className="rounded-full border border-border px-2.5 py-0.5 text-xs">
          {c}
        </li>
      ))}
    </ul>
  );
}

function Current({ loop }: { loop: LoopItem }): ReactNode {
  const r = loop.current;
  if (!r) return null;
  return (
    <div className="flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm" data-testid="loop-current">
      <RunDot status={r.status} />
      <span className="min-w-0 flex-1 truncate">{r.status === "waiting" ? `Waiting${r.reason === "busy" ? " for the wolf" : ""}` : "Running now"}</span>
      {r.threadId ? <OpenThreadLink threadId={r.threadId} /> : null}
    </div>
  );
}

function NextRun({ loop }: { loop: LoopItem }): ReactNode {
  return (
    <p className="text-sm text-muted-foreground tabular-nums">
      {loop.assignee ?? "Unassigned"} ·{" "}
      {!loop.loop.enabled ? (
        "paused"
      ) : loop.scheduledFor ? (
        <>
          next run <Countdown at={loop.scheduledFor} />
        </>
      ) : (
        "no run scheduled"
      )}
    </p>
  );
}

const writeOf = (s: LoopSettings): LoopWrite => ({
  loop: {
    repeat: s.repeat,
    whenBusy: s.whenBusy,
    ifOffline: s.ifOffline,
    ...(s.dropAfterMinutes !== undefined ? { dropAfterMinutes: s.dropAfterMinutes } : {}),
    ...(s.model ? { model: s.model } : {}),
  },
  durationMinutes: s.durationMinutes,
});

export function LoopPanel({
  loop,
  onClose,
  onToggle,
  tz,
  className,
  inSheet,
}: {
  loop: LoopItem;
  onClose: () => void;
  onToggle: (id: string, enabled: boolean) => void;
  tz: string;
  className?: string;
  inSheet?: boolean;
}): ReactNode {
  const runNow = useRunNow();
  const [editing, setEditing] = useState(false);
  const original = settingsOf(loop);
  const [draft, setDraft] = useState<LoopSettings>(original);
  const [promptDraft, setPromptDraft] = useState(loop.prompt ?? "");
  const save = useSaveLoop();
  const [runNote, setRunNote] = useState<{ ok: boolean; text: string } | null>(null);
  const showRun = (n: { ok: boolean; text: string }) => {
    setRunNote(n);
    if (n.ok) setTimeout(() => setRunNote((cur) => (cur === n ? null : cur)), 4000);
  };
  useEffect(() => setRunNote(null), [loop.id]);
  const enabled = loop.loop.enabled;
  // Owner gate: the console is the owner's (a paired browser holds the owner token), so the one gate is the hub answering, as on the work page.
  const writes = useWritesEnabled();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!inSheet) heading.current?.focus({ preventScroll: true });
  }, [inSheet, loop.id]);
  return (
    <aside aria-label={`${loop.title} loop`} data-testid="loop-panel" className={cn("flex min-w-0 flex-col gap-4 p-4", className)}>
      {inSheet ? (
        <NextRun loop={loop} />
      ) : (
        <header className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 ref={heading} tabIndex={-1} className="text-base font-medium outline-none">
              {loop.title}
            </h2>
            <NextRun loop={loop} />
          </div>
          <Button variant="ghost" size="sm" aria-label="Close panel" onClick={onClose}>
            <X aria-hidden className="size-4" />
          </Button>
        </header>
      )}
      {editing ? (
        <>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Prompt</span>
            <textarea
              className="min-h-32 w-full rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground"
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
            />
          </label>
          <LoopEditor
            key={loop.id}
            value={draft}
            onChange={setDraft}
            {...(promptDraft === (loop.prompt ?? "") ? { original } : {})}
            {...(loop.assignee ? { wolf: loop.assignee } : {})}
            tz={tz}
            busy={save.busy || !writes}
            {...(save.error ? { error: refusalText(save.error) } : {})}
            onCancel={() => setEditing(false)}
            onSave={() =>
              void save
                .run({
                  id: loop.id,
                  write: writeOf(draft),
                  prompt: promptDraft,
                  prev: { write: writeOf(original), prompt: loop.prompt ?? "" },
                })
                .then((r) => r.ok && setEditing(false))
            }
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!writes || runNow.busy}
              onClick={() =>
                void runNow
                  .run(loop.id)
                  .then((r) =>
                    showRun(
                      r.ok
                        ? { ok: true, text: r.data.alreadyRunning ? "Already running" : "Started" }
                        : { ok: false, text: `Couldn't start the run: ${refusalText(r.error)}` },
                    ),
                  )
              }
            >
              <Play className="size-4" aria-hidden /> Run now
            </Button>
            <Button variant="outline" disabled={!writes} onClick={() => onToggle(loop.id, !enabled)}>
              {enabled ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
              {enabled ? "Pause" : "Resume"}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setDraft(original);
                setPromptDraft(loop.prompt ?? "");
                setEditing(true);
              }}
            >
              Edit
            </Button>
          </div>
          {runNote ? (
            <p role={runNote.ok ? "status" : "alert"} className={cn("text-sm", runNote.ok ? "text-muted-foreground" : "text-destructive")}>
              {runNote.text}
            </p>
          ) : null}
          <Current loop={loop} />
          <section aria-label="Prompt" className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground uppercase">Prompt</h3>
            <pre className="max-h-48 overflow-y-auto rounded-md border border-border bg-muted/30 p-3 font-sans text-sm break-words whitespace-pre-wrap">
              {loop.prompt || "No prompt yet"}
            </pre>
          </section>
          <Chips loop={loop} />
          <p className="text-sm text-muted-foreground">{describeLoop(original, loop.assignee)}</p>
          <section aria-label="Recent runs" className="flex flex-col">
            <h3 className="text-xs font-medium text-muted-foreground uppercase">Recent runs</h3>
            <History compact id={loop.id} {...(loop.current ? { current: loop.current } : {})} tz={tz} />
          </section>
        </>
      )}
    </aside>
  );
}
