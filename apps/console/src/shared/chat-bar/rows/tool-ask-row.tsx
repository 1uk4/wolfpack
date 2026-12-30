"use client";
import type { ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { ToolAskPanel } from "../../tool-ask/tool-ask-panel";
import { toolAskIdOf } from "../../tool-ask/card-meta";

export function ToolAskRow({ card }: { card: PendingCard }): ReactNode {
  return (
    <div data-testid="tool-ask-row" className="shrink-0 rounded-md bg-(color:--queued-row) font-ui text-foreground">
      <ToolAskPanel askId={toolAskIdOf(card.card)!} compact />
    </div>
  );
}
