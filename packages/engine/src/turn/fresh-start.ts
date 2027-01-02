/** Not `Conversation.reset()`: that queues behind a running turn and then cuts it. Here the idle checks and the write are one commit. */
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { InboxDoc, LiveDoc, ResetEntry, UserEntry, type ConversationId, type Extension, type Harness } from "@earendil-works/pi-durable";

export interface FreshStartRequest {
  /** The same id resets once. */
  requestId: string;
  /** The handoff text, read inside the commit so that what it lists is current at the reset. */
  page(): string;
  /** Why the caller forbids a reset right now; asked inside the commit, with the newest tool result since the last message. */
  blocked(toolResult?: number): string | undefined;
  /** Drops what the model provider keeps of the old conversation. Called before the commit; if it rejects, nothing is cleared. */
  dropSession?(): Promise<void>;
}

export class FreshStartRefused extends Error {
  constructor(
    readonly reason: "busy" | "memory" | "session",
    message: string,
  ) {
    super(message);
  }
}

export const FRESH_START_WORKING = "The wolf is still working, so nothing was cleared. Try again when it has finished.";
const DROP_SESSION_MS = 30_000;
export const FRESH_START_COMPACTING = "The context is being compacted, so nothing was cleared. Try again when it has finished.";
const MOVED_ON = "The conversation moved on while this was prepared, so nothing was cleared. Try again.";
const NOT_SAVED = "Your wolf's memory couldn't be saved yet. Try again.";
const NOT_REMOVED = "The old conversation couldn't be removed. Try again.";
/** An extension's capture before context is dropped; rejects when it could not save, its own time limit included. */
export type MemoryFlush = (conversationId: number) => Promise<void>;
const registered = new WeakMap<Extension, MemoryFlush>();
export const registerMemoryFlush = (extension: Extension, flush: MemoryFlush): void => void registered.set(extension, flush);
export const memoryFlushes = (extensions: readonly Extension[]): MemoryFlush[] => extensions.flatMap((e) => registered.get(e) ?? []);

async function saveMemory(flushes: readonly MemoryFlush[], conversationId: number): Promise<void> {
  try {
    await Promise.all(flushes.map((flush) => flush(conversationId)));
  } catch (error) {
    console.error("[engine] fresh start: memory not saved:", error instanceof Error ? error.message : error);
    throw new FreshStartRefused("memory", NOT_SAVED);
  }
}

function refuseUnlessIdle(
  live: { run?: unknown; compactions?: readonly unknown[] } | undefined,
  inbox: { items: readonly unknown[] } | undefined,
  blocked: () => string | undefined,
): void {
  if (live?.run !== undefined || inbox?.items.length) throw new FreshStartRefused("busy", FRESH_START_WORKING);
  if (live?.compactions?.length) throw new FreshStartRefused("busy", FRESH_START_COMPACTING);
  const why = blocked();
  if (why) throw new FreshStartRefused("busy", why);
}

export async function freshStart(harness: Harness, id: ConversationId, flushes: readonly MemoryFlush[], request: FreshStartRequest): Promise<void> {
  // Prefixed: message submissions of the conversation share the request id space.
  const requestId = `fresh-start:${request.requestId}`;
  if (await harness.commit((tx) => tx.submissionByRequest(id, requestId), ctx)) return;
  refuseUnlessIdle(await harness.snapshot(LiveDoc, id, ctx), await harness.snapshot(InboxDoc, id, ctx), request.blocked);
  const newest = () => harness.commit(async (tx) => (await tx.scanEntries({ conversationId: id }, 1)).items[0]?.id, ctx);
  const before = await newest();
  await saveMemory(flushes, Number(id));
  if (await harness.commit((tx) => tx.submissionByRequest(id, requestId), ctx)) return;
  // Not a running turn's session. What starts after this adds an entry, which the commit refuses.
  refuseUnlessIdle(await harness.snapshot(LiveDoc, id, ctx), await harness.snapshot(InboxDoc, id, ctx), request.blocked);
  if ((await newest()) !== before) throw new FreshStartRefused("busy", MOVED_ON);
  // Before the commit: a stop in between must not leave a cleared conversation with the old session behind it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("no answer in time")), DROP_SESSION_MS)));
    await Promise.race([request.dropSession?.(), late]);
  } catch (error) {
    console.error("[engine] fresh start: provider session not removed:", error instanceof Error ? error.message : error);
    throw new FreshStartRefused("session", NOT_REMOVED);
  } finally {
    clearTimeout(timer);
  }
  await harness.commit(async (tx) => {
    if (await tx.submissionByRequest(id, requestId)) return;
    const recent = (await tx.scanEntries({ conversationId: id }, 100)).items;
    // A caller that reads the transcript behind the commits has to have read this one to know its cards.
    const toolResult = recent.slice(0, recent.findIndex((e) => e.kind === UserEntry.kind) >>> 0).find((e) => e.kind.startsWith("pi.tool"))?.id;
    refuseUnlessIdle(await tx.doc(LiveDoc, id), await tx.doc(InboxDoc, id), () => request.blocked(toolResult === undefined ? undefined : Number(toolResult)));
    if (recent[0]?.id !== before) throw new FreshStartRefused("busy", MOVED_ON);
    const message = {
      role: "user" as const,
      content: request.page(),
      timestamp: Date.now(),
    };
    const entry = await tx.appendEntry(id, {
      kind: ResetEntry.kind,
      head: "self",
      model: [message],
    });
    await tx.createSubmission({
      conversationId: id,
      requestId,
      type: "write",
      status: "done",
      entry: entry.id,
    });
  }, ctx);
}
