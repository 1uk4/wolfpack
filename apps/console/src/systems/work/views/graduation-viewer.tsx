"use client";
// Kind "graduation" of the Thread viewer (TH-22): the "More details" of a graduation, id `<itemId>@<wolf>`. The summary on top, then every
// contribution the graduation would write (title, target entry, body). With no prepared preview it says why, and offers Prepare (the same
// preview op as the Graduate button). Data comes only from the Work hooks (graduation status, work item).
import { useEffect, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import { Button, StateBlock } from "../../../shared/ui/page";
import { explainWorkError, useGraduation, usePreviewGraduation, useWorkItem } from "../api";
import { graduateHint, itemFields } from "../model";
import { Notice } from "./notice";

/** Splits `<itemId>@<wolf>`; a bare id has no wolf. */
export function parseGraduationId(id: string): { itemId: string; wolf: string } {
  const at = id.lastIndexOf("@");
  return at < 0 ? { itemId: id, wolf: "" } : { itemId: id.slice(0, at), wolf: id.slice(at + 1) };
}

export function GraduationViewerReader({ id, onTitle }: { id: string; onTitle(title: string): void }): ReactNode {
  const { itemId, wolf } = parseGraduationId(id);
  const q = useGraduation(itemId);
  useEffect(() => onTitle("Graduation details"), [onTitle]);
  return (
    <div className="flex flex-col gap-3 p-4 text-sm" data-testid="graduation-view">
      {wolf ? <p className="text-xs text-muted-foreground">Wolf {wolf}</p> : null}
      <QueryView load={loadOf(q)} loadingText="Loading the graduation preview…" onRetry={q.refresh}>
        {(g) => {
          if (g.state === "preview_ready") {
            const p = g.preview;
            return (
              <section className="flex flex-col gap-3" data-testid="graduation-details">
                {p.summary ? (
                  <p className="text-base font-medium" data-testid="graduation-summary">
                    {p.summary}
                  </p>
                ) : null}
                {p.contributions.map((c) => (
                  <article key={c.id} className="rounded-md border border-border p-4" data-testid="graduation-contribution">
                    <h3 className="text-sm font-semibold">{c.title || c.id}</h3>
                    <p className="mb-2 font-mono text-[11px] text-muted-foreground">{c.target ? `updates ${c.target}` : "new entry"}</p>
                    <KbMarkdown text={c.body} />
                  </article>
                ))}
              </section>
            );
          }
          if (g.state === "running") return <StateBlock kind="loading" text="Building the preview…" />;
          return <NoPreview itemId={itemId} onDone={() => void q.refresh()} />;
        }}
      </QueryView>
    </div>
  );
}

function NoPreview({ itemId, onDone }: { itemId: string; onDone: () => void }): ReactNode {
  const writes = useWritesEnabled();
  const item = useWorkItem(itemId);
  const load = loadOf(item);
  const prepare = useNoticed(usePreviewGraduation(), explainWorkError);
  let hint = "";
  if (load.status === "ready") {
    const x = itemFields(load.data.item);
    const it = load.data.item as { kind: string; stage: string };
    hint = graduateHint({ kind: it.kind, stage: it.stage, archived: x.archived || undefined, graduated: x.graduated, container: x.container });
  }
  return (
    <section className="flex flex-col items-start gap-2 rounded-md border border-border p-4" data-testid="graduation-none">
      <p className="text-muted-foreground">No graduation preview prepared.</p>
      {hint ? <p className="text-muted-foreground">Not ready to graduate: {hint}</p> : null}
      <Notice notice={prepare.notice} />
      <Button
        disabled={!writes || prepare.busy || hint !== "" || load.status !== "ready"}
        onClick={() => {
          void prepare.run({ id: itemId }, "Preview started.").then((ok) => {
            if (ok) onDone();
          });
        }}
      >
        {prepare.busy ? "Preparing…" : "Prepare"}
      </Button>
    </section>
  );
}
