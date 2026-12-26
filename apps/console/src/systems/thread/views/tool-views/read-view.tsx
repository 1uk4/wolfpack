"use client";

import type { ToolView } from "../../model/tool-parse";
import { Collapsed, PathText } from "./collapsed";

export function ReadView({ view }: { view: Extract<ToolView, { kind: "read" }> }) {
  return (
    <div data-testid="read-view" className="min-w-0">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
        <PathText path={view.path} />
        <span className="text-[11px] text-muted-foreground">
          lines {view.start}–{view.end} · {view.language}
        </span>
      </div>
      <Collapsed items={view.lines}>
        {(shown) => (
          <pre className="select-text max-w-full overflow-x-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">
            <code>{shown.join("\n")}</code>
          </pre>
        )}
      </Collapsed>
    </div>
  );
}
