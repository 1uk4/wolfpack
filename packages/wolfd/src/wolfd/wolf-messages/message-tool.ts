/** `message_wolf` (home threads only): draft a message to another wolf, or ask for approval of one still unanswered. */
import { Type, defineTool, type Tool, type ToolContext, type ToolResult } from "@wolfpack/engine/extension";

export interface MessageSender {
  /** Post to the hub and raise the owner's row. Throws an Error the model can read; no row is left behind. */
  send(to: string, text: string): Promise<{ id: string; decided?: "sent" | "declined"; reason?: string }>;
  /** File the "message" request in Needs you for a row still unanswered. */
  promote(id: string): Promise<void>;
}

const result = (text: string, extra: Partial<ToolResult> = {}): ToolResult => ({ content: [{ type: "text", text }], ...extra });
const refuse = (text: string): ToolResult => result(text, { isError: true });

export function createMessageTool(bridge: { require(): { threadOf(conversationId: string): { kind: string } | undefined }; messages?: MessageSender }): Tool {
  return defineTool({
    name: "message_wolf",
    description:
      "Draft a message to another wolf (home thread only). `@name` in an owner message means: draft a message_wolf to that wolf. " +
      "Nothing is sent until the owner presses Send on the row this raises; the call returns at once, so do not wait or poll. A decline is reported to you later. " +
      "A reply to a wolf's message is sent with the same tool and needs Send too. " +
      "To move a message the owner has not answered into Needs you as an approval request, call it with only `promote`: the message id.",
    parameters: Type.Object({
      to: Type.Optional(Type.String({ description: "The other wolf's name, without @." })),
      text: Type.Optional(Type.String({ description: "The whole message, as the owner and the other wolf will read it." })),
      promote: Type.Optional(Type.String({ description: "Instead of to and text: the id of an unanswered message to put in Needs you." })),
    }),
    execute: async (args, ctx: ToolContext) => {
      const a = args as { to?: string; text?: string; promote?: string };
      if (bridge.require().threadOf(String(ctx.conversationId))?.kind !== "home") return refuse("message_wolf works from the home thread only.");
      const sender = bridge.messages;
      if (!sender) return refuse("Wolf messages are not available on this wolf.");
      const to = a.to?.trim().replace(/^@/, "");
      try {
        if (a.promote) {
          if (to || a.text) return refuse("message_wolf takes either {to, text} or {promote}, not both.");
          await sender.promote(a.promote.trim());
          return result(`Message ${a.promote.trim()} is now also an approval request in Needs you. Answering either one settles it.`);
        }
        if (!to || !a.text?.trim()) return refuse("message_wolf needs `to` and a non-empty `text` (or `promote`).");
        const { id, decided, reason } = await sender.send(to, a.text);
        if (decided) return result(`Message ${id} to ${to} was already ${decided} by the owner.${reason ? ` Reason: ${reason}.` : ""} Do not send it again.`);
        return result(`Message ${id} to ${to} waits for the owner: it is sent only when they press Send. Do not wait for it or poll.`);
      } catch (e) {
        return refuse(`${a.promote ? "Not promoted" : "Not sent"}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });
}
