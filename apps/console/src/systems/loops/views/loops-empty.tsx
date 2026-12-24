// Loops page empty states: no loops at all (explains loops, offers New loop) and filters that match nothing.
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "../../../shared/ui/button";

export function NoLoops({ disabled, onNew }: { disabled: boolean; onNew: () => void }): ReactNode {
  return (
    <section aria-label="No loops yet" className="flex max-w-xl flex-col items-start gap-3 px-4 py-6">
      <h2 className="text-lg font-medium text-foreground">No loops yet</h2>
      <p className="text-sm text-muted-foreground">A loop is a job a wolf runs on a schedule: it wakes, does the work, and reports back here.</p>
      <p className="w-full rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">Example: </span>Every weekday at 08:00, jack checks new App Store reviews and files an issue for each bug.
      </p>
      <Button disabled={disabled} onClick={onNew}>
        <Plus className="size-4" aria-hidden /> New loop
      </Button>
      {disabled ? <p className="text-xs text-muted-foreground">New loop is unavailable while the hub is offline.</p> : null}
    </section>
  );
}

export function NoMatches({ onClear }: { onClear: () => void }): ReactNode {
  return (
    <section aria-label="No loops match" className="flex flex-col items-start gap-3 px-4 py-6">
      <h2 className="text-lg font-medium text-foreground">No loops match</h2>
      <p className="text-sm text-muted-foreground">Nothing fits the current domain, filter or search.</p>
      <Button variant="outline" onClick={onClear}>
        Clear filters
      </Button>
    </section>
  );
}
