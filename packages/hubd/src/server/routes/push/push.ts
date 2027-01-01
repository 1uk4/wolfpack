import { PushSubscriptionBodySchema } from "@wolfpack/protocol";
import { HubError } from "../../errors.js";
import { parseBody, send } from "../../http.js";
import { isAllowedEndpoint, isSubscriptionKeys } from "../../../services/push/webpush.js";
import type { Handler } from "../../router.js";

export const PUSH_ROUTE_NAMES = ["hubGetPush", "hubPutPushSubscription", "hubDeletePushSubscription", "hubPostPushActive"] as const;
type Name = (typeof PUSH_ROUTE_NAMES)[number];

export function createHubPushRoutes(): Record<Name, Handler> {
  return {
    hubGetPush: async (ctx, { res, identity }) => {
      const { tokenId } = ctx.gates.deviceCaller(identity);
      const { publicKey } = await ctx.push.store.keys();
      const sub = ctx.push.store.state().subs.find((s) => s.tokenId === tokenId);
      return send(res, 200, { publicKey, subscribed: !!sub, ...(sub?.lastError ? { lastError: sub.lastError } : {}) });
    },
    hubPutPushSubscription: async (ctx, { req, res, identity }) => {
      const { tokenId } = ctx.gates.deviceCaller(identity);
      ctx.authLimits.deviceMutationLimit(tokenId, ctx.now());
      const { endpoint, keys } = parseBody(PushSubscriptionBodySchema, await ctx.readBody(req));
      if (!isAllowedEndpoint(endpoint)) throw new HubError("invalid_request", "endpoint is not a known push service");
      if (!isSubscriptionKeys(keys)) throw new HubError("invalid_request", "keys are not a push subscription's keys");
      await ctx.push.store.keys();
      if (!(await ctx.push.notifier.subscribe(tokenId, { endpoint, ...keys }))) throw new HubError("busy", "too many push subscriptions");
      res.writeHead(204).end();
    },
    hubDeletePushSubscription: async (ctx, { res, identity }) => {
      const { tokenId } = ctx.gates.deviceCaller(identity);
      ctx.authLimits.deviceMutationLimit(tokenId, ctx.now());
      await ctx.push.store.remove(tokenId);
      res.writeHead(204).end();
    },
    hubPostPushActive: (ctx, { res, identity }) => {
      ctx.push.notifier.active(ctx.gates.deviceCaller(identity).tokenId);
      res.writeHead(204).end();
    },
  };
}
