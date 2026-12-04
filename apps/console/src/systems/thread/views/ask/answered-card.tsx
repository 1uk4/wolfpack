// A settled ask, read-only: what was asked, what the owner picked or typed, how sure they were, and their thinking.
// It records what was said; it never grades it. Agent-authored text is markdown with raw HTML escaped first.
import type { ReactNode } from "react";
import { Collapsible } from "radix-ui";
import { ChevronDown } from "lucide-react";
import { cn } from "../../../../shared/ui/cn";
import { MessageResponse } from "../../../../shared/ui/message";
import { Reasoning, ReasoningContent } from "../../../../shared/ui/reasoning";
import { escapeRawHtml } from "../../../../shared/ui/markdown/escape-html";
import { parseAskDisplayInput, type AskAnswerRecord } from "../../model/ask-answer";
import { ConfidenceRail } from "./confidence-rail";

function Md({ children, className }: { children: string; className?: string }): ReactNode {
	return <div className={className}><MessageResponse>{escapeRawHtml(children)}</MessageResponse></div>;
}

export function AnsweredCard({ answer, input }: { answer: AskAnswerRecord; input?: unknown }): ReactNode {
	if (answer.dismissed) {
		return (
			<div data-testid="answered-card" className="rounded-xl border bg-muted/40 px-3 py-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
				{answer.question} — skipped
			</div>
		);
	}
	const display = parseAskDisplayInput(input);
	const describe = (index: number): string | undefined => display?.options[index - 1]?.description;
	const picked = new Set(answer.answers.map((a) => a.index));
	const thinking = answer.thinking || answer.note || "";
	const hasOptions = answer.options.length > 0 || !!answer.other;
	return (
		<div data-testid="answered-card" className="flex flex-col gap-3 rounded-xl border bg-card p-3 text-sm text-card-foreground shadow-sm [overflow-wrap:anywhere] [&>:last-child]:mb-0">
			<div className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Question</div>
			<Md>{answer.question}</Md>
			{display?.details && <Md className="text-xs text-muted-foreground">{display.details}</Md>}
			{hasOptions && (
				<ul className="flex list-none flex-col gap-1.5 p-0">
					{answer.options.map((o) => {
						const on = picked.has(o.index);
						const desc = describe(o.index);
						return (
							<li key={o.index} data-selected={on} className={cn("rounded-lg border px-3 py-2", on ? "border-thread-accent bg-thread-accent/10 text-foreground" : "text-muted-foreground")}>
								<Md>{o.label}</Md>
								{desc && <Md className="mt-0.5 text-xs text-muted-foreground">{desc}</Md>}
							</li>
						);
					})}
					{answer.other && (
						<li data-testid="answered-other" data-selected="true" className="rounded-lg border border-thread-accent bg-thread-accent/10 px-3 py-2 text-foreground">
							“{answer.other}”
						</li>
					)}
				</ul>
			)}
			{answer.text && <p className="whitespace-pre-wrap font-serif text-foreground">“{answer.text}”</p>}
			{typeof answer.confidence === "number" && (
				<div data-testid="answered-confidence" className="flex items-center gap-3">
					<ConfidenceRail value={answer.confidence} />
					<span className="w-10 shrink-0 text-right font-mono text-xs tabular-nums text-muted-foreground">{answer.confidence}%</span>
				</div>
			)}
			{thinking !== "" && (
				<div data-testid="your-thinking">
					<Reasoning autoClose={false} className="mb-0">
						<Collapsible.Trigger className="flex min-h-11 w-full items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground">
							<span>YOUR THINKING</span>
							<ChevronDown className="size-4" aria-hidden="true" />
						</Collapsible.Trigger>
						<ReasoningContent>{thinking}</ReasoningContent>
					</Reasoning>
				</div>
			)}
		</div>
	);
}
