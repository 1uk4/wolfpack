import type {
  LedgerEntry,
  ThreadColor,
  ThreadContext,
  AnyThreadSummary,
  SubagentSummary,
  Attachment,
  AttachmentRef,
  CardAnswers,
  SubmitAck,
  ThreadDetail,
  ThreadEvent,
  WhenBusy,
} from "@wolfpack/protocol";

export const FIRST_PAGE_CAP = 200;

/** What a watch yields besides ThreadEvents: the server lost the cursor, so the reader refetches the thread. */
export interface ResyncSignal {
  type: "resync";
}

/** Where a watch stands: `connecting` before the first frame, `live` while frames can arrive, `reconnecting` while it waits to reopen, `offline` when it gave up. */
export type WatchState = "connecting" | "live" | "reconnecting" | "offline";

export interface WatchOptions {
  cursor?: string;
  since?(): string | undefined; // oldest stored message held, asked before every attempt: a snapshot starts there (none held: the newest page). Not given: the whole thread
  signal?: AbortSignal;
  /** Called with the id of each frame, so a reader can resume from it later; `undefined` when the server rejected the cursor. */
  onCursor?(cursor: string | undefined): void;
  /** Called as the stream opens (`live`) and while it waits to reopen (`reconnecting`). */
  onState?(state: "live" | "reconnecting"): void;
}

export interface ThreadFocus {
  workspace: string | null;
  itemId: string | null;
}

/** What the server did with a card answer or skip: started the next turn, steered into the running one, or held it (siblings wait). */
export interface CardAck {
  disposition?: SubmitAck["disposition"];
}

/** The read side of a thread, whichever source serves it. */
export interface ThreadApi {
  /** True when the stream opens with a snapshot that builds the view (no detail read needed); false for the /api fallback. */
  snapshotFirst: boolean;
  listThreads(wolf?: string): Promise<AnyThreadSummary[]>;
  /** `before` is a cursor (the id of the oldest message already held): the page of `limit` messages before it. */
  getThread(id: string, opts?: { limit?: number; before?: string }): Promise<ThreadDetail>;
  /** Starts a turn, or (`whenBusy`) steers or queues into the running one. Rejects with the server's message. */
  submit(id: string, body: { input: string; whenBusy: WhenBusy; attachments?: AttachmentRef[] }): Promise<SubmitAck>;
  abort(id: string): Promise<void>;
  /** Drops a still-queued submission (the submit ack's messageId) so it never runs. Rejects with status 409 once the wolf took it. Absent on a read-only source. */
  withdraw?(id: string, messageId: string): Promise<void>;
  /** Closes (`closed: true`) or reopens (`closed: false`) the thread, or sets its colour (`null` = automatic). Absent on a read-only source. */
  update?(id: string, patch: { closed?: boolean; color?: ThreadColor | null }): Promise<unknown>;
  /** Removes the thread from its wolf. Absent on a read-only source. */
  remove?(id: string): Promise<unknown>;
  /** Starts a compaction. Rejects with the server's message. Absent on a read-only source. */
  compact?(id: string): Promise<unknown>;
  freshStartPage?(id: string, pressId: string): Promise<unknown>;
  freshStart?(id: string, body: { handoff: string; requestId: string }): Promise<unknown>;
  /** The context size against the window. Absent on a source that cannot read it. */
  getContext?(id: string): Promise<ThreadContext>;
  /** Answers a pending card. The ack says what became of the answer; an older server may answer without one. */
  answerCard(id: string, callId: string, answers: CardAnswers): Promise<CardAck>;
  /** Approves the pending graduate requests `wolf` filed for these work items after `raisedAt` (the card's), with the owner's token (a task_graduate pick); waits a while for them to arrive. */
  approveGraduations?(ids: string[], wolf: string, raisedAt: string, signal?: AbortSignal): Promise<void>;
  /** Skips a pending card (same ack as an answer). */
  skipCard(id: string, callId: string): Promise<CardAck>;
  watchThread(id: string, opts?: WatchOptions): AsyncIterable<ThreadEvent | ResyncSignal>;
  getThreadFocus(id: string): Promise<ThreadFocus>;
  /** The sub-agents of thread `id`. Absent on a source that cannot list them (the strip then does not show). */
  listChildren?(id: string): Promise<SubagentSummary[]>;
  /** A subagent thread's ledger, oldest first; null when the wolf has none (404). Absent on a source that cannot read it. */
  getLedger?(id: string): Promise<LedgerEntry[] | null>;
  /** Uploads one image to thread `threadId` as raw bytes; the ref goes into `submit`. Absent on a source that cannot upload. */
  uploadAttachment?(threadId: string, file: File): Promise<Attachment>;
  /** The bytes of a sent image of thread `threadId`, for thumbnails after a reload. Absent on a source that cannot serve them. */
  readAttachment?(threadId: string, id: string): Promise<Blob>;
  /** A wolf's frame file (the viewer's frame kind), through the hub. Absent on a source that cannot read frames. */
  readFrame?(wolf: string, path: string): Promise<Blob>;
  /** Where an ask question's diagram is served (the console's relay). Absent on a source with no such route: the record says the diagram is not available. */
  diagramUrl?(threadId: string, diagramId: string): string;
}
