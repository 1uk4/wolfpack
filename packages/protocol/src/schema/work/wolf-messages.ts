/**
 * Wolf-to-wolf messages (work-wolfpack-5lTvLWP). Wolf A's home thread posts a message to wolf B; the hub stores it pending and delivers it to
 * B's home thread only after the owner approves it (a direct send, or an approved `message` approval request).
 */
import { z } from "zod";

export const WOLF_MESSAGE_TEXT_MAX = 4000;
const MessageId = z.string().regex(/^msg-[A-Za-z0-9-]{1,64}$/);
const WolfName = z.string().min(1).max(64);
const Text = z.string().min(1).max(WOLF_MESSAGE_TEXT_MAX);
const At = z.iso.datetime({ offset: true });

export const WOLF_MESSAGE_STATUSES = ["pending", "sent", "declined", "promoted"] as const;
/** A longer decline reason is cut to this where the decision is taken. */
export const WOLF_MESSAGE_REASON_MAX = 500;
export const WolfMessageStatusSchema = z.enum(WOLF_MESSAGE_STATUSES);
export type WolfMessageStatus = z.infer<typeof WolfMessageStatusSchema>;
export const WolfMessageDecisionSchema = z.enum(["sent", "declined"]);
export type WolfMessageDecision = z.infer<typeof WolfMessageDecisionSchema>;

export const WolfMessageSchema = z.object({
  id: MessageId,
  from: WolfName,
  to: WolfName,
  fromThread: z.string().optional(),
  text: Text,
  createdAt: At,
  /** `sent` = the owner approved it; `deliveredAt` = the recipient's wolfd took it. */
  status: WolfMessageStatusSchema,
  requestId: z.string().optional(),
  decidedAt: At.optional(),
  decidedBy: z.object({ device: z.string(), actor: z.string() }).optional(),
  deliveredAt: At.optional(),
  /** When the sender's wolfd took the decision. */
  notifiedAt: At.optional(),
  reason: z.string().optional(),
});
export type WolfMessage = z.infer<typeof WolfMessageSchema>;

/** `POST /v1/wolves/:name/messages` (`:name` is the sender). `thread` must be the sender's home thread. */
export const CreateWolfMessageBodySchema = z.strictObject({ to: WolfName, text: Text, thread: z.string().max(200) });
export type CreateWolfMessageBody = z.infer<typeof CreateWolfMessageBodySchema>;
export const WolfMessageResponseSchema = z.object({ message: WolfMessageSchema });
/** `live`: this hub sends `message.changed` events (a client asks for them only then: an older hub refuses the type). */
export const WolfMessageListResponseSchema = z.object({ messages: z.array(WolfMessageSchema), live: z.boolean().optional() });
export const DeclineWolfMessageBodySchema = z.strictObject({ reason: z.string().max(500).optional() });
/** wolfd side, called by workerd for the `message.deliver` and `message.decided` commands. */
export const WolfInboundMessageBodySchema = z.strictObject({ id: MessageId, from: WolfName, text: Text });
export const WolfMessageDecidedBodySchema = z.strictObject({ id: MessageId, decision: WolfMessageDecisionSchema, reason: z.string().max(500).optional() });
export const WolfInboundMessageResponseSchema = z.object({ status: z.enum(["accepted", "already"]) });

export const WOLF_MESSAGE_WOLFD_ROUTES = [
  { path: "/v1/wolves/:name/messages/inbound", body: WolfInboundMessageBodySchema, response: WolfInboundMessageResponseSchema },
  { path: "/v1/wolves/:name/messages/decided", body: WolfMessageDecidedBodySchema, response: WolfInboundMessageResponseSchema },
] as const;
