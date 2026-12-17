"use client";
import { Pin } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { parseUnifiedDiff } from "../../../core/workspaces/diff";
import { pinBadge } from "../../../core/workspaces/pin";
import { pinToComposer } from "../../../core/workspaces/pin-bus";
import { StateBlock } from "../../../shared/ui/page";
import { useDiff } from "../hooks";

const TONE = { add: "bg-emerald-500/10 text-emerald-300", del: "bg-red-500/10 text-red-300", ctx: "text-muted-foreground" } as const;
const MARK = { add: "+", del: "−", ctx: " " } as const;

/** The unified diff of one file of a set. A hunk can be pinned to the composer: its path, new-side line range and +/- counts. */
export function DiffView({ wolf, setId, path }: { wolf: string; setId: string; path: string }): ReactNode {
	const q = useDiff(wolf, setId, path);
	const parsed = useMemo(() => (q.data === undefined ? null : parseUnifiedDiff(q.data)), [q.data]);
	const [pinned, setPinned] = useState<number | null>(null);
	if (q.error) return q.error.status === 503 ? <StateBlock kind="error" text="This machine is offline." onRetry={() => void q.refresh()} /> : q.error.status === 403 ? <StateBlock kind="empty" text="Hidden for safety." /> : <StateBlock kind="error" text="The diff could not be loaded." onRetry={() => void q.refresh()} />;
	if (!parsed) return <StateBlock kind="loading" text="Loading diff" />;
	if (parsed.binary) return <StateBlock kind="empty" text="Binary file: no diff." />;
	if (parsed.hunks.length === 0) return <StateBlock kind="empty" text="No textual changes." />;
	return (
		<div data-testid="diff-view" className="min-w-0 overflow-x-auto font-mono text-xs">
			{parsed.hunks.map((h, i) => {
				const nums = h.lines.map((l) => l.newNo).filter((n): n is number => n !== null);
				return (
					<section key={i} className="border-b border-neutral-500/15">
						<header className="flex min-h-11 items-center justify-between gap-2 bg-muted/40 px-3 text-muted-foreground">
							<span className="truncate">{h.header}</span>
							<button
								type="button"
								aria-label="Pin this hunk to the composer"
								className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-muted-foreground hover:bg-accent"
								onClick={() => {
									const start = nums[0] ?? 1;
									pinToComposer(pinBadge({ path, startLine: start, endLine: nums[nums.length - 1] ?? start, added: h.lines.filter((l) => l.kind === "add").length, removed: h.lines.filter((l) => l.kind === "del").length }));
									setPinned(i);
								}}
							>
								<Pin className={`size-4 ${pinned === i ? "text-ring" : ""}`} />
							</button>
						</header>
						{h.lines.map((l, j) => (
							<div key={j} className={`flex whitespace-pre ${TONE[l.kind]}`}>
								<span className="w-10 shrink-0 select-none px-1 text-right opacity-60">{l.oldNo ?? ""}</span>
								<span className="w-10 shrink-0 select-none px-1 text-right opacity-60">{l.newNo ?? ""}</span>
								<span className="w-4 shrink-0 select-none text-center">{MARK[l.kind]}</span>
								<span>{l.text}</span>
							</div>
						))}
					</section>
				);
			})}
		</div>
	);
}
