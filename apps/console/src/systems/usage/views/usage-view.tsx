"use client";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { useNewDayRefresh, usePlanLimits, useRefreshUsage, useUnit, useUsageClock, useUsageDays, useUsageStats, useUsageWolves } from "../hooks";
import {
  allWeeks,
  count,
  MEASURES,
  monthDays,
  monthName,
  rangeOf,
  sinceOf,
  tokenSplit,
  usd,
  weekDays,
  type Measure,
  type Period,
  type Unit,
} from "../model/usage-model";
import { Models, Projects, Threads, Wolves, WolfTokens } from "./breakdowns";
import { AllChart, MonthChart, WeekChart } from "./charts";
import { PlanLimits } from "./limits";
import { useCountUp } from "./motion";
import { Empty, Loaded, Panel } from "./section";

const PERIODS: { id: Period; label: string }[] = [
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "all", label: "All time" },
];

const UNITS: { id: Unit; label: string }[] = [
  { id: "cost", label: "Cost" },
  { id: "tokens", label: "Tokens" },
];

function Switch<T extends string>({ label, options, on, pick }: { label: string; options: { id: T; label: string }[]; on: T; pick: (id: T) => void }) {
  return (
    <div className="us-switch" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={on === o.id} onClick={() => pick(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Split({ parts }: { parts: ReturnType<typeof tokenSplit> }) {
  return (
    <div className="us-split">
      <div className="us-split-bar" aria-hidden="true">
        {parts.map((p) => (p.value > 0 ? <i key={p.id} className={`us-k-${p.id}`} style={{ flexGrow: p.value }} /> : null))}
      </div>
      <ul>
        {parts.map((p) => (
          <li key={p.id}>
            <i className={`us-k-${p.id}`} aria-hidden="true" />
            <span>{p.label}</span>
            <b>{MEASURES.tokens.text(p.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Total({ range, measure, split }: { range: ReturnType<typeof rangeOf>; measure: Measure; split: ReturnType<typeof tokenSplit> }) {
  const value = useCountUp(range.value);
  return (
    <div className="us-total us-wide">
      <div>
        <p className="hud-lab us-lab">{range.when}</p>
        <p>
          <span className="us-big">{measure.text(value)}</span>
          {measure.unit === "cost" ? <span className="us-est">est.</span> : null}
        </p>
      </div>
      {measure.unit === "tokens" ? (
        <Split parts={split} />
      ) : (
        <p className="us-chips">
          <span className="us-chip">Paid {usd(range.paid)}</span>
          {range.unpriced > 0 ? <span className="us-chip us-warn">{count(range.unpriced)} calls unpriced</span> : null}
        </p>
      )}
    </div>
  );
}

export function UsageView({ embedded = false }: { embedded?: boolean } = {}) {
  const [period, setPeriod] = useState<Period>("week");
  const [details, setDetails] = useState(false);
  const [unit, setUnit] = useUnit();
  const measure = MEASURES[unit];
  const limits = usePlanLimits();
  const days = useUsageDays();
  const { now, touch } = useUsageClock(limits.updatedAt, days.updatedAt);
  const since = sinceOf(period, now);
  const wolves = useUsageStats("wolf", period, since);
  const steps = useUsageStats("step", period, since);
  const projects = useUsageStats("project", period, since);
  const models = useUsageStats("model", period, since);
  const colors = useUsageWolves().data?.items ?? [];
  const refresh = useRefreshUsage();
  useNewDayRefresh(now, refresh);
  const onRefresh = () => {
    touch();
    refresh();
  };
  usePaneHeader({ items: [{ id: "refresh", label: "Refresh", icon: RefreshCw, onSelect: onRefresh }] });
  const titled = useHasPaneHeader() || embedded;
  return (
    <div className={`us-root${embedded ? " us-embedded" : ""}`}>
      <div className="us-grid-page">
        {titled ? null : <h1 className="sr-only">Usage</h1>}
        <PlanLimits q={limits} now={now} />
        <div className="us-switches">
          <Switch label="Period" options={PERIODS} on={period} pick={setPeriod} />
          <Switch label="Unit" options={UNITS} on={unit} pick={setUnit} />
        </div>
        <Loaded q={days} what="usage">
          {(d) => <Total range={rangeOf(period, d.groups, now, measure.of)} measure={measure} split={tokenSplit(period, d.groups, now)} />}
        </Loaded>
        <Panel title={period === "week" ? "By day" : period === "month" ? monthName(now) : "By week"} wide>
          <Loaded q={days} what="the chart">
            {(d) =>
              period === "week" ? (
                <WeekChart days={weekDays(d.groups, now, measure.of)} measure={measure} />
              ) : period === "month" ? (
                <MonthChart month={monthDays(d.groups, now, measure.of)} measure={measure} />
              ) : d.groups.length > 0 ? (
                <AllChart weeks={allWeeks(d.groups, now, measure.of)} measure={measure} />
              ) : (
                <Empty />
              )
            }
          </Loaded>
        </Panel>
        <Panel title="Wolves">
          <Loaded q={wolves} what="wolves">
            {(d) => <Wolves groups={d.groups} colors={colors} measure={measure} />}
          </Loaded>
        </Panel>
        <Panel title="Threads">
          <Loaded q={steps} what="threads">
            {(d) => <Threads groups={d.groups} measure={measure} />}
          </Loaded>
        </Panel>
        {period === "all" ? null : (
          <Panel title="Projects" wide>
            <Loaded q={projects} what="projects">
              {(d) => <Projects groups={d.groups} measure={measure} />}
            </Loaded>
          </Panel>
        )}
        <details className="hud-corners us-panel us-wide us-details" onToggle={(e) => setDetails(e.currentTarget.open)}>
          <summary className="hud-lab us-lab">Details</summary>
          <Loaded q={models} what="models">
            {(d) => <Models groups={d.groups} measure={measure} />}
          </Loaded>
          {details && wolves.data ? <WolfTokens groups={wolves.data.groups} /> : null}
        </details>
      </div>
    </div>
  );
}
