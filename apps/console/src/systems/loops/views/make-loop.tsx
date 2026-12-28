"use client";
// "Make it a loop" on a work item (the `work.actions` slot): the loop editor in a sheet with the defaults, saved through the Work API (Prompt, cap, loop block).
// Owner gate: the work page's own write gate arrives as `disabled`; a paired console is the owner's (see the report), so there is no separate role check.
import { Repeat } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { Sheet } from "../../../shared/ui/sheet";
import { refusalText } from "../../../shared/app/refusal";
import { useLoopsTimezone, useSaveLoop } from "../hooks";
import { carriedPrompt, currentPrompt, DEFAULT_SETTINGS, promptProblem, type LoopSettings } from "../model";
import { LoopEditor } from "./loop-editor";

export function MakeLoopAction({ id, title, assignee, prompt: body = "", isLoop, disabled }: SlotProps["work.actions"]): ReactNode {
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState(false);
  const [draft, setDraft] = useState<LoopSettings>(DEFAULT_SETTINGS);
  // null: not edited, so the field follows the item's body.
  const [typed, setTyped] = useState<string | null>(null);
  const save = useSaveLoop();
  const { timezone: tz, error: tzError, notServed } = useLoopsTimezone();
  const promptId = useId();
  const close = () => {
    save.reset();
    setOpen(false);
    setDraft(DEFAULT_SETTINGS);
    setTyped(null);
  };
  if (isLoop || notServed) return null;
  if (made) return <span className="text-xs text-muted-foreground">Now a loop</span>;
  // An item with its own Prompt section runs that one: shown, not edited, nothing written to it.
  const current = currentPrompt(body);
  const own = current !== "";
  const prompt = typed ?? (own ? "" : carriedPrompt(body, title));
  const problem = own ? undefined : promptProblem(prompt);
  // Text the owner typed before the item got a prompt of its own: kept on screen, never sent.
  const unsaved = own && typed?.trim() && typed.replace(/\r\n?/g, "\n").trim() !== current ? typed : null;
  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Repeat className="size-4" aria-hidden /> Make it a loop
      </Button>
      <Sheet open={open} onClose={close} title="Make it a loop">
        <div className="overflow-y-auto p-4 @container">
          {own ? (
            <div className="mb-4 flex flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground uppercase">Prompt on this item</span>
              <p className="max-h-48 overflow-y-auto text-sm whitespace-pre-wrap text-foreground">{current}</p>
              {unsaved !== null ? (
                <label className="mt-3 flex flex-col gap-1">
                  <span className="text-xs font-medium text-muted-foreground uppercase">Your text (not saved)</span>
                  <textarea
                    readOnly
                    className="min-h-32 rounded-md border border-dashed border-border bg-background px-2 py-2 text-sm text-muted-foreground"
                    value={unsaved}
                  />
                  <span className="text-xs text-muted-foreground">Make loop uses the prompt on this item, not your text.</span>
                </label>
              ) : null}
            </div>
          ) : (
            <div className="mb-4 flex flex-col gap-1">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted-foreground uppercase">Prompt</span>
                <textarea
                  className="min-h-32 rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground"
                  value={prompt}
                  onChange={(e) => setTyped(e.target.value)}
                  {...(problem ? { "aria-describedby": promptId } : {})}
                />
              </label>
              {problem ? (
                <span id={promptId} role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {problem}
                </span>
              ) : null}
            </div>
          )}
          {/* Remounts the editor so the draft resets on each open. */}
          {tz ? (
            <LoopEditor
              key={String(open)}
              value={draft}
              onChange={setDraft}
              {...(assignee ? { wolf: assignee } : {})}
              tz={tz}
              saveLabel="Make loop"
              busy={save.busy}
              saveDisabled={problem !== undefined}
              {...(save.error ? { error: refusalText(save.error) } : {})}
              onCancel={close}
              onSave={() => {
                const { repeat, whenBusy, ifOffline, dropAfterMinutes, durationMinutes, model } = draft;
                void save
                  .run({
                    id,
                    write: {
                      loop: {
                        repeat,
                        whenBusy,
                        ifOffline,
                        ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}),
                        ...(model ? { model } : {}),
                      },
                      durationMinutes,
                    },
                    enabled: true,
                    ...(own ? {} : { prompt }),
                  })
                  .then((r) => {
                    if (!r.ok) return;
                    close();
                    setMade(true);
                  });
              }}
            />
          ) : tzError ? (
            <StateBlock kind="error" text={`Could not load the time zone: ${tzError.message}`} />
          ) : (
            <StateBlock kind="loading" text="Loading the time zone" />
          )}
        </div>
      </Sheet>
    </>
  );
}
