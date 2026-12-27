"use client";

import type { ToolView } from "../../model/tool-parse";
import { Collapsed, PathText } from "./collapsed";

export function GrepView({ view }: { view: Extract<ToolView, { kind: "grep" }> }) {
  if (view.files.length === 0) return <p className="text-muted-foreground">No matches.</p>;
  return (
    <div data-testid="grep-view" className="min-w-0">
      <div className="mb-1 text-[11px] text-muted-foreground">
        {view.hitCount} {view.hitCount === 1 ? "match" : "matches"} in {view.files.length} {view.files.length === 1 ? "file" : "files"}
      </div>
      <Collapsed items={view.files} max={6}>
        {(shown) =>
          shown.map((f) => (
            <section key={f.path} className="mb-2 min-w-0">
              <PathText path={f.path} />
              <table className="mt-0.5 block max-w-full overflow-x-auto font-mono text-[11px]">
                <tbody>
                  {f.hits.map((h, i) => (
                    <tr key={`${h.line}#${i}`} className={h.context ? "text-muted-foreground" : ""}>
                      <td className="select-none pr-3 text-right align-top tabular-nums text-muted-foreground">{h.line}</td>
                      <td className="select-text whitespace-pre">{h.text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))
        }
      </Collapsed>
    </div>
  );
}
