"use client";
// Settings > Prompts: a wolf's prompts. Editable ones get a text box (saved with the prompt's etag as If-Match) and a reset to the built-in text; the rest are read-only.
import type { PromptView } from "@wolfpack/protocol";
import { useMemo, useState, type ReactNode } from "react";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf } from "../../../shared/query/hooks";
import { hashRoute } from "../../../shared/manifest";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { StateBlock } from "../../../shared/ui/page";
import { useHubSettings, useWolfNames, useWolfPrompts } from "../hooks";
import { buildGraphs, parsePromptsUrl, PROMPT_TABS, type FlowRow, type GraphKey, type PromptGraph } from "../model/prompt-graphs";
import { estimateTokens } from "../model/system-map";
import { PromptGraphCanvas } from "./prompt-graph";
import { PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { SettingsPromptReader } from "./prompt-reader-bound";
import { OfflineNote, SectionTitle, SelectBox, SettingsRow } from "./controls";

interface PromptRow {
  id: string;
  group: string;
  label: string;
  editable: boolean;
  text: string;
  source: string;
  etag: string;
}

export function PromptsSection(): ReactNode {
  const writes = useWritesEnabled();
  const [picked, setPicked] = useState<string | null>(null);
  const names = useWolfNames();
  const list = { load: loadOf(names), reload: names.refresh };
  if (list.load.status === "error")
    return (
      <StateBlock
        kind="error"
        text={friendlyLoadError(names.error ?? { code: list.load.code, message: list.load.message }, "the wolves")}
        onRetry={() => void list.reload()}
      />
    );
  if (list.load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
  const wolves = list.load.data.wolves;
  if (wolves === null) return <StateBlock kind="empty" text="Only the owner can change prompts." />;
  if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
  const name = picked && wolves.includes(picked) ? picked : wolves[0]!;
  return (
    <div className="pb-6">
      <OfflineNote offline={!writes} />
      <SectionTitle>Prompts</SectionTitle>
      <SettingsRow label="Wolf">
        <SelectBox label="Wolf" value={name} options={wolves.map((w) => ({ value: w, label: w }))} onChange={setPicked} />
      </SettingsRow>
      <WolfPrompts key={name} name={name} />
    </div>
  );
}

function WolfPrompts({ name }: { name: string }): ReactNode {
  const q = useWolfPrompts(name);
  const load = loadOf(q);
  if (load.status === "error")
    return (
      <StateBlock
        kind="error"
        text={friendlyLoadError(q.error ?? { code: load.code, message: load.message }, "prompt texts")}
        onRetry={() => void q.refresh()}
      />
    );
  if (load.status !== "ready") return <StateBlock kind="loading" text="Loading prompts…" />;
  return <PromptGraphs name={name} prompts={load.data.prompts as PromptRow[]} />;
}

/** The graph tabs, the canvas for the picked one, and under it the prompts of the picked node (editable ones get an editor). */
function PromptGraphs({ name, prompts }: { name: string; prompts: PromptRow[] }): ReactNode {
  const hub = useHubSettings();
  const hubLoad = loadOf(hub);
  const hubPrompts = hubLoad.status === "ready" ? ((hubLoad.data.settings as { prompts?: FlowRow[] } | null)?.prompts ?? null) : null;
  const graphs = useMemo(() => buildGraphs(prompts as FlowRow[], hubPrompts), [prompts, hubPrompts]);
  const query = useHashQuery();
  const url = parsePromptsUrl(query.toString());
  const tab = url.graph;
  const node = url.node ?? null;
  /** Graph and node live in the address (?graph=	const [tab, setTab] = useState<GraphKey>("system");node=), next to ?section=; the default graph adds nothing. */
  const go = (graph: GraphKey, n: string | null): void => {
    const q: Record<string, string> = {};
    query.forEach((v, k) => {
      if (k !== "graph" && k !== "node") q[k] = v;
    });
    if (graph !== "system") q.graph = graph;
    if (n) q.node = n;
    goTo(hashRoute("/settings", q));
  };
  const [open, setOpen] = useState<string | null>(null);
  const graph: PromptGraph = graphs.find((g) => g.key === tab) ?? graphs[0]!;
  const picked = graph.nodes.find((n) => n.id === node) ?? graph.nodes.find((n) => n.ids.length > 0) ?? null;
  const byId = new Map<string, PromptRow>([
    ...prompts.map((p) => [p.id, p] as const),
    ...(hubPrompts ?? []).map((h) => [`hub:${h.id}`, { ...h, source: "default", etag: "" } as PromptRow] as const),
  ]);
  const shown = (picked?.ids ?? []).map((id) => byId.get(id)).filter((p): p is PromptRow => p !== undefined);
  const openRow = open ? (byId.get(open) ?? null) : null;
  const chips = (
    <div className="flex min-w-0 gap-1 overflow-x-auto" role="tablist" aria-label="Prompt graphs">
      {PROMPT_TABS.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={t.key === graph.key}
          onClick={() => go(t.key, null)}
          className="inline-flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-selected:bg-neutral-500/15 aria-selected:font-medium"
        >
          {t.title}
        </button>
      ))}
    </div>
  );
  return (
    <>
      <div className="h-96 px-4">
        <PromptGraphCanvas graph={graph} selected={picked?.id ?? null} onSelect={(id) => go(graph.key, id)} toolbar={chips} />
      </div>
      {picked?.note ? <p className="px-4 pt-2 text-xs text-neutral-500">{picked.note}</p> : null}
      <ul className="mt-2 flex flex-col">
        {shown.map((p) => (
          <li key={p.id} className="border-t border-border first:border-t-0">
            <button type="button" onClick={() => setOpen(p.id)} className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm hover:bg-accent">
              <span className="min-w-0 flex-1 truncate font-medium">{p.label}</span>
              <span className="shrink-0 rounded bg-accent px-1.5 text-[10px] uppercase text-muted-foreground">{p.group}</span>
              <span className="hidden shrink-0 text-xs text-muted-foreground @xl:inline">{p.source === "override" ? "edited" : "default"}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{tk(estimateTokens(p.text))}</span>
            </button>
          </li>
        ))}
      </ul>
      {openRow ? (
        <PromptSheet title={openRow.label} label={`Prompt ${openRow.label}`} onClose={() => setOpen(null)}>
          <SettingsPromptReader key={openRow.id} p={openRow as unknown as PromptView} wolf={name} canEdit={openRow.editable} />
        </PromptSheet>
      ) : null}
    </>
  );
}
