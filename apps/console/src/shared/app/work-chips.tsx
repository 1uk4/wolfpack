"use client";
// Mounts the work-id chip provider once for the whole app: the link comes from the Work manifest's `links.item`, the lookup from `useWorkFacts`.
// A view just writes <WorkIdChip id={...} /> and never imports the Work system.
import type { ReactNode } from "react";
import type { SystemManifest } from "../manifest";
import { WorkChipProvider } from "../ui/work-id-chip";
import { useWorkFacts } from "./work-facts";

export function AppWorkChips({ systems, children }: { systems: readonly SystemManifest[]; children: ReactNode }): ReactNode {
	const load = useWorkFacts();
	const item = (systems.find((s) => s.id === "work")?.links as { item?: (id: string) => string } | undefined)?.item;
	if (!item) return <>{children}</>;
	return <WorkChipProvider href={item} load={load}>{children}</WorkChipProvider>;
}
