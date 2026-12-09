"use client";
// The Thread page's extension points (F17e-P6). A slice adds ONE line to the array of the point it fills; the page renders each
// point with the same small context. Points: headerExtras (header action row), strips (between header and transcript),
// dockStack (above the composer, below the cards), aside (right column), overlay (full-page layer, owns Esc via the overlay shell).
import type { ComponentType, ReactNode } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { FeatureProgress } from "./FeatureProgress";
import { TaskPinToggle } from "./HeaderItems";
import { PanelHost, PanelToggle } from "./PanelHost";
import { DiagramOverlayMount } from "./cards/mermaid-overlay";
import type { ThreadSession, SessionSnapshot } from "../model/session";

/** What a mounted component gets: the page's thread and its live session. */
export interface ThreadPageCtx {
	api: ThreadApi;
	id: string;
	session: ThreadSession;
	snapshot: SessionSnapshot;
	loaded: boolean;
	/** The thread's sub-agent children, read once by the page. */
	children: readonly SubagentSummary[];
	/** The bound work item and whether its pin is hidden (the task-pin toggle in the header). */
	boundTask?: string | undefined;
	taskHidden?: boolean;
	setTaskHidden?: (hidden: boolean) => void;
}
export type ThreadMount = ComponentType<{ ctx: ThreadPageCtx }>;

export const headerExtras: ThreadMount[] = [TaskPinToggle, PanelToggle];
// ThreadGitRow is not mounted: the thread status panel (work-wolfpack-99oSR8X) replaces it; component, hook and query stay.
export const strips: ThreadMount[] = [FeatureProgress];
export const dockStack: ThreadMount[] = []; // the questionnaire lives only in the floating bar
export const aside: ThreadMount[] = [PanelHost];
export const overlay: ThreadMount[] = [DiagramOverlayMount];

function Mounts({ list, ctx }: { list: readonly ThreadMount[]; ctx: ThreadPageCtx }): ReactNode {
	return <>{list.map((M, i) => <M key={i} ctx={ctx} />)}</>;
}
export const HeaderExtras = ({ ctx }: { ctx: ThreadPageCtx }): ReactNode => <Mounts list={headerExtras} ctx={ctx} />;
export const Strips = ({ ctx }: { ctx: ThreadPageCtx }): ReactNode => <Mounts list={strips} ctx={ctx} />;
export const DockStack = ({ ctx }: { ctx: ThreadPageCtx }): ReactNode => <Mounts list={dockStack} ctx={ctx} />;
export const Aside = ({ ctx }: { ctx: ThreadPageCtx }): ReactNode => <Mounts list={aside} ctx={ctx} />;
export const Overlay = ({ ctx }: { ctx: ThreadPageCtx }): ReactNode => <Mounts list={overlay} ctx={ctx} />;
