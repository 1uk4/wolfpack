"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Archive, CheckCircle2, XCircle, ArrowRightLeft, CircleHelp, GitMerge, GraduationCap, MessageSquare, type LucideIcon } from "lucide-react";
import { APPROVAL_KINDS, type ApprovalKind } from "@wolfpack/protocol";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { shortWorkId } from "../../../shared/ui/work-id";
import type { LoadWorkFacts } from "../../../shared/ui/work-id-chip";
import { explainWorkError, useApprovals, useDecideRequest, useDecideRequests, type DecideManyResult } from "../api";
import { workLinks } from "../links";
import type { ApprovalRow } from "../../../shared/sdk";
import { Notice } from "./notice";
import { isDemoMessage, messageDemoRequests } from "../../../shared/chat-bar/rows/message-demo";
import { MessageText } from "./message-text";
import { toolAskIdOf } from "../../../shared/tool-ask/card-meta";
import { ToolCalls, useToolCalls } from "./tool-calls";
import { Item } from "../../../shared/shell/needs-you-item";
import { useFrameNeedsYou, useFramePresence } from "../../../shared/shell/frame-data";
import { OrchestratorMark, wolfHex } from "../../../shared/shell/sidebar-parts";
import { ageText } from "../../../shared/shell/needs-you-model";

const KIND_TEXT: Record<ApprovalKind, string> = {
  graduate: "Graduate into the KB",
  archive: "Archive",
  reassign: "Reassign",
  conflict: "Resolve a conflict",
  message: "Send a message",
  tool_call: "Run a tool call",
};
const KIND_BADGE: Record<ApprovalKind, { Icon: LucideIcon; tone: string }> = {
  graduate: { Icon: GraduationCap, tone: "border-status-online/40 bg-status-online/10 text-status-online" },
  archive: { Icon: Archive, tone: "border-status-error/40 bg-status-error/10 text-status-error" },
  reassign: { Icon: ArrowRightLeft, tone: "border-thread-accent/40 bg-thread-accent/10 text-thread-accent" },
  conflict: { Icon: GitMerge, tone: "border-status-attention/40 bg-status-attention/10 text-status-attention" },
  message: { Icon: MessageSquare, tone: "border-thread-accent/40 bg-thread-accent/10 text-thread-accent" },
  tool_call: { Icon: CircleHelp, tone: "border-status-attention/40 bg-status-attention/10 text-status-attention" },
};
/** A dev-only sample: shown, never decided (the hub knows no such request). */
const isDemo = (r: ApprovalRow): boolean => r.kind === "message" && isDemoMessage(r.messageId);
const isKind = (k: string): k is ApprovalKind => (APPROVAL_KINDS as readonly string[]).includes(k);

/** The request kind as an icon-only coloured pill; the label is its aria-label and hover text. */
export function KindBadge({ kind }: { kind: string }): ReactNode {
  const known = isKind(kind);
  const { Icon, tone } = known ? KIND_BADGE[kind] : { Icon: CircleHelp, tone: "border-border text-muted-foreground" };
  const label = known ? KIND_TEXT[kind] : kind;
  return (
    <span role="img" aria-label={label} title={label} data-kind={kind} className={`inline-flex items-center rounded-full border px-2 py-0.5 ${tone}`}>
      <Icon aria-hidden className="size-3.5" />
    </span>
  );
}

/** The request's work item by its title (the short id until it loads, or when the hub does not know it); the full id is the hover text. */
function RequestTitle({ id, load }: { id: string; load: LoadWorkFacts }): ReactNode {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    load(id).then(
      (f) => {
        if (live) setTitle(f?.title ?? null);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id, load]);
  return (
    <a data-testid="request-title" href={workLinks.item(id)} title={id} className="min-w-0 truncate font-medium hover:underline">
      {title ?? shortWorkId(id)}
    </a>
  );
}

/** Pending requests wolves filed for the owner. Approve and reject are owner actions: a non-owner sees the hub's refusal. */
export function ApprovalsView(): ReactNode {
  const q = useApprovals();
  const { busy, notice, run } = useNoticed(useDecideRequest(), explainWorkError);
  const writes = useWritesEnabled();
  const batch = useDecideRequests();
  const [results, setResults] = useState<DecideManyResult["results"]>([]);
  /** Request id to work item id (a message request: who it is between), remembered across refetches so a result row can still name its item after the request left the list. */
  const seen = useRef(new Map<string, string>()).current;
  const [batchError, setBatchError] = useState<string | null>(null);
  /** Resolves true when the hub answered; a failed call keeps the caller's selection. */
  const decideMany = async (ids: string[], action: "approve" | "reject"): Promise<boolean> => {
    setBatchError(null);
    const r = await batch.run({ decisions: ids.map((id) => ({ id, action })) });
    if (r.ok) {
      setResults(r.data.results);
      return true;
    }
    setResults([]);
    setBatchError(explainWorkError(r.error));
    return false;
  };
  const [inflight, setInflight] = useState<{ rid: string; decision: "approve" | "reject" } | null>(null);
  const decide = async (r: ApprovalRow, decision: "approve" | "reject"): Promise<void> => {
    setInflight({ rid: r.id, decision });
    try {
      await run({ rid: r.id, decision }, decision === "approve" ? "Approved." : "Rejected.");
    } finally {
      setInflight(null);
    }
  };
  const calls = useToolCalls();
  const rowsLoad = loadOf(q);
  const bothFailed = calls.load.status === "error" && rowsLoad.status === "error";
  const reload = () => Promise.all([bothFailed ? calls.retry() : null, q.refresh()]).then(() => {});
  return (
    <>
      {/* Outside the list: the note stays when the settled request was the last one. */}
      <Notice notice={notice} />
      {bothFailed ? null : (
        <QueryView load={calls.load} loadingText="Loading tool calls…" onRetry={calls.retry}>
          {() => null}
        </QueryView>
      )}
      <ToolCalls ids={calls.ids} />
      <WaitingCards listed={calls.ids} />
      <QueryView load={rowsLoad} loadingText="Loading requests…" onRetry={reload}>
        {(hubRows) => {
          const rows = [...hubRows, ...messageDemoRequests()];
          return rows.length === 0 ? (
            calls.ids.length === 0 && calls.load.status === "ready" && <StateBlock kind="empty" text="Nothing is waiting for approval." />
          ) : (
            <Requests
              rows={rows}
              off={!writes || busy || batch.busy}
              seen={seen}
              onBatch={decideMany}
              inflight={inflight}
              approve={(r) => void decide(r, "approve")}
              reject={(r) => void decide(r, "reject")}
            />
          );
        }}
      </QueryView>
      {batchError ? (
        <p role="alert" className="mt-3 text-sm text-status-error">
          {batchError}
        </p>
      ) : null}
      <BatchResults seen={seen} results={results} onClear={() => setResults([])} />
    </>
  );
}

/** What the last batch did, per request: decided, or the hub's reason it was not. */
function BatchResults({ seen, results, onClear }: { seen: Map<string, string>; results: DecideManyResult["results"]; onClear: () => void }): ReactNode {
  const facts = useWorkFacts();
  const byId = seen;
  if (results.length === 0) return null;
  return (
    <section aria-label="Batch result" className="mt-3 overflow-hidden rounded-xl border border-border/60">
      <div className="flex items-center justify-between gap-2 px-4 py-2 text-sm font-medium">
        <span>
          {results.filter((r) => r.ok).length} of {results.length} decided
        </span>
        <Button onClick={onClear}>Dismiss</Button>
      </div>
      <ul className="flex flex-col divide-y divide-border/40">
        {results.map((r) => (
          <li key={r.id} data-ok={r.ok ? "true" : "false"} className="flex min-w-0 items-start gap-2 px-4 py-2 text-sm">
            {r.ok ? (
              <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-status-online" />
            ) : (
              <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-status-error" />
            )}
            <span className="min-w-0 flex-1 break-words">
              <span className="flex min-w-0">
                {byId.get(r.id)?.startsWith("work-") ? (
                  <RequestTitle id={byId.get(r.id)!} load={facts} />
                ) : (
                  <span className="truncate font-medium">{byId.get(r.id) ?? r.id}</span>
                )}
              </span>
              <span className="block text-xs text-muted-foreground">{r.ok ? "Done" : r.error.message}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Requests({
  rows,
  off,
  seen,
  inflight,
  approve,
  reject,
  onBatch,
}: {
  rows: ApprovalRow[];
  off: boolean;
  seen: Map<string, string>;
  inflight: { rid: string; decision: "approve" | "reject" } | null;
  approve: (r: ApprovalRow) => void;
  reject: (r: ApprovalRow) => void;
  onBatch: (ids: string[], action: "approve" | "reject") => Promise<boolean>;
}): ReactNode {
  for (const r of rows) seen.set(r.id, r.kind === "message" ? `Message from ${r.from} to ${r.to}` : r.workId);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selectable = rows.filter((r) => !isDemo(r));
  const chosen = selectable.filter((r) => picked.has(r.id)).map((r) => r.id); // a request that left the list drops out of the selection
  const all = selectable.length > 0 && chosen.length === selectable.length;
  const toggle = (id: string): void =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const facts = useWorkFacts();
  const presence = useFramePresence().load;
  const color = (wolf: string): string | undefined => wolfHex(presence.status === "ready" ? presence.data.find((w) => w.name === wolf)?.color : undefined);
  const now = Date.now();
  const box = "size-5 shrink-0 accent-current";
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2 px-4">
        <label className="inline-flex min-h-11 items-center gap-2 pr-2 text-sm">
          <span className="inline-flex size-11 items-center justify-center">
            <input
              type="checkbox"
              className={box}
              checked={all}
              disabled={off || selectable.length === 0}
              onChange={() => setPicked(all ? new Set() : new Set(selectable.map((r) => r.id)))}
            />
          </span>
          Select all
        </label>
        {chosen.length > 0 ? (
          <>
            <span className="text-sm text-muted-foreground">{chosen.length} selected</span>
            <Button
              disabled={off}
              onClick={() => {
                void onBatch(chosen, "approve").then((ok) => {
                  if (ok) setPicked(new Set());
                });
              }}
            >
              Approve selected
            </Button>
            <ConfirmButton
              label="Reject selected"
              disabled={off}
              onConfirm={() => {
                void onBatch(chosen, "reject").then((ok) => {
                  if (ok) setPicked(new Set());
                });
              }}
            />
          </>
        ) : null}
      </div>
      <List label="Requests">
        {rows.map((r) => (
          <Row
            key={r.id}
            leading={
              <label className="inline-flex size-11 items-center justify-center">
                <input
                  type="checkbox"
                  aria-label={r.kind === "message" ? `Select message from ${r.from} to ${r.to}` : `Select request ${shortWorkId(r.workId)}`}
                  className={box}
                  checked={picked.has(r.id)}
                  disabled={off || isDemo(r)}
                  onChange={() => toggle(r.id)}
                />
              </label>
            }
            title={
              <span className="flex min-w-0 items-center gap-2">
                <KindBadge kind={r.kind} />
                {r.kind === "message" ? (
                  <span className="min-w-0 truncate font-medium">
                    {r.from} → {r.to}
                  </span>
                ) : (
                  <RequestTitle id={r.workId} load={facts} />
                )}
              </span>
            }
            detail={
              <>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span data-testid="request-by" className="flex items-center gap-1">
                    <OrchestratorMark hex={color(r.requestedBy.wolf)} />
                    {r.requestedBy.wolf}
                  </span>
                  {r.target ? <span>· to {r.target}</span> : null}
                  <span title={r.requestedAt.slice(0, 16).replace("T", " ")}>· {ageText(r.requestedAt, now)}</span>
                </span>
                {r.kind === "message" ? <MessageText text={r.text} /> : null}
              </>
            }
          >
            <Button disabled={off || isDemo(r)} busy={inflight?.rid === r.id && inflight.decision === "approve"} onClick={() => approve(r)}>
              Approve
            </Button>
            <ConfirmButton
              label="Reject"
              disabled={off || isDemo(r)}
              busy={inflight?.rid === r.id && inflight.decision === "reject"}
              onConfirm={() => reject(r)}
            />
          </Row>
        ))}
      </List>
    </>
  );
}

/** Cards wolves are waiting on (each row links to its thread; a card has no approve or reject) and loop runs that need the owner (Clear dismisses them). */
function WaitingCards({ listed }: { listed: string[] }): ReactNode {
  const writes = useWritesEnabled();
  const { load } = useFrameNeedsYou();
  const waiting = load.status === "ready" ? load.data.items.filter((i) => i.kind === "card" || i.kind === "loop") : [];
  const cards = waiting.filter((i) => !listed.includes(toolAskIdOf(i.card) ?? ""));
  if (cards.length === 0) return null;
  return (
    <ul aria-label="Waiting cards" className="mb-3 flex flex-col divide-y divide-border/40 rounded-xl border border-border/60">
      {cards.map((c) => {
        const id = c.hostThreadId ?? c.threadId;
        return <Item key={c.key} item={c} href={id ? `#/threads?id=${encodeURIComponent(id)}` : null} canAct={c.kind === "loop" && writes} now={Date.now()} />;
      })}
    </ul>
  );
}
