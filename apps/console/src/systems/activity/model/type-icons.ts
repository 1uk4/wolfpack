import { Activity, BookPlus, SquarePen, BookOpen, BookMarked, CircleHelp, Eye, GitBranch, GitMerge, HandHelping, Hand, Link2, Link2Off, MessageCircleReply, PackageCheck, Play, Power, PowerOff, RotateCcw, SquareCheckBig, Layers, UserRoundCheck, Moon, PenLine, Users, type LucideIcon } from "lucide-react";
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
};

export const FALLBACK_ICON: LucideIcon = CircleHelp;
export const iconForVerb = (verb: string): LucideIcon => (ICON_FOR_VERB as Record<string, LucideIcon | undefined>)[verb] ?? FALLBACK_ICON;

/** Display names where the protocol verb reads badly; everything else shows the verb. */
const LABELS: Record<string, string> = { contribution: "work item edited", "subagent-resumed": "subagent resumed" };
export const labelForVerb = (verb: string): string => LABELS[verb] ?? verb;
