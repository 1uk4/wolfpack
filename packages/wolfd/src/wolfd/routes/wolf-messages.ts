import { WolfInboundMessageBodySchema, WolfMessageDecidedBodySchema } from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteDef } from "./router.js";

/** workerd's message.deliver and message.decided commands land here. */
export function wolfMessageRoutes(): RouteDef[] {
  return [
    {
      key: "POST /v1/wolves/:name/messages/inbound",
      wolfScoped: true,
      handler: async (c) => {
        const b = WolfInboundMessageBodySchema.safeParse(await c.body());
        if (!b.success) throw new HttpError("invalid_request", "body must be {id, from, text}");
        return c.json(200, await c.svc.wolfInbox.receive(b.data));
      },
    },
    {
      key: "POST /v1/wolves/:name/messages/decided",
      wolfScoped: true,
      handler: async (c) => {
        const b = WolfMessageDecidedBodySchema.safeParse(await c.body());
        if (!b.success) throw new HttpError("invalid_request", "body must be {id, decision, reason?}");
        return c.json(200, await c.svc.wolfInbox.decided(b.data));
      },
    },
  ];
}
