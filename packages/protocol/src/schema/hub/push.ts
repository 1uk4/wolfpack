import { z } from "zod";

/** Web Push from the hub: a device's own subscription and the payload its service worker receives. */
export const PushStatusSchema = z.strictObject({
  /** The hub's VAPID public key (base64url), the `applicationServerKey` to subscribe with. */
  publicKey: z.string(),
  /** This token has a subscription stored. */
  subscribed: z.boolean(),
  lastError: z.string().optional(),
});
export type PushStatus = z.infer<typeof PushStatusSchema>;

export const PushSubscriptionBodySchema = z.strictObject({
  endpoint: z.string().min(1).max(2048),
  keys: z.strictObject({ p256dh: z.string().min(1).max(128), auth: z.string().min(1).max(64) }),
});
export type PushSubscriptionBody = z.infer<typeof PushSubscriptionBodySchema>;

/** The decrypted push message. `tag` is the needs-you item's key. */
export const PushPayloadSchema = z.strictObject({ v: z.literal(1), title: z.string(), body: z.string(), tag: z.string() });
export type PushPayload = z.infer<typeof PushPayloadSchema>;
