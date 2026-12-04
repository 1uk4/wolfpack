"use client";
// The Pack Devices section (work-wolfpack-6HekjhV, PK-08.6): the paired devices with Revoke, pairing with a QR of the link, and the single-Mac rules
// (the list shows only this device, no Revoke, no pairing; the note says why).
import { Copy, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { Button, Chip, ConfirmButton, List, Row, StateBlock } from "../../../shared/ui/page";
import { useDevices, useMintPairingCode, useRevokeDevice } from "../hooks";
import { pairingLink } from "../model";
import { QrCode } from "./qr";
import { readSingleMac } from "./single-mac";

function Notice({ notice }: { notice: { ok: boolean; text: string } | null }): ReactNode {
	if (!notice) return null;
	return <p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-foreground" : "text-destructive"}`}>{notice.text}</p>;
}

export function DevicesSection(): ReactNode {
	const writes = useWritesEnabled();
	const singleMac = readSingleMac();
	const q = useDevices();
	const mintNote = useNoticed(useMintPairingCode());
	const revoke = useNoticed(useRevokeDevice());
	const busy = mintNote.busy || revoke.busy;
	const [minted, setMinted] = useState<{ link: string; expiresAt: string } | null>(null);
	const [copyFailed, setCopyFailed] = useState(false);
	const mint = () => void mintNote.run({}, "Pairing code made. It works once.", (r) => setMinted({ link: pairingLink(window.location.origin, r.code), expiresAt: r.expiresAt }));
	const copy = (text: string) => {
		setCopyFailed(false);
		Promise.resolve().then(() => navigator.clipboard.writeText(text)).catch(() => setCopyFailed(true));
	};
	return (
		<div data-testid="pack-devices" className="flex flex-col">
			<p className="px-4 pt-3 text-xs text-muted-foreground">Every paired browser and phone has full control. Revoke any you don&apos;t recognise.</p>
			{singleMac ? (
				<p className="px-4 pt-2 text-sm text-muted-foreground">This Mac runs its own wolves. Other devices can&apos;t pair with it.</p>
			) : (
				<div className="px-4 pt-3">
					<Button disabled={!writes || busy} onClick={mint}><Plus aria-hidden="true" className="size-4" /> Pair a new device</Button>
				</div>
			)}
			<Notice notice={revoke.notice ?? mintNote.notice} />
			{minted && !singleMac ? (
				<div className="mx-4 mt-2 flex flex-col gap-2 rounded-md border border-border p-3 text-sm">
					<p>Open this link on the new device (expires {new Date(minted.expiresAt).toLocaleTimeString()}):</p>
					<QrCode text={minted.link} />
					<code className="break-all text-xs">{minted.link}</code>
					<div><Button onClick={() => copy(minted.link)}><Copy aria-hidden="true" className="size-4" /> Copy link</Button></div>
					{copyFailed ? <p role="alert" className="text-xs text-destructive">Could not copy. Select the link and copy it by hand.</p> : null}
				</div>
			) : null}
			<QueryView load={loadOf(q)} loadingText="Loading devices…" onRetry={q.refresh}>
				{(all) => {
					const devices = singleMac ? all.filter((d) => d.self) : all;
					if (devices.length === 0) return <StateBlock kind="empty" text={singleMac ? "This device isn't in the list yet." : "No paired devices."} />;
					return (
						<List label="Devices">
							{devices.map((d) => (
								<Row key={d.id} title={d.label || d.id} status={d.self ? <Chip tone="ok">this device</Chip> : undefined} detail={`${d.kind} · ${d.lastUsedAt ? `last used ${new Date(d.lastUsedAt).toLocaleString()}` : "never used"}`}>
									{singleMac ? null : <ConfirmButton label="Revoke" disabled={!writes || busy} onConfirm={() => revoke.run({ id: d.id }, `${d.label || d.id} revoked.`)} />}
								</Row>
							))}
						</List>
					);
				}}
			</QueryView>
		</div>
	);
}
