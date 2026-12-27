/** What the transcript draws: messages made of typed parts. Produced by `projectMessages` from the SDK thread model. */
export interface ViewPart {
  type: string;
  id?: string;
  text?: string;
  /** Tools: input-streaming, input-available, output-available or output-error. */
  state?: string;
  toolCallId?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  data?: unknown;
  [k: string]: unknown;
}

export interface ViewMessage {
  id: string;
  role: "user" | "assistant";
  parts: ViewPart[];
}

/** The attachments a user message was sent with (`data` is the SDK's attachment list). */
export const ATTACHMENTS_PART = "data-attachments";
/** A compaction marker (`data` is `{summary, reason?}`). */
export const THREAD_COMPACTION_PART = "data-thread-compaction";
