/**
 * Send keys (work-wolfpack-ojSjYN3): a send-only login that puts text in one wolf's home chat and can do nothing else. It is not a token
 * scope, because a hub that cannot read a scope treats it as full device access.
 */
import { z } from "zod";

export const SEND_TEXT_MAX = 32_000;

/** Chosen by the sender so a retry is not delivered twice; fits a UUID and an ISO date-time. */
const RetryId = z.string().regex(/^[A-Za-z0-9._:+-]{1,128}$/);
/** Checked, not trimmed: the wolf gets the text as sent. */
const SendText = z
  .string()
  .max(SEND_TEXT_MAX)
  .refine((t) => t.trim().length > 0, { message: "text is empty" });
const WolfName = z.string().min(1).max(64);

export const SendBodySchema = z.strictObject({ id: RetryId, text: SendText });
export type SendBody = z.infer<typeof SendBodySchema>;
/** Names no host, wolf or thread. `waiting`: the hub keeps the message and delivers it later. */
export const SendResponseSchema = z.strictObject({ accepted: z.boolean(), waiting: z.boolean() });
export type SendResponse = z.infer<typeof SendResponseSchema>;

export const SendKeySchema = z.strictObject({
  id: z.string().min(1),
  wolf: WolfName,
  label: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Messages the hub still holds for this key. */
  waiting: z.number().int().nonnegative(),
});
export type SendKey = z.infer<typeof SendKeySchema>;
export const CreateSendKeyBodySchema = z.strictObject({ wolf: WolfName, label: z.string().trim().min(1).max(64) });
export type CreateSendKeyBody = z.infer<typeof CreateSendKeyBodySchema>;
/** `key` is the plaintext, returned by create only. */
export const CreatedSendKeySchema = SendKeySchema.extend({ key: z.string().min(1) });
export type CreatedSendKey = z.infer<typeof CreatedSendKeySchema>;

/** The `wolf.send` command, and the body of the wolfd route workerd calls for it. */
export const WolfSendArgsSchema = z.strictObject({ wolf: WolfName, requestId: RetryId, text: SendText });
export type WolfSendArgs = z.infer<typeof WolfSendArgsSchema>;
/**
 * accepted: the engine took it, or already had it. unavailable: the wolf is stopped or not answering, try again.
 * refused: it will never be taken. unsupported: the wolf's software is too old.
 */
export const WolfSendResultSchema = z.strictObject({ outcome: z.enum(["accepted", "unavailable", "refused", "unsupported"]) });
export type WolfSendResult = z.infer<typeof WolfSendResultSchema>;

export const SEND_WOLFD_ROUTES = [{ path: "/v1/wolves/:name/send", body: WolfSendArgsSchema, response: WolfSendResultSchema }] as const;
