"use client";
// "Make it a loop" on a work item (the `work.actions` slot): the loop editor in a sheet with the defaults, saved through the Work API (Prompt, cap, loop block).
// Owner gate: the work page's own write gate arrives as `disabled`; a paired console is the owner's (see the report), so there is no separate role check.
import { Repeat } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { Sheet } from "../../../shared/ui/sheet";
import { refusalText } from "../../../shared/app/refusal";
import { useLoopsTimezone, useSaveLoop } from "../hooks";
import { DEFAULT_SETTINGS, type LoopSettings } from "../model";
import { LoopEditor } from "./loop-editor";

export function MakeLoopAction({ id, assignee, prompt, isLoop, disabled }: SlotProps["work.actions"]): ReactNode {
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState(false);
  const [draft, setDraft] = useState<LoopSettings>(DEFAULT_SETTINGS);
  const save = useSaveLoop();
  const { timezone: tz, error: tzError, notServed } = useLoopsTimezone();
  const close = () => {
    setOpen(false);
    setDraft(DEFAULT_SETTINGS);
  };
  if (isLoop || notServed) return null;
  if (made) return <span className="text-xs text-muted-foreground">Now a loop</span>;
  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Repeat className="size-4" aria-hidden /> Make it a loop
      </Button>
      <Sheet open={open} onClose={close} title="Make it a loop">
        <div className="overflow-y-auto p-4 @container">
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
                    ...(prompt ? { prompt, promptIfMissing: true } : {}),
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
