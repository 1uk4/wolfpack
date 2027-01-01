"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { graphSegments, LoadGraph } from "../../../shared/pack/load-graph";
import { hubNow, newerPoint } from "../../../shared/pack/load-history";
import type { SidebarMachine } from "../../../shared/pack/machine-groups";
import { LoadRing } from "../../../shared/pack/load-ring";
import { wolfLink } from "../../../shared/thread/thread-state";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { useMachineHistory, usePackFeed, usePackLoadRead, usePackPoll, usePackWatch } from "../hooks";
import { compactMb, type LoadMachine } from "../model/pack-load";
import { machineFailed, usePackUpdate } from "./pack-update";

function sidebarMachines(machines: LoadMachine[]): SidebarMachine[] {
  const now = Date.now();
  return machines.map((m) => ({
    id: m.id,
    name: m.name,
    online: m.online,
    updating: wolfLink({ online: m.online, update: m.updateState }, now) === "updating",
    wolves: m.wolves.map((w) => w.name),
  }));
}

function Watch(): null {
  usePackWatch();
  return null;
}

export function MachinesSource({ watch, onChange }: SlotProps["sidebar.machines"]): ReactNode {
  const q = usePackLoadRead();
  usePackPoll(q);
  usePackFeed(q.data);
  const list = q.data ? JSON.stringify(sidebarMachines(q.data)) : "null";
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    report.current(JSON.parse(list) as SidebarMachine[] | null);
  }, [list]);
  return watch ? <Watch /> : null;
}

function OnlineMeters({ m }: { m: LoadMachine }): ReactNode {
  const [metric, setMetric] = useState<"cpu" | "mem">("cpu");
  const points = useMachineHistory(m.id);
  if (m.loadPct === undefined) return null;
  const fresh = m.at === undefined ? undefined : newerPoint(points, m.at);
  // The reading the memory graph ends on, unless the poll is newer than it: than the stream, or than the last reading that had memory.
  const last = fresh
    ? graphSegments(points ?? [], "mem", hubNow())
        .at(-1)
        ?.at(-1)
    : undefined;
  const mem = last && (fresh?.memPct !== undefined || m.memPct === undefined || last.at >= (m.at ?? 0)) ? last.y : undefined;
  const ring = (key: "cpu" | "mem", name: string, value: number) => (
    <LoadRing
      label={`${m.name} ${name} ${Math.round(value)}%`}
      title={`${name}: ${Math.round(value)}%. Show the ${name} graph.`}
      pct={value}
      pressed={metric === key}
      onPress={() => setMetric(key)}
    />
  );
  return (
    <>
      <span className="flex shrink-0 items-center gap-1.5">
        {ring("cpu", "CPU", fresh?.cpuPct ?? m.cpuPct ?? 0)}
        {ring("mem", "Memory", mem ?? m.memPct ?? 0)}
        {m.diskHeat !== "ok" ? (
          <LoadRing label={`${m.name} Disk ${Math.round(m.diskPct ?? 0)}%`} title={`Disk: ${Math.round(m.diskPct ?? 0)}% full`} pct={m.diskPct} />
        ) : null}
      </span>
      <LoadGraph points={points} metric={metric} name={m.name} />
    </>
  );
}

export function MachineMeters({ id }: SlotProps["sidebar.machine"]): ReactNode {
  const m = usePackLoadRead().data?.find((x) => x.id === id);
  const u = usePackUpdate();
  if (!m) return null;
  return (
    <>
      {machineFailed(u, m).length > 0 ? <span className="shrink-0 text-xs text-destructive">update failed</span> : null}
      {m.online ? <OnlineMeters m={m} /> : null}
    </>
  );
}

export function WolfSlot({ wolf, show }: SlotProps["sidebar.wolf"]): ReactNode {
  const m = usePackLoadRead().data?.find((x) => x.wolves.some((w) => w.name === wolf));
  const w = m?.wolves.find((x) => x.name === wolf);
  if (!m?.online || !w?.online) return null;
  if (show === "ring") {
    const label = m.cpuPct === undefined ? "online, CPU unknown" : `online, ${m.name} CPU ${Math.round(m.cpuPct)}%`;
    return <LoadRing small label={label} title={label} pct={m.cpuPct} />;
  }
  const figures = [w.rssMb !== undefined ? compactMb(w.rssMb) : "", w.tokens !== undefined ? formatTokens(w.tokens) : ""].filter(Boolean);
  if (figures.length === 0) return null;
  const usd = w.usd !== undefined ? ` ($${w.usd.toFixed(2)})` : "";
  const exact = [
    w.rssMb !== undefined ? `${compactMb(w.rssMb)} memory${w.memShare !== undefined ? `, ${Math.round(w.memShare)}% of ${m.name}` : ""}` : "",
    w.tokens !== undefined ? `${w.tokens.toLocaleString("en-US")} tokens in the last 24 h${usd}` : "",
  ].filter(Boolean);
  return (
    <span title={`${wolf}: ${exact.join(" · ")}`} className="whitespace-nowrap tabular-nums">
      {figures.join(" · ")}
    </span>
  );
}
