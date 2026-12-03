import { MessageCircleQuestion } from "lucide-react";
import type { ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";

/** Cards waiting for an answer. Read-only here: answering arrives with the turn work (task 10). */
export function CardStack({ cards }: { cards: readonly PendingCard[] }): ReactNode {
	if (cards.length === 0) return null;
	return (
		<ul aria-label="Waiting for you" className="flex flex-col gap-2">
			{cards.map((c) => {
				const questions = c.card.fields.map((f) => (f as { question?: string }).question ?? (f as { label?: string }).label ?? f.id);
				return (
					<li key={c.callId} className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
						<p className="flex items-center gap-2 font-medium">
							<MessageCircleQuestion className="size-4 shrink-0" aria-hidden="true" />
							{c.card.title ?? c.card.tool}
						</p>
						<ul className="mt-1 list-disc pl-6 text-neutral-700 dark:text-neutral-300">
							{questions.map((q, i) => (
								<li key={i}>{q}</li>
							))}
						</ul>
					</li>
				);
			})}
		</ul>
	);
}
