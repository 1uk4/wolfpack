/**
 * Message shapes the console keeps for a thread transcript, plus the id helpers
 * used when the user sends something.
 */
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";

/** An attachment as the UI knows it: the id is the wire ref; the rest feeds thumbnails and the optimistic bubble. */
export interface UiAttachment {
  id: string;
  name?: string;
  mimeType?: string;
  size?: number;
}

/** A UI-only divider in the transcript (for example where the thread was compacted); it carries no wire content. */
export interface LhMarkerMessage {
  role: "custom";
  customType: string;
  content: string;
  display: boolean;
  details?: unknown;
  timestamp: number;
}

/** A transcript message: user, assistant or tool result, always with an id. */
export type LhMessage = ((UserMessage & { attachments?: UiAttachment[] }) | AssistantMessage | ToolResultMessage | LhMarkerMessage) & { id: string };

/** A fresh message id: `msg_<base36 time>_<8 hex>`. */
export function newMessageId(): string {
  return `msg_${Date.now().toString(36)}_${randomHex8()}`;
}

/** 8 random hex chars. Not `crypto.randomUUID()`: browsers expose it only in
 *  secure contexts (https/localhost), so on a plain-http tailnet address it is
 *  undefined and every send threw before reaching the server. */
export function randomHex8(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.getRandomValues === "function") {
    const b = c.getRandomValues(new Uint8Array(4));
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }
  return Math.floor(Math.random() * 0x100000000)
    .toString(16)
    .padStart(8, "0");
}

/** The optimistic user message shown before the server echoes it. `attachments` is set only when non-empty. */
export function newUserMessage(text: string, attachments?: UiAttachment[]): LhMessage & UserMessage {
  const msg: LhMessage & UserMessage = { id: newMessageId(), role: "user", content: text, timestamp: Date.now() };
  if (attachments && attachments.length > 0) msg.attachments = attachments;
  return msg;
}
