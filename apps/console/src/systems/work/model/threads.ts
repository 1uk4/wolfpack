// What Work needs to know about threads (work-wolfpack-PPGoE9B): is a feature's thread running (WK-11.20), which per-wolf thread buttons a feature
// offers (WK-13.2) and the data of a graph node's progress panel (WK-08.9). Pure; the threads come from the shared thread list hook.
import { hashRoute } from "../../../shared/manifest";
import type { TaskStatus } from "./task-graph";

/** The fields of a thread row Work reads (the wire summary has more). */
export interface ThreadFact {
  id: string;
  wolf: string;
  kind?: string;
  status?: string;
  closed?: boolean;
  closedReason?: string;
  boundItem?: string;
  boundWorkItem?: string;
  parentThreadId?: string;
  state?: string;
}

/** A feature thread counts as running when it is open, opened for the item, and busy, or has a child thread queued, running or waiting. */
export function featureThreadRunning(threads: readonly ThreadFact[], itemId: string): boolean {
  const mine = threads.filter((t) => t.kind === "feature" && !t.closed && t.boundWorkItem === itemId);
  return mine.some((t) => t.status === "busy" || threads.some((c) => c.parentThreadId === t.id && ["queued", "running", "waiting"].includes(c.state ?? "")));
}

export interface FeatureThreadButton {
  wolf: string;
  /** none: create one; open: go to it; closed: reopen it (the owner closed it). */
  state: "none" | "open" | "closed";
  threadId?: string;
}

/** Go to (open) or reopen (closed by the owner) each wolf's thread; create (none) only on the assignee, or on any wolf when unassigned (`null`), never while unknown (`undefined`). A graduated thread cannot be reopened, so it counts as open. Live threads come first. */
export function featureThreadButtons(
  featureId: string,
  wolves: readonly string[],
  threads: readonly ThreadFact[],
  assignee: string | null | undefined,
): FeatureThreadButton[] {
  const rows = wolves.flatMap((wolf): FeatureThreadButton[] => {
    const hit = threads.find((t) => t.wolf === wolf && t.kind === "feature" && t.boundWorkItem === featureId);
    if (!hit) return assignee === null || assignee === wolf ? [{ wolf, state: "none" }] : [];
    return [{ wolf, state: hit.closed === true && hit.closedReason === "Closed by you" ? "closed" : "open", threadId: hit.id }];
  });
  return rows
    .map((b, i) => ({ b, i }))
    .sort((x, y) => Number(y.b.state === "open") - Number(x.b.state === "open") || x.i - y.i)
    .map((x) => x.b);
}

export function threadButtonLabel(b: FeatureThreadButton, several: boolean, assignee: string | null | undefined): string {
  const verb = b.state === "open" ? "Go to thread" : b.state === "closed" ? "Reopen thread" : "Open thread";
  return several || (assignee && b.wolf !== assignee) ? `${verb} on ${b.wolf}` : verb;
}

export type StageTone = "plan" | "build" | "shipped" | "archived";
export const TONE_LABEL: Record<StageTone, string> = { plan: "Plan", build: "In build", shipped: "Shipped", archived: "Archived" };
const toneOf = (s: TaskStatus): StageTone => (s === "building" ? "build" : s === "shipped" ? "shipped" : s === "archived" ? "archived" : "plan");

export interface ProgressPanel {
  id: string;
  title: string;
  kind: string;
  tone: StageTone;
  stage: string;
  wolf: string | null;
  thread: { id: string; href: string; live: "working" | "idle" | "needs-you" } | null;
  /** Latest ledger lines that are not commits, newest first (max 3). */
  notes: string[];
  /** Ledger lines naming a commit, newest first (max 3). */
  commits: string[];
  /** The first GitHub pull request URL in the Record or ledger. */
  pr: string | null;
}

const COMMIT = /\bcommit(?:ted)?\b[^\n]*\b[0-9a-f]{7,40}\b/i;
const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

/** The panel of one node: its record lines, its open thread (bound to it now first, then needs-you over busy over idle) and its assignee. */
export function progressPanel(
  item: { id: string; title: string; kind: string; stage: string; record?: string; log?: readonly string[] },
  status: TaskStatus,
  threads: readonly ThreadFact[],
  assignee?: string,
): ProgressPanel {
  const liveOf = (s?: string) => (s === "needs-you" ? "needs-you" : s === "busy" ? "working" : "idle") as "working" | "idle" | "needs-you";
  const rank = { "needs-you": 0, working: 1, idle: 2 } as const;
  const now = (t: ThreadFact) => (t.boundItem ?? t.boundWorkItem) === item.id;
  const best = threads
    .filter((t) => !t.closed && (now(t) || t.boundWorkItem === item.id))
    .map((t) => ({ t, live: liveOf(t.status) }))
    .sort((a, b) => Number(now(b.t)) - Number(now(a.t)) || rank[a.live] - rank[b.live])[0];
  const newest = [...(item.log ?? [])].reverse();
  return {
    id: item.id,
    title: item.title,
    kind: item.kind,
    tone: toneOf(status),
    stage: item.stage,
    wolf: assignee ?? best?.t.wolf ?? null,
    thread: best ? { id: best.t.id, href: hashRoute("/threads", { id: best.t.id }), live: best.live } : null,
    notes: newest.filter((l) => !COMMIT.test(l)).slice(0, 3),
    commits: newest.filter((l) => COMMIT.test(l)).slice(0, 3),
    pr: PR_URL.exec(`${item.record ?? ""}\n${newest.join("\n")}`)?.[0] ?? null,
  };
}
