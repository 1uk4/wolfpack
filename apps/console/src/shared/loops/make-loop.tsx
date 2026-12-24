"use client";
// "Make it a loop" on a work item: the loop editor in a sheet with the defaults, saved through the mock saveLoop (the item then shows on the Loops page).
import { Repeat } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";
import { useSaveLoop } from "../../systems/loops/hooks";
import { DEFAULT_SETTINGS, type LoopSettings } from "../../systems/loops/model";
import { LoopEditor } from "../../systems/loops/views/loop-editor";

export function MakeLoopButton({
  id,
  title,
  domain,
  assignee,
  disabled,
}: {
  id: string;
  title: string;
  domain: string;
  assignee?: string;
  disabled?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState(false);
  const [draft, setDraft] = useState<LoopSettings>(DEFAULT_SETTINGS);
  const save = useSaveLoop();
  if (made) return <span className="text-xs text-muted-foreground">Now a loop</span>;
  return (
    <>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Repeat className="size-4" aria-hidden /> Make it a loop
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Make it a loop">
        <div className="overflow-y-auto p-4 @container">
          <LoopEditor
            value={draft}
            onChange={setDraft}
            {...(assignee ? { wolf: assignee } : {})}
            saveLabel="Make loop"
            busy={save.busy}
            onCancel={() => setOpen(false)}
            onSave={() => {
              const { repeat, whenBusy, ifOffline, dropAfterMinutes, durationMinutes } = draft;
              void save
                .run({
                  id,
                  write: { loop: { repeat, whenBusy, ifOffline, ...(dropAfterMinutes !== undefined ? { dropAfterMinutes } : {}) }, durationMinutes },
                  meta: { title, domain, assignee: assignee ?? "" },
                })
                .then((r) => {
                  if (!r.ok) return;
                  setOpen(false);
                  setMade(true);
                });
            }}
          />
        </div>
      </Sheet>
    </>
  );
}
