"use client";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useHasPaneHeader, usePaneHeader } from "../../../shared/panes/pane-header";
import { useNewDayRefresh, usePlanLimits, useRefreshUsage, useUsageClock, useUsageDays, useUsageStats, useUsageWolves } from "../hooks";
import { allWeeks, count, monthDays, monthName, rangeOf, sinceOf, usd, weekDays, type Period } from "../model/usage-model";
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

function Total({ range }: { range: ReturnType<typeof rangeOf> }) {
  const value = useCountUp(range.value);
  return (
    <div className="us-total us-wide">
      <div>
        <p className="us-lab">{range.when}</p>
        <p>
          <span className="us-big">{usd(value)}</span>
          <span className="us-est">est.</span>
        </p>
      </div>
      <p className="us-chips">
        <span className="us-chip">Paid {usd(range.paid)}</span>
        {range.unpriced > 0 ? <span className="us-chip us-warn">{count(range.unpriced)} calls unpriced</span> : null}
      </p>
    </div>
  );
}

export function UsageView({ embedded = false }: { embedded?: boolean } = {}) {
  const [period, setPeriod] = useState<Period>("week");
  const [details, setDetails] = useState(false);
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
        <div className="us-switch us-wide" role="group" aria-label="Period">
          {PERIODS.map((p) => (
            <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <Loaded q={days} what="usage">
          {(d) => <Total range={rangeOf(period, d.groups, now)} />}
        </Loaded>
        <Panel title={period === "week" ? "By day" : period === "month" ? monthName(now) : "By week"} wide>
          <Loaded q={days} what="the chart">
            {(d) =>
              period === "week" ? (
                <WeekChart days={weekDays(d.groups, now)} />
              ) : period === "month" ? (
                <MonthChart month={monthDays(d.groups, now)} />
              ) : d.groups.length > 0 ? (
                <AllChart weeks={allWeeks(d.groups, now)} />
              ) : (
                <Empty />
              )
            }
          </Loaded>
        </Panel>
        <Panel title="Wolves">
          <Loaded q={wolves} what="wolves">
            {(d) => <Wolves groups={d.groups} colors={colors} />}
          </Loaded>
        </Panel>
        <Panel title="Threads">
          <Loaded q={steps} what="threads">
            {(d) => <Threads groups={d.groups} />}
          </Loaded>
        </Panel>
        {period === "all" ? null : (
          <Panel title="Projects" wide>
            <Loaded q={projects} what="projects">
              {(d) => <Projects groups={d.groups} />}
            </Loaded>
          </Panel>
        )}
        <details className="us-panel us-wide us-details" onToggle={(e) => setDetails(e.currentTarget.open)}>
          <summary className="us-lab">Details</summary>
          <Loaded q={models} what="models">
            {(d) => <Models groups={d.groups} />}
          </Loaded>
          {details && wolves.data ? <WolfTokens groups={wolves.data.groups} /> : null}
        </details>
      </div>
    </div>
  );
}
