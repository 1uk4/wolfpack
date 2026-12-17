/**
 * The mid-build card (F13 task 8, ADR 0038). While a feature thread builds, new work that is not part of its focus
 * raises one card with three choices:
 *
 *   add     "add to this feature"  create a task under the focused feature
 *   file    "file elsewhere"       create the item at a target the owner picks (default: the inbox)
 *   detour  "detour"               same-thread detour: create the item and steer THIS thread to work it now (no child
 *                                  thread); the focus does not change
 *
 * Two settings (in `<den>/wolfd/home-settings.json`, both off by default) skip the card: `autoFile` (a target) files
 * new work there, `autoDetour` takes the detour. autoFile wins when both are on.
 *
 * This module is the hook the classifier (T6) calls: it decides nothing about WHAT is new work. `raise(thread,
 * proposal)` returns the card for the caller to hand to a card-raising tool (`cardResult`), or an automatic outcome, or
 * a refusal. There is ONE pending classifier-card slot per thread (`pending`), so the classifier can enforce its
 * precedence rule: while a slot is taken, `raise` answers `pending`. `settle` is the answer handler; `skip` frees the slot.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readFocus, unfocusCompleted, type Focus } from "@wolfpack/memory";
import type { Card, CardAnswers } from "@wolfpack/protocol";
import { ClassifierSlots } from "./classifier-slots.js";
import { isWorkId } from "./memory-read.js";
import { writeHomeSettingsKeys } from "./threads.js";

export interface MidBuildProposal {
  title: string;
  body?: string;
}

/** The Work API as this module needs it: create one item. `parent` nests it under a feature; `target` files it elsewhere. */
export interface MidBuildWork {
  createItem(item: { title: string; body?: string; kind: "task"; parent?: string; target?: string }, ctx?: { threadId: string; workspace: string }): Promise<{ id: string }>;
}

export interface MidBuildDeps {
  den: string;
  /** The one classifier-card slot per thread, shared with the switch card (classifier.ts). Default: its own. */
  slots?: ClassifierSlots;
  work: MidBuildWork;
  /** Start the detour: create the item and steer the same thread to work it now (no child), focus unchanged. */
  detour?(threadId: string, proposal: MidBuildProposal): Promise<void>;
  /** Is the focused item still live? "done": shipped, archived, graduated or cancelled. "unknown": the Work API could not say. Unset: not checked. */
  itemState?(itemId: string): Promise<{ state: "live" | "unknown" } | { state: "done"; title?: string }>;
}

export type MidBuildOutcome = { choice: "add" | "file"; itemId: string } | { choice: "detour" };
export type MidBuildRaise =
  | { kind: "card"; card: Card }
  | { kind: "auto"; outcome: MidBuildOutcome }
  | { kind: "pending" }
  | { kind: "no-focus" }
  | { kind: "suppressed" };

export const MID_BUILD_TOOL = "mid_build";
export const INBOX_TARGET = "inbox";

export interface MidBuildSettings {
  /** File new work at this target without asking. Absent = off. */
  autoFile?: string;
  /** Take the detour without asking. Default off. */
  autoDetour: boolean;
}

const homeSettingsFile = (den: string) => join(den, "wolfd", "home-settings.json");

export function loadMidBuildSettings(den: string): MidBuildSettings {
  try {
    const raw = JSON.parse(readFileSync(homeSettingsFile(den), "utf8")) as { autoFileTarget?: unknown; autoDetour?: unknown } | null;
    const target = typeof raw?.autoFileTarget === "string" && raw.autoFileTarget.trim() ? raw.autoFileTarget.trim() : undefined;
    return { ...(target ? { autoFile: target } : {}), autoDetour: raw?.autoDetour === true };
  } catch {
    return { autoDetour: false };
  }
}

export function saveMidBuildSettings(den: string, s: MidBuildSettings): void {
  writeHomeSettingsKeys(den, { autoFileTarget: s.autoFile ?? null, autoDetour: s.autoDetour });
}

export function midBuildCard(proposal: MidBuildProposal): Card {
  return {
    tool: MID_BUILD_TOOL,
    title: "New work while building",
    fields: [
      {
        id: "choice",
        kind: "single",
        label: `"${proposal.title}" is not part of this feature. What now?`,
        ...(proposal.body ? { description: proposal.body } : {}),
        allowOther: false,
        options: [
          { label: "Add to this feature", value: "add" },
          { label: "File elsewhere", value: "file" },
          { label: "Same-thread detour (keep this focus)", value: "detour" },
        ],
      },
      { id: "target", kind: "free-text", label: "Where should it be filed? (a work item id; blank = the inbox)", optional: true, showIf: { field: "choice", equals: "file" } },
    ],
  };
}

const valueOf = (answers: CardAnswers, id: string): string => {
  const a = answers[id] as { value?: unknown } | undefined;
  return typeof a?.value === "string" ? a.value : "";
};

export class MidBuildCards {
  private readonly slots: ClassifierSlots;
  /** Titles the owner already answered or dismissed, per thread: the scope card never repeats for them. */
  private readonly handled = new Map<string, Set<string>>();

  constructor(private readonly deps: MidBuildDeps) {
    this.slots = deps.slots ?? new ClassifierSlots();
  }

  /** The pending scope proposal (undefined when none, or when the slot holds a switch card). */
  pending(threadId: string): MidBuildProposal | undefined {
    const s = this.slots.get(threadId);
    return s?.kind === "scope" ? s.proposal : undefined;
  }

  skip(threadId: string): void {
    const s = this.slots.get(threadId);
    if (s?.kind !== "scope") return;
    this.markHandled(threadId, s.proposal.title);
    this.slots.delete(threadId);
  }

  private markHandled(threadId: string, title: string): void {
    const set = this.handled.get(threadId) ?? new Set<string>();
    set.add(title.trim().toLowerCase());
    this.handled.set(threadId, set);
  }

  /**
   * The thread's focus if its item is still live. A finished item's focus is cleared (with an ended notice) and
   * answers undefined; when the Work API cannot say, answers "unavailable" (fail safe: raise nothing).
   */
  async liveFocus(threadId: string): Promise<Focus | "unavailable" | undefined> {
    const focus = readFocus(this.deps.den, threadId);
    if (!focus?.itemId || !this.deps.itemState) return focus ?? undefined;
    const r = await this.deps.itemState(focus.itemId);
    if (r.state === "unknown") return "unavailable";
    if (r.state === "done") {
      unfocusCompleted(this.deps.den, { workIds: [focus.itemId], title: r.title ?? focus.itemId, id: focus.itemId });
      return undefined;
    }
    return focus;
  }

  async raise(threadId: string, proposal: MidBuildProposal): Promise<MidBuildRaise> {
    const live = await this.liveFocus(threadId);
    if (!live) return { kind: "no-focus" };
    if (live === "unavailable") return { kind: "suppressed" };
    if (this.slots.has(threadId)) return { kind: "pending" };
    if (this.handled.get(threadId)?.has(proposal.title.trim().toLowerCase())) return { kind: "suppressed" };
    const settings = loadMidBuildSettings(this.deps.den);
    if (settings.autoFile) return { kind: "auto", outcome: await this.apply(threadId, proposal, "file", settings.autoFile) };
    if (settings.autoDetour) return { kind: "auto", outcome: await this.apply(threadId, proposal, "detour") };
    this.slots.set(threadId, { kind: "scope", proposal });
    return { kind: "card", card: midBuildCard(proposal) };
  }

  /** The owner's answer: does what the chosen option says, then frees the slot. */
  async settle(threadId: string, answers: CardAnswers): Promise<MidBuildOutcome> {
    const slot = this.slots.get(threadId);
    const proposal = slot?.kind === "scope" ? slot.proposal : undefined;
    if (!proposal) throw new Error(`no mid-build card is pending on ${threadId}`);
    const choice = valueOf(answers, "choice");
    if (choice !== "add" && choice !== "file" && choice !== "detour") throw new Error(`unknown mid-build choice ${JSON.stringify(choice)}`);
    const out = await this.apply(threadId, proposal, choice, valueOf(answers, "target").trim() || INBOX_TARGET);
    this.markHandled(threadId, proposal.title);
    this.slots.delete(threadId);
    return out;
  }

  private async apply(threadId: string, p: MidBuildProposal, choice: "add" | "file" | "detour", target?: string): Promise<MidBuildOutcome> {
    const base = { title: p.title, ...(p.body ? { body: p.body } : {}), kind: "task" as const };
    if (choice === "detour") {
      await this.deps.detour?.(threadId, p); // the focus is not written: the thread keeps working on its item
      return { choice: "detour" };
    }
    if (choice === "add") {
      const f = readFocus(this.deps.den, threadId);
      const parent = f?.featureId ?? f?.itemId;
      const { id } = await this.deps.work.createItem({ ...base, ...(parent ? { parent } : {}) }, { threadId, workspace: f?.workspace ?? "" });
      return { choice: "add", itemId: id };
    }
    const to = target ?? INBOX_TARGET;
    if (to !== INBOX_TARGET && !isWorkId(to)) throw new Error(`the target must be a work item id or "${INBOX_TARGET}"`);
    const { id } = await this.deps.work.createItem({ ...base, target: to }, { threadId, workspace: readFocus(this.deps.den, threadId)?.workspace ?? "" });
    return { choice: "file", itemId: id };
  }
}
