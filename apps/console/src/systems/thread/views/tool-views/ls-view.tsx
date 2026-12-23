"use client";

import { File, Folder } from "lucide-react";
import type { ToolView } from "../../model/tool-parse";
import { Collapsed } from "./collapsed";

export function LsView({ view }: { view: Extract<ToolView, { kind: "ls" }> }) {
  if (view.entries.length === 0) return <p className="text-muted-foreground">Empty directory.</p>;
  return (
    <div data-testid="ls-view" className="min-w-0">
      <Collapsed items={view.entries}>
        {(shown) => (
          <ul className="select-text max-w-full overflow-x-auto font-mono text-[11px]">
            {shown.map((e) => (
              <li key={e.name} className="flex items-center gap-2 py-0.5">
                {e.dir ? <Folder className="size-3 shrink-0" aria-label="directory" /> : <File className="size-3 shrink-0 opacity-60" aria-hidden />}
                <span className={e.dir ? "font-medium" : ""}>
                  {e.name}
                  {e.dir ? "/" : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Collapsed>
    </div>
  );
}
