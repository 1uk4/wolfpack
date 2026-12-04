"use client";
import { useEffect, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationEmptyState, ConversationScrollButton } from "../../../shared/ui/conversation";
import { Message, MessageContent, MessageResponse } from "../../../shared/ui/message";
import { TranscriptCode } from "./cards/mermaid-block";

/** Transcript markdown: fenced mermaid blocks draw as diagrams. */
const TRANSCRIPT_COMPONENTS = { code: TranscriptCode };
import { Reasoning, ReasoningContent, ReasoningTrigger } from "../../../shared/ui/reasoning";
import { renderItems, type RenderItem } from "../model/tool-rows";
import type { Attachment } from "@wolfpack/protocol";
import { ATTACHMENTS_PART, THREAD_COMPACTION_PART, type ViewMessage } from "../model/view-types";
import { messageAnchorId } from "../model/anchors";
import { FIND_ROOT_ATTR } from "../model/find-dom";
import { SentAttachments } from "./AttachmentChips";
import { ViewCard } from "./ViewCard";
import { ObjectCard } from "./cards/ObjectRegistry";
import { SubagentMessage } from "./cards/SubagentMessage";
import { ThreadMessage } from "./cards/ThreadMessage";
import { parseSubagentMessage, type ChildThread } from "../model/subagent-message";
import { parseThreadMessage } from "../model/thread-message";
import { CompactionDivider } from "./CompactionDivider";
import { useEarlierScroll } from "./EarlierScroll";

/** A tool row or a group of them: the page draws these (it owns their expand state). */
export type ToolRenderItem = Extract<RenderItem, { kind: "tool" | "group" }>;

export interface TranscriptProps {
	messages: ViewMessage[];
	hasMore: boolean;
	loadingEarlier: boolean;
	earlierCount: number;
	loadEarlier(): Promise<number>;
	renderTool(message: ViewMessage, item: ToolRenderItem): ReactNode;
	/** Reads the bytes of a sent image this page did not upload (after a reload); absent: such images show as file chips. */
	readAttachment?: ((id: string) => Promise<Blob>) | undefined;
	/** Keys (`<messageId>:r<partIndex>`) of reasoning blocks find opened. */
	revealed?: ReadonlySet<string> | undefined;
	/** The message an opened link points at: shown with a brief highlight. */
	flashId?: string | null | undefined;
	/** The parent's children: a sub-agent delivery names its child from these, and its title opens it through `onOpenChild`. */
	subagents?: readonly ChildThread[] | undefined;
	onOpenChild?: ((id: string) => void) | undefined;
	/** Desktop only: space reserved at the top for the pinned strip overlay (its measured height + 8px). */
	topPad?: number | undefined;
	/** Below the messages: notes, errors, cards. */
	children?: ReactNode;
}

/** Wires the scroll element of the conversation to the earlier-load rules. Renders nothing. */
function EarlierTop({ hasMore, loadingEarlier, earlierCount, loadEarlier }: Pick<TranscriptProps, "hasMore" | "loadingEarlier" | "earlierCount" | "loadEarlier">): null {
	const { scrollRef } = useStickToBottomContext();
	const [el, setEl] = useState<HTMLElement | null>(null);
	useEffect(() => setEl(scrollRef.current), [scrollRef]);
	useEarlierScroll(el, { hasMore, loading: loadingEarlier, earlierCount, load: loadEarlier });
	return null;
}

const sentAttachments = (m: ViewMessage): Attachment[] | null => {
	const data = m.parts.find((p) => p.type === ATTACHMENTS_PART)?.data;
	return Array.isArray(data) && data.length > 0 ? (data as Attachment[]) : null;
};

function MessageBody({ message, renderTool, revealed, subagents, onOpenChild }: { message: ViewMessage; renderTool: TranscriptProps["renderTool"]; revealed?: ReadonlySet<string> | undefined; subagents?: readonly ChildThread[] | undefined; onOpenChild?: ((id: string) => void) | undefined }): ReactNode {
	return renderItems(message.parts, message.id.startsWith("live-")).map((item) => {
		if (item.kind === "text" && message.role === "user") {
			const text = item.part.text ?? "";
			const sub = parseSubagentMessage(text);
			if (sub) return <SubagentMessage key={`t${item.index}`} origin={sub} children={subagents} onOpenChild={onOpenChild} />;
			const thread = parseThreadMessage(text);
			if (thread) return <ThreadMessage key={`t${item.index}`} origin={thread} />;
		}
		if (item.kind === "text") return <MessageResponse key={`t${item.index}`} components={TRANSCRIPT_COMPONENTS}>{item.part.text ?? ""}</MessageResponse>;
		if (item.kind === "reasoning") {
			return (
				// Find opens a block by remounting it open: the block keeps its own open state otherwise.
				<Reasoning key={`r${item.index}${revealed?.has(`${message.id}:r${item.index}`) ? "-found" : ""}`} isStreaming={item.part.streaming === true} defaultOpen={revealed?.has(`${message.id}:r${item.index}`) === true}>
					<ReasoningTrigger />
					<ReasoningContent>{item.part.text ?? ""}</ReasoningContent>
				</Reasoning>
			);
		}
		if (item.kind === "tool" || item.kind === "group") return renderTool(message, item);
		if (item.kind === "object" && item.part.objectType === "view") return <ViewCard key={`o${item.index}`} data={item.part.data} />;
		if (item.kind === "object") {
			const p = item.part;
			return <ObjectCard key={`o${item.index}`} objectId={String(p.objectId ?? p.id ?? item.index)} objectType={String(p.objectType ?? "")} rev={typeof p.rev === "number" ? p.rev : 1} data={p.data} />;
		}
		return null;
	});
}

/** The messages of a thread with their paging: a "Show earlier" control at the top, a divider where history was summarised. */
export function Transcript({ messages, hasMore, loadingEarlier, earlierCount, loadEarlier, renderTool, readAttachment, revealed, flashId, subagents, onOpenChild, topPad, children }: TranscriptProps): ReactNode {
	return (
		<Conversation className="min-h-0 flex-1">
			<EarlierTop hasMore={hasMore} loadingEarlier={loadingEarlier} earlierCount={earlierCount} loadEarlier={loadEarlier} />
			<ConversationContent data-testid="transcript-column" className="mx-auto w-full max-w-3xl pb-4 md:pt-[var(--pin-pt)]" style={{ "--pin-pt": topPad && topPad > 0 ? `${topPad + 8}px` : "1rem" } as CSSProperties}>
				{(hasMore || loadingEarlier) && (
					<button
						type="button"
						data-testid="load-earlier"
						disabled={loadingEarlier}
						onClick={() => void loadEarlier()}
						className="mx-auto flex min-h-11 items-center gap-2 rounded-md px-4 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60"
					>
						{loadingEarlier && <Loader2 className="size-4 animate-spin" />}
						{loadingEarlier ? "Loading earlier messages…" : "Show earlier messages"}
					</button>
				)}
				{messages.length === 0 && <ConversationEmptyState />}
				{messages.map((m) => {
					const compaction = m.parts.find((p) => p.type === THREAD_COMPACTION_PART);
					if (compaction) {
						const data = compaction.data as { summary?: string; reason?: string } | undefined;
						return <CompactionDivider key={m.id} summary={data?.summary ?? ""} {...(data?.reason ? { reason: data.reason } : {})} />;
					}
					return (
						<Message key={m.id} from={m.role} id={messageAnchorId(m.id)} {...{ [FIND_ROOT_ATTR]: "" }} data-flash={flashId === m.id || undefined} className="scroll-mt-4 rounded-md transition-colors duration-700 data-flash:bg-accent">
							<MessageContent>
								<MessageBody message={m} renderTool={renderTool} revealed={revealed} subagents={subagents} onOpenChild={onOpenChild} />
								{sentAttachments(m) && <SentAttachments items={sentAttachments(m)!} read={readAttachment} />}
							</MessageContent>
						</Message>
					);
				})}
				{children}
			</ConversationContent>
			<ConversationScrollButton />
		</Conversation>
	);
}
