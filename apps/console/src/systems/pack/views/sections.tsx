"use client";
import { Copy, KeyRound, Plus, RefreshCw } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { Button, Chip, ConfirmButton, Filters, List, Row, StateBlock } from "../../../shared/ui/page";
import { useAction, useDevices, useMachineKeys, usePackApi } from "../api";
import { healthTone, linkTone, pairingLink, type HealthView, type MachineRow, type WolfRowView } from "../model";

function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
	if (!notice) return null;
	return (
		<p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>
			{notice.text}
		</p>
	);
}

export function MachinesSection({ machines, reload }: { machines: MachineRow[]; reload: () => void }): ReactNode {
	const api = usePackApi();
	const writes = useWritesEnabled();
	const { busy, notice, run } = useAction(reload);
	if (machines.length === 0) return <StateBlock kind="empty" text="No machines in this pack yet." />;
	return (
		<>
			<Notice notice={notice} />
			<List label="Machines">
				{machines.map((m) => (
					<Row key={m.id} title={m.id} status={<Chip tone={linkTone(m.link)}>{m.link}</Chip>} detail={[m.channel, m.roles.join(", "), m.version ? `v${m.version}` : ""].filter(Boolean).join(" · ")}>
						<ConfirmButton label="Restart workerd" disabled={!writes || busy || m.link !== "online"} onConfirm={() => run(`Restart sent to ${m.id}.`, () => api.machines.command({ path: { id: m.id }, body: { command: "workerd.restart" } }))} />
					</Row>
				))}
			</List>
		</>
	);
}

export function WolvesSection({ wolves, etag, reload }: { wolves: WolfRowView[]; etag: string; reload: () => void }): ReactNode {
	const api = usePackApi();
	const writes = useWritesEnabled();
	const { busy, notice, run } = useAction(reload);
	const [showRetired, setShowRetired] = useState(false);
	const [machine, setMachine] = useState("");
	const machines = [...new Set(wolves.map((w) => w.machine))].sort();
	const shown = wolves.filter((w) => (showRetired || !w.retired) && (machine === "" || w.machine === machine));
	return (
		<>
			<Filters active={(showRetired ? 1 : 0) + (machine ? 1 : 0)}>
				<label className="flex min-h-11 items-center gap-2 text-sm">
					<input type="checkbox" className="size-5" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
					Show retired
				</label>
				<label className="flex min-h-11 items-center gap-2 text-sm">
					Machine
					<select className="min-h-11 rounded-md border border-neutral-500/30 bg-transparent px-2" value={machine} onChange={(e) => setMachine(e.target.value)}>
						<option value="">All</option>
						{machines.map((m) => <option key={m} value={m}>{m}</option>)}
					</select>
				</label>
			</Filters>
			<Notice notice={notice} />
			{shown.length === 0 ? (
				<StateBlock kind="empty" text="No wolves match." />
			) : (
				<List label="Wolves">
					{shown.map((w) => (
						<Row key={w.name} title={w.name} detail={`on ${w.machine}`} status={<Chip tone={w.retired ? "idle" : w.state === "online" ? "ok" : "bad"}>{w.retired ? "retired" : w.state}</Chip>}>
							{!w.retired && (
								<>
									<Button disabled={!writes || busy || w.state !== "online"} onClick={() => run(`Restart sent to ${w.name}.`, () => api.wolves.restart({ path: { name: w.name } }))}>
										<RefreshCw aria-hidden="true" className="size-4" /> Restart
									</Button>
									<ConfirmButton label="Retire" disabled={!writes || busy} onConfirm={() => run(`${w.name} retired.`, () => api.wolves.retire({ path: { name: w.name } }, { ifMatch: etag }))} />
								</>
							)}
						</Row>
					))}
				</List>
			)}
		</>
	);
}

export function DevicesSection(): ReactNode {
	const api = usePackApi();
	const writes = useWritesEnabled();
	const { load, reload } = useDevices();
	const { busy, notice, run } = useAction(reload);
	const [minted, setMinted] = useState<{ link: string; expiresAt: string } | null>(null);
	const mint = () => run("Pairing code made. It works once.", async () => {
		const r = await api.identity.mintPairingCode({ body: {} });
		setMinted({ link: pairingLink(window.location.origin, r.code), expiresAt: r.expiresAt });
	});
	return (
		<>
			<div className="px-4 pt-3">
				<Button disabled={!writes || busy} onClick={mint}><Plus aria-hidden="true" className="size-4" /> Pair a new device</Button>
			</div>
			<Notice notice={notice} />
			{minted && (
				<div className="mx-4 mt-2 flex flex-col gap-1 rounded-md border border-neutral-500/30 p-3 text-sm">
					<p>Open this link on the new device (expires {new Date(minted.expiresAt).toLocaleTimeString()}):</p>
					<code className="break-all text-xs">{minted.link}</code>
					<div>
						<Button onClick={() => void navigator.clipboard?.writeText(minted.link)}><Copy aria-hidden="true" className="size-4" /> Copy link</Button>
					</div>
				</div>
			)}
			{load.status === "loading" ? <StateBlock kind="loading" text="Loading devices…" /> : load.status === "error" ? <StateBlock kind="error" text={load.message} onRetry={reload} /> : load.data.length === 0 ? <StateBlock kind="empty" text="No paired devices." /> : (
				<List label="Devices">
					{load.data.map((d) => (
						<Row key={d.id} title={d.label || d.id} status={d.self ? <Chip tone="ok">this device</Chip> : undefined} detail={`${d.kind} · ${d.lastUsedAt ? `last used ${new Date(d.lastUsedAt).toLocaleString()}` : "never used"}`}>
							<ConfirmButton label="Revoke" disabled={!writes || busy} onConfirm={() => run(`${d.label || d.id} revoked.`, () => api.identity.revokeToken({ path: { id: d.id } }))} />
						</Row>
					))}
				</List>
			)}
		</>
	);
}

export function KeysSection({ machines, machine, pick }: { machines: MachineRow[]; machine: string; pick: (id: string) => void }): ReactNode {
	const keys = useMachineKeys(machine || null);
	if (machines.length === 0) return <StateBlock kind="empty" text="No machines in this pack yet." />;
	return (
		<>
			<Filters>
				<label className="flex min-h-11 items-center gap-2 text-sm">
					Machine
					<select className="min-h-11 rounded-md border border-neutral-500/30 bg-transparent px-2" value={machine} onChange={(e) => pick(e.target.value)}>
						{machines.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
					</select>
				</label>
			</Filters>
			{keys.status === "loading" ? <StateBlock kind="loading" text="Loading keys…" /> : keys.status === "error" ? <StateBlock kind="error" text={keys.message} /> : keys.data.length === 0 ? <StateBlock kind="empty" text={`${machine} has no keys.`} /> : (
				<List label="Keys">
					{keys.data.map((k) => (
						<Row key={k.name} title={<span className="flex items-center gap-1"><KeyRound aria-hidden="true" className="size-4" />{k.name}</span>} status={<Chip tone={k.set ? "ok" : "idle"}>{k.set ? "set" : "not set"}</Chip>} />
					))}
				</List>
			)}
		</>
	);
}

export function HealthSection({ health }: { health: HealthView | null }): ReactNode {
	if (!health) return <StateBlock kind="empty" text="No health reading yet." />;
	return (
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
	);
}
