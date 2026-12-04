"use client";
import { Copy, KeyRound, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { seal, supportsX25519 } from "@wolfpack/protocol/seal";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, Filters, List, Row, StateBlock } from "../../../shared/ui/page";
import { useHashQuery } from "../../../shared/shell/route-seam";
import { useFrameUpdates } from "../../../shared/shell/frame-data";
import { hashRoute } from "../../../shared/manifest";
import { type MachineKeyList, useRunUpdate, useAcknowledgeKey, useCreateWorkspace, useDeleteWorkspace, useUpdateWorkspace, useWorkspaces, useDevices, useHealth, useMachineKeys, useMachines, useMintPairingCode, useRestartMachine, useRestartWolf, useRetireWolf, useRevokeDevice, useSendKey, useWolves } from "../hooks";
import { healthTone, linkTone, pairingLink, type MachineRow, type WolfRowView } from "../model";

export function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
	if (!notice) return null;
	return (
		<p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}>
			{notice.text}
		</p>
	);
}

export function MachinesSection(): ReactNode {
	const q = useMachines();
	return (
		<QueryView load={loadOf(q)} loadingText="Loading machines…" onRetry={q.refresh}>
			{(d) => <MachineList machines={d.machines} />}
		</QueryView>
	);
}

function MachineList({ machines }: { machines: MachineRow[] }): ReactNode {
	const writes = useWritesEnabled();
	const { busy, notice, run } = useNoticed(useRestartMachine());
	const update = useNoticed(useRunUpdate());
	const arrival = useHashQuery().get("update");
	const handled = useRef<string | null>(null);
	const updates = useFrameUpdates().load;
	// Arrival from the sidebar notice: ?update=<machine>:<component>,<component>. Starts each update once on an online machine of this pack, then clears the parameter.
	useEffect(() => {
		if (!arrival || handled.current === arrival || !writes || (updates.status === "loading" || updates.status === "idle")) return;
		handled.current = arrival;
		const [machine = "", list = ""] = arrival.split(":");
		const target = machines.find((m) => m.id === machine);
		// Only when the machine really has something behind (as the old check did); a stale link starts nothing.
		const behind = updates.status === "ready" && updates.data.components.some((c) => c.machine === machine && c.available !== null);
		if (target && target.link === "online" && behind) for (const component of list.split(",").filter(Boolean)) void update.run({ machine, component }, `Update of ${component} started on ${machine}.`);
		// Replace the entry (no extra back step), then bring the machine's row into view.
		window.history.replaceState(null, "", hashRoute("/pack", { section: "machines", machine }));
		window.dispatchEvent(new window.Event("hashchange"));
	}, [arrival, machines, writes, update, updates]);
	const focus = useHashQuery().get("machine");
	useEffect(() => {
		if (focus) document.getElementById(`machine-${focus}`)?.scrollIntoView?.({ block: "center" });
	}, [focus, machines]);
	if (machines.length === 0) return <StateBlock kind="empty" text="No machines in this pack yet." />;
	return (
		<>
			<Notice notice={update.notice ?? notice} />
			<List label="Machines">
				{machines.map((m) => (
					<div key={m.id} id={`machine-${m.id}`} className={focus === m.id ? "rounded-md ring-2 ring-primary" : undefined}><Row title={m.id} status={<Chip tone={linkTone(m.link)}>{m.link}</Chip>} detail={[m.channel, m.roles.join(", "), m.workerd ? `v${m.workerd}` : ""].filter(Boolean).join(" · ")}>
						<ConfirmButton label="Restart workerd" disabled={!writes || busy || m.link !== "online"} onConfirm={() => run({ machine: m.id }, `Restart sent to ${m.id}.`)} />
					</Row></div>
				))}
			</List>
		</>
	);
}

export function WolvesSection(): ReactNode {
	const q = useWolves();
	return (
		<QueryView load={loadOf(q)} loadingText="Loading wolves…" onRetry={q.refresh}>
			{(d) => <WolfList wolves={d.wolves} etag={d.etag} />}
		</QueryView>
	);
}

function WolfList({ wolves, etag }: { wolves: WolfRowView[]; etag: string }): ReactNode {
	const writes = useWritesEnabled();
	const restart = useNoticed(useRestartWolf());
	const retire = useNoticed(useRetireWolf());
	const busy = restart.busy || retire.busy;
	const notice = retire.notice ?? restart.notice;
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
					<select className="min-h-11 rounded-md border border-border bg-transparent px-2" value={machine} onChange={(e) => setMachine(e.target.value)}>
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
							<a href={hashRoute("/pack", { section: "wolves", wolf: w.name })} className="inline-flex min-h-11 items-center px-2 text-sm underline">Open</a>
							{!w.retired && (
								<>
									<Button disabled={!writes || busy || w.state !== "online"} onClick={() => restart.run({ name: w.name }, `Restart sent to ${w.name}.`)}>
										<RefreshCw aria-hidden="true" className="size-4" /> Restart
									</Button>
									<ConfirmButton label="Retire" disabled={!writes || busy} onConfirm={() => retire.run({ name: w.name, etag }, `${w.name} retired.`)} />
								</>
							)}
						</Row>
					))}
				</List>
			)}
		</>
	);
}

/** Domains are the hub's workspaces: list, add, edit the label and delete (the hub answers 409 while a wolf subscribes, and its message is shown as it is). */
export function DomainsSection(): ReactNode {
	const q = useWorkspaces();
	const writes = useWritesEnabled();
	const create = useNoticed(useCreateWorkspace());
	const update = useNoticed(useUpdateWorkspace());
	const del = useNoticed(useDeleteWorkspace(), (e) => e.message);
	const name = useRef<HTMLInputElement | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const label = useRef<HTMLInputElement | null>(null);
	const field = "min-h-11 rounded-md border border-border bg-transparent px-2";
	return (
		<QueryView load={loadOf(q)} loadingText="Loading domains…" onRetry={q.refresh}>
			{(rows) => (
				<>
					<Notice notice={del.notice ?? update.notice ?? create.notice} />
					<form
						className="flex flex-wrap items-center gap-2 px-4 pt-3 text-sm"
						onSubmit={(e) => {
							e.preventDefault();
							const v = name.current?.value.trim() ?? "";
							if (v) void create.run({ name: v }, `Domain ${v} added.`, () => { if (name.current) name.current.value = ""; });
						}}
					>
						<input aria-label="Domain name" placeholder="New domain name" className={field} ref={name} />
						<Button type="submit" disabled={!writes || create.busy}>Add domain</Button>
					</form>
					<List label="Domains">
						{rows.map((w) => (
							<Row key={w.id} title={w.label ?? w.name} detail={w.label ? w.name : w.description}>
								{editing === w.id ? (
									<>
										<input aria-label={`${w.name} label`} defaultValue={w.label ?? ""} className={field} ref={label} />
										<Button disabled={!writes || update.busy} onClick={() => void update.run({ id: w.id, label: label.current?.value.trim() ?? "" }, `Domain ${w.name} saved.`, () => setEditing(null))}>Save</Button>
									</>
								) : (
									<Button disabled={!writes} onClick={() => setEditing(w.id)}>Edit</Button>
								)}
								<ConfirmButton label={`Delete ${w.name}`} disabled={!writes || del.busy} onConfirm={() => void del.run({ id: w.id }, `Domain ${w.name} deleted.`)} />
							</Row>
						))}
					</List>
					<p className="px-4 pt-2 text-xs text-muted-foreground">Which wolves read a domain is set in each wolf's settings. Deleting a domain keeps its knowledge files.</p>
				</>
			)}
		</QueryView>
	);
}

/** This device: appearance and keyboard live on the Settings page; the Mac app groups need the desktop bridge. */
export function ThisDeviceSection(): ReactNode {
	return (
		<div className="flex flex-col gap-2 px-4 pt-3 text-sm">
			<p>Appearance and keyboard are stored on this device and live in Settings.</p>
			<a href="#/settings" className="inline-flex min-h-11 w-fit items-center rounded-md border border-border px-3 hover:bg-foreground/10">Open Settings</a>
		</div>
	);
}

export function DevicesSection(): ReactNode {
	const writes = useWritesEnabled();
	const q = useDevices();
	const mintNote = useNoticed(useMintPairingCode());
	const revoke = useNoticed(useRevokeDevice());
	const busy = mintNote.busy || revoke.busy;
	const notice = revoke.notice ?? mintNote.notice;
	const [minted, setMinted] = useState<{ link: string; expiresAt: string } | null>(null);
	const [copyFailed, setCopyFailed] = useState(false);
	const mint = () => void mintNote.run({}, "Pairing code made. It works once.", (r) => setMinted({ link: pairingLink(window.location.origin, r.code), expiresAt: r.expiresAt }));
	const copy = (text: string) => {
		setCopyFailed(false);
		Promise.resolve().then(() => navigator.clipboard.writeText(text)).catch(() => setCopyFailed(true));
	};
	return (
		<>
			<div className="px-4 pt-3">
				<Button disabled={!writes || busy} onClick={mint}><Plus aria-hidden="true" className="size-4" /> Pair a new device</Button>
			</div>
			<Notice notice={notice} />
			{minted && (
				<div className="mx-4 mt-2 flex flex-col gap-1 rounded-md border border-border p-3 text-sm">
					<p>Open this link on the new device (expires {new Date(minted.expiresAt).toLocaleTimeString()}):</p>
					<code className="break-all text-xs">{minted.link}</code>
					<div>
						<Button onClick={() => copy(minted.link)}><Copy aria-hidden="true" className="size-4" /> Copy link</Button>
					</div>
					{copyFailed ? <p role="alert" className="text-xs text-destructive">Could not copy. Select the link and copy it by hand.</p> : null}
				</div>
			)}
			<QueryView load={loadOf(q)} loadingText="Loading devices…" onRetry={q.refresh}>
				{(devices) => devices.length === 0 ? <StateBlock kind="empty" text="No paired devices." /> : (
					<List label="Devices">
						{devices.map((d) => (
							<Row key={d.id} title={d.label || d.id} status={d.self ? <Chip tone="ok">this device</Chip> : undefined} detail={`${d.kind} · ${d.lastUsedAt ? `last used ${new Date(d.lastUsedAt).toLocaleString()}` : "never used"}`}>
								<ConfirmButton label="Revoke" disabled={!writes || busy} onConfirm={() => revoke.run({ id: d.id }, `${d.label || d.id} revoked.`)} />
							</Row>
						))}
					</List>
				)}
			</QueryView>
		</>
	);
}

/** The machine picker is the page's main control, so it is always on the page (not behind Filters). An unknown `machine` falls back to the first. */
export function KeysSection({ machine, pick }: { machine: string | null; pick: (id: string) => void }): ReactNode {
	const q = useMachines();
	return (
		<QueryView load={loadOf(q)} loadingText="Loading machines…" onRetry={q.refresh}>
			{(d) => {
				if (d.machines.length === 0) return <StateBlock kind="empty" text="No machines in this pack yet." />;
				const picked = d.machines.find((m) => m.id === machine)?.id ?? d.machines[0]!.id;
				return <KeyList machines={d.machines} machine={picked} pick={pick} />;
			}}
		</QueryView>
	);
}

function KeyList({ machines, machine, pick }: { machines: MachineRow[]; machine: string; pick: (id: string) => void }): ReactNode {
	const q = useMachineKeys(machine);
	const keys = loadOf(q, false);
	return (
		<>
			<div className="px-4 pt-2">
				<label className="flex min-h-11 items-center gap-2 text-sm">
					Machine
					<select className="min-h-11 rounded-md border border-border bg-transparent px-2" value={machine} onChange={(e) => pick(e.target.value)}>
						{machines.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
					</select>
				</label>
			</div>
			{keys.status === "idle" ? <StateBlock kind="empty" text="Pick a machine to see its keys." /> : keys.status === "loading" ? <StateBlock kind="loading" text="Loading keys…" /> : keys.status === "error" ? <StateBlock kind="error" text={keys.message} /> : keys.data.keys.length === 0 ? <StateBlock kind="empty" text={`${machine} has no keys.`} /> : (
				<KeyRows machine={machine} data={keys.data} />
			)}
		</>
	);
}

/** Why a key cannot be sent to this machine right now, in plain words; null when it can. */
function keyBlock(machineKey: MachineKeyList["machineKey"], sealable: boolean | null): string | null {
	if (sealable === null) return "Checking that this browser can seal keys…";
	if (sealable === false) return "This browser cannot seal keys, so it cannot send one. Use a current Chrome, Safari or Firefox.";
	if (!machineKey) return "This machine has not sent its public key yet, so a key cannot be sent safely. Update or restart its workerd.";
	if (machineKey.changed) return "This machine presented a new key that is not acknowledged. Check it is really your machine, then acknowledge it before sending a key.";
	return null;
}

function KeyRows({ machine, data }: { machine: string; data: MachineKeyList }): ReactNode {
	const writes = useWritesEnabled();
	const sendKey = useNoticed(useSendKey());
	const ackKey = useNoticed(useAcknowledgeKey());
	const busy = sendKey.busy || ackKey.busy;
	const notice = ackKey.notice ?? sendKey.notice;
	const [slot, setSlot] = useState<string | null>(null);
	const field = useRef<HTMLInputElement>(null); // uncontrolled: the key is read once on save, never held in state
	const [sealable, setSealable] = useState<boolean | null>(null);
	useEffect(() => { void supportsX25519().then(setSealable, () => setSealable(false)); }, []);
	const block = keyBlock(data.machineKey, sealable);
	const [failedSlot, setFailedSlot] = useState<string | null>(null);
	const send = (name: string, publicKey: string) => {
		const secret = field.current?.value ?? "";
		if (field.current) field.current.value = "";
		if (!secret) return;
		setSlot(null);
		setFailedSlot(null);
		// The seal runs inside the send, so a failure of either shows the same way; the value is gone (the field was cleared above), so the owner enters it again.
		const build = async () => {
			const id = `c-${crypto.randomUUID()}`;
			const sealed = await seal(publicKey, { hostId: machine, cmdId: id, slot: name, key: secret, issuedAt: Date.now() });
			return { kind: "key.set" as const, args: { slot: name }, sealed, id };
		};
		void sendKey.run({ machine, build }, `Key sent to ${machine}.`).then((ok) => {
			if (!ok) { setSlot(name); setFailedSlot(name); }
		});
	};
	const ack = (fingerprint: string) => void ackKey.run({ machine, fingerprint }, `Key of ${machine} acknowledged.`);
	return (
		<>
			<Notice notice={notice} />
			{block ? <p className="px-4 pt-2 text-sm text-muted-foreground">{block}</p> : null}
			{data.machineKey?.changed ? (
				<div className="flex flex-wrap items-center gap-2 px-4 pt-2 text-sm">
					<span>New key fingerprint: <code className="break-all">{data.machineKey.fingerprint}</code></span>
					{/* The hub accepts the acknowledgement from an owner device only; anyone else gets its refusal in the notice above. */}
					<ConfirmButton label="Acknowledge key" disabled={!writes || busy} onConfirm={() => ack(data.machineKey!.fingerprint)} />
				</div>
			) : null}
			<List label="Keys">
				{data.keys.map((k) => (
					<Row key={k.name} title={<span className="flex items-center gap-1"><KeyRound aria-hidden="true" className="size-4" />{k.name}</span>} status={<Chip tone={k.set ? "ok" : "idle"}>{k.set ? "set" : "not set"}</Chip>}>
						{/* TODO(F17b form): replace this inline field with the shared form pieces */}
						{slot === k.name && data.machineKey ? (
							<form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); send(k.name, data.machineKey!.publicKey); }}>
								{failedSlot === k.name ? <Notice notice={{ ok: false, text: "The key was not saved; enter it again." }} /> : null}
								<input type="password" autoComplete="off" aria-label={`${k.name} key`} className="min-h-11 rounded-md border border-border bg-transparent px-2" ref={field} />
								<Button type="submit" disabled={!writes || busy}>Save key</Button>
								<Button onClick={() => { if (field.current) field.current.value = ""; setSlot(null); setFailedSlot(null); }}>Cancel</Button>
							</form>
						) : (
							<Button label={`Set ${k.name}`} disabled={!writes || busy || block !== null} onClick={() => setSlot(k.name)}>{k.set ? "Replace" : "Set"}</Button>
						)}
					</Row>
				))}
			</List>
			{!writes ? <p className="px-4 text-sm text-muted-foreground">Offline: keys can only be sent while the hub is reachable.</p> : null}
		</>
	);
}

export function HealthSection(): ReactNode {
	const q = useHealth();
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
