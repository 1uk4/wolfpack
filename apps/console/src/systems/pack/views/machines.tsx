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
import { UPDATE_POLL_MS, UPDATE_POLL_RUNNING_MS, useHealthRefresh, useRetryUpdate, useSetChannel, useUpdatesView } from "../hooks";
import { healthTone, linkTone, type HealthView, type MachineRow, type WolfRowView } from "../model";
import { AppUpdateBlock } from "./machine-app";
import { Notice } from "./notice";
import { RUN_LABEL, useSentState } from "./update-all";
import { runState } from "../model/update-all";
import { ChevronRight } from "lucide-react";
import { useFramePresence, useFrameThreads } from "../../../shared/shell/frame-data";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { wolfColorOf, wolfColorStyle } from "../../../shared/wolf-color";
import { serviceRows } from "../model/machine-services";


type UpdateRow = UpdatesView["components"][number];
type UpdateRunner = ReturnType<typeof useNoticed<{ machine: string; component?: string }, unknown>>;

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

/** A wolf's mark in its colour, from the same inputs as the Settings wolf rows: the roster colour plus that wolf's own threads. */
function WolfService({ name }: { name: string }): ReactNode {
	const presence = useFramePresence().load;
	const threads = useFrameThreads().load;
	const color = presence.status === "ready" ? presence.data.find((p) => p.name === name)?.color : undefined;
	const key = wolfColorOf({ name, color }, threads.status === "ready" ? threads.data.filter((t) => t.wolf === name) : undefined);
	return <span className="inline-flex items-center gap-1"><span style={{ ...wolfColorStyle(key), color: "var(--wolf-accent)" }} className="inline-flex"><WolfpackMark className="size-3.5" /></span>{name}</span>;
}

/** One card per machine: its services, a restart for each down one, the update area and the update details. */
export function MachineCard({ thisMachine = null, machine, health, wolves, updates, writes, update, reconnecting = false }: { thisMachine?: string | null; machine: MachineRow; health: HealthView | undefined; wolves: WolfRowView[]; updates: UpdateRow[]; writes: boolean; update: UpdateRunner; reconnecting?: boolean }): ReactNode {
	const upd = useUpdatesView();
	const retry = useNoticedHook(useRetryUpdate());
	const restartMachine = useNoticedHook(useRestartMachine());
	const restartWolf = useNoticedHook(useRestartWolf());
	const channel = useNoticedHook(useSetChannel());
	// "Check now" asks the hub again (it re-reads the release manifest); the line is read from the fresh rows, not from what was cached.
	const [check, setCheck] = useState<"idle" | "checking" | "done" | "failed">("idle");
	const checkNow = async () => {
		setCheck("checking");
		try { await upd.refresh(); setCheck("done"); } catch { setCheck("failed"); }
	};
	const online = machine.link === "online";
	const commands = new Set(updates.flatMap((u) => u.commands));
	const bg = health?.machines.find((m) => m.id === machine.id);
	const bgDown = bg !== undefined && bg.status !== "ok" && bg.status !== "degraded";
	const behind = updates.filter((u) => u.available !== null);
	const failed = updates.filter((u) => u.state === "failed");
	const installing = updates.some((u) => u.state === "installing");
	const checked = check === "checking" ? "Checking…" : check === "failed" ? "Could not check for updates" : check === "done" ? (behind.length ? `${behind.length} update${behind.length > 1 ? "s" : ""} available` : "Already up to date") : null;
	const sentState = useSentState()[machine.id];
	const run = sentState ? runState(sentState.state, updates, Date.now() - sentState.at) : null;
	const isHub = machine.roles.includes("hub");
	const where = thisMachine === null ? "" : thisMachine === machine.id ? "this device" : "remote";
	const services = serviceRows({ online, isHub, workerd: machine.workerd, bg: bg?.status ?? null, hub: health ? { status: health.hub.status, version: health.hub.version } : null, wolves, updates });
	return (
		<div id={`machine-${machine.id}`} data-testid={`machine-card-${machine.id}`} className="mb-3 overflow-hidden rounded-xl border border-border bg-card">
			<div className="flex min-h-[42px] flex-wrap items-center gap-2 px-3.5 py-2">
				<span className="font-semibold">{machine.id}</span>
				<Chip tone={linkTone(machine.link)}>{online ? "Online" : "Offline"}</Chip>
				<span className="text-xs text-muted-foreground">{machine.roles.join(", ")}</span>
				{run ? <Chip tone={run === "failed" ? "bad" : run === "done" ? "ok" : "idle"}>{RUN_LABEL[run]}</Chip> : null}
				{run === "failed" && sentState?.error ? <span className="text-xs text-destructive">{sentState.error}</span> : null}
				<span className="ml-auto text-sm text-muted-foreground">{where}</span>
			</div>
			<ul className="flex flex-col text-sm" aria-label={`Versions on ${machine.id}`}>
				{services.map((r) => {
					const dot = r.tone === "ok" ? "bg-status-online" : r.tone === "bad" ? "bg-destructive" : r.tone === "warn" ? "bg-status-attention" : "bg-muted-foreground/50";
					return (
						<li key={r.key} className="flex min-h-[42px] flex-wrap items-center gap-2 border-t border-border px-3.5 py-1.5">
							<span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />
							<span className="flex items-center gap-1.5">
								{r.label}
								{r.wolf ? <><span aria-hidden="true">·</span><WolfService name={r.wolf} /></> : null}
							</span>
							<span className="ml-auto flex items-center gap-2">
								{r.version ? <span className="font-mono text-xs text-muted-foreground">v{r.version}</span> : <span className="text-muted-foreground" title="No version reported">—</span>}
								{r.next && r.component ? <span className="rounded-full bg-status-attention/15 px-2 py-0.5 text-xs text-status-attention">{`→ v${r.next}`}</span> : null}
								{r.next && r.component ? <ConfirmButton label="Update" disabled={!writes || !online || update.busy || r.installing || !commands.has("update.run")} onConfirm={() => update.run({ machine: machine.id, component: r.component! }, `Update of ${r.component} started on ${machine.id}.`)} /> : null}
							</span>
						</li>
					);
				})}
			</ul>
			<details className="group border-t border-border px-3.5 pb-2">
			<summary className="flex min-h-[42px] cursor-pointer list-none items-center gap-2 text-sm"><span className="flex-1">Open {machine.id}: services, channel, update details, rollback</span><ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" /></summary>
			{!online ? <p className="pt-1 text-sm text-muted-foreground">Nothing can be sent to it until it is back online.</p> : null}
			<ul className="flex flex-col gap-1 pt-2 text-sm" aria-label={`Services on ${machine.id}`}>
				<li className="flex flex-wrap items-center gap-2">
					<span>Console</span>
					<Chip tone="idle">no report</Chip>
					<span className="text-xs text-muted-foreground">the hub does not report consoles</span>
				</li>
				{isHub ? (
					<li className="flex flex-wrap items-center gap-2">
						<span>Hub</span>
						<Chip tone={health ? healthTone(health.hub.status) : "idle"}>{health ? (health.hub.status === "ok" ? "running" : health.hub.status) : "no report"}</Chip>
						<span className="text-xs text-muted-foreground">{health?.hub.version ? `v${health.hub.version}` : "no report"}</span>
					</li>
				) : null}
				<li className="flex flex-wrap items-center gap-2">
					<span>Background service</span>
					<Chip tone={bg ? healthTone(bg.status) : "idle"}>{bg ? (bg.status === "ok" ? "running" : bg.status) : "no report"}</Chip>
					<span className="text-xs text-muted-foreground">{machine.workerd ? `v${machine.workerd}` : "no report"}</span>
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
								<span className="basis-full pl-4 text-xs text-muted-foreground">Fetching log lines…</span>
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
					<Button disabled={check === "checking"} onClick={() => void checkNow()}>Check now</Button>
					{checked ? <span role="status" className="text-xs text-muted-foreground">{checked}</span> : null}
				</div>
			) : null}
			<Notice notice={channel.notice ?? retry.notice} />
			{installing ? <p role="status" className="pt-2 text-sm">{reconnecting ? "Updating; reconnecting…" : "Installing…"}</p> : null}
			{failed.map((u) => (
				<div key={`f-${u.name}`} className="flex flex-wrap items-center gap-2 pt-2 text-sm">
					<span className="text-destructive">Update of {u.name} failed</span>
					{u.commands.includes("update.run") ? <ConfirmButton label="Retry" disabled={!writes || !online || retry.busy} onConfirm={() => retry.run({ machine: machine.id, component: u.name }, `Retry of ${u.name} sent to ${machine.id}.`)} /> : <span className="text-xs text-muted-foreground">Update it from that machine's console</span>}
				</div>
			))}
			{behind.length > 0 && failed.length === 0 && !installing ? (
				<div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
					<span>Update available</span>
					{behind.length > 1 ? <ConfirmButton label={`Update all (${behind.length})`} disabled={!writes || !online || update.busy || !behind.every((u) => u.commands.includes("update.run"))} onConfirm={() => update.run({ machine: machine.id }, `Update of every component started on ${machine.id}.`)} /> : null}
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
				<label className="flex min-h-11 items-center gap-2 pt-1">
					<input type="checkbox" className="size-5" disabled title="Needs a v1 op for the machine's update subscription" />
					Update automatically
				</label>
				<Missing op="update subscription" />
				<p className="pt-1 text-xs text-muted-foreground">Per-machine inventory (uptime, response time, lag) needs a v1 inventory op.</p>
			</details>
			<p className="pt-1 text-xs text-muted-foreground">wolfd always waits for you.</p>
			</details>
		</div>
	);
}

/** The machines section's cards: a card per machine with its wolves and the hub's update rows. */
export function MachineCards({ machines, health, updates, focus, update, pollMs }: { machines: MachineRow[]; health: HealthView | undefined; updates: UpdateRow[]; focus: string | null; update: UpdateRunner; pollMs?: number }): ReactNode {
	const writes = useWritesEnabled();
	// While an update runs the hub's updates view is read every 2 s (15 s otherwise); a failed read then shows "reconnecting", never an error (hubd and the console restart mid-update).
	const upd = useUpdatesView();
	const running = updates.some((u) => u.state === "installing");
	useHealthRefresh(upd, pollMs ?? (running ? UPDATE_POLL_RUNNING_MS : UPDATE_POLL_MS));
	const wolves: WolfRowView[] = (health?.wolves ?? []).map((w) => ({ name: w.name, machine: w.machine, state: w.status === "ok" ? "online" : "offline", retired: false }));
	// TODO: needs a client source for this console's own machine (identity op or presence flag); until then no "this device" / "remote" label is shown.
	const thisMachine: string | null = null;
	return (
		<div role="list" aria-label="Machines">
			<AppUpdateBlock />
			{machines.map((m) => (
				<div key={m.id} role="listitem" className={focus === m.id ? "rounded-md ring-2 ring-primary" : undefined}>
					<MachineCard thisMachine={thisMachine} machine={m} health={health} wolves={wolves.filter((w) => w.machine === m.id)} updates={updates.filter((u) => u.machine === m.id)} writes={writes} update={update} reconnecting={running && upd.error !== null} />
				</div>
			))}
		</div>
	);
}
