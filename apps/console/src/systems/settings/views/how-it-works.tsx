"use client";
// Settings > How it works: the declared maps of the systems. A toolbar (How it works | Cost | Speed, Map | Models, wolf, info), a tab per map, then one map as
// Flow (four lanes, one row band per trigger chain, labelled edges) or Steps (prose), or the read-only Models table, and the prompt viewer drawer.
// Generic over any valid SystemMap. Address: `#/settings?page=how[&map=<id>][&view=steps][&show=models][&node=<id>[&pid=<prompt id>]][&wolf=<name>]`.
import type { PromptView, SystemMap } from "@wolfpack/protocol";
import { Copy, Info, X } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useWritesEnabled } from "../../../shared/app/app";
import { hashRoute } from "../../../shared/manifest";
import { loadOf, unwrap } from "../../../shared/query/hooks";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { Button, StateBlock } from "../../../shared/ui/page";
import { useHubSettings, useResetPrompt, useSavePrompt, useSystemMaps, useWolfNames, useWolfPrompts, useWolfTiers } from "../hooks";
import { layoutMap, type FlowLayout } from "../model/flow-layout";
import { edgeDashed, edgeText, edgeWord } from "../model/edge-text";
import {
  canEditPrompt,
  estimateTokens,
  flowLanes,
  isCoreMap,
  mapsToShow,
  modelName,
  modelRows,
  nodeOpens,
  orderParts,
  type FlowNode,
} from "../model/system-map";
import { SelectBox } from "./controls";
import { PromptReader, PromptSheet, tk } from "../../../shared/ui/prompt-reader";
import { ContextStack } from "./context-stack";
import { SettingsPromptReader } from "./prompt-reader-bound";

/** tier -> resolved model id of the wolf being viewed; undefined while loading or when the route is missing. */
const TiersCtx = createContext<Record<string, string> | undefined>(undefined);

function useRoute() {
  const query = useHashQuery();
  const get = (k: string): string | null => query.get(k);
  const go = (patch: Record<string, string | null>): void => {
    const q: Record<string, string> = { page: "how" };
    query.forEach((v, k) => {
      if (k !== "page" && k !== "sub") q[k] = v;
    });
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) delete q[k];
      else q[k] = v;
    }
    goTo(hashRoute("/settings", q));
  };
  return { get, go };
}

const SEG = "inline-flex rounded-lg border border-border p-0.5";
const SEG_BTN = "min-h-11 rounded-md px-3 text-sm aria-selected:bg-accent aria-selected:font-medium disabled:opacity-50 md:min-h-8";

/** The page body: toolbar, then the map tabs and the picked view. */
export function HowItWorks({ promptsHref }: { promptsHref: string }): ReactNode {
  const names = useWolfNames();
  const r = useRoute();
  const [info, setInfo] = useState(false);
  const load = loadOf(names);
  if (load.status === "error")
    return (
      <StateBlock
        kind="error"
        text={friendlyLoadError(names.error ?? { code: load.code, message: load.message }, "the wolves")}
        onRetry={() => void names.refresh()}
      />
    );
  if (load.status !== "ready") return <StateBlock kind="loading" text="Loading wolves…" />;
  const wolves = load.data.wolves;
  if (wolves === null) return <StateBlock kind="empty" text="Only the owner can see how it works." />;
  if (wolves.length === 0) return <StateBlock kind="empty" text="No wolves in this pack yet." />;
  const asked = r.get("wolf");
  const wolf = asked && wolves.includes(asked) ? asked : wolves[0]!;
  const show = r.get("show") === "models" ? "models" : "map";
  return (
    <div className="pb-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Analysis" className={SEG}>
          <button type="button" role="tab" aria-selected className={SEG_BTN}>
            How it works
          </button>
          <button type="button" role="tab" aria-selected={false} disabled title="Coming" className={SEG_BTN}>
            Cost <small className="text-muted-foreground">(coming)</small>
          </button>
          <button type="button" role="tab" aria-selected={false} disabled title="Coming" className={SEG_BTN}>
            Speed <small className="text-muted-foreground">(coming)</small>
          </button>
        </div>
        <div role="tablist" aria-label="Show" className={SEG}>
          {(["map", "models"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={show === v}
              onClick={() => r.go({ show: v === "map" ? null : v })}
              className={`${SEG_BTN} capitalize`}
            >
              {v}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Viewing for</span>
          <SelectBox
            label="Wolf"
            value={wolf}
            options={wolves.map((w) => ({ value: w, label: w }))}
            onChange={(w) => r.go({ wolf: w, node: null, pid: null })}
          />
          <button
            type="button"
            aria-label="About this page"
            onClick={() => setInfo(true)}
            className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent md:size-8"
          >
            <Info className="size-4" />
          </button>
        </div>
      </div>
      {info ? <InfoSheet promptsHref={promptsHref} onClose={() => setInfo(false)} /> : null}
      <MapsFor key={wolf} wolf={wolf} show={show} />
    </div>
  );
}

function InfoSheet({ promptsHref, onClose }: { promptsHref: string; onClose(): void }): ReactNode {
  useEffect(() => pushEscLayer(onClose), [onClose]);
  return createPortal(
    <div data-safe-backdrop="" className="fixed inset-0 z-45 flex justify-end bg-black/40" role="dialog" aria-label="About How it works">
      <button type="button" aria-label="Close" tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default" />
      <aside className="relative flex h-full w-full flex-col overflow-hidden bg-background pb-safe shadow-xl md:w-[420px]">
        <header className="box-content flex h-[54px] shrink-0 items-center gap-2 border-b border-border pt-safe pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
          <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">How it works</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="inline-flex size-11 items-center justify-center">
            <X className="size-5" />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 text-sm">
          <p>
            Each tab is one system, drawn from a map declared next to the code. Triggers start a chain; each chain sits on its own row, left to right: the
            trigger, who acts, the model call, what is stored.
          </p>
          <p>
            Click a step to read its prompt. Edges say what crosses them; click one on the map, or read them all under Steps. Models lists every model call with
            the tier it runs on and the size of its prompt (≈ characters / 4).
          </p>
          <p className="text-muted-foreground">Cost and Speed are coming. Choosing a model per step is not available yet.</p>
          <a href={promptsHref} className="inline-flex min-h-11 items-center underline underline-offset-2">
            All prompts and their text
          </a>
        </div>
      </aside>
    </div>,
    document.body,
  );
}

function MapsFor({ wolf, show }: { wolf: string; show: "map" | "models" }): ReactNode {
  // Core maps are bundled; the route only adds plugin maps, and any failure of it (an older wolf has no route) is ignored.
  const q = useSystemMaps(wolf);
  const tiers = useWolfTiers(wolf).data?.tierModels;
  const r = useRoute();
  const maps = mapsToShow(q.data?.maps as SystemMap[] | undefined);
  const picked = maps.find((m) => m.id === r.get("map")) ?? maps[0]!;
  return (
    <TiersCtx.Provider value={tiers}>
      <div role="tablist" aria-label="Maps" className="mb-4 flex flex-wrap gap-1 border-b border-border">
        {maps.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={m.id === picked.id}
            onClick={() => r.go({ map: m.id, node: null, pid: null })}
            className="inline-flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-3 text-sm aria-selected:border-primary aria-selected:font-medium md:min-h-9"
          >
            {m.title}
            {isCoreMap(m.id) ? <span className="rounded bg-accent px-1 text-[10px] uppercase text-muted-foreground">core</span> : null}
          </button>
        ))}
      </div>
      <MapPage map={picked} wolf={wolf} />
    </TiersCtx.Provider>
  );
}

/** Every model call across the maps: where it runs, its tier, and the size of its prompt. Read-only. */
function ModelsTable({ maps, wolf }: { maps: SystemMap[]; wolf: string }): ReactNode {
  const pq = useWolfPrompts(wolf);
  const pl = loadOf(pq);
  const prompts = pl.status === "ready" ? (pl.data.prompts as PromptView[]) : [];
  const tiers = useContext(TiersCtx);
  const rows = modelRows(maps, prompts);
  return (
    <table className="w-full text-left text-sm" data-testid="models-table">
      <thead>
        <tr className="text-xs uppercase tracking-wide text-muted-foreground">
          <th className="py-2 pr-3 font-normal">Step</th>
          <th className="py-2 pr-3 font-normal">Model</th>
          <th className="py-2 text-right font-normal">Prompt</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((x, i) => (
          <tr key={i} className="border-t border-border">
            <td className="min-h-11 py-2.5 pr-3">
              {x.map} · {x.step}
            </td>
            <td className="py-2.5 pr-3">{modelName(x.tier, tiers)}</td>
            <td className="py-2.5 text-right text-muted-foreground">{x.tokens === null ? "–" : `${tk(x.tokens)} tokens`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MapPage({ map, wolf }: { map: SystemMap; wolf: string }): ReactNode {
  const r = useRoute();
  const view = r.get("view") === "steps" ? "steps" : "flow";
  const nodeId = r.get("node");
  const pq = useWolfPrompts(wolf);
  const pl = loadOf(pq);
  const ids = pl.status === "ready" ? (pl.data.prompts as PromptView[]).map((p) => p.id) : null;
  const node = nodeId
    ? (flowLanes(map)
        .flatMap((l) => l.nodes)
        .find((n) => n.id === nodeId) ?? null)
    : null;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">{map.summary}</p>
      <div className="mb-4 flex items-center gap-2">
        <div role="tablist" aria-label="Map view" className={SEG}>
          {(["flow", "steps"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => r.go({ view: v === "flow" ? null : v })}
              className={`${SEG_BTN} capitalize`}
            >
              {v}
            </button>
          ))}
        </div>
      </div>
      {map.layout === "stack" ? (
        <ContextStack map={map} wolf={wolf} steps={view === "steps"} />
      ) : view === "flow" ? (
        <Flow map={map} ids={ids} onOpen={(n) => r.go({ node: n.id, pid: null })} />
      ) : (
        <Steps map={map} ids={ids} onOpen={(n) => r.go({ node: n.id, pid: null })} />
      )}
      {map.layout !== "stack" && view === "flow" ? (
        <Roster
          map={map}
          ids={ids}
          onPick={(pid) => r.go({ node: map.actors.find((a) => a.choices?.some((c) => c.promptIds?.includes(pid)))?.id ?? null, pid })}
        />
      ) : null}
      {node ? <PromptModal node={node} wolf={wolf} onClose={() => r.go({ node: null, pid: null })} /> : null}
    </>
  );
}

function NodeCard({
  n,
  ids,
  onOpen,
  refFn,
  fill,
}: {
  fill?: boolean;
  n: FlowNode;
  ids: readonly string[] | null;
  onOpen(n: FlowNode): void;
  refFn?: (el: HTMLElement | null) => void;
}): ReactNode {
  const tiers = useContext(TiersCtx);
  const tone =
    n.kind === "model"
      ? "border-primary/50"
      : n.kind === "store"
        ? "border-status-attention/50"
        : n.kind === "trigger"
          ? "border-dashed border-status-online/60 px-4"
          : "border-border";
  const cls = `min-h-11 w-full border bg-card px-3 py-2 text-left ${n.kind === "trigger" ? "rounded-2xl" : "rounded-lg"} min-w-0 break-words ${tone}${fill ? " h-full overflow-hidden" : ""}`;
  const body = (
    <>
      <span className="block break-words text-sm font-medium">{n.choices?.length ? `${n.label} (one of ${n.choices.length} types)` : n.label}</span>
      {n.choices?.length ? (
        <span className="mt-1 flex flex-wrap gap-1">
          {n.choices.map((c) => (
            <span key={c.id} className={CHIP}>
              {c.label}
            </span>
          ))}
        </span>
      ) : (
        <span className="block break-words text-xs text-muted-foreground">{n.kind === "model" ? modelName(n.tier ?? n.sub, tiers) : n.sub}</span>
      )}
    </>
  );
  return nodeOpens(n, ids) ? (
    <button ref={refFn} type="button" data-id={n.id} onClick={() => onOpen(n)} className={`${cls} hover:bg-accent`}>
      {body}
    </button>
  ) : (
    <div ref={refFn} data-id={n.id} className={cls}>
      {body}
    </div>
  );
}

const CHIP = "rounded border border-border bg-background px-1.5 py-0.5 text-xs";

export function Flow({ map, ids, onOpen }: { map: SystemMap; ids: readonly string[] | null; onOpen(n: FlowNode): void }): ReactNode {
  const lanes = useMemo(() => flowLanes(map), [map]);
  const [sel, setSel] = useState<number | null>(null);
  const [done, setDone] = useState<{ map: SystemMap; lay: FlowLayout | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // A layout drawn for another map (a tab switch before the new one is ready) is never used.
  const lay = done?.map === map ? done.lay : null;
  const failed = done?.map === map && done.lay === null;
  useEffect(() => {
    let live = true;
    void layoutMap(map).then(
      (l) => {
        if (live) setDone({ map, lay: l });
      },
      () => {
        if (live) setDone({ map, lay: null });
      },
    );
    return () => {
      live = false;
    };
  }, [map, attempt]);
  const retry = (): void => {
    setDone(null);
    setAttempt((a) => a + 1);
  };
  const box = useRef<HTMLDivElement>(null);
  const [cw, setCw] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setCw(el.clientWidth));
    setCw(el.clientWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Wider than the container: scale down to fit, never below 0.85: the 14px title stays at least 11px and the 12px subtitle at least 10px; past that the map scrolls as one unit.
  const full = lay ? lay.width + 8 : 0;
  const scale = lay && cw > 0 && full > cw ? Math.max(0.85, cw / full) : 1;
  const scrolls = lay !== null && cw > 0 && full * scale > cw + 1;
  const all = useMemo(() => lanes.flatMap((l) => l.nodes), [lanes]);
  const edges = map.edges;
  const info = sel !== null ? edges[sel] : null;
  return (
    <>
      <div className="relative hidden @xl:block">
        <div ref={box} className="overflow-x-auto" data-testid="flow">
          {lay ? (
            <div style={{ width: full * scale, height: (lay.height + 8) * scale }}>
              <div className="relative origin-top-left" style={{ width: full, height: lay.height + 8, transform: scale === 1 ? undefined : `scale(${scale})` }}>
                <svg className="absolute inset-0 overflow-visible" width={lay.width + 8} height={lay.height + 8} aria-hidden="true">
                  <defs>
                    <marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M0 1L9 5L0 9z" fill="var(--muted-foreground)" />
                    </marker>
                  </defs>
                  {lay.edges.map((le, i) => {
                    const e = edges[i];
                    if (!e || le.back || le.points.length < 2) return null;
                    const on = sel === i;
                    const d = le.points.map((q, k) => `${k ? "L" : "M"}${q.x} ${q.y}`).join(" ");
                    return (
                      <g key={le.id} className="cursor-pointer" onClick={() => setSel(on ? null : i)}>
                        <title>{e.crosses}</title>
                        <path
                          d={d}
                          fill="none"
                          stroke={on ? "var(--status-online)" : "var(--muted-foreground)"}
                          strokeWidth={on ? 2 : 1.3}
                          markerEnd="url(#ah)"
                          strokeDasharray={edgeDashed(e) ? "5 3" : undefined}
                        />
                        <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                      </g>
                    );
                  })}
                </svg>
                {lay.edges.map((le, i) =>
                  le.label && edges[i] ? (
                    <button
                      key={`l${le.id}`}
                      type="button"
                      onClick={() => setSel(sel === i ? null : i)}
                      style={{ left: le.label.x, top: le.label.y, width: le.label.w, height: le.label.h }}
                      className="absolute flex items-center justify-center rounded bg-background text-center text-xs leading-[14px] text-muted-foreground"
                    >
                      {edgeText(map, edges[i]!)}
                    </button>
                  ) : null,
                )}
                {lay.nodes.map((b) => {
                  const n = all.find((x) => x.id === b.id);
                  if (!n) return null;
                  return (
                    <div key={b.id} className="absolute" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} data-layout-h={b.h}>
                      <NodeCard fill n={n} ids={ids} onOpen={onOpen} />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : failed ? (
            <StateBlock kind="error" text="Couldn't draw the map. Reload the page if Retry doesn't work." onRetry={retry} />
          ) : (
            <StateBlock kind="loading" inline text="Drawing the map…" />
          )}
        </div>
        {scrolls ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-background to-transparent" />
        ) : null}
      </div>
      {lay?.edges.some((e) => e.back) ? (
        <p className="mt-2 text-sm text-muted-foreground">
          {lay.edges
            .flatMap((e, i) =>
              e.back && edges[i]
                ? [`${label(map, edges[i]!.from)} hands the result back to ${label(map, edges[i]!.to)}, shown on the left (${edges[i]!.crosses})`]
                : [],
            )
            .join("; ")}
          .
        </p>
      ) : null}
      {/* Phone: lanes stack, edges are a list. */}
      <div className="flex flex-col gap-4 @xl:hidden">
        {lanes.map((l) => (
          <div key={l.title} className="flex flex-col gap-2">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">{l.title}</div>
            {l.nodes.map((n) => (
              <NodeCard key={n.id} n={n} ids={ids} onOpen={onOpen} />
            ))}
          </div>
        ))}
      </div>
      {info ? (
        <div className="mt-2 rounded-lg border border-border p-3 text-sm" role="status">
          <b>{edgeWord(map, info)}</b>
          {info.when ? <span> only if {info.when}</span> : null}{" "}
          <span className="text-muted-foreground">
            {label(map, info.from)} → {label(map, info.to)}
          </span>
          <p className="mt-1">{info.crosses}</p>
        </div>
      ) : null}
    </>
  );
}

/** The compact roster under a map whose nodes offer choices (the seven sub-agent types): role, tier, pane or background, tools; a row opens its profile prompt when the wolf has it. */
function Roster({ map, ids, onPick }: { map: SystemMap; ids: readonly string[] | null; onPick(promptId: string): void }): ReactNode {
  const tiers = useContext(TiersCtx);
  const choices = map.actors.flatMap((a) => a.choices ?? []);
  if (choices.length === 0) return null;
  return (
    <section className="mt-6" aria-label="Types">
      <h3 className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">Types</h3>
      <ul className="flex flex-col">
        {choices.map((c) => {
          const pid = c.promptIds?.find((p) => ids?.includes(p));
          const body = (
            <>
              <span className="w-28 shrink-0 font-medium">{c.label}</span>
              <span className="min-w-0 flex-1 text-muted-foreground">{c.role}</span>
              <span className="shrink-0 text-muted-foreground">
                {c.tier ? modelName(c.tier, tiers) : ""} · {c.pane ? "pane" : "background"}
              </span>
              <span className="hidden shrink-0 text-xs text-muted-foreground @3xl:block @3xl:w-64 @3xl:truncate">{c.tools?.join(", ")}</span>
            </>
          );
          const row = "flex min-h-11 w-full flex-wrap items-baseline gap-x-3 gap-y-0.5 border-t border-border py-2 text-left text-sm md:min-h-9";
          return (
            <li key={c.id}>
              {pid ? (
                <button type="button" onClick={() => onPick(pid)} className={`${row} hover:bg-accent`}>
                  {body}
                </button>
              ) : (
                <div className={row}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function label(map: SystemMap, id: string): string {
  return (
    flowLanes(map)
      .flatMap((l) => l.nodes)
      .find((n) => n.id === id)?.label ?? id
  );
}

/** The same nodes and edges in prose: one step per node, chain band by chain band, left to right, with what it sends and reads. */
function Steps({ map, ids, onOpen }: { map: SystemMap; ids: readonly string[] | null; onOpen(n: FlowNode): void }): ReactNode {
  const tiers = useContext(TiersCtx);
  const nodes = flowLanes(map)
    .flatMap((l) => l.nodes)
    .sort((a, b) => a.row - b.row || a.lane - b.lane);
  return (
    <ol className="flex flex-col gap-3">
      {nodes.map((n, i) => {
        const out = map.edges.filter((e) => e.from === n.id);
        const inn = map.edges.filter((e) => e.to === n.id);
        return (
          <li key={n.id} className="rounded-lg border border-border p-3 text-sm">
            <div className="flex items-baseline gap-2">
              <span className="text-muted-foreground">{i + 1}.</span>
              {nodeOpens(n, ids) ? (
                <button type="button" onClick={() => onOpen(n)} className="min-h-11 text-left font-medium underline-offset-2 hover:underline md:min-h-0">
                  {n.label}
                </button>
              ) : (
                <b>{n.label}</b>
              )}
              <span className="text-muted-foreground">{n.kind === "model" ? modelName(n.tier ?? n.sub, tiers) : n.sub}</span>
            </div>
            {out.map((e, k) => (
              <p key={`o${k}`} className="mt-1">
                It <b>{edgeWord(map, e)}</b> {label(map, e.to)}
                {e.when ? `, only if ${e.when}` : ""}: <span className="text-muted-foreground">{e.crosses}</span>
              </p>
            ))}
            {inn.map((e, k) => (
              <p key={`i${k}`} className="mt-1 text-muted-foreground">
                From {label(map, e.from)} ({edgeWord(map, e)}
                {e.when ? `, only if ${e.when}` : ""}): {e.crosses}
              </p>
            ))}
            {n.codeRef ? <code className="mt-1 block truncate text-xs text-muted-foreground">{n.codeRef}</code> : null}
          </li>
        );
      })}
    </ol>
  );
}

const isHubNode = (n: FlowNode): boolean => n.kind === "model" && n.promptSource === "hub";
const readOnlyHub = (): Promise<never> => Promise.reject(new Error("read-only"));

/** A hub-side prompt (the KB sweep): read from GET /v1/settings, shown read-only with no Edit. */
function HubPromptModal({ node, onClose }: { node: FlowNode; onClose(): void }): ReactNode {
  const r = useRoute();
  const q = useHubSettings();
  const load = loadOf(q);
  const all = load.status === "ready" ? (load.data.settings?.prompts ?? []) : [];
  const ids = (node.promptIds ?? []).filter((i) => all.some((x) => x.id === i));
  const pid = ids.includes(r.get("pid") ?? "") ? r.get("pid")! : (ids[0] ?? null);
  const hp = all.find((x) => x.id === pid);
  let body: ReactNode;
  if (load.status === "error")
    body = (
      <StateBlock kind="error" text={friendlyLoadError({ code: load.code, message: load.message }, "the hub's prompts")} onRetry={() => void q.refresh()} />
    );
  else if (load.status !== "ready") body = <StateBlock kind="loading" text="Loading prompt…" />;
  else if (!hp) body = <StateBlock kind="empty" text="The hub didn't share this prompt. Only the owner can read hub prompts." />;
  else
    body = (
      <PromptReader
        key={hp.id}
        p={{ id: hp.id, label: hp.label, group: "hub · read-only", text: hp.text, editable: false, source: "default", etag: "" }}
        canEdit={false}
        onSave={readOnlyHub}
        onReset={readOnlyHub}
      />
    );
  return (
    <PromptSheet title={node.label} label={`Prompt for ${node.label}`} onClose={onClose}>
      {body}
    </PromptSheet>
  );
}

function PromptModal({ node, wolf, onClose }: { node: FlowNode; wolf: string; onClose(): void }): ReactNode {
  if (isHubNode(node)) return <HubPromptModal node={node} onClose={onClose} />;
  return <WolfPromptModal node={node} wolf={wolf} onClose={onClose} />;
}

function WolfPromptModal({ node, wolf, onClose }: { node: FlowNode; wolf: string; onClose(): void }): ReactNode {
  const r = useRoute();
  const q = useWolfPrompts(wolf);
  const load = loadOf(q);
  const rows = load.status === "ready" ? (load.data.prompts as PromptView[]) : null;
  const ids = node.choices?.length
    ? node.choices.flatMap((c) => c.promptIds ?? []).filter((p) => rows?.some((x) => x.id === p))
    : node.kind === "model"
      ? (node.promptIds ?? [])
      : rows?.some((p) => p.id === node.id)
        ? [node.id]
        : [];
  const pid = ids.includes(r.get("pid") ?? "") ? r.get("pid")! : (ids[0] ?? null);
  const prompt = rows?.find((p) => p.id === pid) ?? null;
  let body: ReactNode;
  if (load.status === "error")
    body = (
      <StateBlock
        kind="error"
        text={friendlyLoadError(q.error ?? { code: load.code, message: load.message }, "prompt texts")}
        onRetry={() => void q.refresh()}
      />
    );
  else if (!rows) body = <StateBlock kind="loading" text="Loading prompt…" />;
  else if (ids.length === 0) body = <p className="p-4 text-sm text-muted-foreground">This step has no prompt.</p>;
  else if (!prompt) body = <StateBlock kind="empty" text={`Prompt not found: ${pid}`} />;
  else
    body = (
      <>
        {ids.length > 1 ? (
          <div className="flex flex-wrap gap-1 px-4 pt-3">
            {ids.map((i) => (
              <button
                key={i}
                type="button"
                aria-pressed={i === pid}
                onClick={() => r.go({ pid: i })}
                className="min-h-11 rounded-md px-2 text-xs hover:bg-accent aria-pressed:bg-accent md:min-h-8"
              >
                {rows?.find((x) => x.id === i)?.label ?? i}
              </button>
            ))}
          </div>
        ) : null}
        <SettingsPromptReader key={prompt.id} p={prompt} wolf={wolf} canEdit={canEditPrompt(prompt.id) && prompt.editable} />
      </>
    );
  return (
    <PromptSheet title={node.label} label={`Prompt for ${node.label}`} onClose={onClose}>
      {body}
    </PromptSheet>
  );
}
