"use client";
// The feature plan graph with the bound task lit, shown inside the StatusPanel.
// Live from the Work API through useFeatureRecords. Ported from components/thread/feature-progress.tsx (provenance c).
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2 } from "lucide-react";
import { featureStrip, type FeatureModel } from "../model/feature-progress";
import { hashRoute } from "../../../shared/manifest";
import { OverlayHeader, OverlayShell } from "./overlay-shell";
import { PlanGraph } from "./plan-graph";

const openTask = (id: string): void => {
  window.location.hash = hashRoute("/work", { id });
};

/** The body of the open status panel's feature section: the graph, a full-screen button and the modal. */
export function FeatureProgressPanel({ model }: { model: FeatureModel }): ReactNode {
  const titleId = `${useId()}-full`;
  const [full, setFull] = useState(false);
  const pick = (id: string) => {
    setFull(false);
    openTask(id);
  };
  return (
    <div data-testid="feature-progress" data-feature-id={model.featureId}>
      {model.boundId === null && (
        <span data-testid="feature-progress-bound-feature" className="mb-2 inline-block rounded bg-yellow-400/20 px-1 text-[11px] font-medium text-yellow-300">
          bound to the feature
        </span>
      )}
      <div role="region" aria-label={`${model.title} graph`} className="max-h-vp-40 min-h-0 overflow-hidden">
        {model.graph.nodes.length > 0 ? (
          <PlanGraph
            draggable
            collapseDone
            orderByStatus
            graph={model.graph}
            highlightId={model.boundId}
            label={`Task graph: ${model.title}`}
            onNodeClick={pick}
            toolbar={
              <button
                type="button"
                data-testid="feature-progress-fullscreen"
                aria-label="Full screen"
                title="Full screen"
                onClick={() => setFull(true)}
                className="inline-flex size-6 max-md:size-11 items-center justify-center rounded-md border bg-card/90 text-muted-foreground hover:text-foreground"
              >
                <Maximize2 className="size-3.5" aria-hidden />
              </button>
            }
          />
        ) : (
          <p data-testid="feature-progress-empty" className="text-xs text-muted-foreground">
            No tasks yet.
          </p>
        )}
      </div>
      {full &&
        createPortal(
          <OverlayShell
            labelledBy={titleId}
            testId="feature-progress-modal"
            closeTestId="feature-progress-modal-close"
            onClose={() => setFull(false)}
            header={(close) => (
              <OverlayHeader className="flex items-center gap-2 pb-3">
                <h2 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">
                  {featureStrip(model)}
                </h2>
                {close}
              </OverlayHeader>
            )}
          >
            <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border" data-testid="feature-progress-modal-body">
              <PlanGraph
                draggable
                collapseDone
                orderByStatus
                fill
                graph={model.graph}
                highlightId={model.boundId}
                label={`Task graph: ${model.title}`}
                onNodeClick={pick}
              />
            </div>
          </OverlayShell>,
          document.body,
        )}
    </div>
  );
}
