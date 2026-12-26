"use client";
// The Usage tables of the KB page: one table per domain, one row per section (subtree sums as the hub returns them), a row opens to its entries.
// Plain numbers only: no colours, no thresholds. Phone: the date columns fold into a line under the title so the table never scrolls sideways.
import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { loadOf } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { StateBlock } from "../../../shared/ui/page";
import { useKbUsage } from "../hooks";
import { entryHref, neverReadText, usageTree, usageWhen, type KbUsage, type UsageEntry } from "../model";

const TH = "px-2 py-2 text-left font-medium";
const TD = "px-2 py-1 align-middle";
const SM = "hidden sm:table-cell";

export function UsageSection({ domain }: { domain: string }): ReactNode {
  const q = useKbUsage(domain);
  return (
    <section aria-label={`Usage of ${domain}`} className="flex flex-col px-4 pt-4">
      <h2 className="text-sm font-medium">Usage · {domain}</h2>
      <QueryView load={loadOf(q)} loadingText="Loading usage…" onRetry={q.refresh}>
        {(r) => (r.kind === "unavailable" ? <StateBlock kind="empty" text="Usage counts are not available on this hub yet" /> : <UsageTable usage={r.usage} />)}
      </QueryView>
    </section>
  );
}

function UsageTable({ usage }: { usage: KbUsage }): ReactNode {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const { rows, unplaced } = usageTree(usage);
  const toggle = (id: string): void =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const never = usage.entries.length > 0 && usage.entries.every((e) => e.reads === 0);
  const line = (
    id: string,
    title: string,
    depth: number,
    c: { entries: number; reads30d: number; neverReadShare: number; lastPromoted: string | null; lastGraduated: string | null },
    list: UsageEntry[],
  ): ReactNode => {
    const isOpen = open.has(id);
    const Icon = isOpen ? ChevronDown : ChevronRight;
    return (
      <Fragment key={id}>
        <tr data-section={id} className="border-t border-neutral-500/15">
          <td className={TD} style={{ paddingLeft: `${0.5 + depth}rem` }}>
            <button type="button" aria-expanded={isOpen} onClick={() => toggle(id)} className="flex min-h-11 w-full min-w-0 items-center gap-1 text-left">
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 break-words">{title}</span>
            </button>
            <div className="pl-5 text-xs text-muted-foreground sm:hidden">
              Promoted {usageWhen(c.lastPromoted, "never")} · Graduated {usageWhen(c.lastGraduated, "never")}
            </div>
          </td>
          <td className={`${TD} text-right tabular-nums`}>{c.entries}</td>
          <td className={`${TD} text-right tabular-nums`}>{c.reads30d}</td>
          <td className={`${TD} text-right tabular-nums`}>{neverReadText(c.neverReadShare)}</td>
          <td className={`${TD} ${SM}`}>{usageWhen(c.lastPromoted, "never")}</td>
          <td className={`${TD} ${SM}`}>{usageWhen(c.lastGraduated, "never")}</td>
        </tr>
        {isOpen ? (
          <tr>
            <td colSpan={6} className="pb-2 pl-6 pr-2">
              <EntryTable entries={list} />
            </td>
          </tr>
        ) : null}
      </Fragment>
    );
  };
  return (
    <div className="flex flex-col gap-2 pt-2">
      <p className="text-sm text-muted-foreground" title="Calls without a domain aren't counted here">
        Domain map views {usage.map} · domain searches {usage.search}
      </p>
      {never ? (
        <p role="status" className="text-sm text-muted-foreground">
          No reads counted yet
        </p>
      ) : null}
      <table className="w-full table-auto text-sm sm:table-fixed">
        <thead>
          <tr>
            <th className={`${TH} w-auto`}>Section</th>
            <th className={`${TH} w-14 text-right sm:w-20`}>Entries</th>
            <th className={`${TH} w-14 text-right sm:w-24`}>Reads 30 d</th>
            <th className={`${TH} w-16 text-right sm:w-24`}>Never read</th>
            <th className={`${TH} ${SM} w-32`}>Last promotion</th>
            <th className={`${TH} ${SM} w-32`}>Last graduation</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => line(r.section.id, r.section.title, r.depth, r.section, r.entries))}
          {unplaced.length > 0
            ? line(
                "__unplaced",
                "Unplaced",
                0,
                {
                  entries: unplaced.length,
                  reads30d: unplaced.reduce((n, e) => n + e.reads30d, 0),
                  neverReadShare: unplaced.filter((e) => e.reads === 0).length / unplaced.length,
                  lastPromoted: unplaced.reduce<string | null>((m, e) => (e.promoted && (!m || e.promoted > m) ? e.promoted : m), null),
                  lastGraduated: unplaced.reduce<string | null>((m, e) => (e.graduated && (!m || e.graduated > m) ? e.graduated : m), null),
                },
                unplaced,
              )
            : null}
        </tbody>
      </table>
    </div>
  );
}

function EntryTable({ entries }: { entries: UsageEntry[] }): ReactNode {
  if (entries.length === 0) return <p className="py-1 text-xs text-muted-foreground">No entries directly in this section.</p>;
  return (
    <table className="w-full table-auto text-xs sm:table-fixed">
      <thead>
        <tr>
          <th className={TH}>Entry</th>
          <th className={`${TH} w-12 text-right sm:w-16`}>30 d</th>
          <th className={`${TH} w-12 text-right sm:w-16`}>Total</th>
          <th className={`${TH} ${SM} w-14 text-right`}>Hits</th>
          <th className={`${TH} ${SM} w-24`}>Last read</th>
          <th className={`${TH} ${SM} w-24`}>Promoted</th>
          <th className={`${TH} ${SM} w-24`}>Graduated</th>
        </tr>
      </thead>
      <tbody>
        {[...entries]
          .sort((a, b) => b.reads30d - a.reads30d || a.title.localeCompare(b.title))
          .map((e) => (
            <tr key={e.id} data-entry={e.id} className="border-t border-neutral-500/15">
              <td className={TD}>
                <a href={entryHref(e.id)} className="inline-flex min-h-11 items-center break-words underline">
                  {e.title}
                </a>
                <div className="text-muted-foreground sm:hidden">
                  {e.hits} hits · read {usageWhen(e.last)} · promoted {usageWhen(e.promoted, "never")} · graduated {usageWhen(e.graduated, "never")}
                </div>
              </td>
              <td className={`${TD} text-right tabular-nums`}>{e.reads30d}</td>
              <td className={`${TD} text-right tabular-nums`}>{e.reads}</td>
              <td className={`${TD} ${SM} text-right tabular-nums`}>{e.hits}</td>
              <td className={`${TD} ${SM}`}>{usageWhen(e.last)}</td>
              <td className={`${TD} ${SM}`}>{usageWhen(e.promoted, "never")}</td>
              <td className={`${TD} ${SM}`}>{usageWhen(e.graduated, "never")}</td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}
