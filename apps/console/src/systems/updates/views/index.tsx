"use client";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { ranCommand } from "../../../shared/app/command-result";
import { LoadView } from "../../../shared/app/load-view";
import { useAction } from "../../../shared/app/use-action";
import { Button, Chip, ConfirmButton, List, PageHeader, Row, StateBlock } from "../../../shared/ui/page";
import { useNotes, useUpdates, useUpdatesApi } from "../api";
import { canUpdateNow, rowTitle, type UpdateRow } from "../model";

function Notes({ row }: { row: UpdateRow }): ReactNode {
	const { load, reload } = useNotes({ component: row.name, version: row.available ?? "" });
	return (
		<LoadView load={load} loadingText="Loading release notes…" onRetry={reload}>
			{(n) =>
				n.status === "ok" ? (
					<div className="px-4 pb-3">
						<pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-neutral-500/10 p-3 text-xs">{n.body}</pre>
						<a href={n.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm underline">Open on GitHub</a>
					</div>
				) : (
					<p className="px-4 pb-3 text-sm text-neutral-500">
						The release notes could not be loaded right now. <a href={n.url} target="_blank" rel="noreferrer" className="underline">Open the release page</a>.
					</p>
				)
			}
		</LoadView>
	);
}

function UpdateRows({ rows, reload }: { rows: UpdateRow[]; reload: () => void }): ReactNode {
	const api = useUpdatesApi();
	const writes = useWritesEnabled();
	const { busy, notice, run } = useAction(reload);
	const [open, setOpen] = useState<string | null>(null);
	return (
		<>
			{notice ? (
				<p role={notice.ok ? "status" : "alert"} className={`px-4 pt-2 text-sm ${notice.ok ? "text-green-700 dark:text-green-400" : "text-red-600 dark:text-red-400"}`}>{notice.text}</p>
			) : null}
			<List label="Components">
				{rows.map((r) => {
					const key = `${r.name}@${r.machine ?? "hub"}`;
					const status = r.available ? <Chip tone="warn">v{r.available} available</Chip> : <Chip tone="ok">up to date</Chip>;
					const detail = [r.channel, r.current ? `v${r.current}` : "version unknown", r.state && r.state !== "idle" ? r.state : "", r.online ? "" : "offline"].filter(Boolean).join(" · ");
					return (
						<div key={key}>
							<Row title={rowTitle(r)} detail={detail} status={status}>
								{r.available ? <Button onClick={() => setOpen(open === key ? null : key)}>{open === key ? "Hide release notes" : "Release notes"}</Button> : null}
								{r.available && r.machine !== null ? (
									<Button disabled={!writes || busy || !canUpdateNow(r)} title={canUpdateNow(r) ? undefined : "This machine cannot start an update from here."} onClick={() => run(`Update started on ${r.machine}.`, () => ranCommand(api.machines.command({ path: { id: r.machine as string }, body: { kind: "update.run", args: { component: r.name } } })))}>Update now</Button>
								) : null}
								{r.available && r.machine === null ? <span className="text-xs text-neutral-500">The hub is updated on its own host.</span> : null}
								{r.machine !== null && r.online && r.commands.includes("workerd.restart") ? (
									<ConfirmButton label="Restart workerd" disabled={!writes || busy} onConfirm={() => run(`Restart sent to ${r.machine}.`, () => ranCommand(api.machines.command({ path: { id: r.machine as string }, body: { kind: "workerd.restart" } })))} />
								) : null}
							</Row>
							{open === key && r.available ? <Notes row={r} /> : null}
						</div>
					);
				})}
			</List>
		</>
	);
}

/** The Updates page, a sub-page of Pack: what each part of the pack runs, what is newer, its release notes, and Update now / Restart per machine. */
export function UpdatesPage(): ReactNode {
	const { load, reload } = useUpdates();
	return (
		<section className="flex flex-col pb-6">
			<PageHeader title="Updates" note={<a href="#/pack" className="underline">Back to Pack</a>} />
			<LoadView load={load} loadingText="Checking for updates…" onRetry={reload}>
				{(d) => (
					<>
						{d.manifestError ? <p role="status" className="px-4 pt-2 text-sm text-neutral-500">Could not check for newer releases ({d.manifestError}). Showing what is installed.</p> : null}
						{d.components.length === 0 ? <StateBlock kind="empty" text="Nothing to update." /> : <UpdateRows rows={d.components} reload={reload} />}
					</>
				)}
			</LoadView>
		</section>
	);
}
