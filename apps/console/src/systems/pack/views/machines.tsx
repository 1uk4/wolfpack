"use client";
// Pack machine cards and the health section (PK-02, PK-03). Services come from the pack health, the machine list and the hub's updates view.
// No v1 client op exists yet for logs.fetch, rollback or the per-machine inventory: those controls are shown disabled and name the missing op.
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, type useNoticed } from "../../../shared/query/hooks";
import { useNoticed as useNoticedHook } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import type { UpdatesView } from "../../../shared/sdk";
import { Button, Chip, ConfirmButton, List, Row } from "../../../shared/ui/page";
import { useHealth, useRestartMachine, useRestartWolf } from "../hooks";
import { useHealthRefresh, useSetChannel } from "../hooks-machines";
import { healthTone, linkTone, type HealthView, type MachineRow, type WolfRowView } from "../model";
import { Notice } from "./sections";

type UpdateRow = UpdatesView["components"][number];
type UpdateRunner = ReturnType<typeof useNoticed<{ machine: string; component: string }, unknown>>;

const Missing = ({ op }: { op: string }): ReactNode => <span className="text-xs text-muted-foreground">Not available yet: needs the {op} op.</span>;

export function HealthSection({ pollMs }: { pollMs?: number } = {}): ReactNode {
	const q = useHealth();
	useHealthRefresh(q, pollMs);
	return (
		<QueryView load={loadOf(q)} loadingText="Loading health…" onRetry={q.refresh}>
			{(health) => (
				<List label="Health">
					<Row title="Pack" status={<Chip tone={healthTone(health.status)}>{health.status}</Chip>} />
					<Row title="Hub" detail={health.hub.version ? `v${health.hub.version}` : undefined} status={<Chip tone={healthTone(health.hub.status)}>{health.hub.status}</Chip>} />
					{health.machines.map((m) => (
						<Row key={`m-${m.id}`} title={m.id} detail={m.reason ? `machine · ${m.reason}` : "machine"} status={<Chip tone={healthTone(m.status)}>{m.status}</Chip>} />
					))}
					{health.wolves.map((w) => (
						<Row key={`w-${w.name}`} title={w.name} detail={w.reason ? `wolf · ${w.reason.replace("_", " ")}` : "wolf"} status={<Chip tone={healthTone(w.status)}>{w.status}</Chip>} />
					))}
				</List>
			)}
		</QueryView>
	);
}

/** One card per machine: its services, a restart for each down one, the update area and the update details. */
export function MachineCard({ machine, health, wolves, updates, writes, update }: { machine: MachineRow; health: HealthView | undefined; wolves: WolfRowView[]; updates: UpdateRow[]; writes: boolean; update: UpdateRunner }): ReactNode {
	const restartMachine = useNoticedHook(useRestartMachine());
	const restartWolf = useNoticedHook(useRestartWolf());
	const channel = useNoticedHook(useSetChannel());
	const [checked, setChecked] = useState<string | null>(null);
	const online = machine.link === "online";
	const commands = new Set(updates.flatMap((u) => u.commands));
	const bg = health?.machines.find((m) => m.id === machine.id);
	const bgDown = bg !== undefined && bg.status !== "ok" && bg.status !== "degraded";
	const behind = updates.filter((u) => u.available !== null);
	return (
		<div id={`machine-${machine.id}`} data-testid={`machine-card-${machine.id}`} className="border-b border-border px-4 py-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-medium">{machine.id}</span>
				<Chip tone={linkTone(machine.link)}>{online ? "Online" : "Offline"}</Chip>
				<span className="text-xs text-muted-foreground">{[machine.roles.join(", "), machine.workerd ? `v${machine.workerd}` : "version unknown"].filter(Boolean).join(" · ")}</span>
			</div>
			{!online ? <p className="pt-1 text-sm text-muted-foreground">Nothing can be sent to it until it is back online.</p> : null}
			<ul className="flex flex-col gap-1 pt-2 text-sm" aria-label={`Services on ${machine.id}`}>
				<li className="flex flex-wrap items-center gap-2">
					<span>Background service</span>
					<Chip tone={bg ? healthTone(bg.status) : "idle"}>{bg ? (bg.status === "ok" ? "running" : bg.status) : "no report"}</Chip>
					{bgDown ? <ConfirmButton label="Restart workerd" disabled={!writes || !online || restartMachine.busy} onConfirm={() => restartMachine.run({ machine: machine.id }, `Restart sent to ${machine.id}.`)} /> : null}
				</li>
				<li>Wolf runtime ({wolves.length})</li>
				{wolves.map((w) => (
					<li key={w.name} className="flex flex-wrap items-center gap-2 pl-4">
						<span>{w.name}</span>
						<Chip tone={w.state === "online" ? "ok" : "bad"}>{w.state === "online" ? "running" : "down"}</Chip>
						{w.state !== "online" && !w.retired ? (
							<>
								{commands.has("wolves.restart") && online ? <ConfirmButton label={`Restart ${w.name}`} disabled={!writes || restartWolf.busy} onConfirm={() => restartWolf.run({ name: w.name }, `Restart sent to ${w.name}.`)} /> : <span className="text-xs text-muted-foreground">This machine can't restart it from here</span>}
								<Button disabled title="logs.fetch has no v1 client op yet" label="Refresh log">Refresh log</Button>
								<Missing op="logs.fetch" />
							</>
						) : null}
					</li>
				))}
			</ul>
			<Notice notice={restartMachine.notice ?? restartWolf.notice} />
			{online ? (
				<div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
					<label className="flex min-h-11 items-center gap-2">
						Update channel
						<select aria-label={`Update channel for ${machine.id}`} className="min-h-11 rounded-md border border-border bg-transparent px-2" value={machine.channel === "main" ? "main" : "stable"} disabled={!writes || channel.busy} onChange={(e) => void channel.run({ machine: machine.id, channel: e.target.value === "main" ? "main" : "stable" }, `Channel of ${machine.id} saved.`)}>
							<option value="stable">stable</option>
							<option value="main">main (testing)</option>
						</select>
					</label>
					<Button onClick={() => setChecked(behind.length ? `${behind.length} update${behind.length > 1 ? "s" : ""} available` : "Already up to date")}>Check now</Button>
					{checked ? <span role="status" className="text-xs text-muted-foreground">{checked}</span> : null}
				</div>
			) : null}
			<Notice notice={channel.notice} />
			{behind.length > 0 ? (
				<div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
					<span>Update available</span>
					{behind.map((u) => (
						<ConfirmButton key={u.name} label={`Update ${u.name} v${u.current ?? "unknown"} → v${u.available}`} disabled={!writes || !online || update.busy || !u.commands.includes("update.run")} onConfirm={() => update.run({ machine: machine.id, component: u.name }, `Update of ${u.name} started on ${machine.id}.`)} />
					))}
				</div>
			) : null}
			<details className="pt-2 text-sm">
				<summary className="flex min-h-11 cursor-pointer items-center">Update details</summary>
				<dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
					<dt>Channel</dt><dd>{machine.channel}</dd>
					<dt>Version</dt><dd>{updates[0] ? `${updates[0].current ?? "unknown"} → ${updates[0].available ?? "up to date"}` : "unknown"}</dd>
					<dt>Feed</dt><dd>Pack manifest ({machine.channel})</dd>
				</dl>
				<div className="flex flex-wrap items-center gap-2 pt-1">
					<Button disabled title="logs.fetch has no v1 client op yet" label="Logs">Logs</Button>
					<Button disabled title="rollback has no v1 client op yet" label="Roll back">Roll back</Button>
					<Missing op="rollback and logs.fetch" />
				</div>
				<p className="pt-1 text-xs text-muted-foreground">Per-machine inventory (uptime, response time, lag) needs a v1 inventory op.</p>
			</details>
			<p className="pt-1 text-xs text-muted-foreground">wolfd always waits for you.</p>
		</div>
	);
}

/** The machines section's cards: a card per machine with its wolves and the hub's update rows. */
export function MachineCards({ machines, health, updates, focus, update }: { machines: MachineRow[]; health: HealthView | undefined; updates: UpdateRow[]; focus: string | null; update: UpdateRunner }): ReactNode {
	const writes = useWritesEnabled();
	const wolves: WolfRowView[] = (health?.wolves ?? []).map((w) => ({ name: w.name, machine: w.machine, state: w.status === "ok" ? "online" : "offline", retired: false }));
	return (
		<div role="list" aria-label="Machines">
			{machines.map((m) => (
				<div key={m.id} role="listitem" className={focus === m.id ? "rounded-md ring-2 ring-primary" : undefined}>
					<MachineCard machine={m} health={health} wolves={wolves.filter((w) => w.machine === m.id)} updates={updates.filter((u) => u.machine === m.id)} writes={writes} update={update} />
				</div>
			))}
		</div>
	);
}
