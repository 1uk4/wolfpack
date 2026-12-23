"use client";
import { friendlyLoadError } from "../../../shared/friendly-error";
import { USAGE_GROUP_BYS, USAGE_STEPS } from "@wolfpack/protocol";
import { Loader2, RefreshCw, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { FilterSheet } from "../../../shared/ui/filter-sheet";
import type { UsageBy, UsageFilters } from "../api";
import { useUsageOptions, useUsageStats } from "../hooks";
import { costText } from "@/src/shared/cost";
import { activeChips, formatCount, summarize, type UsagePickOptions } from "../model/usage-model";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { DayChart } from "./day-chart";

type PickKey = "wolf" | "machine" | "workspace";
/** The filter fields plus the grouping, edited together in the filter sheet. */
type UsageForm = UsageFilters & { by: UsageBy };
const DEBOUNCE_MS = 400;
const field = "min-h-11 md:min-h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";
const label = "flex flex-col gap-1 text-xs text-muted-foreground";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const NO_OPTIONS: UsagePickOptions = { wolf: [], machine: [], workspace: [] };

export function UsageView({ embedded = false }: { embedded?: boolean } = {}) {
  const [by, setBy] = useState<UsageBy>("wolf");
  const [draft, setDraft] = useState<UsageFilters>({});
  const [filters, setFilters] = useState<UsageFilters>({});
  const statsQ = useUsageStats(by, filters);
  const daysQ = useUsageStats("day", filters);
  const options = useUsageOptions().data ?? NO_OPTIONS;
  const stats = statsQ.data ?? null;
  const days = daysQ.data ?? null;
  const error = statsQ.error?.message ?? daysQ.error?.message ?? null;
  const loading = statsQ.isFetching || daysQ.isFetching;
  const { refresh: refreshStats } = statsQ;
  const { refresh: refreshDays } = daysQ;
  const load = useCallback(async () => {
    await Promise.all([refreshStats(), refreshDays()]);
  }, [refreshStats, refreshDays]);

  // Typing waits for a pause before it reaches the hub.
  useEffect(() => {
    const t = setTimeout(() => setFilters(draft), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [draft]);

  const set = (k: keyof UsageFilters, v: string) => setDraft((f) => ({ ...f, [k]: v }));
  // Selects and chip removal apply at once; typed fields wait for the debounce.
  const setNow = (k: keyof UsageFilters, v: string) => {
    set(k, v);
    setFilters((f) => ({ ...f, [k]: v }));
  };
  const hasHeader = useHasPaneHeader() && !embedded;
  const refresh = (
    <button
      type="button"
      aria-label="Refresh"
      disabled={loading}
      onClick={() => void load()}
      className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
    </button>
  );
  usePaneHeader({ items: [{ id: "refresh", label: "Refresh", icon: RefreshCw, disabled: loading, onSelect: () => void load() }] });
  const view = stats ? summarize(stats) : null;
  const chips = activeChips(filters);
  const picker = (form: UsageForm, patch: (part: Partial<UsageForm>) => void, k: PickKey, example: string) => {
    const opts = options[k];
    const cur = form[k] ?? "";
    return (
      <label key={k} className={label}>
        {cap(k)}
        {opts.length > 0 ? (
          <select className={field} value={cur} onChange={(e) => patch({ [k]: e.target.value })}>
            <option value="">Any</option>
            {cur && !opts.includes(cur) && <option value={cur}>{cur}</option>}
            {opts.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        ) : (
          <input className={field} type="text" placeholder={`e.g. ${example}`} value={cur} onChange={(e) => patch({ [k]: e.target.value })} />
        )}
      </label>
    );
  };
  return (
    <section className={embedded ? "flex flex-col" : "flex flex-col gap-4 p-4"}>
      {hasHeader ? null : (
        <header className="flex items-center justify-between gap-2">
          {embedded ? <span /> : <h1 className="text-lg font-medium">Usage</h1>}
          {refresh}
        </header>
      )}
      {chips.length > 0 && (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label="Active filters">
          {chips.map((c) => (
            <li key={c.key}>
              <button
                type="button"
                aria-label={`Remove filter ${c.text}`}
                onClick={() => setNow(c.key, "")}
                className="flex min-h-11 items-center gap-2 rounded-full border border-border px-3 text-sm hover:bg-accent"
              >
                {c.text}
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* Phone: a Filters button and a bottom sheet with Apply, closed by default so the data comes first. md and up: the same fields inline. */}
      <div className="mb-6 md:rounded-xl md:border md:border-border md:bg-card md:p-3.5">
        <FilterSheet<UsageForm>
          value={{ ...draft, by }}
          empty={{ by }}
          countActive={(v) => activeChips(v).length}
          onApply={({ by: nextBy, ...f }) => {
            setBy(nextBy);
            setDraft(f);
          }}
          className="md:grid md:grid-cols-4 md:gap-2"
        >
          {(form, patch) => (
            <>
              {(["since", "until"] as const).map((k) => (
                <label key={k} className={label}>
                  {cap(k)}
                  <input className={field} type="date" value={form[k] ?? ""} onChange={(e) => patch({ [k]: e.target.value })} />
                </label>
              ))}
              {picker(form, patch, "wolf", "scout")}
              {picker(form, patch, "machine", "mac")}
              {picker(form, patch, "workspace", "wolfpack")}
              <label className={label}>
                Item
                <input
                  className={field}
                  type="text"
                  placeholder="e.g. work-wolfpack-abc1234"
                  value={form.item ?? ""}
                  onChange={(e) => patch({ item: e.target.value })}
                />
              </label>
              <label className={label}>
                Step
                <select className={field} value={form.step ?? ""} onChange={(e) => patch({ step: e.target.value })}>
                  <option value="">Any</option>
                  {USAGE_STEPS.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Group by
                <select className={field} value={form.by} onChange={(e) => patch({ by: e.target.value as UsageBy })}>
                  {USAGE_GROUP_BYS.map((b) => (
                    <option key={b} value={b}>
                      By {b}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </FilterSheet>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {friendlyLoadError(error, "usage")}
        </p>
      )}
      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {days && (
        <div className="mb-6">
          <SettingsGroup>
            <div className="p-3.5">
              <DayChart stats={days} />
            </div>
          </SettingsGroup>
        </div>
      )}
      {view && view.lines.length === 0 && !loading && <p className="text-sm text-muted-foreground">No usage for these filters.</p>}
      {view && view.lines.length > 0 && (
        <SettingsGroup>
          <div className="overflow-x-auto px-3.5">
            <table className="w-full rounded-md text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">{cap(by)}</th>
                  <th className="py-2 pr-3 text-right font-normal">Calls</th>
                  <th className="py-2 pr-3 text-right font-normal">Tokens</th>
                  <th className="py-2 pr-3 text-right font-normal">Cost</th>
                  <th className="py-2 text-right font-normal" title="Calls with no known price. They are not in the cost totals.">
                    Unpriced
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.lines.map((l) => (
                  <tr key={l.key} className="border-t border-border">
                    <td className="py-2 pr-3">{l.key}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{l.calls}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{formatCount(l.tokens)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {costText(stats?.groups.find((g) => g.key === l.key) ?? { apiUsd: 0, notionalUsd: 0, calls: l.calls }, { label: false })}
                    </td>
                    <td className="py-2 text-right tabular-nums">{l.unpriced}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-foreground/30 font-medium">
                  <td className="py-2 pr-3">Total</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{view.total.calls}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{formatCount(view.total.tokens)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {costText(stats ? { ...stats.total } : { apiUsd: 0, notionalUsd: 0, calls: 0 }, { label: false })}
                  </td>
                  <td className="py-2 text-right tabular-nums">{view.total.unpriced}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </SettingsGroup>
      )}
    </section>
  );
}
