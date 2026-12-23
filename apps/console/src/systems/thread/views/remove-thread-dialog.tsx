"use client";
import type { ReactNode } from "react";
import { Sheet } from "../../../shared/ui/sheet";
import { useWrite } from "./use-write";

const btn = "inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm hover:bg-muted disabled:opacity-50";

/** The confirm before a thread is removed. A failure keeps it open with the reason; success hands over to `onRemoved`. */
export function RemoveThreadDialog({
  open,
  wolf,
  title,
  remove,
  onCancel,
  onRemoved,
}: {
  open: boolean;
  wolf?: string | undefined;
  title: string;
  remove(): Promise<unknown>;
  onCancel(): void;
  onRemoved(): void;
}): ReactNode {
  const write = useWrite();
  const go = async () => {
    if (await write.run(remove, "Could not remove the thread.")) onRemoved();
  };
  const cancel = () => {
    if (write.busy) return;
    write.clear();
    onCancel();
  };
  return (
    <Sheet
      open={open}
      onClose={cancel}
      title="Remove this thread?"
      footer={
        <>
          <button type="button" className={btn} disabled={write.busy} onClick={cancel}>
            Cancel
          </button>
          <button type="button" className={`${btn} border-destructive bg-destructive text-white`} disabled={write.busy} onClick={() => void go()}>
            Remove
          </button>
        </>
      }
    >
      <p className="text-sm">{`The thread is removed from ${wolf ?? "its wolf"} and disappears from the list. The work item ${title} is not changed.`}</p>
      {write.error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {write.error}
        </p>
      )}
    </Sheet>
  );
}
