"use client";
// The Loops page: header (live status, domain tabs, filters), then the loops table with expandable run history.
// Room is left above the table for a Now strip and a Today timeline, and beside it for a detail panel.
import { Plus } from "lucide-react";
import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { Switch } from "../../../shared/ui/controls";
import { cn } from "../../../shared/ui/cn";
import { Hint } from "../../../shared/ui/hint";
import { Tabs } from "../../../shared/ui/tabs";
import { NoLoops, NoMatches } from "./loops-empty";
import { NowStrip } from "./now-strip";
import { TodayTimeline } from "./today-timeline";
import { RunDot, useNow } from "./live";
import { Countdown, History } from "./run-history";
import { NewLoopWizard } from "./new-loop-wizard";
import { LoopPanel } from "./loop-panel";
import { Sheet } from "../../../shared/ui/sheet";
import { useIsWide } from "../../../shared/ui/use-media";
import { useWritesEnabled } from "../../../shared/app/app";
import { useWorkspaceIds } from "../../../shared/workspace-ids";
import { isLoopsNotServed, useLoops, useSetEnabled } from "../hooks";
import { cronWords, filterLoops, loopDomains, runsText, statusLine, type LoopItem } from "../model";

const field = "min-h-11 @2xl:min-h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";

/** The Next column: a paused loop says so; an enabled one with nothing scheduled says that. */
function nextText(loop: LoopItem, short: boolean): ReactNode {
  if (!loop.loop.enabled) return "Paused";
  if (!loop.scheduledFor) return short ? "Not scheduled" : "Nothing scheduled";
  return <Countdown at={loop.scheduledFor} />;
}

function StatusPill({ loops }: { loops: readonly LoopItem[] }): ReactNode {
  const text = statusLine(loops, useNow());
  return (
    <span
      role="status"
      title={text}
      className="shrink-0 whitespace-nowrap rounded-full border border-border px-3 py-0.5 text-xs text-muted-foreground tabular-nums"
    >
      {text}
    </span>
  );
}

const LoopRow = memo(function LoopRow({
  loop,
  onToggle,
  tz,
  selected,
  onSelect,
  register,
  wide,
}: {
  loop: LoopItem;
  onToggle: (id: string, enabled: boolean) => void;
  tz: string;
  selected: boolean;
  onSelect: (id: string) => void;
  register: (id: string, el: HTMLButtonElement | null) => void;
  /** Phone and narrow: rows stay collapsed, the bottom sheet shows the runs. */
  wide: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const writes = useWritesEnabled();
  const enabled = loop.loop.enabled;
  const last = loop.loop.lastRun; // the last finished run; the current one shows in the history
  const historyId = `loop-history-${loop.id}`;
  return (
    <li
      className={cn("border-b border-border/60", selected && "bg-accent/40 shadow-[inset_2px_0_0_var(--primary)]")}
      data-testid="loop-row"
      aria-current={selected || undefined}
    >
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 px-4 py-2 @2xl:grid-cols-[3rem_minmax(10rem,2fr)_8rem_minmax(0,3fr)] @3xl:grid-cols-[3rem_minmax(10rem,2fr)_9rem_8rem_minmax(0,3fr)] @5xl:grid-cols-[3rem_minmax(12rem,2fr)_5rem_9rem_8rem_minmax(0,3fr)_9rem]">
        <Switch checked={enabled} disabled={!writes} onCheckedChange={(v) => onToggle(loop.id, v)} aria-label={`${loop.title} enabled`} />
        <button
          type="button"
          ref={(el) => register(loop.id, el)}
          aria-expanded={wide ? open : undefined}
          aria-controls={wide ? historyId : undefined}
          onClick={() => {
            onSelect(loop.id);
            if (wide) setOpen((o) => !o);
          }}
          className={cn("min-h-11 min-w-0 truncate text-left text-sm font-medium transition-opacity duration-(--motion-base)", !enabled && "opacity-50")}
        >
          {loop.title}
          {enabled ? "" : <span className="font-normal text-muted-foreground"> · paused</span>}
        </button>
        <span className="col-start-3 text-xs text-muted-foreground tabular-nums @2xl:hidden">{nextText(loop, true)}</span>
        <div
          className={cn(
            "col-span-3 grid grid-cols-subgrid gap-y-0.5 text-xs transition-opacity duration-(--motion-base) @2xl:contents",
            !enabled && "opacity-50",
          )}
        >
          <span className="col-span-3 text-muted-foreground @2xl:hidden @5xl:col-span-1 @5xl:block">
            {loop.assignee ?? "Unassigned"}
            <span className="@2xl:hidden"> · {cronWords(loop.loop.repeat)}</span>
          </span>
          <span className="hidden @3xl:block">{cronWords(loop.loop.repeat)}</span>
          <span className="hidden tabular-nums @2xl:block">{nextText(loop, false)}</span>
          <span className="col-span-3 flex min-w-0 items-center gap-1.5 @2xl:col-span-1">
            {last ? (
              <>
                <RunDot status={last.status} />
                <span className="truncate">{last.summary ?? last.status}</span>
              </>
            ) : (
              "—"
            )}
          </span>
          <span className="col-span-3 text-muted-foreground @2xl:hidden @5xl:col-span-1 @5xl:block">{runsText(loop.runs7d)}</span>
        </div>
      </div>
      {open && wide ? (
        <div id={historyId} className="bg-muted/20">
          <History id={loop.id} current={loop.current} tz={tz} />
        </div>
      ) : null}
    </li>
  );
});

export function LoopsView(): ReactNode {
  const loops = useLoops();
  const workspaceIds = useWorkspaceIds().data;
  const [domain, setDomain] = useState("all");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [search, setSearch] = useState("");
  // Pause/resume writes the loop block; the list query then carries it to the pill, rows, panel and timeline.
  const setEnabled = useSetEnabled();
  const run = setEnabled.run;
  const onToggle = useCallback((id: string, enabled: boolean) => void run({ id, enabled }), [run]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [wizard, setWizard] = useState(false);
  const writes = useWritesEnabled();
  const wide = useIsWide();
  const loaded = loops.data;
  const all = loaded?.items;
  const notServed = isLoopsNotServed(loops.error);
  const empty = !!loaded && loaded.items.length === 0;
  const clearFilters = () => {
    setDomain("all");
    setEnabledOnly(false);
    setSearch("");
  };
  const rowsRef = useRef(new Map<string, HTMLButtonElement>());
  const rows = useMemo(
    () =>
      all
        ? filterLoops(all, {
            domain: domain === "all" ? null : domain,
            enabledOnly,
            search,
          })
        : [],
    [all, domain, enabledOnly, search],
  );
  const register = useCallback((id: string, el: HTMLButtonElement | null) => {
    if (el) rowsRef.current.set(id, el);
    else rowsRef.current.delete(id);
  }, []);
  // The owner's workspaces, plus any loop domain not among them, so a loop never loses its tab.
  const domains = useMemo(() => [...new Set([...(workspaceIds ?? []), ...(all ? loopDomains(all) : [])])].sort(), [workspaceIds, all]);
  const tabs = useMemo(() => [{ id: "all", label: "All" }, ...domains.map((d) => ({ id: d, label: d }))], [domains]);

  const selected = all?.find((l) => l.id === selectedId) ?? null;
  // Closing returns focus to the row's button, the opener.
  const close = () => {
    const id = selectedId;
    setSelectedId(null);
    if (id) requestAnimationFrame(() => rowsRef.current.get(id)?.focus());
  };
  return (
    <div
      data-bar-room=""
      className="flex min-w-0"
      style={{
        paddingBottom: "calc(max(var(--chat-bar-reserve, 0px), var(--chat-bar-h, 0px), var(--tab-bar-h, 0px) + var(--bar-icon-room, 0px)) + 1rem)",
      }}
    >
      <div className="@container flex min-w-0 flex-1 flex-col">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          {all ? <StatusPill loops={all} /> : null}
          <div className="max-w-full min-w-0 overflow-x-auto">
            <Tabs label="Domain" items={tabs} value={domain} onChange={setDomain} />
          </div>
          <label htmlFor="loops-enabled-only" className="flex shrink-0 items-center gap-1 text-sm">
            <Switch id="loops-enabled-only" checked={enabledOnly} onCheckedChange={setEnabledOnly} />
            Enabled only
          </label>
          <input
            type="search"
            aria-label="Search loops"
            placeholder="Search loops…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={cn(field, "w-full @2xl:w-auto @2xl:min-w-40 @2xl:max-w-56 @2xl:flex-1")}
          />
          <span className="hidden flex-1 @5xl:block" />
          {empty ? null : notServed ? (
            <Hint label="This hub doesn't serve loops yet">
              <span className="shrink-0">
                <Button disabled>
                  <Plus className="size-4" aria-hidden /> New loop
                </Button>
              </span>
            </Hint>
          ) : (
            <Button className="shrink-0" disabled={!writes} onClick={() => setWizard(true)}>
              <Plus className="size-4" aria-hidden /> New loop
            </Button>
          )}
        </div>
        {loaded && !empty ? (
          <>
            <NowStrip loops={rows} tz={loaded.timezone} />
            <TodayTimeline loops={rows} tz={loaded.timezone} />
          </>
        ) : null}
        {loops.error ? (
          notServed ? (
            <StateBlock kind="empty" text="This hub doesn't serve loops yet. Update hubd to use Loops." />
          ) : (
            <StateBlock kind="error" text="Could not load loops" onRetry={() => void loops.refresh()} />
          )
        ) : !loaded ? (
          <StateBlock kind="loading" text="Loading loops" />
        ) : rows.length === 0 ? (
          empty ? (
            <NoLoops disabled={!writes} onNew={() => setWizard(true)} />
          ) : (
            <NoMatches onClear={clearFilters} />
          )
        ) : (
          <section aria-label="All loops" className="pt-3.5">
            <h2 className="mb-2 px-4 text-xs font-medium text-muted-foreground uppercase">All loops · {rows.length}</h2>
            <div className="hidden gap-x-3 border-b border-border px-4 py-1.5 text-xs text-muted-foreground uppercase @2xl:grid @2xl:grid-cols-[3rem_minmax(10rem,2fr)_8rem_minmax(0,3fr)] @3xl:grid-cols-[3rem_minmax(10rem,2fr)_9rem_8rem_minmax(0,3fr)] @5xl:grid-cols-[3rem_minmax(12rem,2fr)_5rem_9rem_8rem_minmax(0,3fr)_9rem]">
              <span>On</span>
              <span>Loop</span>
              <span className="hidden @5xl:block">Wolf</span>
              <span className="hidden @3xl:block">Schedule</span>
              <span>Next run</span>
              <span>Last run</span>
              <span className="hidden @5xl:block">Runs</span>
            </div>
            <ul aria-label="Loops">
              {rows.map((l) => (
                <LoopRow
                  key={l.id}
                  loop={l}
                  onToggle={onToggle}
                  tz={loaded.timezone}
                  wide={wide}
                  selected={l.id === selectedId}
                  onSelect={setSelectedId}
                  register={register}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
      {selected && loaded && wide ? (
        <LoopPanel
          key={selected.id}
          loop={selected}
          onClose={close}
          onToggle={onToggle}
          tz={loaded.timezone}
          className="w-[380px] shrink-0 border-l border-border"
        />
      ) : null}
      {selected && loaded && !wide ? (
        <Sheet open onClose={close} title={selected.title} layout="bottom">
          <div className="overflow-y-auto">
            <LoopPanel key={selected.id} loop={selected} inSheet onClose={close} onToggle={onToggle} tz={loaded.timezone} />
          </div>
        </Sheet>
      ) : null}
      <NewLoopWizard
        open={wizard}
        domains={domains}
        onClose={() => setWizard(false)}
        onCreated={(id) => {
          setWizard(false);
          setDomain("all");
          setSearch("");
          setSelectedId(id);
        }}
      />
    </div>
  );
}
