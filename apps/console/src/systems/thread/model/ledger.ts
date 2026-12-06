import type { LedgerEntry } from "@wolfpack/protocol";

export type Speaker = LedgerEntry["from"];

const PARTY: Record<Speaker, string> = { parent: "parent", child: "child", owner: "you", system: "system" };
const party = (p: string): string => (PARTY as Record<string, string>)[p] ?? p; // a party a newer server adds shows under its own name
/** Who spoke, to whom, in the ledger's words ("parent → child"). Lower-case "you" here is deliberate: it reads inside a sentence; SPEAKER's "You" heads a block. */
export const ledgerSender = (e: Pick<LedgerEntry, "from" | "to">): string => `${party(e.from)} → ${party(e.to)}`;
const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Who sent each user-role message of the child thread. The child's ledger records every hand-off to it with its sender
 * (parent: brief/steer, owner: steer); a message is matched to the first unused entry with the same text. A message with
 * no match (e.g. a brief rewritten for the worktree) defaults to the parent.
 */
export const userMessageSenders = (texts: readonly string[], entries: readonly LedgerEntry[] | null): Speaker[] => {
	const pool = [...(entries ?? [])].filter((e) => e.to === "child" && (e.from === "parent" || e.from === "owner")).sort((a, b) => a.id - b.id);
	return texts.map((t) => {
		const i = pool.findIndex((e) => norm(e.text) === norm(t));
		return i < 0 ? "parent" : pool.splice(i, 1)[0]!.from;
	});
};

/** The sender of each user message of a transcript, by message id (assistant messages are the child's and are left out). */
export const messageSenders = (messages: readonly { id: string; role: string; parts: readonly { type: string; text?: string }[] }[], entries: readonly LedgerEntry[] | null): Map<string, Speaker> => {
	const users = messages.filter((m) => m.role === "user");
	const who = userMessageSenders(users.map((m) => m.parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n")), entries);
	return new Map(users.map((m, i) => [m.id, who[i]!]));
};

/** One colour per speaker (literal class strings so Tailwind sees them; dark theme only). */
export const SPEAKER: Record<Speaker, { label: string; bar: string; tint: string; text: string }> = {
	parent: { label: "Parent", bar: "border-l-violet-500", tint: "bg-violet-500/10", text: "text-violet-400" },
	child: { label: "Child", bar: "border-l-sky-500", tint: "bg-sky-500/10", text: "text-sky-400" },
	owner: { label: "You", bar: "border-l-emerald-500", tint: "bg-emerald-500/10", text: "text-emerald-400" },
	system: { label: "System", bar: "border-l-muted-foreground/50", tint: "bg-muted/40", text: "text-muted-foreground" },
};

/** The classes of a highlighted block for `who`: accent bar plus faint tint. */
export const speakerBlock = (who: Speaker): string => `border-l-[3px] ${(SPEAKER[who] ?? SPEAKER.system).bar} ${(SPEAKER[who] ?? SPEAKER.system).tint}`;
