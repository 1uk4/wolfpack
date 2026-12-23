"use client";
// Kind "prompt" of the Thread viewer (TH-22): one prompt block, read-only. The block is a node of the Prompts page's graph; its wolf is the
// first wolf of the pack (the page's default pick), because a viewer descriptor carries only the node id. Registered in "viewer.reader".
import { useEffect, useMemo, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { loadOf } from "../../../shared/query/hooks";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import { StateBlock } from "../../../shared/ui/page";
import { useHubSettings, useWolfNames, useWolfPrompts } from "../hooks";
import { buildPromptBlocks } from "../model/prompt-blocks";
import { buildGraphs, type FlowRow } from "../model/prompt-graphs";

export function PromptViewerReader({ id, onTitle }: SlotProps["viewer.reader"]): ReactNode {
  const names = useWolfNames();
  const load = loadOf(names);
  if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void names.refresh()} />;
  if (load.status !== "ready") return <StateBlock kind="loading" text="Loading prompts…" />;
  const wolf = load.data.wolves?.[0];
  if (!wolf) return <StateBlock kind="empty" text="Prompts are shown to the owner once a wolf exists." />;
  return <PromptBody id={id} wolf={wolf} onTitle={onTitle} />;
}
PromptViewerReader.readerKinds = ["prompt"] as const;

function PromptBody({ id, wolf, onTitle }: { id: string; wolf: string; onTitle(title: string): void }): ReactNode {
  const q = useWolfPrompts(wolf);
  const hub = useHubSettings();
  const load = loadOf(q);
  const hubLoad = loadOf(hub);
  const hubRows = hubLoad.status === "ready" ? ((hubLoad.data.settings as { prompts?: FlowRow[] } | null)?.prompts ?? null) : null;
  const rows = load.status === "ready" ? (load.data.prompts as FlowRow[]) : null;
  const blocks = useMemo(() => (rows ? buildPromptBlocks(buildGraphs(rows, hubRows), rows as never) : null), [rows, hubRows]);
  const block = blocks?.find((b) => b.id === id) ?? null;
  useEffect(() => {
    if (block) onTitle(block.title);
  }, [block, onTitle]);
  if (load.status === "error") return <StateBlock kind="error" text={load.message} onRetry={() => void q.refresh()} />;
  if (!blocks) return <StateBlock kind="loading" text="Loading prompts…" />;
  if (!block)
    return (
      <p className="p-4 text-sm text-muted-foreground" role="status">
        Prompt block not found: {id}
      </p>
    );
  return (
    <div className="flex flex-col gap-3 p-4 text-sm" data-testid="prompt-view">
      <h2 className="text-base font-medium text-foreground">{block.title}</h2>
      <p className="text-muted-foreground" data-testid="prompt-source">
        {block.source}
      </p>
      <p className="text-muted-foreground" data-testid="prompt-flow">
        {block.flow}
      </p>
      {block.note ? <p className="text-muted-foreground">{block.note}</p> : null}
      {block.texts.map((t, i) => (
        <section key={i} className="flex flex-col gap-1">
          {block.texts.length > 1 ? <h3 className="text-xs uppercase tracking-wide text-muted-foreground">{t.label}</h3> : null}
          <KbMarkdown text={t.text} />
        </section>
      ))}
    </div>
  );
}
