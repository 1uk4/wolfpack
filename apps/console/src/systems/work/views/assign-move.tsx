"use client";
// The Work table's two owner writes (work-wolfpack-PPGoE9B): the assignee menu (WK-04) and drag-to-move with its Undo toast (WK-05).
// Written from the parity checklist, not copied: data only through the work hooks. No optimistic update: the hub answers, then the list is read again.
import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WolfpackMark } from "../../../shared/ui/wolfpack-mark";
import { zClass } from "../../../shared/ui/z-layers";
import { moveOptions, type MoveOption, type TableRow } from "../model/work-table";
import { useAssignWork, useMoveWork, useWorkWolves } from "../api";

type Items = Parameters<typeof moveOptions>[0];

/** A row's move message; a handoff note goes once the list has been read again after the one that set it. */
export interface MoveMsg { kind: "error" | "handoff"; text: string; until?: number }
interface Toast { id: number; kind: "moved" | "undone" | "error"; text: string; busy?: boolean; undo?: { id: string; prev: string | null; from: string | null } }

const UNDO_MS = 8000;
const withKey = <T,>(m: ReadonlyMap<string, T>, k: string, v: T | null): Map<string, T> => {
	const next = new Map(m);
	if (v === null) next.delete(k); else next.set(k, v);
	return next;
};
const withId = (s: ReadonlySet<string>, id: string, on: boolean): Set<string> => {
	const next = new Set(s);
	if (on) next.add(id); else next.delete(id);
	return next;
};

export interface MoveCtx {
	wolves: readonly string[];
	wolvesError: string | null;
	assignBusy: ReadonlySet<string>;
	assignErrors: ReadonlyMap<string, string>;
	onAssign: (id: string, wolf: string) => void;
	options: (id: string) => MoveOption[];
	moveBusy: ReadonlySet<string>;
	messages: ReadonlyMap<string, MoveMsg>;
	dragId: string | null;
	onDragStart: (id: string) => void;
	onDragEnd: () => void;
	onMove: (id: string, to: string | null) => void;
}

/** State and writes for the assignee menu and moves. `items` is the loaded list; `reload` reads it again and says whether that worked. */
export function useWorkWrites(items: Items | null, reload: () => Promise<boolean>): { ctx: MoveCtx; toast: ReactNode } {
	const wolvesQ = useWorkWolves();
	const assign = useAssignWork();
	const move = useMoveWork();
	const [assignBusy, setAssignBusy] = useState<ReadonlySet<string>>(new Set());
	const [assignErrors, setAssignErrors] = useState<ReadonlyMap<string, string>>(new Map());
	const [moveBusy, setMoveBusy] = useState<ReadonlySet<string>>(new Set());
	const [messages, setMessages] = useState<ReadonlyMap<string, MoveMsg>>(new Map());
	const [dragId, setDragId] = useState<string | null>(null);
	const [toast, setToast] = useState<Toast | null>(null);
	const seq = useRef(0);
	const loads = useRef(0);
	const undoing = useRef<number | null>(null);
	const mounted = useRef(true);
	useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

	const onAssign = async (id: string, wolf: string): Promise<void> => {
		const setErr = (m: string | null) => setAssignErrors((p) => withKey(p, id, m));
		setAssignBusy((p) => withId(p, id, true));
		try {
			const r = await assign.run({ id, wolf });
			if (!mounted.current) return;
			if (!r.ok) setErr(r.error.message);
			else setErr((await reload()) ? null : "assigned, but the list couldn't refresh");
		} catch (e) {
			if (mounted.current) setErr(e instanceof Error ? e.message : "assign failed");
		} finally {
			if (mounted.current) setAssignBusy((p) => withId(p, id, false));
		}
	};

	const onMove = async (id: string, to: string | null): Promise<void> => {
		if (moveBusy.has(id)) return;
		const say = (m: MoveMsg | null) => setMessages((p) => withKey(p, id, m));
		const before = items?.find((x) => x.id === id);
		const prevParent = before && (before.partOf !== undefined || before.kind === "feature") ? (before.partOf ?? null) : undefined;
		const prevOk = prevParent !== undefined && (prevParent === null || !!items?.some((x) => x.id === prevParent));
		setMoveBusy((p) => withId(p, id, true));
		say(null);
		try {
			const r = await move.run({ id, to });
			if (!mounted.current) return;
			if (!r.ok) { say({ kind: "error", text: r.error.message }); return; }
			const handoff = r.data.reassigned?.find((x) => x.id === id);
			const target = items?.find((x) => x.id === to);
			const where = to === null ? "no initiative" : target?.container ? "Inbox" : (target?.title ?? to);
			setToast({ id: ++seq.current, kind: "moved", text: `Moved ${before?.title ?? id} to ${where}${handoff ? ` and assigned to ${handoff.to}` : ""}`, ...(prevOk ? { undo: { id, prev: prevParent as string | null, from: handoff?.from ?? null } } : {}) });
			if (handoff) say({ kind: "handoff", text: `Moved under ${where}; now assigned to ${handoff.to}`, until: loads.current + 1 });
			if (!(await reload()) && mounted.current) say({ kind: "error", text: "moved, but the list couldn't refresh" });
		} catch (e) {
			if (mounted.current) say({ kind: "error", text: e instanceof Error ? e.message : "move failed" });
		} finally {
			if (mounted.current) setMoveBusy((p) => withId(p, id, false));
		}
	};

	const onUndo = async (): Promise<void> => {
		const u = toast?.undo;
		if (!toast || !u || toast.busy || undoing.current === toast.id) return;
		undoing.current = toast.id;
		const tid = toast.id;
		const put = (t: Omit<Toast, "id">) => { if (mounted.current && seq.current === tid) setToast({ ...t, id: tid }); };
		put({ ...toast, busy: true });
		const fail = (text: string, keep: boolean) => put({ kind: "error", text, ...(keep ? { undo: u } : {}) });
		try {
			const r = await move.run({ id: u.id, to: u.prev });
			if (!mounted.current) return;
			if (!r.ok) return fail(r.error.message, true);
			const back = r.data.reassigned?.find((x) => x.id === u.id);
			if (u.from !== null && back?.to !== u.from) {
				const a = await assign.run({ id: u.id, wolf: u.from });
				if (!a.ok) { await reload(); return fail(`moved back, but couldn't restore the assignee: ${a.error.message}`, false); }
			}
			await reload();
			put({ kind: "undone", text: "Move undone" });
		} catch (e) {
			fail(e instanceof Error ? e.message : "undo failed", true);
		} finally {
			if (undoing.current === tid) undoing.current = null;
		}
	};

	useEffect(() => {
		if (!toast || toast.busy) return;
		const t = setTimeout(() => setToast(null), UNDO_MS);
		return () => clearTimeout(t);
	}, [toast]);
	// Each new list ends a drag whose row went away and ages out handoff notes.
	useEffect(() => {
		loads.current++;
		setDragId(null);
		setMessages((p) => (![...p.values()].some((m) => m.until !== undefined && m.until < loads.current) ? p : new Map([...p].filter(([, m]) => m.until === undefined || m.until >= loads.current))));
	}, [items]);
	useEffect(() => {
		const end = () => setDragId(null);
		window.addEventListener("dragend", end);
		window.addEventListener("drop", end);
		return () => { window.removeEventListener("dragend", end); window.removeEventListener("drop", end); };
	}, []);

	const ctx: MoveCtx = {
		wolves: wolvesQ.data ?? [], wolvesError: wolvesQ.error ? wolvesQ.error.message : null, assignBusy, assignErrors,
		onAssign: (id, w) => void onAssign(id, w),
		options: useCallback((id: string) => (items ? moveOptions(items, id) : []), [items]),
		moveBusy, messages, dragId, onDragStart: setDragId, onDragEnd: () => setDragId(null), onMove: (id, to) => void onMove(id, to),
	};
	const node = useMemo(() => toast && (
		<div data-testid="work-move-toast" data-kind={toast.kind} role={toast.kind === "error" ? "alert" : "status"} className={`fixed bottom-4 left-1/2 ${zClass.toast} flex max-w-[90vw] -translate-x-1/2 items-center gap-3 rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg`}>
			<span data-testid="work-move-toast-msg" className={`min-w-0 truncate ${toast.kind === "error" ? "text-destructive" : ""}`} title={toast.text}>{toast.text}</span>
			{toast.undo ? <button type="button" data-testid="work-move-undo" disabled={toast.busy} onClick={() => void onUndo()} className="min-h-11 shrink-0 rounded border px-2 py-0.5 font-medium hover:bg-accent disabled:opacity-50">Undo</button> : null}
		</div>
	// eslint-disable-next-line react-hooks/exhaustive-deps -- onUndo closes over the current toast, which is the dependency
	), [toast]);
	return { ctx, toast: node };
}

/** The assignee column: wolf and name (or a muted "—"); on an assignable row a button opening a menu of the other wolves. */
export function AssigneeCell({ row, ctx, cls, locked }: { row: TableRow; ctx: MoveCtx | undefined; cls: string; locked: boolean }): ReactNode {
	const [open, setOpen] = useState(false);
	const btn = useRef<HTMLButtonElement>(null);
	const menu = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (!open) return;
		const down = (e: PointerEvent) => {
			const t = e.target as Node;
			if (btn.current?.contains(t) || menu.current?.contains(t)) return;
			setOpen(false);
			btn.current?.focus();
		};
		const key = (e: KeyboardEvent) => {
			if (e.key === "Escape") { e.stopPropagation(); setOpen(false); btn.current?.focus(); return; }
			if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
			const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
			if (items.length === 0) return;
			e.preventDefault();
			const at = items.indexOf(document.activeElement as HTMLElement);
			items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]!.focus();
		};
		document.addEventListener("pointerdown", down);
		document.addEventListener("keydown", key, true);
		return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key, true); };
	}, [open]);
	const face = row.assignee ? (
		<><span className="inline-flex size-3 shrink-0"><WolfpackMark className="size-full" /></span><span className="truncate">{row.assignee}</span></>
	) : <span aria-label="unassigned">—</span>;
	if (!ctx || !row.assignable || !row.id || locked) {
		return <span data-testid={`work-assignee-${row.key}`} className={`${cls} flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground`}>{face}</span>;
	}
	const id = row.id;
	return (
		<span role="presentation" className={`${cls} relative flex min-w-0 items-center`} onClick={(e) => e.stopPropagation()}>
			<button ref={btn} type="button" data-testid={`work-assignee-${row.key}`} aria-haspopup="menu" aria-expanded={open} aria-label={`Assignee of ${row.title}: ${row.assignee || "none"}`} disabled={ctx.assignBusy.has(id)} onClick={() => setOpen((o) => !o)} className="flex min-h-11 min-w-0 max-w-full items-center gap-1 rounded px-1 py-0.5 text-[11px] text-primary hover:bg-accent hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:text-muted-foreground disabled:opacity-50 md:min-h-0">
				{face}
				<ChevronDown data-testid={`work-assignee-chevron-${row.key}`} aria-hidden="true" className="size-3 shrink-0" />
			</button>
			{open ? (
				<span ref={menu} data-testid={`work-assignee-menu-${row.key}`} role="menu" className={`absolute left-0 top-full ${zClass.dropdown} mt-1 flex w-48 flex-col gap-0.5 rounded-xl border bg-card p-1.5 text-xs shadow-xl`}>
					{ctx.wolvesError !== null ? <span role="alert" className="px-2 py-1 text-destructive">can't load wolves: {ctx.wolvesError}</span> : ctx.wolves.filter((w) => w !== row.assignee).map((w) => (
						<button key={w} type="button" role="menuitem" data-testid={`work-assignee-option-${row.key}-${w}`} onClick={() => { setOpen(false); btn.current?.focus(); ctx.onAssign(id, w); }} className="flex min-h-11 items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-muted focus:bg-muted focus:outline-none md:min-h-0">
							<span className="inline-flex size-3 shrink-0"><WolfpackMark className="size-full" /></span>
							<span className="truncate">{w}</span>
						</button>
					))}
				</span>
			) : null}
		</span>
	);
}

/** A failed assignee change, on its own line under the title. */
export function AssignError({ row, ctx }: { row: TableRow; ctx: MoveCtx | undefined }): ReactNode {
	const error = ctx && row.id && row.assignable ? ctx.assignErrors.get(row.id) : undefined;
	if (error === undefined) return null;
	return <span data-testid={`work-assignee-error-${row.key}`} role="alert" className="block truncate text-[11px] leading-4 text-destructive" title={error}>{error}</span>;
}

/** The move message, on its own line under the title. */
export function MoveMessage({ row, ctx }: { row: TableRow; ctx: MoveCtx | undefined }): ReactNode {
	const msg = row.id ? ctx?.messages.get(row.id) : undefined;
	if (!msg) return null;
	return <span data-testid={`work-move-msg-${row.key}`} data-kind={msg.kind} role={msg.kind === "error" ? "alert" : "status"} className={`block truncate text-[11px] leading-4 ${msg.kind === "error" ? "text-destructive" : "text-emerald-500"}`} title={msg.text}>{msg.text}</span>;
}
