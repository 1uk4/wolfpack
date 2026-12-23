import {
  Activity,
  BookPlus,
  SquarePen,
  BookOpen,
  BookMarked,
  CircleHelp,
  Eye,
  GitBranch,
  GitMerge,
  HandHelping,
  Hand,
  Link2,
  Link2Off,
  MessageCircleReply,
  PackageCheck,
  Play,
  Power,
  PowerOff,
  RotateCcw,
  SquareCheckBig,
  Layers,
  UserRoundCheck,
  Moon,
  NotebookPen,
  PenLine,
  Users,
  OctagonX,
  type LucideIcon,
} from "lucide-react";
import type { ActivityVerb } from "@wolfpack/protocol";

/** One icon per activity type (the protocol verbs; the history list persists a subset). Unknown types fall back to CircleHelp. */
export const ICON_FOR_VERB: Record<ActivityVerb, LucideIcon> = {
  "thread-active": Activity,
  "thread-idle": Moon,
  bound: Link2,
  unbound: Link2Off,
  "subagent-spawned": GitBranch,
  "subagent-finished": GitMerge,
  "subagent-resumed": RotateCcw,
  "kb-read": BookOpen,
  "kb-write": PenLine,
  contribution: SquarePen,
  shipped: PackageCheck,
  "needs-you": Hand,
  answered: MessageCircleReply,
  "owner-viewing": UserRoundCheck,
  "wolf-online": Power,
  "wolf-offline": PowerOff,
  "work-touch": SquareCheckBig,
  "work-handoff": HandHelping,
  "work-reviewed": Users,
  "memory-observe": Eye,
  "memory-consolidate": Layers,
  "memory-promote": BookPlus,
  "curate-start": Play,
  "curate-done": BookMarked,
  "runaway-killed": OctagonX,
};

export const FALLBACK_ICON: LucideIcon = CircleHelp;
export const iconForVerb = (verb: string): LucideIcon => (ICON_FOR_VERB as Record<string, LucideIcon | undefined>)[verb] ?? FALLBACK_ICON;

/** Display names where the protocol verb reads badly; everything else shows the verb. */
const LABELS: Record<string, string> = { contribution: "work item edited", "runaway-killed": "runaway killed", "subagent-resumed": "subagent resumed" };
export const labelForVerb = (verb: string): string => LABELS[verb] ?? verb;

/** One plain sentence per activity type, for the icon's tooltip. */
export const DESCRIPTION_FOR_VERB: Record<ActivityVerb, string> = {
  "thread-active": "Thread active: a conversation started working.",
  "thread-idle": "Thread idle: a conversation went quiet.",
  bound: "Bound: a thread took on a work item.",
  unbound: "Unbound: a thread let go of a work item.",
  "subagent-spawned": "A helper agent started.",
  "subagent-resumed": "A helper agent was resumed.",
  "subagent-finished": "A helper agent finished.",
  "kb-read": "Knowledge read: the wolf looked something up in the shared knowledge base.",
  "kb-write": "Knowledge written: an entry in the shared knowledge base changed.",
  contribution: "Work item edited: created, moved to a new stage or given a note.",
  shipped: "Shipped: a work item was completed.",
  "needs-you": "Needs you: the wolf is waiting for your answer or approval.",
  answered: "Answered: you replied to a question from the wolf.",
  "owner-viewing": "You were looking at this thread.",
  "wolf-online": "Wolf online: the wolf came online.",
  "wolf-offline": "Wolf offline: the wolf went offline.",
  "work-touch": "Work touched: a work item was opened or changed by someone.",
  "work-handoff": "Work handed off: a work item moved to another wolf.",
  "work-reviewed": "Work reviewed: a work item was looked over.",
  "memory-observe": "Memory observation: the wolf noted something from this conversation into its pool.",
  "memory-consolidate": "Consolidated into a den topic: observations were folded into the wolf's own memory topics.",
  "memory-promote": "Promoted to the knowledge base: a memory topic was sent to the shared knowledge base.",
  "curate-start": "Curation started: the knowledge base began a tidy-up pass.",
  "curate-done": "Curation done: the knowledge base tidy-up pass finished.",
  "runaway-killed": "Runaway processes killed: the watchdog stopped agent processes that were orphaned or hogging the CPU.",
};
export const describeVerb = (verb: string): string => (DESCRIPTION_FOR_VERB as Record<string, string | undefined>)[verb] ?? "";

/** A memory-promote with kind "work" is a work record saved to the wolf's own den, not a shared-KB promotion: it reads and looks different. */
type EventLike = { verb: string; data?: Record<string, unknown> | undefined };
const isDenWrite = (e: EventLike): boolean => e.verb === "memory-promote" && e.data?.kind === "work";
export const iconForEvent = (e: EventLike): LucideIcon => (isDenWrite(e) ? NotebookPen : iconForVerb(e.verb));
export const describeEvent = (e: EventLike): string =>
  isDenWrite(e) ? "Consolidated into a den topic: the wolf saved a work record in its own memory." : describeVerb(e.verb);
export const labelForEvent = (e: EventLike): string => (isDenWrite(e) ? "den topic" : labelForVerb(e.verb));
