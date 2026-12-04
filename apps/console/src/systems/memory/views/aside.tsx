"use client";
// ME-07.1: the thread's Status aside. Mounted by the Thread page through the "thread.aside" slot (shared/manifest SlotProps); Memory never
// imports the thread system and the thread never imports Memory.
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { SECTIONS, ASIDE_OPEN_KEY, sectionOf, type Section } from "../model";
import { MemoryBody } from "./panel";

const SECTION_KEY = "memory-panel-section";

function read(key: string): string | null {
	try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string): void {
	try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** A 320px aside titled "Status" that collapses to a 36px strip ("Open status panel"); `embedded` is the body alone for a host that owns the chrome. */
export function MemoryAside({ wolf, threadId, embedded = false }: SlotProps["thread.aside"]): ReactNode {
	const [open, setOpen] = useState(true);
	const [section, setSectionState] = useState<Section>("observations");
	const [node, setNode] = useState<string | null>(null);
	useEffect(() => { setOpen(read(ASIDE_OPEN_KEY) !== "0"); setSectionState(sectionOf(read(SECTION_KEY))); }, []);
	useEffect(() => setNode(null), [wolf, threadId]);
	const body = (
		<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-3">
			<MemoryBody wolf={wolf} threadId={threadId} section={SECTIONS.includes(section) ? section : "observations"} setSection={(s) => { setSectionState(s); write(SECTION_KEY, s); setNode(null); }} node={node} setNode={setNode} />
		</div>
	);
	if (embedded) return body;
	if (!open) {
		return (
			<aside className="flex w-9 shrink-0 flex-col items-center border-l border-border py-2" data-open="false">
				<button type="button" aria-label="Open status panel" className="inline-flex min-h-11 min-w-11 items-center justify-center" onClick={() => { setOpen(true); write(ASIDE_OPEN_KEY, "1"); }}><ChevronsLeft className="size-4" aria-hidden /></button>
			</aside>
		);
	}
	return (
		<aside className="flex w-80 shrink-0 flex-col border-l border-border text-sm" data-open="true">
			<div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
				<span className="font-medium">Status</span>
				<button type="button" aria-label="Collapse status panel" className="inline-flex min-h-11 min-w-11 items-center justify-center" onClick={() => { setOpen(false); write(ASIDE_OPEN_KEY, "0"); }}><ChevronsRight className="size-4" aria-hidden /></button>
			</div>
			{body}
		</aside>
	);
}
