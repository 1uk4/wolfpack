"use client";
// The Knowledge tab of the graph page's dock: a newest-first batch list, each row with its own Play. What is lit on the canvas goes through the replay bus.
import { ChevronDown, ChevronRight, Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { useGraph, useKbChanges } from "../hooks";
import { enrichChanges, fireOrder, FIRE_GAP_MS, groupBatches, nodeIdsOf, replayWolfNames, type Batch } from "../model/kb-replay";
import { openGraphItem } from "../model/open-graph-item";
import { replayBus } from "../model/replay-bus";

const hhmm = (t: number): string => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const countText = (c: Record<string, number>): string =>
  Object.entries(c)
    .map(([k, n]) => `${n} ${k}`)
    .join(" · ");

export function KbReplayer(): ReactNode {
  const graph = useGraph();
  const q = useKbChanges();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (q.data) setNow(Date.now());
  }, [q.data]);
  // While this tab is mounted and the page visible: tick `now` once a minute. No timed re-read: the data is the shared KB activity cache, refetched once per open when older than 60s (and by Retry).
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, 60_000);
    return () => clearInterval(id);
  }, []);
  const batches = useMemo(
    () => groupBatches(enrichChanges(q.data ?? [], graph.data?.kb.nodes ?? [], graph.data?.kb.edges ?? []), now),
    [q.data, graph.data?.kb, now],
  );
  const [open, setOpen] = useState<string | null>(null);
  // One batch plays at a time: `n` entries have fired; `running` false is paused. Finishing resets to idle.
  const [play, setPlay] = useState<{ id: string; n: number; running: boolean } | null>(null);
  // The timer reads the batch through a ref, so a data refresh or the minute tick (new `batches`) never restarts it: the effect re-runs only when the position or run state changes.
  const batchesRef = useRef(batches);
  batchesRef.current = batches;
  const knownWolves = useRef<ReadonlySet<string>>(new Set());
  const wolfKey = (graph.data?.wolves ?? [])
    .map((w) => w.name)
    .sort()
    .join("\n");
  knownWolves.current = new Set((graph.data?.wolves ?? []).map((w) => w.name));
  const pid = play?.id,
    pn = play?.n,
    prun = play?.running;
  useEffect(() => {
    if (pid === undefined || pn === undefined || !prun) return;
    const t = setTimeout(
      () => {
        const b = batchesRef.current.find((x) => x.id === pid);
        if (!b) {
          setPlay(null);
          return;
        }
        const order = fireOrder(b);
        if (pn >= order.length) {
          setPlay(null);
          return;
        }
        replayBus.fire(nodeIdsOf(order[pn]!), order[pn]!.from);
        setPlay({ id: pid, n: pn + 1, running: true });
      },
      pn === 0 ? 0 : FIRE_GAP_MS,
    );
    return () => clearTimeout(t);
  }, [pid, pn, prun]);
  // The wolves of the playing (or paused) batch show dimly on the canvas; none once it stops.
  useEffect(() => {
    if (pid === undefined) {
      replayBus.wolves(null);
      return;
    }
    const b = batchesRef.current.find((x) => x.id === pid);
    replayBus.wolves(b ? replayWolfNames(b.changes, knownWolves.current) : null);
  }, [pid, wolfKey]);
  useEffect(() => () => replayBus.wolves(null), []);
  const toggle = (b: Batch): void => setPlay((p) => (p?.id === b.id ? { ...p, running: !p.running } : { id: b.id, n: 0, running: true }));

  if (q.error && !q.data)
    return (
      <ErrorState
        message="Couldn't load the KB changes"
        detail={q.error.message}
        onRetry={() => {
          void q.refresh();
        }}
      />
    );
  if (!q.data) return <LoadingState label="Loading KB changes…" />;
  if (batches.length === 0) return <EmptyState title="No changes in the last 24 hours" hint="Filings show here as the wolves write." />;

  const total = batches.reduce((n, b) => n + b.changes.length, 0);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {q.failed.length > 0 && (
        <p className="flex items-center gap-2 text-xs text-destructive">
          Couldn't load {q.failed.join(", ")}.
          <button
            type="button"
            onClick={() => {
              void q.refresh();
            }}
            className="inline-flex min-h-11 items-center underline"
          >
            Retry
          </button>
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Last 24h ·{q.allDomains ? "" : " wolfpack only for now ·"} {batches.length} {batches.length === 1 ? "batch" : "batches"} · {total}{" "}
        {total === 1 ? "change" : "changes"}
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="Batches">
        {batches.map((b) => (
          <BatchRow
            key={b.id}
            b={b}
            expanded={open === b.id}
            play={play?.id === b.id ? play : null}
            onToggle={() => setOpen((o) => (o === b.id ? null : b.id))}
            onPlay={() => toggle(b)}
          />
        ))}
      </ul>
    </div>
  );
}

function BatchRow({
  b,
  expanded,
  play,
  onToggle,
  onPlay,
}: {
  b: Batch;
  expanded: boolean;
  play: { n: number; running: boolean } | null;
  onToggle: () => void;
  onPlay: () => void;
}): ReactNode {
  const Chev = expanded ? ChevronDown : ChevronRight;
  const total = b.changes.length;
  // b.changes is newest first. Playing: only fired entries, newest first (the latest on top). Idle: all, oldest first.
  const playing = play !== null;
  const all = b.changes.map((c, i) => ({ c, ord: total - 1 - i }));
  const rows = playing ? all.filter((r) => r.ord < play.n) : all.slice().reverse();
  return (
    <li className="rounded-md border border-border">
      <div className="flex items-stretch">
        <button
          type="button"
          aria-label={play?.running ? "Pause" : `Play batch at ${hhmm(b.at)}`}
          onClick={onPlay}
          className="inline-flex size-11 shrink-0 items-center justify-center hover:bg-foreground/10"
        >
          {play?.running ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="min-h-11 min-w-0 flex-1 px-2 py-1 text-left text-sm outline-none focus-visible:border-ring"
        >
          <span className="font-medium">{hhmm(b.at)}</span> <span className="text-muted-foreground">{b.kind}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {countText(b.counts)}
            {b.domains.length ? ` · ${b.domains.join(", ")}` : ""}
          </span>
        </button>
        {play ? (
          <span className="relative my-auto mr-1 shrink-0 overflow-hidden rounded-full border border-border px-2 py-0.5 text-xs tabular-nums">
            <span aria-hidden className="absolute inset-y-0 left-0 bg-primary/30" style={{ width: `${(play.n / total) * 100}%` }} />
            <span className="relative">
              {play.n} / {total}
            </span>
          </span>
        ) : null}
        <button
          type="button"
          aria-label={expanded ? "Hide entries" : "Show entries"}
          aria-expanded={expanded}
          onClick={onToggle}
          className="inline-flex size-11 shrink-0 items-center justify-center hover:bg-foreground/10"
        >
          <Chev className="size-4" aria-hidden />
        </button>
      </div>
      {expanded ? (
        <ul className="border-t border-border">
          {rows.map(({ c, ord }) => {
            const current = play !== null && ord === play.n - 1;
            return (
              <li
                key={`${c.entryId}@${c.at}`}
                className={`${playing ? "motion-safe:animate-[kbfire_180ms_ease-out]" : ""} ${current ? "border-l-2 border-primary bg-primary/10" : "border-l-2 border-transparent"}`}
              >
                <button
                  type="button"
                  onClick={(e) => openGraphItem({ kind: "kb", id: c.entryId, ...(c.title ? { title: c.title } : {}) }, { newPane: e.metaKey || e.ctrlKey })}
                  className="min-h-11 w-full px-2 py-1 text-left text-sm hover:bg-foreground/10"
                >
                  <span className="block truncate">{c.title ?? c.entryId}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {c.action}
                    {c.path ? ` · ${c.path.map((p) => p.title).join(" › ")}` : ""}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
}
