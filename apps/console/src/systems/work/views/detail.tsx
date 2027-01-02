"use client";
import { ArrowLeft, ChevronDown, Loader2 } from "lucide-react";
import { KindBadge } from "../../../shared/needs-you/kind-badge";
import { useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../../shared/ui/dropdown-menu";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { wolfHex } from "../../../shared/shell/sidebar-parts";
import { useFramePresence } from "../../../shared/shell/frame-data";
import { Button, Chip, List, Row } from "../../../shared/ui/page";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { useSystems } from "../../../shared/shell/systems-context";
import { kbRefs } from "../../../shared/ui/kb-refs";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import {
  explainWorkError,
  useApprovals,
  useDecideRequest,
  useHoldWork,
  useMoveTargets,
  useUnholdWork,
  useUpdateWork,
  useWorkItem,
  useWorkWolves,
  type WorkDetail,
} from "../api";
import { useWorkActionSlots } from "../hooks";
import { goTo } from "../../../shared/shell/route-seam";
import { readerHash, workLinks } from "../links";
import { buildTaskGraph, hasTaskGraph } from "../model/task-graph";
import { STAGES, isRetired, itemFields, moveOptions, stageLabel, stageTone, type WorkRow } from "../model";
import { GraduationPanel } from "./graduation";
import { GraduateButton } from "./graduate-button";
import { graduateState } from "../model/graduate";
import { ProgressBar, TaskGraph } from "./task-graph";
import { Notice } from "./notice";
import { FeatureThreadButtons, NodeProgress } from "./feature-threads";
import { stripHtmlComments, tidyWorkBody } from "../model/work-body";

/** One item: `#/work?id=<full id>`. */
export function WorkDetailView({ id, embedded = false }: { id: string; embedded?: boolean }): ReactNode {
  const q = useWorkItem(id);
  const reload = q.refresh;
  return (
    <section className="flex flex-col pb-6">
      {loadOf(q).status === "ready" ? null : <TopRow embedded={embedded} />}
      <QueryView load={loadOf(q)} loadingText="Loading item…" onRetry={reload}>
        {(d) => <Detail id={id} d={d} reload={reload} embedded={embedded} />}
      </QueryView>
    </section>
  );
}

function Detail({ id, d, reload, embedded }: { id: string; d: WorkDetail; reload: () => void; embedded: boolean }): ReactNode {
  const facts = useWorkFacts();
  const [reassigning, setReassigning] = useState("");
  const x = itemFields(d.item);
  const it = d.item;
  const retired = isRetired({ archived: x.archived || undefined, graduated: x.graduated });
  const record = stripHtmlComments(d.record?.record ?? "").trim();
  const body = d.body ? tidyWorkBody(d.body).trim() : "";
  /** The knowledge entries (`kb-<domain>-<id>`) the working document and the Record mention. */
  const { systems, hidden } = useSystems();
  /** Knowledge's `links.entry`, from the manifests the shell passes in; none when the system is absent or switched off on this device. */
  const entryLink = hidden.includes("knowledge") ? undefined : systems.find((s) => s.id === "knowledge")?.links["entry"];
  const refs = entryLink ? kbRefs(`${d.body ?? ""}\n${record}`) : [];
  return (
    <>
      <Actions
        key={`${it.stage}.${it.assignee ?? ""}`}
        id={id}
        d={d}
        retired={retired}
        embedded={embedded}
        onReassign={(saving) => setReassigning(saving ? id : "")}
      />
      <header className="px-4 pt-2">
        <h1 className="text-lg font-medium">{it.title}</h1>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <Chip tone={stageTone(it.stage)}>{stageLabel(it.stage, it.kind, { graduated: x.graduated !== undefined, archived: x.archived })}</Chip>
          <Chip>{it.kind}</Chip>
          <Chip>{it.domain}</Chip>
          {it.assignee ? <Chip>{it.assignee}</Chip> : null}
          {it.partOf ? (
            <span className="inline-flex items-center gap-1">
              Part of <WorkIdChip id={it.partOf} href={workLinks.item(it.partOf)} load={facts} />
            </span>
          ) : null}
        </div>
        {x.successCriteria ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{x.successCriteria}</p> : null}
      </header>
      <PendingApproval id={id} />
      {it.kind === "feature" && !x.container && !retired ? (
        <FeatureThreadButtons featureId={id} assignee={it.assignee || null} saving={reassigning === id} />
      ) : null}
      <TasksSection d={d} />
      <Section title="Working document">
        {body ? <KbMarkdown text={body} /> : <p className="text-sm text-muted-foreground">No working document yet.</p>}
      </Section>
      <Section title="Record">
        {record ? (
          <pre className="whitespace-pre-wrap break-words text-sm font-sans">{record}</pre>
        ) : (
          <p className="text-sm text-muted-foreground">The Record is empty.</p>
        )}
        {d.recordError ? (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            The Record could not be read: {d.recordError}
          </p>
        ) : null}
        {d.record?.log?.length ? (
          <ul aria-label="Log" className="mt-2 text-xs text-muted-foreground">
            {d.record.log.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : null}
      </Section>
      {refs.length > 0 ? (
        <Section title="Knowledge">
          <List label="Knowledge entries">
            {refs.map((ref) => (
              <Row
                key={ref}
                title={
                  <a href={entryLink?.(ref)} className="inline-flex min-h-11 items-center underline">
                    {ref}
                  </a>
                }
              />
            ))}
          </List>
        </Section>
      ) : null}
      {d.children.length > 0 ? (
        <Section title={`Inside (${d.children.length})`}>
          <List label="Children">
            {d.children.map((c) => (
              <ItemRow key={c.id} row={c} />
            ))}
          </List>
          {d.childrenTruncated ? (
            <p className="text-xs text-amber-700 dark:text-amber-400">Showing the first {d.children.length} children; there are more.</p>
          ) : null}
        </Section>
      ) : null}
      {x.dependsOn.length > 0 ? (
        <Section title="Depends on">
          <List label="Dependencies">
            {x.dependsOn.map((dep) => {
              const row = d.deps.find((r) => r.id === dep);
              return row ? (
                <ItemRow key={dep} row={row} />
              ) : (
                <Row
                  key={dep}
                  title={
                    <a href={workLinks.item(dep)} className="underline">
                      {dep}
                    </a>
                  }
                />
              );
            })}
          </List>
        </Section>
      ) : null}
      <GraduationPanel
        id={id}
        item={{ kind: it.kind, stage: it.stage, archived: x.archived || undefined, graduated: x.graduated, container: x.container }}
        onDone={reload}
      />
    </>
  );
}

/** A request wolves filed for this item and the owner has not decided: the amber block, with Approve and Reject (WK-12.10). */
function PendingApproval({ id }: { id: string }): ReactNode {
  const load = loadOf(useApprovals());
  const writes = useWritesEnabled();
  const { busy, notice, run } = useNoticed(useDecideRequest(), explainWorkError);
  const mine = load.status === "ready" ? load.data.filter((r) => r.workId === id) : [];
  if (mine.length === 0) return null;
  return (
    <section aria-label="Pending approval" className="mx-4 mt-4 flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <h2 className="font-medium">Pending approval</h2>
      <Notice notice={notice} />
      {mine.map((r) => (
        <div key={r.id} data-testid="pending-approval" className="flex flex-col gap-2">
          <p className="flex flex-wrap items-center gap-2">
            <KindBadge kind={r.kind} />
            <span>
              {r.kind} requested by {r.requestedBy.wolf}
              {r.target ? ` (to ${r.target})` : ""}.
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!writes || busy} onClick={() => void run({ rid: r.id, decision: "approve" }, "Approved.")}>
              Approve
            </Button>
            <Button danger disabled={!writes || busy} onClick={() => void run({ rid: r.id, decision: "reject" }, "Rejected.")}>
              Reject
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <section aria-label={title} className="flex flex-col gap-2 px-4 pt-4">
      <h2 className="text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function ItemRow({ row }: { row: WorkRow }): ReactNode {
  return (
    <Row
      title={
        <a href={workLinks.item(row.id)} className="underline">
          {row.title}
        </a>
      }
      status={<Chip tone={stageTone(row.stage)}>{stageLabel(row.stage)}</Chip>}
      detail={[row.kind, row.assignee ?? ""].filter(Boolean).join(" · ")}
    />
  );
}

/** The "← All work" link, unless the item sits in the docked panel. */
function BackLink({ embedded }: { embedded: boolean }): ReactNode {
  return embedded ? (
    <span />
  ) : (
    <a href={workLinks.index()} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:underline">
      <ArrowLeft aria-hidden="true" className="size-4" />
      All work
    </a>
  );
}

/** The row shown while the item loads or fails: the link alone. */
function TopRow({ embedded }: { embedded: boolean }): ReactNode {
  return embedded ? null : (
    <div className="px-4 pt-3">
      <BackLink embedded={false} />
    </div>
  );
}

/** A wolf's mark in its colour (muted when it has none), then its name. */
function WolfFace({ name, hex }: { name: string; hex: string | undefined }): ReactNode {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span aria-hidden="true" className={cn("inline-flex size-[1em] shrink-0", !hex && "text-muted-foreground")} style={hex ? { color: hex } : undefined}>
        <WolfpackMark className="size-full" />
      </span>
      <span className="truncate">{name}</span>
    </span>
  );
}

/** A dropdown: a trigger and a portalled, viewport-aware menu (shared primitive) that closes on choice, outside press or Esc. */
function Dropdown({
  id,
  label,
  shown,
  off,
  reason,
  busy,
  children,
}: {
  id: string;
  label: string;
  shown: ReactNode;
  off: boolean;
  reason: string;
  busy: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid={`work-${id}-trigger`}
        aria-label={off && reason ? `${label}: ${reason}` : label}
        title={off ? reason || undefined : undefined}
        disabled={off || busy}
        aria-busy={busy || undefined}
        className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-muted disabled:opacity-50"
      >
        {shown}
        {busy ? (
          <Loader2 data-testid={`work-${id}-spinner`} aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <ChevronDown aria-hidden="true" className="size-4" />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="w-72">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The top row: back link on the left; Stage and Actions dropdowns on the right. The hub gates and refuses; an answer shows as a notice under the row. */
function Actions({
  id,
  d,
  retired,
  embedded,
  onReassign,
}: {
  id: string;
  d: WorkDetail;
  retired: boolean;
  embedded: boolean;
  onReassign: (saving: boolean) => void;
}): ReactNode {
  const writes = useWritesEnabled();
  const actionViews = useWorkActionSlots();
  const update = useNoticed(useUpdateWork(), explainWorkError);
  const hold = useNoticed(useHoldWork(), explainWorkError);
  const unhold = useNoticed(useUnholdWork(), explainWorkError);
  const busy = update.busy || hold.busy || unhold.busy;
  /** The last answer, whichever control gave it. */
  const notice = [update, hold, unhold].map((m) => m.notice).find((n) => n !== null) ?? null;
  /** Every write carries the etag this page loaded; a stale one (412) is "Changed elsewhere" and the item is read again. Without an etag nothing is sent. */
  const noEtag = d.etag === null;
  const etag = d.etag ?? "";
  const it = d.item;
  const [group, setGroup] = useState<"" | "move">("");
  const wolves = loadOf(useWorkWolves());
  const targets = loadOf(useMoveTargets(it.domain, !retired));
  const moves = targets.status === "ready" ? moveOptions(targets.data.items, id) : [];
  const off = !writes || busy || retired || noEtag;
  const reason = !writes
    ? "Offline: changes are off until the hub answers"
    : retired
      ? "Archived/graduated items can't change"
      : noEtag
        ? "Reload to edit"
        : "";
  const presence = useFramePresence().load;
  const hexes = new Map((presence.status === "ready" ? presence.data : []).map((w) => [w.name, wolfHex(w.color)] as const));
  /** The control whose write is in flight, with the value it moves to: its trigger spins and shows that value until the hub answers (a refusal brings the real one back). */
  const [pending, setPending] = useState<{ control: "wolf" | "stage" | "actions"; shown: ReactNode } | null>(null);
  const track = (control: "wolf" | "stage" | "actions", shown: ReactNode, p: Promise<boolean>): void => {
    setPending({ control, shown });
    void p.finally(() => setPending(null));
  };
  const names = wolves.status === "ready" ? wolves.data : [];
  // The same readiness rule as the table row (model/graduate.ts), judged on this item's children.
  const fx = itemFields(it);
  const grad = graduateState(
    {
      kind: it.kind,
      stage: it.stage,
      graduated: fx.graduated !== undefined,
      archived: fx.archived,
      container: fx.container,
      standing: (it as { standing?: boolean }).standing,
    },
    d.childrenTruncated
      ? null
      : d.children.map((c) => ({ stage: c.stage, kind: c.kind, graduated: itemFields(c).graduated !== undefined, archived: c.archived === true })),
    (it as { partOf?: string }).partOf ? { container: false } : null,
  );
  const stages = STAGES.includes(it.stage) ? STAGES : [it.stage, ...STAGES];
  const pretty = (s: string) => s.replace(/_/g, " ");
  return (
    <div className="flex flex-col gap-1 px-4 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <BackLink embedded={embedded} />
        <div className="ml-auto flex items-center gap-2">
          {(it.kind === "task" || it.kind === "feature") && !retired
            ? actionViews.map((V, i) => (
                <V
                  key={i}
                  id={id}
                  title={it.title}
                  domain={it.domain}
                  {...(it.assignee ? { assignee: it.assignee } : {})}
                  {...(d.body ? { prompt: d.body } : {})}
                  {...((it as { loop?: unknown }).loop ? { isLoop: true } : {})}
                  disabled={off}
                />
              ))
            : null}
          {grad.show && grad.ready ? <GraduateButton id={id} kind={it.kind} testid="work-detail-graduate" onDone={() => undefined} /> : null}
          <Dropdown
            id="wolf"
            label="Wolf"
            busy={pending?.control === "wolf"}
            shown={pending?.control === "wolf" ? pending.shown : it.assignee ? <WolfFace name={it.assignee} hex={hexes.get(it.assignee)} /> : "Unassigned"}
            off={off}
            reason={reason}
          >
            <DropdownMenuRadioGroup
              value={it.assignee ?? ""}
              onValueChange={(n) => {
                if (n === it.assignee) return;
                onReassign(true);
                const saved = update.run({ id, etag, body: { assignee: n } }, `Reassigned to ${n}.`).finally(() => onReassign(false));
                track("wolf", <WolfFace name={n} hex={hexes.get(n)} />, saved);
              }}
            >
              {names.map((n) => (
                <DropdownMenuRadioItem key={n} value={n}>
                  <WolfFace name={n} hex={hexes.get(n)} />
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </Dropdown>
          <Dropdown
            id="stage"
            label="Stage"
            busy={pending?.control === "stage"}
            shown={pending?.control === "stage" ? pending.shown : pretty(it.stage)}
            off={off}
            reason={reason}
          >
            <DropdownMenuRadioGroup
              value={it.stage}
              onValueChange={(s) => {
                if (s !== it.stage) track("stage", pretty(s), update.run({ id, etag, body: { stage: s } }, `Moved to ${pretty(s)}.`));
              }}
            >
              {stages.map((s) => (
                <DropdownMenuRadioItem key={s} value={s}>
                  {pretty(s)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </Dropdown>
          <Dropdown id="actions" label="Actions" busy={pending?.control === "actions"} shown="Actions" off={off} reason={reason}>
            <DropdownMenuItem onSelect={() => track("actions", "Actions", hold.run({ id, etag }, "Started."))}>Start (hold)</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => track("actions", "Actions", unhold.run({ id, etag }, "Released."))}>Release</DropdownMenuItem>
            {moves.length > 0 ? (
              <DropdownMenuItem
                aria-expanded={group === "move"}
                className="justify-between"
                onSelect={(e) => {
                  e.preventDefault();
                  setGroup(group === "move" ? "" : "move");
                }}
              >
                Move to
                <ChevronDown aria-hidden="true" className="size-4" />
              </DropdownMenuItem>
            ) : null}
            {group === "move" ? (
              <>
                {targets.status === "ready" && targets.data.truncated ? (
                  <p className="px-3 py-1 text-xs text-amber-700 dark:text-amber-400">
                    Move targets are cut at {targets.data.items.length} items; some places may be missing.
                  </p>
                ) : null}
                {moves.map((m) => (
                  <DropdownMenuItem
                    key={m.to ?? "none"}
                    title={m.label}
                    className="pl-8"
                    onSelect={() => track("actions", "Actions", update.run({ id, etag, body: { moveTo: m.to ?? null } }, "Moved."))}
                  >
                    <span className="min-w-0 truncate">{m.label}</span>
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
          </Dropdown>
        </div>
      </div>
      <Notice notice={notice} />
    </div>
  );
}

/** A feature's tasks as a graph with its progress (WK-08). A task or issue has none; the Inbox is counted, not drawn. A node opens that task in the reader. */
function TasksSection({ d }: { d: WorkDetail }): ReactNode {
  const [selected, setSelected] = useState<string | null>(null);
  const it = d.item;
  const x = itemFields(it);
  const model =
    hasTaskGraph(it.kind) && d.children.length > 0
      ? buildTaskGraph({
          id: it.id,
          title: it.title,
          stage: it.stage,
          archived: x.archived,
          graduated: x.graduated,
          container: x.container,
          children: d.children.map((c) => ({
            id: c.id,
            title: c.title,
            kind: c.kind,
            stage: c.stage,
            archived: c.archived === true,
            dependsOn: itemFields(c).dependsOn,
          })),
        })
      : null;
  if (!model || model.kind !== "graph") return null;
  return (
    <Section title="Tasks">
      <ProgressBar model={model} />
      <TaskGraph model={model} selectedId={selected} onSelect={(id) => setSelected((cur) => (cur === id ? null : id))} />
      {selected ? <NodeProgress id={selected} model={model} d={d} onClose={() => setSelected(null)} /> : null}
    </Section>
  );
}
