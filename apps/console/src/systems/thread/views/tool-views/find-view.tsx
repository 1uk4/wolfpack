"use client";

import type { ToolView } from "../../model/tool-parse";
import { Collapsed, PathText } from "./collapsed";

export function FindView({ view }: { view: Extract<ToolView, { kind: "find" }> }) {
  if (view.paths.length === 0) return <p className="text-muted-foreground">No files found.</p>;
  return (
    <div data-testid="find-view" className="min-w-0">
      <div className="mb-1 text-[11px] text-muted-foreground">{view.paths.length === 1 ? "1 file" : `${view.paths.length} files`}</div>
      <Collapsed items={view.paths}>
        {(shown) => (
          <ul className="select-text">
            {shown.map((p, i) => (
              <li key={`${p}#${i}`} className="py-0.5">
                <PathText path={p} />
              </li>
            ))}
          </ul>
        )}
      </Collapsed>
    </div>
  );
}
